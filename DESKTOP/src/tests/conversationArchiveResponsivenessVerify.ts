import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { performance } from 'node:perf_hooks';
import { Agent } from '../core/agent';

interface EventLoopSample {
  elapsedMs: number;
  maxLagMs: number;
  ticks: number;
}

function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function measureEventLoop(task: () => Promise<unknown>): Promise<EventLoopSample> {
  let lastTick = performance.now();
  let maxLagMs = 0;
  let ticks = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    maxLagMs = Math.max(maxLagMs, now - lastTick - 10);
    lastTick = now;
    ticks += 1;
  }, 10);
  const startedAt = performance.now();
  try {
    await task();
    // Let a timer that was delayed by a synchronous block record its lateness.
    await wait(25);
  } finally {
    clearInterval(timer);
  }
  return {
    elapsedMs: Math.round(performance.now() - startedAt),
    maxLagMs: Math.max(0, Math.round(maxLagMs)),
    ticks,
  };
}

async function waitForFile(file: string, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(file)) return;
    await wait(5);
  }
  throw new Error(`Timed out waiting for lock fixture: ${file}`);
}

async function run(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newmark-archive-responsive-'));
  let lockHolder: ReturnType<typeof spawn> | null = null;
  let lockWriter: ReturnType<typeof spawn> | null = null;
  try {
    const agent = new Agent(root, { agentOnly: true });
    agent.createInternalWorkspace('archive-responsiveness');
    const workspace = agent.workspace.current!;
    const storePath = path.join(workspace.path, 'conversations', 'state.json');
    const archiveDir = path.join(workspace.path, 'archive');

    agent.setConversation('lock-contention');
    agent.chatMessages = [{
      role: 'user', content: 'archive while another runtime owns the state lock',
      mode: 'Build', model: agent.model, timestamp: new Date().toISOString(), messageId: 'lock-contention-message',
    }];
    agent.history = [{ role: 'user', content: 'archive while another runtime owns the state lock' }];
    agent.flushConversationState();
    const flowRun = agent.beginConversationWorkRun('lock-contention-run');
    agent.saveWorkspaceConversationState(true);
    agent.saveStoredFlowSuspension({
      workflowName: 'Archive pressure Flow',
      componentId: 1,
      input: 'archive during Flow cancellation',
      completedResults: [],
      previousMode: 'build',
      reason: 'interrupted',
      target: { workspaceId: flowRun.target.workspaceId, conversationId: 'lock-contention' },
      updatedAt: new Date().toISOString(),
    }, 'lock-contention');

    const lockPath = `${storePath}.lock`;
    const syncWriterReadyPath = `${lockPath}.sync-writer-ready`;
    const syncWriterStartedPath = `${lockPath}.sync-writer-started`;
    const syncWriterFinishedPath = `${lockPath}.sync-writer-finished`;
    const syncWriterScript = [
      'const fs=require("node:fs")',
      'const path=require("node:path")',
      'const {Agent}=require(path.join(process.argv[1],"dist/core/agent.js"))',
      'const root=process.argv[2]',
      'const ws=JSON.parse(process.argv[3])',
      'const agent=new Agent(root,{agentOnly:true})',
      'agent.workspace.current=ws',
      'fs.writeFileSync(process.argv[4],"ready")',
      'process.stdin.once("data",()=>{fs.writeFileSync(process.argv[5],"started");agent.mutateStoredConversationState(ws,latest=>latest);fs.writeFileSync(process.argv[6],"done");process.exit(0)})',
    ].join(';');
    lockWriter = spawn(process.execPath, [
      '-e', syncWriterScript, path.resolve(__dirname, '..', '..'), root, JSON.stringify(workspace),
      syncWriterReadyPath, `${lockPath}.sync-writer-started`, syncWriterFinishedPath,
    ], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    await waitForFile(syncWriterReadyPath);
    lockHolder = spawn(process.execPath, [
      '-e',
      'const fs=require("node:fs");const lock=process.argv[1];const hold=Number(process.argv[2]);fs.writeFileSync(lock,String(process.pid));setTimeout(()=>{try{fs.unlinkSync(lock)}catch{}},hold);',
      lockPath,
      '1000',
    ], { stdio: 'ignore', windowsHide: true });
    await waitForFile(lockPath);
    const oldLockTimestamp = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath, oldLockTimestamp, oldLockTimestamp);
    lockWriter.stdin?.write('go');
    await waitForFile(syncWriterStartedPath);
    await wait(120);
    assert.equal(fs.existsSync(syncWriterFinishedPath), false,
      'a synchronous state writer must not steal an aged lock from its live owner');
    const flowInterruption = await measureEventLoop(async () => {
      const interruptedRuns = await agent.interruptRunningConversationWorkRunsAsync(undefined, 'force_interrupted');
      assert.equal(interruptedRuns, 1, 'Flow archive interruption must finish its running Build ledger before the snapshot');
    });
    await waitForFile(syncWriterFinishedPath, 5_000);
    if (lockWriter.exitCode === null) await new Promise<void>(resolve => lockWriter?.once('exit', () => resolve()));
    assert.equal(lockWriter.exitCode, 0, 'the waiting synchronous state writer must finish after the live owner releases');
    lockWriter = null;

    if (lockHolder.exitCode === null) await new Promise<void>(resolve => lockHolder?.once('exit', () => resolve()));
    lockHolder = spawn(process.execPath, [
      '-e',
      'const fs=require("node:fs");const lock=process.argv[1];const hold=Number(process.argv[2]);fs.writeFileSync(lock,String(process.pid));setTimeout(()=>{try{fs.unlinkSync(lock)}catch{}},hold);',
      lockPath,
      '350',
    ], { stdio: 'ignore', windowsHide: true });
    await waitForFile(lockPath);
    fs.utimesSync(lockPath, oldLockTimestamp, oldLockTimestamp);
    const lockContention = await measureEventLoop(async () => {
      assert.ok(await agent.archiveConversationAsync('lock-contention'), 'the archive must finish after the lock owner releases its lock');
    });
    if (lockHolder.exitCode === null) await new Promise<void>(resolve => lockHolder?.once('exit', () => resolve()));
    lockHolder = null;
    assert.ok(flowInterruption.ticks >= 12,
      `the event loop must continue ticking during the 350ms Flow flush lock hold, observed ${flowInterruption.ticks} ticks`);
    assert.ok(flowInterruption.maxLagMs < 150,
      `Flow flush lock contention must not block the event loop, observed ${flowInterruption.maxLagMs}ms lag`);
    assert.ok(lockContention.ticks >= 12,
      `the event loop must continue ticking while archive finalization waits for the 350ms lock, observed ${lockContention.ticks} ticks`);
    assert.ok(lockContention.maxLagMs < 150,
      `archive finalization lock contention must not block the event loop, observed ${lockContention.maxLagMs}ms lag`);
    const lockArchive = fs.readdirSync(archiveDir).filter(name => name.endsWith('.md')).find(name => {
      try {
        const receipt = JSON.parse(fs.readFileSync(path.join(archiveDir, `${name}.conversation.json`), 'utf-8')) as {
          conversationId?: string;
        };
        return receipt.conversationId === 'lock-contention';
      } catch {
        return false;
      }
    });
    assert.ok(lockArchive, 'the contended Flow conversation must have a restorable archive receipt');
    const lockManifest = JSON.parse(fs.readFileSync(path.join(archiveDir, `${lockArchive}.conversation.json`), 'utf-8')) as {
      entry?: { workRuns?: Array<{ status?: string }> };
    };
    assert.equal(lockManifest.entry?.workRuns?.[0]?.status, 'force_interrupted',
      'the archive manifest must retain the Flow run interruption state');
    const postArchiveState = JSON.parse(fs.readFileSync(storePath, 'utf-8')) as {
      flowSuspensions?: Record<string, unknown>;
      flowSuspension?: unknown;
    };
    assert.ok(!Object.keys(postArchiveState.flowSuspensions || {}).some(key => key.endsWith('-lock-contention')),
      'successful archive finalization must remove the target Flow suspension');
    assert.ok(!postArchiveState.flowSuspension,
      'successful archive finalization must clear the legacy Flow suspension record');

    agent.setConversation('stale-lock-recovery');
    agent.chatMessages = [{
      role: 'user', content: 'recover archive finalization from a dead state-lock owner',
      mode: 'Build', model: agent.model, timestamp: new Date().toISOString(), messageId: 'stale-lock-recovery-message',
    }];
    agent.history = [{ role: 'user', content: 'recover archive finalization from a dead state-lock owner' }];
    agent.saveWorkspaceConversationState(true);
    lockHolder = spawn(process.execPath, [
      '-e',
      'const fs=require("node:fs");fs.writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000);',
      lockPath,
    ], { stdio: 'ignore', windowsHide: true });
    await waitForFile(lockPath);
    const deadOwnerPid = lockHolder.pid;
    const deadOwnerExited = new Promise<void>(resolve => lockHolder?.once('exit', () => resolve()));
    lockHolder.kill();
    await deadOwnerExited;
    lockHolder = null;
    assert.ok(deadOwnerPid, 'the stale lock fixture must have a process owner');
    assert.equal(fs.readFileSync(lockPath, 'utf-8').trim(), String(deadOwnerPid),
      'the stale lock fixture must retain the exited owner pid');
    assert.ok(await agent.archiveConversationAsync('stale-lock-recovery'),
      'archive finalization must recover from a lock whose recorded owner process exited');
    assert.equal(fs.existsSync(lockPath), false, 'stale lock recovery must release the lock file');

    agent.setConversation('large-transcript');
    const content = 'x'.repeat(8 * 1024);
    agent.chatMessages = Array.from({ length: 1_000 }, (_, index) => ({
      role: index % 2 ? 'assistant' : 'user',
      content: `${index}:${content}`,
      mode: 'Build',
      model: agent.model,
      timestamp: `2026-08-11T00:${String(Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}.000Z`,
      messageId: `large-transcript-${index}`,
    }));
    agent.history = agent.chatMessages.map(message => ({ role: message.role, content: message.content }));
    agent.saveWorkspaceConversationState(true);

    const largeTranscript = await measureEventLoop(() => agent.archiveConversationAsync('large-transcript'));
    assert.ok(largeTranscript.maxLagMs < 200,
      `archiving 1,000 messages / about 8 MiB must keep event-loop stalls below 200ms, observed ${largeTranscript.maxLagMs}ms`);

    const archiveFiles = fs.readdirSync(archiveDir);
    const largeName = archiveFiles.find(name => name.endsWith('.md') && (() => {
      try {
        const receipt = JSON.parse(fs.readFileSync(path.join(archiveDir, `${name}.conversation.json`), 'utf-8')) as { conversationId?: string };
        return receipt.conversationId === 'large-transcript';
      } catch {
        return false;
      }
    })());
    assert.ok(largeName, 'the large transcript archive markdown must be written');
    const manifest = JSON.parse(fs.readFileSync(path.join(archiveDir, `${largeName}.conversation.json`), 'utf-8')) as {
      entry?: { chatMessages?: unknown[] };
    };
    assert.equal(manifest.entry?.chatMessages?.length, 1_000,
      'the restorable archive manifest must retain every message');
    const state = JSON.parse(fs.readFileSync(storePath, 'utf-8')) as { conversations?: Record<string, unknown> };
    assert.ok(!Object.keys(state.conversations || {}).some(key => key.endsWith('-large-transcript')),
      'successful archive finalization must remove the large transcript from the active state');
    assert.equal(fs.existsSync(`${storePath}.lock`), false, 'archive lock must be released after finalization');

    process.stdout.write(`${JSON.stringify({ ok: true, flowInterruption, lockContention, largeTranscript, largeArchive: largeName })}\n`);
  } finally {
    if (lockHolder && lockHolder.exitCode === null) lockHolder.kill();
    if (lockWriter && lockWriter.exitCode === null) lockWriter.kill();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

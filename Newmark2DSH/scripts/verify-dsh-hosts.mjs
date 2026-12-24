import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mountCore } from './lib/mount-newmark-core.mjs';
import { dshModuleUrl, dshAppRoot } from './lib/tool-output-boundary.mjs';
import { executeOne } from '../packages/newmark-core/lib/tool-batch.js';
import { installOfficialCuOverlay } from '../packages/newmark-core/components/computeruse/lib/official-cu-overlay.js';

const load = name => import(dshModuleUrl(name + '/lib/index.js'));
const { Context } = await load('cordis');
const { ToolRuntime } = await load('dsh-tools');
const { SystemPrompt } = await load('dsh-system-prompt');
const { NativeToolRegistry } = await load('dsh-tool-registry-native');
const ctx = new Context();
new SystemPrompt(ctx, SystemPrompt.Config({}));
const tools = new ToolRuntime(ctx, ToolRuntime.Config({}));
tools.setRoot(new NativeToolRegistry());
assert.equal(typeof tools.setHosts, 'function');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newmark-host-'));
const packagesDir = process.env.NEWMARK_PACKAGES_DIR || fileURLToPath(new URL('../packages/', import.meta.url));
const version = JSON.parse(fs.readFileSync(path.join(dshAppRoot(), 'package.json'))).version;
console.log('DSH', version);
let mount;
try {
  mount = await mountCore({ packagesDir, root, services: { tools } });
  assert.equal(mount.composed.length, 5, mount.logs.join('\n'));
  const entries = tools.getAll();
  // 42 registrations: the original 37 plus the five global workspace_rag_* active tools (0.3.122+).
  assert.equal(entries.length, 42);
  assert.deepEqual(entries.slice(0, 5).map((t) => t.name), ['workspace_rag_query', 'workspace_rag_read', 'workspace_rag_remember', 'workspace_rag_forget', 'workspace_rag_checkpoint']);
  const independent = ['memory_lab_read','memory_lab_query','memory_lab_root_tags','memory_lab_subtag_tree',
    'agent_api_state','agent_api_catalog','heartbeat_activity','goal_restore','newmate_state'];
  assert.deepEqual(entries.filter(t => t.host === 'independent').map(t => t.name).sort(), independent.sort());
  assert(!tools.get('screen_capture'));
  assert(!tools.get('newmate_shell'));
  // Bind a synthetic target at the registry boundary. No SSH transport or external device.
  const second = new Context();
  new SystemPrompt(second, SystemPrompt.Config({}));
  const remote = new ToolRuntime(second, ToolRuntime.Config({}));
  remote.setRoot(new NativeToolRegistry());
  for (const definition of entries) remote.register({ ...definition, resolveHost: () => ({ id: 'fixture', cwd: '/test' }) });
  const call = (registry, name, args = {}) => executeOne(registry, { callId: 'test-' + name, name, agent: { session: { id: 'fixture' } }, arguments: args });
  for (const name of ['memory_lab_root_tags','agent_api_state','newmate_state','heartbeat_activity']) {
    for (const registry of [tools, remote]) {
      const result = await call(registry, name);
      assert.equal(result.isError, false, name + ' ' + JSON.stringify(result).slice(0,250));
      assert(result.value);
    }
    console.log('ok local and switched', name);
  }
  for (const name of ['computer_use_fast','memory_lab_reindex','agent_api_send','newmate_task','heartbeat_restart']) {
    const result = await call(remote, name);
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result), /HOST_UNSUPPORTED|runs only on the local host/);
    console.log('ok local only', name);
  }
  let handler, starts = 0, calls = 0;
  installOfficialCuOverlay({ on: (_, fn) => { handler = fn; }, get: () => ({providerName:'dsh-cua'}), effect: () => {} },
    {start: () => { starts++; }, stop: () => {}});
  for (const target of [{host:{id:'fixture'}},{environment:{id:'legacy'}},{}]) {
    await handler({name:'cua',...target}, () => ++calls);
  }
  assert.equal(calls, 3);
  assert.equal(starts, 1);
  console.log('PASS five components, 42 registrations, host routing and CU overlay');
} finally {
  await mount?.dispose();
  fs.rmSync(root, { recursive: true, force: true });
}

/**
 * Verify NewMate's official DSH CUA bridge, plugin CU owner precedence, visual passthrough,
 * and pet expression lifecycle end-to-end.
 *
 * Run: node Newmark2DSH/scripts/verify-newmate-cu-bridge.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNewMate, NEWMATE_CU_OWNER } from '../packages/newmark-core/components/newmate/component.js';
import { createOfficialCuaBridge } from '../packages/newmark-core/components/newmate/lib/official-cua-bridge.js';
import { createNativeWebFallback } from '../packages/newmark-core/components/newmate/lib/native-web.js';
import { createAgentApi } from '../packages/newmark-core/components/agent-api/component.js';
import { visualToolContent } from '../packages/newmark-core/components/agent-api/lib/visual.js';
import { computerUseOwner, withComputerUseOwner } from '../packages/newmark-core/lib/cu-caller.js';
import { executeOneWithContexts } from '../packages/newmark-core/lib/tool-batch.js';
import { withNewMateContext } from '../packages/newmark-core/lib/newmate-context.js';
import { OFFICIAL_CU_PROVIDER } from '../packages/newmark-core/components/computeruse/lib/official-cu-provider.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newmate-cu-bridge-'));
const clock = Date.parse('2026-12-08T02:00:00Z');
let checks = 0;
const check = (label, value) => {
  assert.ok(value, label);
  console.log(`ok ${++checks} - ${label}`);
};

try {
  /* 1. Explicit NewMate CU owner precedence over native conversation scope */
  const convExec = { agent: { id: 'conv-1', session: { id: 'conv-1' } } };
  check(
    'computerUseOwner returns dsh-session when no explicit owner is bound',
    computerUseOwner(convExec) === 'dsh-session:conv-1',
  );
  const boundOwner = await withComputerUseOwner(NEWMATE_CU_OWNER, async () => computerUseOwner(convExec));
  check(
    'withComputerUseOwner takes precedence over attached conversation scope',
    boundOwner === NEWMATE_CU_OWNER,
  );

  /* 2. executeOneWithContexts preserves additionalContexts */
  const ctxTools = {
    async execute(input) {
      return {
        results: [{ callId: input.calls[0].id, result: { isError: false, value: { ok: true }, content: [{ type: 'text', text: 'ran' }] } }],
        additionalContexts: [{ role: 'user', content: [{ type: 'image', attachment: { id: 'img-1', mediaType: 'image/png', width: 100, height: 100 } }] }],
        concluded: false,
      };
    },
  };
  const batchRes = await executeOneWithContexts(ctxTools, { callId: 'c1', name: 'cua_run_code', arguments: { code: 'return 1' } });
  check(
    'executeOneWithContexts returns both result and additionalContexts',
    batchRes.result?.value?.ok === true && batchRes.additionalContexts.length === 1 && batchRes.additionalContexts[0].content[0].attachment.id === 'img-1',
  );

  /* 3. visualToolContent handles official CUA image blocks and non-vision fallback cleanly */
  const cuaContent = await visualToolContent('cua_run_code', { data: 'HUGE_BASE64_SHOULD_NOT_SERIALIZE' }, {}, {}, undefined, {
    renderedContent: [{ type: 'text', text: '{"windowId":"w1"}' }],
    additionalContexts: [{ role: 'user', content: [{ type: 'image', attachment: { id: 'att-cua-1', mediaType: 'image/png', width: 800, height: 600 } }] }],
  });
  check(
    'visualToolContent passes through official CUA text + image attachment blocks without dumping raw data',
    cuaContent.length === 2 && cuaContent[0].type === 'text' && cuaContent[1].type === 'image' && cuaContent[1].attachment.id === 'att-cua-1' && !JSON.stringify(cuaContent).includes('HUGE_BASE64'),
  );

  const nonVisionView = {
    llm: { listModels: async () => [{ provider: 'p', id: 'text-only', inputModalities: ['text'] }] },
    attachments: { saveImages: async () => [] },
  };
  const fallbackContent = await visualToolContent(
    'computer_use',
    { ok: true, image_path: path.join(os.tmpdir(), 'newmark2dsh-computer-use', 'fake.png'), app: 'Notepad' },
    nonVisionView,
    { provider: 'p', model: 'text-only' },
  );
  check(
    'visualToolContent gracefully falls back to structured JSON + notice on non-vision models',
    fallbackContent.length === 2 && fallbackContent.every((b) => b.type === 'text') && fallbackContent[1].text.includes('未声明图像输入能力'),
  );

  /* 4. Official DSH CUA bridge end-to-end with NewMate + agent-api loop */
  const questionHandlers = [];
  let releaseInputsCount = 0;
  let officialActive = true;
  let webRequestContext;
  let webEnabled = true;
  const origin = { id: 'origin-ptc-agent', session: { id: 'origin-ptc-agent', header: { cwd: root, agentPreset: 'dev' } } };
  const sideAgent = {
    id: 'newmate-cua-fixture',
    options: { provider: 'deepseek', model: 'deepseek-chat' },
    session: {
      id: 'newmate-cua-fixture', header: { cwd: root, agentPreset: 'standard' },
      requestContext: () => webRequestContext,
      append(type, value) {
        assert.equal(type, 'request/context');
        webRequestContext = value;
      },
    },
    async runMaintenance(fn) {
      return fn(new AbortController().signal);
    },
  };
  const cuaToolDef = {
    name: 'cua_run_code',
    description: 'Official DSH CUA program tool',
    parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] },
  };
  const requests = [];
  const toolCallsSeen = [];
  const llmScript = [
    async function* () {
      yield { type: 'reasoning-delta', index: 0, text: '先检查并截图目标窗口。' };
      yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: '先检查并截图目标窗口。' } };
      yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'call-cua-1', name: 'cua_run_code', arguments: '{"code":"await cua.getApp(\\"notepad\\");"}' } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    },
    async function* () {
      yield { type: 'block-end', index: 0, block: { type: 'text', text: '已看清窗口截图并完成操作。' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  ];
  const mockCtx = {
    get(name) {
      if (name === 'computerUse') return { providerName: officialActive ? OFFICIAL_CU_PROVIDER : undefined };
      if (name === 'cuaPrograms') return { releaseInputs: async () => { releaseInputsCount += 1; } };
      if (name === 'agents') return {
        get: (id) => [sideAgent, origin].find(agent => agent.id === id),
        withInitiator: (_a, fn) => fn(),
        createFromData: async (data) => {
          assert.equal(data.header.origin, 'side');
          assert.equal(data.header.agentPreset, 'standard');
          return { agent: sideAgent, dispose: async () => {} };
        },
      };
      if (name === 'systemPrompt') {
        return {
          assemble: async () => ({
            sections: [{ name: 'computer-use:dsh-cua', text: 'Use cua.getApp() and cua.screenshot() carefully.' }],
          }),
        };
      }
      return undefined;
    },
    on(event, handler, options) {
      if (event === 'user-questions/request') {
        assert.equal(options?.global, true);
        assert.equal(options?.prepend, true);
        questionHandlers.unshift(handler);
      }
      return () => {};
    },
    systemPrompt: {
      assemble: async () => ({
        sections: [{ name: 'computer-use:dsh-cua', text: 'Use cua.getApp() and cua.screenshot() carefully.' }],
      }),
    },
    tools: {
      getAll(scope) {
        if (scope === origin) return [{ name: 'run_code', description: 'PTC', parameters: { type: 'object' } }];
        return [
          { name: 'agent_api_send', description: '', parameters: { type: 'object' } },
          { name: 'memory_lab_query', description: '', parameters: { type: 'object' } },
          { name: 'computer_use', description: '', parameters: { type: 'object', properties: { action: { type: 'string' }, mouse_mode: { type: 'string', enum: ['virtual'] } } } },
        ];
      },
      get(name, scope) {
        if (scope === sideAgent && name === 'cua_run_code') return cuaToolDef;
        if (scope === sideAgent && webEnabled && ['web_search', 'web_fetch'].includes(name)) {
          return { name, description: 'Native web tool', parameters: { type: 'object', properties: {
            [name === 'web_search' ? 'queries' : 'url']: { type: name === 'web_search' ? 'array' : 'string' },
          } } };
        }
        return undefined;
      },
      async execute(input) {
        const call = input.calls[0];
        const parsed = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments;
        toolCallsSeen.push({ name: call.name, arguments: parsed, agent: input.agent });
        if (call.name === 'web_search' || call.name === 'web_fetch') {
          assert.equal(input.agent, sideAgent);
          assert.ok(input.signal instanceof AbortSignal);
          assert.equal(sideAgent.session.requestContext().provider, 'deepseek');
          const result = call.name === 'web_search'
            ? { isError: false, value: { sources: [{ url: 'https://example.com', summary: 'source' }] }, content: [{ type: 'text', text: 'native citation' }] }
            : { isError: true, error: { code: 'WEB_INVALID_URL', message: 'native refused URL' } };
          return { results: [{ callId: call.id, result }], additionalContexts: [] };
        }
        if (call.name === 'agent_api_send') {
          const val = await apiSendTool.execute(parsed, { agent: input.agent, signal: input.signal });
          return {
            results: [{ callId: call.id, result: { isError: false, value: val } }],
            additionalContexts: [],
            concluded: false,
          };
        }
        if (call.name === 'cua_run_code') {
          assert.equal(input.agent, sideAgent, 'cua_run_code must execute against the official CUA agent');
          // Trigger user-questions/request to verify approval bridge -> mate.ask
          const consentRes = await questionHandlers[0]({
            agent: sideAgent,
            signal: input.signal,
            questions: [{
              id: 'app-grant',
              question: 'Allow NewMate to access Notepad?',
              options: [{ label: 'Allow once' }, { label: 'Deny' }],
              intent: { kind: 'approval', approve: 'Allow once', reject: 'Deny' },
            }],
          }, async () => { throw new Error('unhandled question'); });
          assert.equal(consentRes.answers[0].selected[0], 'Allow once');
          return {
            results: [{
              callId: call.id,
              result: { isError: false, value: { ok: true }, content: [{ type: 'text', text: 'App allowed' }] },
            }],
            additionalContexts: [{
              role: 'user',
              content: [{ type: 'image', attachment: { id: 'cua-shot-99', mediaType: 'image/png', width: 1280, height: 720 } }],
            }],
            concluded: false,
          };
        }
        throw new Error(`Unexpected tool dispatch: ${call.name}`);
      },
    },
    core: { model: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
    llm: {
      async listModels() { return [{ provider: 'deepseek', id: 'deepseek-chat', inputModalities: ['text', 'image'] }]; },
      stream(request) {
        requests.push(request);
        return (llmScript.shift() || (async function* () { yield { type: 'finish', reason: { kind: 'stop' } }; }))();
      },
    },
  };

  const api = createAgentApi({ root: path.join(root, 'api'), services: () => mockCtx });
  const apiSendTool = api.tools().find((t) => t.name === 'agent_api_send');
  let mate = null;
  const expressions = [];
  const officialCua = createOfficialCuaBridge({
    ctx: mockCtx,
    root: path.join(root, 'mate'),
    getModel: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
    getMate: () => mate,
    sessionModules: async () => ({
      ArraySessionData: class { constructor({ header }) { this.header = header; } },
      buildSessionHeader: (id, meta) => ({ id, ...meta }),
    }),
  });
  mate = createNewMate({
    root: path.join(root, 'mate'),
    now: () => clock,
    agents: () => mockCtx.get('agents'),
    tools: mockCtx.tools,
    hasOfficialCu: () => officialActive,
    officialCua,
    onPetExpression: (name, opts) => expressions.push({ name, opts }),
  });

  // Start chat from a PTC conversation (`origin-ptc-agent`), which previously dropped official CU
  mate.chat('请帮我查看记事本窗口', { agent: origin });
  const tickPromise = mate.tick();
  // Wait for the approval question forwarded from cua_run_code into mate.ask
  for (let i = 0; i < 100 && !mate.pendingQuestion(); i += 1) {
    await new Promise((r) => setTimeout(r, 15));
  }
  const pendingQ = mate.pendingQuestion();
  check('CUA consent question is forwarded into mate.ask with exact option labels', Boolean(pendingQ) && pendingQ.options.some((o) => o.label === 'Allow once'));
  check('approval only accepts host choices, not free-text answers', pendingQ.approval === true &&
    pendingQ.allowsManual === false && mate.answerQuestion({ id: pendingQ.id, text: 'Allow once' }).ok === false &&
    mate.pendingQuestion()?.id === pendingQ.id);
  check('pet switches to confused while waiting on user question', expressions.some((e) => e.name === 'confused'));
  const answered = mate.answerQuestion({ id: pendingQ.id, label: 'Allow once' });
  check('mate.answerQuestion unblocks the CUA consent flow', answered.ok === true);

  await tickPromise;
  const lastTask = mate.state().tasks.at(-1);
  assert.equal(lastTask?.status, 'completed', `NewMate run completes after CUA tool + screenshot + user consent (got ${JSON.stringify(lastTask)})`);
  check('NewMate run completes after CUA tool + screenshot + user consent', lastTask.status === 'completed');
  check('system prompt injected official DSH CUA API guidance', String(requests[0]?.system || '').includes('Use cua.getApp() and cua.screenshot() carefully.'));
  check('next model turn received the official CUA screenshot attachment block', JSON.stringify(requests[1]?.messages || []).includes('cua-shot-99'));
  check('official cuaPrograms.releaseInputs ran on cleanup without calling computer_use real takeover_stop', releaseInputsCount === 1 && !toolCallsSeen.some((c) => c.name === 'computer_use' && c.arguments?.mouse_mode === 'real'));
  check('pet expressions covered thinking -> working -> confused -> idea lifecycle', ['thinking', 'working', 'confused', 'idea'].every((n) => expressions.some((e) => e.name === n)));

  /* 5. Autonomous check-in never receives official CUA tools or guidance */
  const autoRoot = path.join(root, 'auto');
  createNewMate({ root: autoRoot, now: () => clock, agents: () => null, tools: mockCtx.tools }).stop();
  const autoFile = path.join(autoRoot, 'newMate', 'state.json');
  const autoState = JSON.parse(fs.readFileSync(autoFile, 'utf8'));
  autoState.settings.companion = true;
  autoState.settings.initiative = true;
  autoState.tasks.push({ id: 'auto-1', kind: 'self_activation', reason: 'check-in', status: 'pending', prompt: '主动陪伴检查', destination: 'newmate', threadId: autoState.activeThreadId, created: clock });
  fs.writeFileSync(autoFile, JSON.stringify(autoState));
  const autoCaptured = [];
  const autoMate = createNewMate({
    root: autoRoot,
    now: () => clock,
    agents: () => null,
    hasOfficialCu: () => true,
    officialCua,
    environment: () => ({ ready: true, idleMs: 120000, busy: true }),
    tools: {
      async execute(input) {
        const call = input.calls[0];
        const parsed = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments;
        autoCaptured.push({ allow: parsed?.tools?.allow || [], prefix: withNewMateContext ? '' : '' });
        return { results: [{ callId: call.id, result: { isError: false, value: { ok: true, result: { structured: { notify: false, text: '' } } } } }], additionalContexts: [] };
      },
    },
  });
  await autoMate.tick();
  check(
    'autonomous check-in receives neither desktop nor web tools',
    autoCaptured.length === 1 && !autoCaptured[0].allow.some((n) => ['cua', 'cua_run_code', 'computer_use', 'screen_capture', 'newmate_search', 'newmate_fetch'].includes(n)),
  );

  officialActive = false;
  const web = await officialCua.prepareWeb();
  const search = await web.newmate_search.execute({ queries: ['fixture'] });
  const fetch = await web.newmate_fetch.execute({ url: 'file:///not-allowed' });
  check('web aliases preserve native schemas and work with official CU disabled',
    Boolean(web.newmate_search.parameters.properties.queries && web.newmate_fetch.parameters.properties.url));
  check('native citation content, provider metadata and classified errors survive aliasing',
    search.outcome.content[0].text === 'native citation' &&
    search.outcome.value.sources[0].summary === 'source' &&
    fetch.outcome.error.code === 'WEB_INVALID_URL');
  webEnabled = false;
  check('web tools unavailable on the host are absent from the scoped catalog',
    Object.keys(await officialCua.prepareWeb()).length === 0);

  const nativeModules = {
    'dsh-tool-web': {
      Config: options => options,
      apply(ctx, options) {
        assert.deepEqual({ search: options.search, fetch: options.fetch }, { search: false, fetch: true });
        let ready = false;
        ctx.on('agent/created', async () => { ready = await ctx.web.fetchReady(); });
        ctx.tools.include({ get: name => ready && name === 'web_fetch' ? {
          name, description: 'Native HTTP fetch', timeoutMs: 1000,
          parameters: { type: 'object', properties: { url: { type: 'string' } } },
          execute: (args, execution) => ctx.web.fetch(args, execution.signal),
          output: { render: (_, value) => [{ type: 'text', text: value.body }] },
        } : undefined });
      },
    },
    'dsh-web-fetch-http': {
      Config: options => options,
      apply(ctx) {
        ctx.web.registerFetchProvider({
          available: () => true,
          fetch: async ({ url }, signal) => {
            assert.equal(url, 'https://example.com/');
            assert.ok(signal instanceof AbortSignal);
            return { statusCode: 200, body: 'Example Domain' };
          },
        });
      },
    },
  };
  const fallback = await createNativeWebFallback({ ctx: {}, loadHostModule: async name => nativeModules[name] });
  const fallbackTools = await fallback(sideAgent, { provider: 'deepseek', model: 'deepseek-chat' }, {});
  const fallbackResult = await fallbackTools.newmate_fetch.execute({ url: 'https://example.com/' });
  check('when the preset and Web service are absent, the private tool executes the native HTTP provider and renderer',
    Object.keys(fallbackTools).join() === 'newmate_fetch' &&
    fallbackResult.outcome.value.statusCode === 200 && fallbackResult.outcome.content[0].text === 'Example Domain');

  await officialCua.dispose();
  console.log(`PASS ${checks}/${checks} NewMate CU bridge checks passed`);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

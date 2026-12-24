/**
 * Newmark2DSH — DSH 0.4 compatibility contracts.
 *
 * Each migrated surface is checked against the DSH 0.4 shape recorded by the 2026-12-24 audit:
 * WorkspaceEntity has defaultEnvironmentId instead of path; settings is read through
 * describe(); agentPresets.presetForSession owns preset lookup; remote:pluginManager is the
 * colon-associated service key; and the retired workflow/Ralph rows are gone while new sessions
 * declare the host's progress-updates row. Legacy shapes stay checked as fallbacks.
 *
 * Run: node Newmark2DSH/scripts/verify-dsh-040-compat.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deliverConversation } from '../packages/newmark-core/lib/conversation-delivery.js';
import { createHostLocale } from '../packages/newmark-core/lib/locale.js';
import { workspaceDirectories, workspaceDirectoryOf } from '../packages/newmark-core/components/newmate/lib/workspace-diff.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(here, '..');
const pkgDir = path.join(workspaceRoot, 'packages', 'newmark-core');
let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) { passed += 1; console.log('ok ' + (passed + failed) + ' - ' + name); }
  else { failed += 1; console.log('not ok ' + (passed + failed) + ' - ' + name); if (detail !== undefined) console.log('  ' + detail); }
}

// --- WorkspaceEntity: directory comes from environments.mainDirectory(defaultEnvironmentId).
{
  const one = path.join(workspaceRoot, 'fixture-one');
  const two = path.join(workspaceRoot, 'fixture-two');
  const registry = {
    environments: { mainDirectory: (id) => ({ envOne: one, envTwo: two })[id] ?? (() => { throw Error('unknown environment'); })() },
    list: async () => [
      { id: 'w1', title: 'one', defaultEnvironmentId: 'envOne', sessionIds: [] },
      { id: 'w2', title: 'two', defaultEnvironmentId: 'envTwo', sessionIds: [] },
      { id: 'stale', title: 'stale', defaultEnvironmentId: 'missing', sessionIds: [] },
    ],
  };
  const dirs = await workspaceDirectories(registry);
  check('a DSH 0.4 workspace entity resolves its environment main directory without path', dirs.length === 2 && dirs[0] === one && dirs[1] === two && !('path' in (await registry.list())[0]), JSON.stringify(dirs));
  check('legacy Workspace.path remains a fallback on older hosts and stale environment entries', workspaceDirectoryOf({}, { path: one }) === one && workspaceDirectoryOf(registry, { path: two, defaultEnvironmentId: 'missing' }) === two);
  check('one broken workspace environment does not hide the other registered workspaces', dirs.length === 2 && dirs.includes(one) && dirs.includes(two));
}

// --- settings: DSH 0.4 exposes live configuration forms through describe().
{
  let preference;
  let describeCalls = 0;
  const modernSettings = {
    describe() { describeCalls += 1; return [{ ns: 'other', value: {} }, { ns: 'locale', value: preference === undefined ? {} : { preference } }]; },
  };
  const locale = createHostLocale({ get: (name) => name === 'settings' ? modernSettings : undefined });
  check('DSH 0.4 settings.describe() reads locale.preference without a settings.get method', locale.current() === 'zh' && !('get' in modernSettings) && describeCalls === 1);
  locale.setClientLocale('en');
  preference = 'zh-CN';
  check('the host locale form value takes precedence over the client fallback', locale.current() === 'zh');
  preference = 'en-GB';
  check('the locale form value is re-read from describe() so language changes apply live', locale.current() === 'en' && locale.isEn() === true && describeCalls > 1);
  const legacy = createHostLocale({ get: (name) => name === 'settings' ? { get: (ns) => ns === 'locale' ? { preference: 'en' } : undefined } : undefined });
  check('legacy settings.get(locale) remains a fallback for DSH 0.3 hosts', legacy.current() === 'en');
}

// --- Preset ownership: agentPresets.presetForSession before the deprecated projection read.
function mockDelivery(ctxExtra) {
  const messages = [];
  const agent = {
    options: {},
    session: { header: { id: 'fixture-session' }, requestHeader: () => ({ config: { provider: 'fixture', model: 'fixture' } }), snapshotEvents: () => messages.map((m) => ({ type: 'agent/inbox/spliced', data: { inserted: [m] } })) },
    ctx: { get: (name) => name === 'sessions' ? { flush: async () => true } : ctxExtra(name) },
    followup: async (message) => { messages.push(message); },
  };
  const agents = { get: () => undefined, resume: async (options) => { await options.setup(agent.ctx, agent); return { agent }; } };
  return { agents, messages };
}
{
  let newCalls = 0;
  let oldCalls = 0;
  const presets = { presetForSession(session) { newCalls += 1; return session.header.id === 'fixture-session' ? 'rdev' : null; }, mount: async (ctx, id) => ({ id }) };
  const harness = mockDelivery((name) => {
    if (name === 'agentPresets') return presets;
    if (name === 'sessionProjections') return { stateOf() { oldCalls += 1; return 'legacy-projection'; } };
    return undefined;
  });
  const mounted = [];
  presets.mount = async (ctx, id) => { mounted.push(id); return { id }; };
  await deliverConversation(harness.agents, 'fixture-session', { id: 'new-api', prompt: '继续' });
  check('DSH 0.4 restores a resumed conversation preset through agentPresets.presetForSession', newCalls === 1 && oldCalls === 0 && mounted.join(',') === 'rdev' && harness.messages.length === 1, JSON.stringify({ newCalls, oldCalls, mounted }));
}
{
  let oldCalls = 0;
  const mounted = [];
  const presets = { mount: async (ctx, id) => { mounted.push(id); return { id }; } };
  const harness = mockDelivery((name) => {
    if (name === 'agentPresets') return presets;
    if (name === 'sessionProjections') return { stateOf() { oldCalls += 1; return 'legacy-projection'; } };
    return undefined;
  });
  await deliverConversation(harness.agents, 'fixture-session', { id: 'fallback-api', prompt: '继续' });
  check('older hosts without presetForSession still restore through the projection/header fallback', oldCalls === 1 && mounted.join(',') === 'legacy-projection');
}

// --- Client injection uses the DSH 0.4 colon-associated service key.
{
  const client = fs.readFileSync(path.join(pkgDir, 'client.js'), 'utf8');
  check('the update-manager client plugin injects remote:pluginManager, not the dotted compatibility key', /name: 'newmark-core-update-client',\s*inject: \['remote', 'remote:pluginManager'\]/.test(client) && !client.includes("inject: ['remote', 'remote.pluginManager']"));
  check('the update-manager still reads the unchanged dotted remote property', client.includes('child?.remote?.pluginManager'));
}

// --- Preset declaration cleanup and the new host capability row.
{
  const patchText = fs.readFileSync(path.join(pkgDir, 'cordis.patch.yml'), 'utf8');
  const retired = ['@deepseek-ai/dsh-workflow-ptc', '@deepseek-ai/dsh-tool-workflow', '@deepseek-ai/dsh-tool-ralph'];
  check('Dev and rDev declare no retired workflow/Ralph package rows', retired.every((name) => !patchText.includes("name: '" + name + "'")));
  check('Dev and rDev both declare the host progress-updates row', (patchText.match(/^\s+- id: progress-updates\n\s+name: '@deepseek-ai\/dsh-progress-updates'$/gm) || []).length === 2);
}

console.log('SUMMARY passed=' + passed + ' failed=' + failed + ' total=' + (passed + failed));
if (failed > 0) process.exit(1);
console.log('PASS ' + passed + ' DSH 0.4 compatibility interface checks');

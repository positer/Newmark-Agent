
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCommunicationFamily, COMMUNICATION_CONFIG, DEFAULT_COMMUNICATION_PLAN, syncCommunicationConfig } from '../packages/newmark-core/components/newmate/lib/communication-tools.js';
import { readPretokenPlan, syncPretokenConfig } from '../packages/newmark-core/components/newmate/lib/startup-checks.js';
import { syncToolFamilyConfig } from '../packages/newmark-core/components/newmate/lib/tool-family-config.js';
import { NEWMATE_PERSONA } from '../packages/newmark-core/components/newmate/lib/persona.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newmate-family-config-'));
const startup = path.join(root, 'config', 'newmate-pretoken.json');
const communication = path.join(root, 'config', COMMUNICATION_CONFIG);
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, plan) => fs.writeFileSync(file, JSON.stringify(plan));
const relay = {
  name: 'newmate_comm_release_fixture', tool: 'fixture_relay', description: 'Release fixture',
  schema: { type: 'object', properties: {}, additionalProperties: false }, arguments: { channel: 'release' },
};
const family = createCommunicationFamily({ root, tools: { getAll: () => [{ name: relay.tool, parameters: relay.schema }] } });
const newCheck = { id: 'new_check', tool: 'test_read', arguments: {} };
const startupOptions = {
  list: 'checks', identity: 'id', legacy: ['trusted_workspace_changes'],
  defaults: { checks: [newCheck] },
  validate(plan) {
    assert.ok(Array.isArray(plan.checks) && plan.checks.length <= 12);
  },
};

try {
  syncPretokenConfig(root);
  syncCommunicationConfig(root);
  assert.deepEqual(readPretokenPlan(root).entries.map(entry => entry.id), ['trusted_workspace_changes']);
  assert.deepEqual(Object.keys(family.snapshot().definitions), DEFAULT_COMMUNICATION_PLAN.tools.map(tool => tool.name));

  const custom = { id: 'custom', tool: 'custom_read', arguments: { count: 4 }, enabled: false };
  const oldStartup = { checks: [custom], extra: { preserve: true } };
  write(startup, oldStartup);
  const oldBytes = fs.readFileSync(startup, 'utf8');
  syncPretokenConfig(root);
  assert.equal(fs.readFileSync(startup, 'utf8'), oldBytes);
  syncToolFamilyConfig(startup, startupOptions);
  assert.deepEqual(read(startup).checks, [custom, newCheck]);
  assert.deepEqual(read(startup).extra, oldStartup.extra);
  assert.deepEqual(readPretokenPlan(root).entries.map(entry => entry.id), ['new_check']);

  write(startup, { ...read(startup), checks: [custom] });
  const removed = fs.readFileSync(startup, 'utf8');
  syncToolFamilyConfig(startup, startupOptions);
  assert.equal(fs.readFileSync(startup, 'utf8'), removed);
  write(startup, { checks: [] });
  syncToolFamilyConfig(startup, startupOptions);
  assert.equal(read(startup).enabled, false);
  assert.deepEqual(read(startup).checks, [newCheck]);
  assert.deepEqual(readPretokenPlan(root).entries, []);

  const existing = { ...DEFAULT_COMMUNICATION_PLAN.tools[0], description: 'Custom description', allowAutomatic: false };
  write(communication, { family: DEFAULT_COMMUNICATION_PLAN.family, tools: [existing] });
  DEFAULT_COMMUNICATION_PLAN.tools.push(relay);
  syncCommunicationConfig(root);
  assert.deepEqual(read(communication).tools, [existing, relay]);
  assert.deepEqual(Object.keys(family.snapshot().definitions), [existing.name, relay.name]);
  assert.deepEqual(Object.keys(family.snapshot({ automatic: true }).definitions), []);
  write(communication, { ...read(communication), tools: [{ ...existing, enabled: false }, relay] });
  const disabled = fs.readFileSync(communication, 'utf8');
  syncCommunicationConfig(root);
  assert.equal(fs.readFileSync(communication, 'utf8'), disabled);
  assert.deepEqual(Object.keys(family.snapshot().definitions), [relay.name]);

  const ownerRelay = { ...relay, arguments: { channel: 'owner' } };
  write(communication, { family: DEFAULT_COMMUNICATION_PLAN.family, tools: [ownerRelay] });
  syncCommunicationConfig(root);
  assert.deepEqual(read(communication).tools, [ownerRelay]);
  assert.ok(read(communication)._shippedMembers.includes(relay.name));

  fs.writeFileSync(communication, '{bad json');
  syncCommunicationConfig(root);
  assert.equal(fs.readFileSync(communication, 'utf8'), '{bad json');
  write(startup, { checks: Array.from({ length: 12 }, (_, i) => ({ id: 'custom-' + i, tool: 'test_read', arguments: {} })) });
  const full = fs.readFileSync(startup, 'utf8');
  syncToolFamilyConfig(startup, startupOptions);
  assert.equal(fs.readFileSync(startup, 'utf8'), full);

  for (const text of ['newmate-pretoken.json', COMMUNICATION_CONFIG, '_shippedMembers', 'allowAutomatic', 'additionalProperties']) {
    assert.ok(NEWMATE_PERSONA.includes(text), text);
  }
  console.log('PASS NewMate config migration, runtime defaults, and preset protocol');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

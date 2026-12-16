import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createSttBridge, validateCanonicalWave } from '../packages/newmark-core/components/newmate/lib/stt-bridge.js';
import { apply as applyNewMate } from '../packages/newmark-core/components/newmate/index.js';
import { startDesktopPet, stopDesktopPet, DESKTOP_PET_EXPRESSIONS, currentDesktopPetExpression, desktopPetContract } from '../packages/newmark-core/components/computeruse/lib/desktop-pet.js';

let passed = 0;
const check = (name, cond, detail = '') => {
  assert.ok(cond, name + (detail ? ': ' + detail : ''));
  passed++;
  console.log('ok ' + passed + ' - ' + name);
};

function buildWav16kMono(seconds = 0.2) {
  const sampleCount = Math.floor(16000 * seconds);
  const pcmBytes = sampleCount * 2;
  const buf = Buffer.alloc(44 + pcmBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + pcmBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(pcmBytes, 40);
  return buf;
}

// 1. Canonical WAV validation
{
  const valid = buildWav16kMono(0.25);
  const dur = validateCanonicalWave(valid);
  check('validateCanonicalWave accepts 16kHz mono PCM16 WAV', Math.abs(dur - 0.25) < 0.001);

  const badRate = Buffer.from(valid);
  badRate.writeUInt32LE(44100, 24);
  assert.throws(() => validateCanonicalWave(badRate), /16 kHz mono PCM16/);
  check('validateCanonicalWave rejects non-16kHz WAV', true);
}

// 2. Absent speechToText service degrades cleanly
{
  const absent = createSttBridge({ ctx: { get: () => undefined } });
  const st = absent.status();
  check('absent speechToText reports unavailable without throwing', st.ok === true && st.available === false && st.ready === false);
  const tr = await absent.transcribe({ audio: buildWav16kMono(0.1) });
  check('transcribe refuses cleanly when service is absent', tr.ok === false && tr.code === 'speech_service_unavailable');
}

// 3. Mock speechToText service end-to-end
{
  const seen = [];
  const mockProvider = {
    info: { id: 'mock-asr', name: 'Mock ASR', location: 'host-local', languages: ['auto', 'zh', 'en'] },
    preparation: { snapshot: () => ({ phase: 'ready' }) },
    async transcribe(input) {
      seen.push({ bytes: input.audio.length, language: input.language });
      return { text: '打开记事本并保存', audioSeconds: 0.2, inferenceSeconds: 0.03 };
    },
  };
  const mockSpeechService = {
    snapshot: () => ({
      providers: [{ ...mockProvider.info, preparation: { phase: 'ready' } }],
      selection: { mode: 'auto', providerId: 'mock-asr', language: 'zh' },
    }),
    prepare() {},
    resolve(req) {
      return { provider: mockProvider, audio: req.audio, language: req.language || 'zh' };
    },
    transcribe(spec, signal) {
      return spec.provider.transcribe({ audio: spec.audio, language: spec.language }, signal);
    },
  };

  const bridge = createSttBridge({ ctx: { get: (k) => (k === 'speechToText' ? mockSpeechService : undefined) } });
  const st = bridge.status();
  check('bridge status reports ready provider', st.ok && st.available && st.ready && st.selection.providerId === 'mock-asr');

  const wav = buildWav16kMono(0.2);
  const res1 = await bridge.transcribe({ audio: wav });
  check('bridge transcribes raw WAV buffer', res1.ok && res1.text === '打开记事本并保存' && seen.length === 1);

  const res2 = await bridge.transcribe({ audioBase64: wav.toString('base64') });
  check('bridge transcribes canonical base64 WAV', res2.ok && res2.text === '打开记事本并保存' && seen.length === 2);

  // 4. Verify client.js composer embeds live rolling voice capture + overlay refinement + STT route calls
  const clientSrc = fs.readFileSync(new URL('../packages/newmark-core/client.js', import.meta.url), 'utf8');
  check('client.js includes NewMate page voice button and live rolling STT API calls',
    clientSrc.includes('nm-voice-btn') &&
    clientSrc.includes('/newmark-newmate/stt/status') &&
    clientSrc.includes('/newmark-newmate/stt/transcribe') &&
    clientSrc.includes('encodePcm16Wav') &&
    clientSrc.includes('createScriptProcessor') &&
    clientSrc.includes('resampleTo16k') &&
    clientSrc.includes('applyVoiceOverlay') &&
    !clientSrc.includes('new MediaRecorder(') &&
    clientSrc.includes("name==='computer_use_fast'"));

  // 5. Verify newmate/index.js + pet UI sources implement async rolling settlement, listening vector mic & global sync
  const indexSrc = fs.readFileSync(new URL('../packages/newmark-core/components/newmate/index.js', import.meta.url), 'utf8');
  const htmlSrc = fs.readFileSync(new URL('../packages/newmark-core/components/computeruse/lib/desktop-menu.html', import.meta.url), 'utf8');
  const csSrc = fs.readFileSync(new URL('../packages/newmark-core/components/computeruse/lib/desktop-menu.cs', import.meta.url), 'utf8');
  const petCsSrc = fs.readFileSync(new URL('../packages/newmark-core/components/computeruse/lib/desktop-pet.cs', import.meta.url), 'utf8');
  const swiftSrc = fs.readFileSync(new URL('../packages/newmark-core/components/computeruse/lib/desktop-pet-darwin.swift', import.meta.url), 'utf8');
  check('desktop-pet contract includes listening expression, global voice, and synced draft',
    DESKTOP_PET_EXPRESSIONS.includes('listening') &&
    desktopPetContract().companion.quick_input.global_voice === true &&
    desktopPetContract().companion.quick_input.synced_draft === true);
  check('newmate/index.js registers /newmark-newmate/stt/{status,prepare,transcribe} and echoes rolling pet voice metadata',
    indexSrc.includes('/newmark-newmate/stt/status') &&
    indexSrc.includes('/newmark-newmate/stt/prepare') &&
    indexSrc.includes('/newmark-newmate/stt/transcribe') &&
    indexSrc.includes('writeDesktopPetVoiceResult') &&
    indexSrc.includes('sessionId') &&
    indexSrc.includes('commit:') &&
    indexSrc.includes('globalVoice') &&
    indexSrc.includes('sharedDraft') &&
    !indexSrc.includes("'speechToText'"));
  check('desktop pet Win/macOS UI sources implement rolling SnapshotRange/snapshotWav, vector listening animation, and global persistence',
    htmlSrc.includes('voiceOverlay') &&
    htmlSrc.includes('resetVoiceOverlay') &&
    htmlSrc.includes('newmateSetDraft') &&
    csSrc.includes('SnapshotRange(') &&
    csSrc.includes('StopAndSnapshotRange(') &&
    csSrc.includes('HasSpeechSince(') &&
    petCsSrc.includes('exprName=="listening"') &&
    petCsSrc.includes('pet-voice-state.json') &&
    petCsSrc.includes('pet-draft.json') &&
    swiftSrc.includes('snapshotWav(') &&
    swiftSrc.includes('applyVoiceOverlayText(') &&
    swiftSrc.includes('drawListeningVectorBubble(') &&
    swiftSrc.includes('pet-voice-state.json') &&
    swiftSrc.includes('pet-draft.json'));

  // 6. Mount applyNewMate and exercise the real /newmark-newmate/stt/* HTTP handlers
  const routes = new Map();
  const timers = [];
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-stt-test-'));
  const origSetTimeout = globalThis.setTimeout;
  const origSetInterval = globalThis.setInterval;
  const mockCtx = {
    logger: { info() {}, warn() {} },
    get(k) { return k === 'speechToText' ? mockSpeechService : undefined; },
    on() { return () => {}; },
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === 'function') timers.push(dispose);
      return dispose;
    },
    tools: { register() { return () => {}; }, get() { return undefined; } },
    webServer: {
      tapIndex() {},
      register(entry) { routes.set(entry.path, entry.handler); return () => routes.delete(entry.path); },
    },
  };
  try {
    applyNewMate(mockCtx, { root: rootDir, watchEnabled: false });
    const invokeRoute = async (routePath, { method = 'GET', headers = {}, body = null } = {}) => {
      const handler = routes.get(routePath);
      assert.ok(handler, 'missing route ' + routePath);
      const req = Readable.from(body ? [Buffer.isBuffer(body) ? body : Buffer.from(body)] : []);
      req.method = method;
      req.headers = headers;
      req.complete = true;
      let statusCode = 0;
      let rawBody = '';
      const res = {
        writeHead(code) { statusCode = code; },
        end(chunk) { rawBody += chunk ? String(chunk) : ''; },
      };
      await handler(req, res);
      return { statusCode, body: JSON.parse(rawBody) };
    };

    const stRes = await invokeRoute('/newmark-newmate/stt/status');
    check('GET /newmark-newmate/stt/status returns ready catalog',
      stRes.statusCode === 200 && stRes.body.available && stRes.body.ready);

    const prepRes = await invokeRoute('/newmark-newmate/stt/prepare', {
      method: 'POST',
      headers: { 'x-newmark-newmate': '1', 'content-type': 'application/json' },
      body: '{}',
    });
    check('POST /newmark-newmate/stt/prepare succeeds with same-origin header',
      prepRes.statusCode === 200 && prepRes.body.ok);

    const badOrigin = await invokeRoute('/newmark-newmate/stt/transcribe', {
      method: 'POST',
      headers: { 'content-type': 'audio/wav' },
      body: wav,
    });
    check('POST /newmark-newmate/stt/transcribe rejects missing x-newmark-newmate header',
      badOrigin.statusCode === 400 && badOrigin.body.ok === false);

    const rawTr = await invokeRoute('/newmark-newmate/stt/transcribe', {
      method: 'POST',
      headers: { 'x-newmark-newmate': '1', 'content-type': 'audio/wav' },
      body: wav,
    });
    check('POST /newmark-newmate/stt/transcribe handles raw WAV bytes',
      rawTr.statusCode === 200 && rawTr.body.ok && rawTr.body.text === '打开记事本并保存');

    const jsonTr = await invokeRoute('/newmark-newmate/stt/transcribe', {
      method: 'POST',
      headers: { 'x-newmark-newmate': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ audioBase64: wav.toString('base64') }),
    });
    check('POST /newmark-newmate/stt/transcribe handles JSON audioBase64',
      jsonTr.statusCode === 200 && jsonTr.body.ok && jsonTr.body.text === '打开记事本并保存');

    // 7. Global voice state + listening pet expression + bidirectional shared draft sync
    const draftPost = await invokeRoute('/newmark-newmate', {
      method: 'POST',
      headers: { 'x-newmark-newmate': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'draft', text: '桌宠同步草稿' }),
    });
    check('POST /newmark-newmate draft updates sharedDraft synchronously',
      draftPost.statusCode === 200 && draftPost.body.ok && draftPost.body.sharedDraft?.text === '桌宠同步草稿' && draftPost.body.sharedDraft?.rev >= 1);

    const voiceOn = await invokeRoute('/newmark-newmate', {
      method: 'POST',
      headers: { 'x-newmark-newmate': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'voice', active: true }),
    });
    check('POST /newmark-newmate voice=true turns globalVoice ON and sets pet expression to listening',
      voiceOn.statusCode === 200 && voiceOn.body.ok && voiceOn.body.globalVoice?.active === true && currentDesktopPetExpression().name === 'listening');

    const evRes = await invokeRoute('/newmark-newmate/events');
    const getRes = await invokeRoute('/newmark-newmate');
    check('GET /newmark-newmate and /events both mirror globalVoice + sharedDraft for background/foreground clients',
      evRes.statusCode === 200 && evRes.body.globalVoice?.active === true && evRes.body.sharedDraft?.text === '桌宠同步草稿' &&
      getRes.statusCode === 200 && getRes.body.globalVoice?.active === true && getRes.body.sharedDraft?.text === '桌宠同步草稿');

    const voiceOff = await invokeRoute('/newmark-newmate', {
      method: 'POST',
      headers: { 'x-newmark-newmate': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'voice', active: false }),
    });
    check('POST /newmark-newmate voice=false turns globalVoice OFF and reverts pet expression to neutral',
      voiceOff.statusCode === 200 && voiceOff.body.ok && voiceOff.body.globalVoice?.active === false && currentDesktopPetExpression().name === 'neutral');
  } finally {
    for (const d of timers) { try { d(); } catch {} }
    try { fs.rmSync(rootDir, { recursive: true, force: true }); } catch {}
    void origSetTimeout; void origSetInterval;
  }
}

// Keep unused imports check clean
assert.equal(typeof applyNewMate, 'function');
assert.equal(typeof startDesktopPet, 'function');
assert.equal(typeof stopDesktopPet, 'function');

console.log('PASS ' + passed + ' NewMate native DSH STT verification checks');

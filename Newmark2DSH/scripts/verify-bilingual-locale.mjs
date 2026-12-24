/**
 * Newmark Core — full Chinese/English (zh / en) bilingual support gate.
 *
 * Verifies:
 *   1. Host locale helper (`lib/locale.js`) synced to DSH `settings.get('locale').preference`,
 *      client locale override, and `'zh'` default fallback.
 *   2. `locale/zh.json` & `locale/en.json` parity and clean translations.
 *   3. Host component localization (`companion-hints.js`, `message-source.js`, `todo-list.js`,
 *      and `memorylab/component.js` judgement labels).
 *   4. Client live `ctx.locale` switching (`zh` -> `en` -> `zh`) across all panels, all 8
 *      settings sections, both settings mounts, and pet menu/size controls, plus `/newmark-newmate`
 *      `action: 'locale'` host sync and absent-`ctx.locale` default to `'zh'`.
 *   5. Native desktop pet & capsule locale support (`desktop-menu-theme.js`, `desktop-pet.js`,
 *      `desktop-menu.html`, `desktop-menu.cs`, `desktop-pet.cs`, `desktop-pet-darwin.swift`)
 *      and Windows C# 5 compilation via `compileDesktopPet()`.
 *
 * Run: node Newmark2DSH/scripts/verify-bilingual-locale.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(here, '..');
const pkgDir = path.join(rootDir, 'packages', 'newmark-core');
const HAS_CJK = /[\u4e00-\u9fff]/;

let passed = 0;
let failed = 0;
const failures = [];
function check(name, condition, detail) {
  const n = passed + failed + 1;
  if (condition) {
    passed += 1;
    console.log(`ok ${n} - ${name}`);
    return true;
  }
  failed += 1;
  failures.push(name);
  console.log(`not ok ${n} - ${name}`);
  if (detail !== undefined) console.log(`  ${detail}`);
  return false;
}

/* ---------------------------------------------------------- 1. lib/locale.js */
console.log('# lib/locale.js');
const {
  DEFAULT_LOCALE,
  normalizeLocale,
  resolveLocale,
  pickLocaleText,
  createHostLocale,
} = await import('../packages/newmark-core/lib/locale.js');

check('DEFAULT_LOCALE is zh (matching DSH FALLBACK_LOCALE)', DEFAULT_LOCALE === 'zh', String(DEFAULT_LOCALE));
check(
  'normalizeLocale handles en-US, zh-CN, and rejects unsupported codes',
  normalizeLocale('en-US') === 'en' &&
    normalizeLocale('zh-CN') === 'zh' &&
    normalizeLocale('fr-FR') === null &&
    resolveLocale(undefined) === 'zh',
);
check(
  'pickLocaleText selects Chinese for zh/default and English for en',
  pickLocaleText('en', '中文', 'English') === 'English' &&
    pickLocaleText('zh', '中文', 'English') === '中文' &&
    pickLocaleText(undefined, '中文', 'English') === '中文',
);

{
  let hostPref = undefined;
  const hostLocale = createHostLocale({
    get(name) {
      if (name === 'settings') {
        return {
          get(ns) {
            return ns === 'locale' ? { preference: hostPref } : undefined;
          },
        };
      }
      return undefined;
    },
  });
  check('createHostLocale defaults to zh when DSH settings locale is unset', hostLocale.current() === 'zh');
  hostLocale.setClientLocale('en');
  check('createHostLocale accepts client locale sync when host setting is unset', hostLocale.current() === 'en');
  hostPref = 'zh-CN';
  check('DSH host settings preference takes precedence over client fallback', hostLocale.current() === 'zh');
  hostPref = 'en-GB';
  check('DSH host settings preference en-GB resolves to en', hostLocale.current() === 'en' && hostLocale.isEn() === true);
}

{
  // DSH 0.4 settings is a live form registry: `describe()` returns [{ ns, value }], with no get().
  let hostPref;
  let described = 0;
  const modernSettings = {
    describe() {
      described += 1;
      return [
        { ns: 'llm-deepseek', value: {} },
        { ns: 'locale', value: hostPref === undefined ? {} : { preference: hostPref } },
      ];
    },
  };
  const hostLocale = createHostLocale({
    get(name) { return name === 'settings' ? modernSettings : undefined; },
  });
  check('DSH 0.4 settings.describe leaves locale unset without requiring settings.get', hostLocale.current() === 'zh' && described === 1 && !('get' in modernSettings));
  hostLocale.setClientLocale('en');
  check('DSH 0.4 client locale sync remains the fallback below the host form', hostLocale.current() === 'en');
  hostPref = 'zh-CN';
  check('DSH 0.4 form value locale.preference takes precedence over the client fallback', hostLocale.current() === 'zh');
  hostPref = 'en-GB';
  check('DSH 0.4 form value en-GB resolves dynamically to en', hostLocale.current() === 'en' && hostLocale.isEn() === true);
  hostPref = undefined;
  check('clearing the DSH 0.4 form preference falls back to the client locale', hostLocale.current() === 'en');
}

/* ----------------------------------------------------- 2. locale/*.json parity */
console.log('');
console.log('# locale/zh.json & locale/en.json');
const zhJson = JSON.parse(fs.readFileSync(path.join(pkgDir, 'locale', 'zh.json'), 'utf8'));
const enJson = JSON.parse(fs.readFileSync(path.join(pkgDir, 'locale', 'en.json'), 'utf8'));
const enFlat = [enJson.name, enJson.description, enJson.panel?.title, enJson.panel?.subtitle].join('\n');
const zhFlat = [zhJson.name, zhJson.description, zhJson.panel?.title, zhJson.panel?.subtitle].join('\n');
check(
  'zh.json and en.json define matching metadata keys',
  Boolean(zhJson.name && zhJson.description && zhJson.panel?.title && zhJson.panel?.subtitle) &&
    Boolean(enJson.name && enJson.description && enJson.panel?.title && enJson.panel?.subtitle),
);
check('zh.json contains Chinese copy and en.json contains zero CJK characters', HAS_CJK.test(zhFlat) && !HAS_CJK.test(enFlat), enFlat);

/* ------------------------------------------------- 3. Host component localization */
console.log('');
console.log('# Host components (companion-hints, message-source, todo-list, memorylab)');
const {
  COMPANION_HINTS,
  COMPANION_HINTS_EN,
  companionHintsForTime,
} = await import('../packages/newmark-core/components/newmate/lib/companion-hints.js');

const bucketTimes = [8, 12, 15, 21].map((h) => {
  const d = new Date(2026, 0, 1, h, 0, 0, 0);
  return d.getTime();
});
const zhBuckets = bucketTimes.flatMap((t) => companionHintsForTime(t, 'zh'));
const enBuckets = bucketTimes.flatMap((t) => companionHintsForTime(t, 'en'));
check(
  'companionHintsForTime returns 8 zh hints across all 4 periods matching COMPANION_HINTS',
  zhBuckets.length === 8 && JSON.stringify(zhBuckets) === JSON.stringify(COMPANION_HINTS),
  JSON.stringify(zhBuckets),
);
check(
  'companionHintsForTime returns 8 en hints across all 4 periods matching COMPANION_HINTS_EN without CJK',
  enBuckets.length === 8 &&
    JSON.stringify(enBuckets) === JSON.stringify(COMPANION_HINTS_EN) &&
    !HAS_CJK.test(enBuckets.join(' ')),
  JSON.stringify(enBuckets),
);

const { defaultMessageSources } = await import('../packages/newmark-core/components/newmate/lib/message-source.js');
const srcCatalog = defaultMessageSources.catalog().sources;
check(
  'built-in message sources expose clean English labels (labelEn)',
  srcCatalog.every((s) => typeof s.labelEn === 'string' && s.labelEn.length > 0 && !HAS_CJK.test(s.labelEn)),
  JSON.stringify(srcCatalog),
);

const { repeatLabel, todoInput } = await import('../packages/newmark-core/components/newmate/lib/todo-list.js');
const sampleRepeat = { every: 2, unit: 'h', weekdays: [1, 3], minuteOfDay: 540 };
check(
  'repeatLabel formats zh and en distinctly without CJK leakage in en',
  HAS_CJK.test(repeatLabel(sampleRepeat, 'zh')) &&
    repeatLabel(sampleRepeat, 'en').includes('Every 2 hours') &&
    !HAS_CJK.test(repeatLabel(sampleRepeat, 'en')),
  repeatLabel(sampleRepeat, 'en'),
);
let zhTodoErr = '';
let enTodoErr = '';
try { todoInput({ content: '' }, Date.now(), 'zh'); } catch (e) { zhTodoErr = e.message; }
try { todoInput({ content: '' }, Date.now(), 'en'); } catch (e) { enTodoErr = e.message; }
check(
  'todoInput validation errors localize between zh and en',
  HAS_CJK.test(zhTodoErr) && enTodoErr.includes('To-do content') && !HAS_CJK.test(enTodoErr),
  `zh="${zhTodoErr}" | en="${enTodoErr}"`,
);

{
  const tmpLabRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-bilingual-lab-'));
  try {
    const { createMemoryLab } = await import('../packages/newmark-core/components/memorylab/component.js');
    let dynamicLocale = 'zh';
    const lab = createMemoryLab({ root: tmpLabRoot, locale: () => dynamicLocale });
    const zhJudge = await lab.judge();
    dynamicLocale = 'en';
    const enJudge = await lab.judge();
    check(
      'MemoryLab judge() localizes judgement.label & reason between zh and en',
      String(zhJudge.label || '').startsWith('未运行：') &&
        String(enJudge.label || '').startsWith('Not run:') &&
        !HAS_CJK.test(String(enJudge.label || '') + ' ' + String(enJudge.reason || '')),
      `zh="${zhJudge.label}" | en="${enJudge.label}"`,
    );
  } finally {
    fs.rmSync(tmpLabRoot, { recursive: true, force: true });
  }
}

/* ------------------------------ 4. Client live DSH ctx.locale switching (VM) */
console.log('');
console.log('# Client live DSH ctx.locale switching');

const clientSource = fs.readFileSync(path.join(pkgDir, 'client.js'), 'utf8');

function runClientVm({ withLocaleService = true, initialLocale = 'zh' } = {}) {
  let now = Date.now();
  const stores = new Map();
  let currentComponent = null;
  let hookCursor = 0;
  let lastSetters = [];
  const pendingEffects = [];

  function hookSlot(initial) {
    const list = stores.get(currentComponent) ?? [];
    const idx = hookCursor++;
    if (!(idx in list)) list[idx] = typeof initial === 'function' ? initial() : initial;
    stores.set(currentComponent, list);
    return { list, idx };
  }

  const Fragment = Symbol('Fragment');
  const React = {
    Fragment,
    createElement(type, props, ...children) {
      const flatChildren = children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== true);
      return {
        type,
        props: {
          ...(props || {}),
          ...(flatChildren.length > 0 ? { children: flatChildren.length === 1 ? flatChildren[0] : flatChildren } : {}),
        },
        children: flatChildren,
      };
    },
    useState(initial) {
      const { list, idx } = hookSlot(initial);
      const setter = (next) => {
        list[idx] = typeof next === 'function' ? next(list[idx]) : next;
      };
      lastSetters[idx] = setter;
      return [list[idx], setter];
    },
    useEffect(fn, deps) {
      const { list, idx } = hookSlot({ deps: undefined, cleanup: null });
      const prev = list[idx];
      const changed = !prev.deps || !deps || prev.deps.length !== deps.length || prev.deps.some((d, i) => d !== deps[i]);
      if (changed) {
        pendingEffects.push(() => {
          try { prev.cleanup?.(); } catch {}
          prev.deps = deps;
          const cleanup = fn();
          prev.cleanup = typeof cleanup === 'function' ? cleanup : null;
        });
      }
    },
    useMemo(factory, deps) {
      const { list, idx } = hookSlot({ deps: undefined, value: undefined });
      const prev = list[idx];
      const same = prev.deps && deps && prev.deps.length === deps.length && prev.deps.every((d, i) => d === deps[i]);
      if (!same) {
        prev.value = factory();
        prev.deps = deps;
      }
      return prev.value;
    },
    useCallback: (cb) => cb,
    useRef(initial) {
      const { list, idx } = hookSlot({ current: initial });
      return list[idx];
    },
    useSyncExternalStore(_sub, getSnapshot) {
      return getSnapshot();
    },
  };

  function renderTree(Component, props = {}) {
    currentComponent = Component;
    hookCursor = 0;
    lastSetters = [];
    const rootEl = Component(props);
    const settersSnapshot = [...lastSetters];
    function expand(node, depth = 0) {
      if (node === null || node === undefined || node === false || node === true) return null;
      if (typeof node === 'string' || typeof node === 'number') return node;
      if (Array.isArray(node)) return node.map((n) => expand(n, depth)).filter((n) => n !== null);
      if (typeof node.type === 'function') {
        if (depth > 40) return null;
        const prevComp = currentComponent;
        const prevCur = hookCursor;
        const prevSet = lastSetters;
        currentComponent = node.type;
        hookCursor = 0;
        lastSetters = [];
        const rendered = node.type(node.props || {});
        const out = expand(rendered, depth + 1);
        currentComponent = prevComp;
        hookCursor = prevCur;
        lastSetters = prevSet;
        return out;
      }
      if (node.type === Fragment) return expand(node.children, depth);
      return { type: node.type, props: node.props || {}, children: expand(node.children, depth) };
    }
    const tree = expand(rootEl);
    return { tree, setters: settersSnapshot };
  }

  function flushEffects() {
    while (pendingEffects.length > 0) {
      const batch = pendingEffects.splice(0, pendingEffects.length);
      for (const eff of batch) eff();
    }
  }

  function textOf(node) {
    if (node === null || node === undefined || node === false) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join(' ');
    if (node.type === 'style') return '';
    const extra = [node.props?.title, node.props?.placeholder, node.props?.['aria-label']].filter(Boolean).join(' ');
    const childText = Array.isArray(node.children) && node.children.length > 0
      ? textOf(node.children)
      : (node.props?.children !== undefined ? textOf(node.props.children) : '');
    return [childText, extra].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  }

  function findAll(node, pred, out = []) {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
      for (const item of node) findAll(item, pred, out);
      return out;
    }
    if (pred(node)) out.push(node);
    findAll(node.children, pred, out);
    findAll(node.props?.children, pred, out);
    return out;
  }

  let currentLocale = initialLocale;
  const localeSubs = new Set();
  const events = new Map();
  const fetchCalls = [];
  const seats = [];

  const localeService = {
    getLocale: () => ({ active: currentLocale }),
    getSnapshot: () => ({ active: currentLocale }),
    subscribe: (fn) => {
      localeSubs.add(fn);
      return () => localeSubs.delete(fn);
    },
  };

  const styleStub = () => ({ cssText: '', setProperty() {}, getPropertyValue: () => '' });
  const elStub = () => ({
    style: styleStub(),
    children: [],
    appendChild() {},
    removeChild() {},
    remove() {},
    setAttribute() {},
    getAttribute: () => null,
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    click() {},
  });
  const docStub = {
    visibilityState: 'visible',
    documentElement: { style: styleStub(), getAttribute: () => null, setAttribute() {} },
    body: { ...elStub(), appendChild() {} },
    createElement: () => elStub(),
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    hasFocus: () => true,
  };

  const memoryPayload = {
    ok: true,
    root: 'C:/tmp/nm',
    components: { memoryLab: true, computerUse: true, agentApi: true, newMate: true, heartBeat: true },
    stats: { components: 1, tags: 2, edges: 1 },
    tags: {
      rootTag: { parents: [], children: ['childTag'], components: ['item-alpha'] },
      childTag: { parents: ['rootTag'], children: [], components: [] },
    },
    componentsList: undefined,
    componentList: undefined,
  };
  memoryPayload.components_list = undefined;
  const memSnapshot = {
    ok: true,
    root: 'C:/tmp/nm',
    relationshipVersion: 'v1-bilingual-test',
    generatedAt: '2026-01-01T00:00:00.000Z',
    stats: { components: 1, tags: 2, edges: 1 },
    index: {
      tags: {
        rootTag: { parents: [], children: ['childTag'], components: ['item-alpha'] },
        childTag: { parents: ['rootTag'], children: [], components: [] },
      },
      components: [
        { slug: 'item-alpha', name: 'Item Alpha', description: 'English fixture component', kind: 'doc', bytes: 128, revision: 1, tags: ['rootTag'] },
      ],
    },
    contents: { 'item-alpha': '# Item Alpha\n\nPlain ASCII fixture content.' },
    shortMemory: [{ id: 'sm1', title: 'Short Item', text: 'ASCII short memory body' }],
    judgement: { status: 'ready', label: '' },
  };
  const corePayload = {
    ok: true,
    root: 'C:/tmp/nm',
    components: { memoryLab: true, computerUse: true, agentApi: true, newMate: true, heartBeat: true },
  };
  const newmatePayload = {
    companionHints: ['Legacy hint 1', 'Legacy hint 2'],
    ok: true,
    settings: { companion: true, initiative: true, pace: 'balanced', quietEnabled: true, quietStart: 1380, quietEnd: 480, watchEnabled: true, watchIntervalMinutes: 30 },
    watch: { threshold: 0.6 },
    wechat: { phase: 'disconnected', connected: false },
    messages: [{ id: 'm1', role: 'user', at: 1767225600000, text: 'Hello NewMate' }, { id: 'm2', role: 'assistant', at: 1767225601000, text: 'Hello back!' }],
    todos: [{ id: 'td1', content: 'Review build logs', activateAt: 1767230000000, status: 'pending' }],
    sources: [{ id: 'chat_input', label: '网页聊天', labelEn: 'Chat Input' }],
  };

  let exported = null;
  const sandbox = {
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [now])); }
      static now() { return now; }
    },
    window: {
      __NEWMARK_CORE__: corePayload,
      __NEWMARK_MEMORYLAB__: memSnapshot,
      __NEWMARK_NEWMATE__: newmatePayload,
      document: docStub,
      location: { href: 'http://localhost/', pathname: '/', reload() {} },
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {},
    },
    document: docStub,
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    fetch: (url, init) => {
      const bodyStr = init && typeof init.body === 'string' ? init.body : '';
      fetchCalls.push({ url: String(url), method: init?.method || 'GET', body: bodyStr ? JSON.parse(bodyStr) : null });
      if (String(url).startsWith('/newmark-memorylab/snapshot')) {
        return Promise.resolve({ status: 200, ok: true, json: () => Promise.resolve(memSnapshot) });
      }
      if (String(url).startsWith('/newmark-memorylab/short-memory')) {
        return Promise.resolve({ status: 200, ok: true, json: () => Promise.resolve({ ok: true, items: [{ seq: 1, content: 'ASCII short memory', createdAt: '2026-01-01T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z' }], path: 'C:/tmp/nm/short.json' }) });
      }
      if (String(url) === '/newmark-newmate' && (!init || !init.method || init.method === 'GET')) {
        return Promise.resolve({ status: 200, ok: true, json: () => Promise.resolve(newmatePayload) });
      }
      if (String(url).startsWith('/newmark-core/components')) {
        return Promise.resolve({
          status: 200,
          ok: true,
          json: () => Promise.resolve({
            ok: true,
            compose: true,
            components: [
              { name: 'memoryLab', mounted: true },
              { name: 'computerUse', mounted: true },
              { name: 'agentApi', mounted: true },
              { name: 'newMate', mounted: true },
              { name: 'heartBeat', mounted: true },
            ],
            model: { ok: true, selected: null, groups: [], models: [], failures: [] },
            update: { autoUpdate: false, editable: true },
            newMate: { ok: true, sizeMultiplier: 1 },
          }),
        });
      }
      return Promise.resolve({ status: 200, ok: true, json: () => Promise.resolve({ ok: true }) });
    },
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: () => 0,
    clearTimeout() {},
    requestAnimationFrame: (fn) => { try { fn(); } catch {} return 0; },
    cancelAnimationFrame() {},
    MutationObserver: class { observe() {} disconnect() {} },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000000' },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: () => ({ backgroundColor: 'rgb(250, 250, 250)' }),
    URL,
    JSON,
    Math,
    Promise,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Error,
    RegExp,
    Map,
    Set,
    Symbol,
    Intl,
    require: (id) => {
      if (id === 'react') return React;
      if (id === '@deepseek-ai/dsh-client-ui-primitives') {
        return {
          Modal: ({ title, closeLabel, description, footer, children }) =>
            React.createElement('div', { className: 'stub-modal' }, title, closeLabel, description, footer, children),
          Button: ({ children, ...props }) => React.createElement('button', props, children),
          MarkdownText: ({ text, labels }) => React.createElement('div', { className: 'stub-md', 'data-labels': JSON.stringify(labels) }, text),
        };
      }
      throw new Error('unexpected require: ' + id);
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.window.__ModuleLoader__ = {
    load(def) { exported = def.factory(sandbox.require); },
  };
  new vm.Script(clientSource, { filename: 'client.js' }).runInNewContext(vm.createContext(sandbox));

  const ctx = {
    effect(cb) { const d = cb(); return typeof d === 'function' ? d : () => {}; },
    slots: {
      inject(name, cb) { seats.push({ name, entry: cb() }); return () => {}; },
      register: (options, Component) => ({ options, Component }),
    },
    ...(withLocaleService ? {
      locale: localeService,
      get: (name) => (name === 'locale' ? localeService : undefined),
      on(event, fn) {
        if (!events.has(event)) events.set(event, new Set());
        events.get(event).add(fn);
        return () => events.get(event)?.delete(fn);
      },
      plugin(def) {
        if (typeof def?.apply === 'function') {
          def.apply({
            locale: localeService,
            effect(cb) { const d = cb(); return typeof d === 'function' ? d : () => {}; },
          });
        }
      },
    } : {}),
  };
  exported.apply(ctx);
  flushEffects();

  return {
    seats,
    renderTree,
    flushEffects,
    async settle() {
      flushEffects();
      await new Promise((resolve) => setTimeout(resolve, 25));
      flushEffects();
    },
    textOf,
    findAll,
    fetchCalls,
    setLocalTime(date) { now = date.getTime(); },
    async setLocale(next) {
      currentLocale = next;
      for (const fn of localeSubs) fn();
      for (const fn of events.get('locale/change') || []) fn({ active: next });
      flushEffects();
      await new Promise((resolve) => setTimeout(resolve, 25));
      flushEffects();
    },
  };
}

{
  const env = runClientVm();
  const mate = env.seats.find(({ name, entry }) => name === 'main' && entry.options.key === 'newmate').entry;
  const subtitle = () => {
    const tree = env.renderTree(mate.Component).tree;
    return env.textOf(env.findAll(tree, node => node.props?.className === 'nm-subtitle')[0]);
  };
  subtitle();
  await env.settle();
  const cases = [
    [4, 59, '晚上好！', 'Good evening!'],
    [5, 0, '早上好！', 'Good morning!'],
    [10, 59, '早上好！', 'Good morning!'],
    [11, 0, '中午好！', 'Hello! Hope midday finds you well.'],
    [13, 59, '中午好！', 'Hello! Hope midday finds you well.'],
    [14, 0, '下午好！', 'Good afternoon!'],
    [17, 59, '下午好！', 'Good afternoon!'],
    [18, 0, '晚上好！', 'Good evening!'],
  ];
  for (const [language, column] of [['zh', 2], ['en', 3]]) {
    await env.setLocale(language);
    const at = (day, hour, minute = 0, second = 0) => {
      env.setLocalTime(new Date(2026, 11, day, hour, minute, second));
      return subtitle();
    };
    // December 10 starts a new seven-day rotation.
    const actual = cases.map(([hour, minute]) => {
      return at(10, hour, minute);
    });
    check(`NewMate uses one ${language} greeting per local time slot despite legacy host hints`,
      cases.every((row, index) => row[column] === actual[index]), JSON.stringify(actual));
    const rotates = [5, 11, 14, 18].every(hour => {
      const week = Array.from({ length: 7 }, (_, index) => at(27 + index, hour));
      return new Set(week).size === 7 && at(34, hour) === week[0];
    });
    check(`all four ${language} greeting pools rotate once per local date across the year boundary`,
      rotates && at(31, 23, 59) !== at(32, 0));
    check(`the ${language} subtitle stays fixed across repeated renders in the same slot`,
      at(11, 5) === at(11, 5, 0, 7) && at(11, 5) === at(11, 10, 59));
  }
}

{
  const absent = runClientVm({ withLocaleService: false });
  const configSeat = absent.seats.find((s) => s.name === 'plugins.bundle.config').entry;
  const text = absent.textOf(absent.renderTree(configSeat.Component).tree);
  check(
    'client defaults to zh when ctx.locale is absent',
    text.includes('组件管理') && text.includes('准用模型') && text.includes('核心运行') && text.includes('陪伴与互动') && text.includes('通道与外观') && text.includes('系统与更新'),
    text.slice(0, 160),
  );
}

{
  const vmEnv = runClientVm({ withLocaleService: true, initialLocale: 'zh' });
  const configSeat = vmEnv.seats.find((s) => s.name === 'plugins.bundle.config').entry;
  const memSeat = vmEnv.seats.find((s) => s.name === 'main' && s.entry.options.key === 'memory-lab').entry;
  const mateSeat = vmEnv.seats.find((s) => s.name === 'main' && s.entry.options.key === 'newmate').entry;

  const renderConfigSection = (sectionId) => {
    // The embedded plugin mount uses four horizontal domain buttons and stage subtabs.
    const groupId = (sectionId === 'components' || sectionId === 'model') ? 'runtime' : sectionId.startsWith('companion-') ? 'companion' : (sectionId === 'wechat' || sectionId === 'desktop') ? 'channels' : 'system';
    const groupBtn = vmEnv.findAll(vmEnv.renderTree(configSeat.Component).tree, (n) => n.props?.['data-config-group'] === groupId)[0];
    groupBtn?.props?.onClick?.();
    if (sectionId !== 'update') {
      const subBtn = vmEnv.findAll(vmEnv.renderTree(configSeat.Component).tree, (n) => n.props?.['data-config-subtab'] === sectionId)[0];
      subBtn?.props?.onClick?.();
    }
    return vmEnv.textOf(vmEnv.renderTree(configSeat.Component).tree);
  };

  // Initial zh render checks
  await vmEnv.settle();
  const zhConfigText = renderConfigSection('components');
  const zhMemTree1 = vmEnv.renderTree(memSeat.Component).tree;
  const zhDetailTab = vmEnv.findAll(zhMemTree1, (n) => n.type === 'button' && (n.props?.className || '').includes('ml-tab') && vmEnv.textOf(n) === '详细')[0];
  zhDetailTab?.props?.onClick?.();
  const zhMemDetail = vmEnv.textOf(vmEnv.renderTree(memSeat.Component).tree);
  const zhMateText = vmEnv.textOf(vmEnv.renderTree(mateSeat.Component).tree);

  check(
    'initial zh renders Chinese across config, detail view, and NewMate panel',
    zhConfigText.includes('组件管理') &&
      zhMemDetail.includes('当前标签') &&
      zhMateText.includes('待办') &&
      zhMateText.includes('刷新') &&
      zhMateText.includes('设置'),
    `cfg="${zhConfigText.slice(0, 80)}" | detail="${zhMemDetail.slice(-240)}" | mate="${zhMateText.slice(0, 120)}"`,
  );

  // Switch live to en
  await vmEnv.setLocale('en');

  const enSections = {};
  for (const id of ['components', 'model', 'companion-proactive', 'companion-quiet', 'companion-watch', 'wechat', 'desktop', 'update']) {
    enSections[id] = renderConfigSection(id);
  }
  const allEnConfigText = Object.values(enSections).join('\n');
  check(
    'switching ctx.locale to en translates all 8 ConfigSurface sections with zero leaked CJK',
    enSections.components.includes('Components') &&
      enSections.model.includes('Approved Model') &&
      enSections['companion-proactive'].includes('Proactive Companion') &&
      enSections['companion-quiet'].includes('Quiet Hours') &&
      enSections['companion-watch'].includes('Workspace Watch') &&
      enSections.wechat.includes('WeChat ClawBot') &&
      enSections.desktop.includes('Desktop Assistant') &&
      enSections.update.includes('Updates & Version') &&
      !HAS_CJK.test(allEnConfigText),
    HAS_CJK.test(allEnConfigText)
      ? 'CJK found: ' + allEnConfigText.match(/[^\x00-\xff]+/g)?.slice(0, 6).join(', ')
      : 'ok',
  );

  // Check MemoryLabPanel in all 3 views under en using real .ml-tab buttons
  const clickMemTab = async (label) => {
    const t = vmEnv.renderTree(memSeat.Component).tree;
    const btn = vmEnv.findAll(t, (n) => n.type === 'button' && (n.props?.className || '').includes('ml-tab') && vmEnv.textOf(n) === label)[0];
    btn?.props?.onClick?.();
    vmEnv.renderTree(memSeat.Component);
    await vmEnv.settle();
    return vmEnv.textOf(vmEnv.renderTree(memSeat.Component).tree);
  };
  const enMemOverview = await clickMemTab('Overview');
  const enMemDetail = await clickMemTab('Detail');
  const enMemShort = await clickMemTab('Short-term');
  check(
    'MemoryLabPanel overview, detail, and short views render in English without CJK',
    enMemOverview.includes('Overview') &&
      enMemDetail.includes('Selected tag') &&
      enMemDetail.includes('Child tags') &&
      (enMemDetail.includes('Parent tags') || enMemDetail.includes('Root tags')) &&
      enMemDetail.includes('Components') &&
      enMemShort.includes('Short-term') &&
      !HAS_CJK.test(enMemOverview + ' ' + enMemDetail + ' ' + enMemShort),
    `detail="${enMemDetail.slice(-240)}" | short="${enMemShort.slice(-160)}"`,
  );

  // Check NewMatePanel chat & NewMateSettingsView under en
  const enMateTree = vmEnv.renderTree(mateSeat.Component).tree;
  const enMateText = vmEnv.textOf(enMateTree);
  const settingsBtn = vmEnv.findAll(enMateTree, (n) => n.type === 'button' && n.props?.['aria-label'] === 'Newmark Plugin Settings')[0];
  settingsBtn?.props?.onClick?.();
  const enSettingsTree = vmEnv.renderTree(mateSeat.Component).tree;
  const enSettingsText = vmEnv.textOf(enSettingsTree);
  check(
    'NewMatePanel and NewMateSettingsView render cleanly in English without CJK',
    enMateText.includes('Settings') &&
      enMateText.includes('To-dos') &&
      enSettingsText.includes('NewMate Settings') &&
      enSettingsText.includes('Back to NewMate') &&
      !HAS_CJK.test(enMateText + ' ' + enSettingsText),
    HAS_CJK.test(enMateText + ' ' + enSettingsText)
      ? 'CJK found: ' + (enMateText + ' ' + enSettingsText).match(/[^\x00-\xff]+/g)?.slice(0, 6).join(', ')
      : `flags=[${enMateText.includes('Settings')},${enMateText.includes('To-dos')},${enSettingsText.includes('NewMate Settings')},${enSettingsText.includes('Back to NewMate')}]`,
  );

  check(
    'client posts action=locale to /newmark-newmate when locale switches to en',
    vmEnv.fetchCalls.some((c) => c.url === '/newmark-newmate' && c.method === 'POST' && c.body?.action === 'locale' && c.body?.locale === 'en'),
    JSON.stringify(vmEnv.fetchCalls),
  );

  // Switch back to zh
  await vmEnv.setLocale('zh');
  const backBtn = vmEnv.findAll(vmEnv.renderTree(mateSeat.Component).tree, (n) => n.type === 'button' && vmEnv.textOf(n).includes('返回'))[0];
  backBtn?.props?.onClick?.();
  const backConfigText = renderConfigSection('components');
  const backMateText = vmEnv.textOf(vmEnv.renderTree(mateSeat.Component).tree);
  check(
    'switching ctx.locale back from en to zh restores Chinese UI live',
    backConfigText.includes('组件管理') && backMateText.includes('设置'),
    backConfigText.slice(0, 120),
  );
}

/* ------------------------------------------- 5. Native desktop pet & capsule */
console.log('');
console.log('# Native desktop pet & capsule');

const { validateMenuTheme } = await import('../packages/newmark-core/components/computeruse/lib/desktop-menu-theme.js');
const validHtml = '<div role="menu"><button data-newmate-action="stop-companion">Quit</button><button data-newmate-action="settings">Settings</button></div>';
const themeOkZh = validateMenuTheme({ version: 1, html: validHtml, css: '', htmlAttributes: { lang: 'zh' }, bodyAttributes: {}, locale: 'zh' });
const themeOkEn = validateMenuTheme({ version: 1, html: validHtml, css: '', htmlAttributes: { lang: 'en' }, bodyAttributes: {}, locale: 'en' });
let themeBadErr = '';
try {
  validateMenuTheme({ version: 1, html: validHtml, css: '', htmlAttributes: { lang: 'fr' }, bodyAttributes: {}, locale: 'fr' });
} catch (error) {
  themeBadErr = String(error?.message || error);
}
check(
  'validateMenuTheme accepts zh/en locale and rejects invalid locale',
  themeOkZh.locale === 'zh' && themeOkEn.locale === 'en' && themeBadErr.includes('Invalid menu locale'),
  themeBadErr,
);

const { updateDesktopPetLocale, compileDesktopPet } = await import('../packages/newmark-core/components/computeruse/lib/desktop-pet.js');
const enPet = updateDesktopPetLocale('en-US');
const zhPet = updateDesktopPetLocale('zh-CN');
check('updateDesktopPetLocale normalizes and updates desktop pet locale cleanly', enPet.ok && enPet.locale === 'en' && zhPet.ok && zhPet.locale === 'zh');

const menuHtml = fs.readFileSync(path.join(pkgDir, 'components', 'computeruse', 'lib', 'desktop-menu.html'), 'utf8');
const menuCs = fs.readFileSync(path.join(pkgDir, 'components', 'computeruse', 'lib', 'desktop-menu.cs'), 'utf8');
const petCs = fs.readFileSync(path.join(pkgDir, 'components', 'computeruse', 'lib', 'desktop-pet.cs'), 'utf8');
const petSwift = fs.readFileSync(path.join(pkgDir, 'components', 'computeruse', 'lib', 'desktop-pet-darwin.swift'), 'utf8');
const menuClientJs = fs.readFileSync(path.join(pkgDir, 'components', 'computeruse', 'lib', 'desktop-menu-client.js'), 'utf8');

check(
  'desktop-menu-client.js and client.js wire getLocale/subscribeLocale and bilingual pet menu labels',
  menuClientJs.includes('capturedLocale!==currentLocale') &&
    menuClientJs.includes('locale:currentLocale') &&
    clientSource.includes('renderSlider:NewMatePetMenuControl,getLocale,subscribeLocale') &&
    clientSource.includes("tr('退出伴随','Quit Companion',locale)") &&
    clientSource.includes("tr('打开设置','Open Settings',locale)"),
);

check(
  'native pet & capsule files carry locale switching hooks',
  menuHtml.includes('window.newmateSetLocale') &&
    menuCs.includes('SetLocale(') &&
    petCs.includes('IsEn(') &&
    petSwift.includes('isEnglish('),
);

if (process.platform === 'win32') {
  let compiledExe = '';
  let compileErr = '';
  try {
    compiledExe = await compileDesktopPet();
  } catch (error) {
    compileErr = String(error?.message || error);
  }
  check(
    'Windows desktop-pet.cs + desktop-menu.cs compile cleanly under C# 5 (compileDesktopPet)',
    Boolean(compiledExe) && fs.existsSync(compiledExe),
    compileErr || compiledExe,
  );
} else {
  console.log(`ok ${passed + failed + 1} - skipped win32 C# 5 compile on ${process.platform}`);
  passed += 1;
}

console.log('');
console.log(`SUMMARY passed=${passed} failed=${failed} total=${passed + failed}`);
if (failed > 0) {
  console.log('FAILED: ' + failures.join('; '));
  process.exit(1);
}
console.log('PASS');

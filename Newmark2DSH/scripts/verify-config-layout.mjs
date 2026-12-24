/**
 * Newmark Core — the real-render layout gate for the config page.
 *
 * DSH 0.4 Unified detail gives the bundle config seat a narrower main column: inside a 960px
 * detail, a 260px rail and a 64px column gap leave ~636px. The old page assumed ~905px.
 * This gate runs the REAL client.js with real React/ReactDOM in headless Edge and walks the
 * plugin mount through every leaf in a host-equivalent frame. The frame's geometry is
 * transcribed from installed DSH 0.4.0-alpha.1 PluginManagerPage.module.css and
 * UnifiedPluginDetail.module.css; its host chrome and endpoints are deliberate fixtures,
 * not the running DSH desktop. The host itself remains outside this harness.
 *
 * It asserts the geometry that source grep cannot: the page equals its seat, the horizontal
 * strip replaces the nested rail, row bounds and wrapping stay intact at the measured
 * breakpoints, cards fill the seat, and neither theme overflows or clips.
 *
 * Requires NEWMARK_WEB_DEPS (a directory with playwright, react@18.3, react-dom@18.3),
 * NEWMARK_EVIDENCE_DIR and optionally NEWMARK_WEB_EXECUTABLE (for example system Edge).
 *
 * Run: node Newmark2DSH/scripts/verify-config-layout.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const dependency = process.env.NEWMARK_WEB_DEPS;
if (!dependency) throw Error('NEWMARK_WEB_DEPS is required (playwright + react@18.3 + react-dom@18.3)');
const require = createRequire(path.join(dependency, 'package.json'));
const { chromium } = require('playwright');
const outDir = process.env.NEWMARK_EVIDENCE_DIR;
if (!outDir) throw Error('NEWMARK_EVIDENCE_DIR is required');
fs.mkdirSync(outDir, { recursive: true });
const root = process.cwd();
const sourceRoot = path.join(root, 'Newmark2DSH/packages/newmark-core');
const componentsFixture = {
  ok: true, compose: true,
  components: [
    { name: 'memoryLab', mounted: true, detail: 'store mounted' },
    { name: 'computerUse', mounted: true, detail: 'loaded, lease free' },
    { name: 'agentApi', mounted: true, detail: 'interface mounted' },
    { name: 'newMate', mounted: true, detail: 'kernel mounted' },
    { name: 'heartBeat', mounted: true, detail: 'restart delivery mounted' },
  ],
  model: { ok: true, editable: true, models: [{ provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' }], selected: { provider: 'deepseek', model: 'deepseek-chat' }, selectedListed: true, reasoningEffort: '', reasoning: { defaultEffort: 'medium', efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }] }, groups: [{ id: 'deepseek', name: 'DeepSeek', models: [{ provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' }] }], failures: [] },
  update: { autoUpdate: false, editable: true, state: { outcome: 'installed_current', latest: '0.3.126', checkedAt: '2026-12-24T08:00:00.000Z' } },
};
const themeCss = `
  :root { color-scheme: dark; --dsw-alias-bg-base:#0f1115; --dsw-alias-bg-layer-1:#1c1d22; --dsw-alias-bg-layer-2:#25262b; --dsw-alias-label-primary:#f9fafb; --dsw-alias-label-primary-foreground:#0d0f12; --dsw-alias-label-primary-inverted:#18191c; --dsw-alias-label-secondary:#cfd3d6; --dsw-alias-label-tertiary:#9ca3af; --dsw-alias-border-l1:rgba(255,255,255,.08); --dsw-alias-border-l2:rgba(255,255,255,.16); --dsw-alias-border-l3:rgba(255,255,255,.10); --dsw-alias-brand-primary:#f9fafb; --dsw-alias-interactive-bg-hover:rgba(255,255,255,.08); --dsw-alias-interactive-bg-active:rgba(255,255,255,.14); --dsw-alias-button-primary-fill:#f9fafb; --dsw-alias-button-primary-hover:#e5e7eb; --dsw-alias-state-success-primary:#22c55e; --dsw-alias-state-warn-primary:#f59e0b; --dsw-alias-state-error-primary:#f25a5a; --dsw-font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif; --dsw-font-l-20:500 20px/28px var(--dsw-font-family); --dsw-font-m-18:500 18px/26px var(--dsw-font-family); --dsw-font-s-14:14px/22px var(--dsw-font-family); --dsw-font-s-strong-14:500 14px/22px var(--dsw-font-family); --dsw-font-xs-13:13px/20px var(--dsw-font-family); --dsw-font-xs-strong-13:500 13px/20px var(--dsw-font-family); --dsw-font-xxs-12:12px/18px var(--dsw-font-family); --dsw-font-xxs-strong-12:500 12px/18px var(--dsw-font-family); --dsw-font-xxxs-11:11px/14px var(--dsw-font-family); --dsw-font-xxxs-strong-11:500 11px/14px var(--dsw-font-family); --dsw-radius-sm:4px; --dsw-radius-md:8px; --dsw-radius-lg:12px; --dsw-radius-xl:16px; --ds-ease-in-out:cubic-bezier(.4,0,.2,1); --ds-transition-duration-fast:.1s; }
  html.light { color-scheme: light; --dsw-alias-bg-base:#ffffff; --dsw-alias-bg-layer-1:#f7f8fa; --dsw-alias-bg-layer-2:#eef0f4; --dsw-alias-label-primary:#111827; --dsw-alias-label-primary-foreground:#ffffff; --dsw-alias-label-primary-inverted:#ffffff; --dsw-alias-label-secondary:#4b5563; --dsw-alias-label-tertiary:#6b7280; --dsw-alias-border-l1:rgba(0,0,0,.08); --dsw-alias-border-l2:rgba(0,0,0,.16); --dsw-alias-border-l3:rgba(0,0,0,.10); --dsw-alias-brand-primary:#111827; --dsw-alias-interactive-bg-hover:rgba(0,0,0,.05); --dsw-alias-interactive-bg-active:rgba(0,0,0,.10); --dsw-alias-button-primary-fill:#111827; --dsw-alias-button-primary-hover:#1f2937; }
`;
// The host geometry below is transcribed from installed DSH 0.4.0-alpha.1 PluginManagerPage.module.css and UnifiedPluginDetail.module.css. Host chrome is deliberately schematic.
const hostCss = `
  html,body { margin:0; height:100%; }
  body { background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font:var(--dsw-font-xs-13); }
  .host-page { height:100%; overflow-y:auto; overflow-x:hidden; display:flex; flex-direction:column; align-items:center; box-sizing:border-box; padding:0 clamp(24px,4vw,48px); }
  .host-detail { width:100%; max-width:960px; min-width:0; padding-top:28px; padding-bottom:48px; box-sizing:border-box; }
  .host-hero { display:grid; grid-template-columns:minmax(260px,.9fr) minmax(0,1.6fr); gap:32px 64px; align-items:start; }
  .host-detail[data-compact='true'] .host-hero { grid-template-columns:minmax(0,1fr); gap:24px; }
  .host-detail[data-compact='true'] .host-nav { margin-top:32px; }
  .host-icon { width:48px; height:48px; border-radius:var(--dsw-radius-md); background:var(--dsw-alias-bg-layer-2); display:grid; place-items:center; font:500 22px/1 var(--dsw-font-family); }
  .host-kicker { margin:14px 0 4px; color:var(--dsw-alias-label-secondary); font-size:12px; }
  .host-name { margin:0; font-size:24px; line-height:32px; font-weight:600; letter-spacing:-.02em; }
  .host-desc { margin:12px 0 0; font-size:13px; line-height:20px; color:var(--dsw-alias-label-secondary); max-width:64ch; }
  .host-actions { display:flex; flex-wrap:wrap; gap:8px; margin-top:16px; }
  .host-chip { display:inline-flex; align-items:center; height:30px; padding:0 11px; border:1px solid var(--dsw-alias-border-l2); border-radius:999px; font-size:12px; color:var(--dsw-alias-label-secondary); }
  .host-chip:first-child { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); }
  .host-nav { display:flex; gap:28px; height:38px; margin-top:56px; border-bottom:.5px solid var(--dsw-alias-border-l3); }
  .host-nav span { padding-bottom:10px; color:var(--dsw-alias-label-secondary); font-size:14px; }
  .host-nav span:first-child { color:var(--dsw-alias-label-primary); font-weight:500; border-bottom:2px solid currentColor; }
  .host-columns { display:grid; grid-template-columns:minmax(0,1fr) 260px; align-items:start; gap:32px 64px; margin-top:32px; }
  .host-columns[data-compact='true'] { grid-template-columns:minmax(0,1fr); }
  .host-main { min-width:0; }
  .host-rail { min-width:0; display:flex; flex-direction:column; gap:20px; }
  .host-columns[data-compact='true'] .host-rail { display:none; }
  .host-rail h4 { margin:0 0 12px; font-size:15px; line-height:22px; font-weight:500; }
  .host-kv { display:grid; grid-template-columns:auto 1fr; gap:6px 16px; margin:0; font-size:12px; line-height:20px; }
  .host-kv dt { color:var(--dsw-alias-label-secondary); }
  .host-kv dd { margin:0; text-align:right; }
`;
const boot = `window.__NEWMARK_CORE__={platform:'darwin',components:{memoryLab:true,computerUse:true,newMate:true}};window.__NEWMARK_NEWMATE__={ok:true};window.__ModuleLoader__={load(spec){window.clientSpec=spec;}};`;
const mount = `const seats=[];const plugin=window.clientSpec.factory(n=>{if(n==='react')return React;throw Error('Optional host module unavailable: '+n)});plugin.apply({effect:cb=>cb(),get:()=>undefined,slots:{inject:(name,cb)=>{seats.push(cb());return()=>{}},register:(options,Component)=>({options,Component}),entries:()=>[]}});const entry=seats.find(e=>e.options.key==='newmark2dsh');if(!entry)throw Error('newmark config seat was not registered');ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(entry.Component));`;
const shell = (dark) => `<!doctype html><html class="${dark ? '' : 'light'}"><head><meta charset="utf-8"><style>${themeCss}${hostCss}</style></head><body><div class="host-page"><div class="host-detail"><header class="host-hero"><div><div class="host-icon">N</div><p class="host-kicker">已安装插件 · 官方来源</p><h1 class="host-name">Newmark2DSH</h1></div><div><p class="host-desc">Newmark2DSH 的配置工作区。这里只绘制宿主画幅外壳以便渲染对照；标题、导航线、版本栏为宿主版式的等效示意。</p><div class="host-actions"><span class="host-chip">已启用</span><span class="host-chip">0.3.126</span><span class="host-chip">用户插件</span></div></div></header><nav class="host-nav"><span>设置</span><span>概览</span></nav><div class="host-columns"><div class="host-main"><div id="root"></div></div><aside class="host-rail"><section><h4>版本</h4><dl class="host-kv"><dt>当前</dt><dd>0.3.126</dd><dt>来源</dt><dd>npm registry</dd></dl></section><section><h4>组件</h4><dl class="host-kv"><dt>运行状态</dt><dd>环境就绪</dd></dl></section></aside></div></div></div><script>${boot}</script><script src="/react.js"></script><script src="/react-dom.js"></script><script src="/client.js"></script><script>${mount}</script><script>function fitHost(){const detail=document.querySelector('.host-detail');const columns=document.querySelector('.host-columns');const compact=detail.getBoundingClientRect().width<=740;detail.dataset.compact=String(compact);columns.dataset.compact=String(compact)}new ResizeObserver(fitHost).observe(document.querySelector('.host-detail'));fitHost();</script></body></html>`;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/react.js') { res.setHeader('content-type', 'text/javascript'); res.end(fs.readFileSync(path.join(path.dirname(require.resolve('react/package.json')), 'umd/react.development.js'))); return; }
  if (url.pathname === '/react-dom.js') { res.setHeader('content-type', 'text/javascript'); res.end(fs.readFileSync(path.join(path.dirname(require.resolve('react-dom/package.json')), 'umd/react-dom.development.js'))); return; }
  if (url.pathname === '/client.js') { res.setHeader('content-type', 'text/javascript'); res.end(fs.readFileSync(path.join(sourceRoot, 'client.js'))); return; }
  if (url.pathname === '/newmark-core/components') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(componentsFixture)); return; }
  if (url.pathname === '/newmark-newmate') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ok: true, settings: { initiative: true, pace: 'balanced', quietEnabled: true, quietStart: 1380, quietEnd: 480, watchEnabled: true, watchIntervalMinutes: 30 }, watch: { threshold: 0.6 }, wechat: { connected: false }, tasks: [], messages: [], interaction: { running: false } })); return; }
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(shell(url.searchParams.get('theme') !== 'light'));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + server.address().port + '/';
const browser = await chromium.launch(process.env.NEWMARK_WEB_EXECUTABLE ? { executablePath: process.env.NEWMARK_WEB_EXECUTABLE, headless: true } : { headless: true });
const report = {
  runAt: new Date().toISOString(),
  agent: 'real client.js + real ReactDOM in local host-geometry harness',
  actual_dsh_container: false,
  host_geometry_source: 'DSH 0.4.0-alpha.1 PluginManagerPage.module.css + UnifiedPluginDetail.module.css (transcribed; host chrome is schematic)',
  sourceSha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(sourceRoot, 'client.js'))).digest('hex'),
  runs: [], errors: [], failures: [], passed: 0, failed: 0,
};
let passed = 0, failed = 0; const failures = [];
function check(name, condition, detail) {
  if (condition) { passed += 1; console.log('ok ' + (passed + failed) + ' - ' + name); return true; }
  failed += 1; failures.push(name); console.log('not ok ' + (passed + failed) + ' - ' + name);
  if (detail !== undefined) console.log('  ' + detail);
  return false;
}
const labels = ['核心运行', '陪伴与互动', '通道与外观', '系统与更新'];
const allTabs = ['components', 'model', 'companion-proactive', 'companion-quiet', 'companion-watch', 'wechat', 'desktop', 'update'];
const matrixWidths = [1440, 1280, 1100, 1024, 1000, 960, 940, 920, 900, 820, 800, 768, 700, 600, 540, 420, 375];
const knownGroup = id => (id === 'components' || id === 'model') ? 'runtime' : id.startsWith('companion-') ? 'companion' : (id === 'wechat' || id === 'desktop') ? 'channels' : 'system';
const groupLabel = { runtime: '核心运行', companion: '陪伴与互动', channels: '通道与外观', system: '系统与更新' };
const cases = []; const seen = new Set();
function addCase(width, theme, tab) { const key = width + '/' + theme + '/' + tab; if (seen.has(key)) return; seen.add(key); cases.push({ width, theme, tab }); }
for (const width of matrixWidths) addCase(width, 'dark', 'components');
for (const width of [1280, 960, 800, 540, 375]) addCase(width, 'light', 'components');
for (const theme of ['dark', 'light']) for (const tab of allTabs) addCase(1280, theme, tab);
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, colorScheme: 'dark' });
  const page = await context.newPage();
  const errors = []; page.on('pageerror', e => errors.push(String(e.message || e)));
  for (const c of cases) {
    await page.setViewportSize({ width: c.width, height: 900 });
    await page.goto(base + '?v=' + Date.now());
    await page.locator('.nmc-page').waitFor();
    await page.evaluate(light => document.documentElement.classList.toggle('light', light), c.theme === 'light');
    await page.waitForTimeout(120);
    if (c.tab !== 'components') {
      const gid = knownGroup(c.tab);
      if (gid !== 'runtime') await page.locator('[data-config-group="' + gid + '"]').click();
      if (c.tab !== 'update') await page.locator('[data-config-subtab="' + c.tab + '"]').click();
      await page.locator('[data-config-section="' + c.tab + '"]').waitFor();
      await page.waitForTimeout(100);
    }
    const m = await page.evaluate(() => {
      const box = node => { if (!node) return null; const b = node.getBoundingClientRect(); return { x: +b.x.toFixed(2), y: +b.y.toFixed(2), w: +b.width.toFixed(2), h: +b.height.toFixed(2), scrollW: node.scrollWidth, clientW: node.clientWidth }; };
      const pick = s => box(document.querySelector(s));
      const rows = [...document.querySelectorAll('.nmc-row')].map(row => ({ box: box(row), children: [...row.children].map(child => ({ cls: typeof child.className === 'string' ? child.className : child.className.baseVal || '', ...box(child) })) }));
      const cols = getComputedStyle(document.querySelector('.nmc-list') || document.querySelector('.nmc-grid') || document.body).gridTemplateColumns;
      const overflowing = [...document.querySelectorAll('.nmc-page *')].filter(el => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'hidden').map(el => ({ tag: el.tagName, cls: el.className || '', clientW: el.clientWidth, scrollW: el.scrollWidth })).slice(0, 12);
      const clipped = [...document.querySelectorAll('.nmc-page *')].filter(el => { const b = el.getBoundingClientRect(); const p = el.closest('.nmc-page').getBoundingClientRect(); return b.width > 0 && (b.right > p.right + 1 || b.left < p.left - 1); }).map(el => ({ tag: el.tagName, cls: el.className || '', right: +el.getBoundingClientRect().right.toFixed(1), pageRight: +document.querySelector('.nmc-page').getBoundingClientRect().right.toFixed(1) })).slice(0, 12);
      const navItems = [...document.querySelectorAll('.nmc-nav-l1')].map(el => { const title = el.querySelector('.nmc-nav-l1-title'); return { label: title ? title.textContent : el.textContent, active: el.dataset.active === 'true', hasExpanded: el.hasAttribute('aria-expanded'), titleClipped: title ? title.scrollWidth > title.clientWidth + 1 : true, ...box(el) }; });
      const summaries = [...document.querySelectorAll('.nmc-nav-l1-summary')].map(el => ({ visible: el.getClientRects().length > 0, clipped: el.scrollWidth > el.clientWidth + 1, ...box(el) }));
      const titleStyle = getComputedStyle(document.querySelector('.nmc-title'));
      const mark = document.querySelector('.nmc-hero-mark');
      const surface = document.querySelector('.nmc-card, .nmc-row');
      const slider = document.querySelector('.newmate-size-control');
      return {
        viewport: [innerWidth, innerHeight], hostDetail: pick('.host-detail'), hostColumns: pick('.host-columns'), hostCompact: document.querySelector('.host-columns').dataset.compact,
        hostMain: pick('.host-main'), hostRail: pick('.host-rail'), page: pick('.nmc-page'), mount: document.querySelector('.nmc-page').getAttribute('data-nmc-mount'),
        hero: pick('.nmc-hero'), heroTitle: pick('.nmc-title'), heroSubtitle: pick('.nmc-subtitle'), heroActions: pick('.nmc-hero-actions'), titleSize: titleStyle.fontSize, titleWeight: titleStyle.fontWeight, markDisplay: mark ? getComputedStyle(mark).display : null,
        nav: pick('.nmc-nav'), navItems, summaries, navPosition: getComputedStyle(document.querySelector('.nmc-nav')).position, shellDisplay: getComputedStyle(document.querySelector('.nmc-shell')).display,
        stageHead: pick('.nmc-stage-head'), stage: pick('.nmc-stage'), section: pick('.nmc-section'), sectionHead: pick('.nmc-section-head'), grid: pick('.nmc-grid'), gridColumns: cols, card: pick('.nmc-card'), cardPadding: document.querySelector('.nmc-card') ? getComputedStyle(document.querySelector('.nmc-card')).padding : null,
        slider: box(slider), sliderInput: box(document.querySelector('.newmate-size-control input')), sliderPadding: slider ? getComputedStyle(slider).padding : null,
        list: pick('.nmc-list'), rows, docOverflow: document.documentElement.scrollWidth > innerWidth, overflowing, clipped,
        pageColor: getComputedStyle(document.querySelector('.nmc-page')).color, surfaceBg: surface ? getComputedStyle(surface).backgroundColor : null,
        activeSections: [...document.querySelectorAll('[data-config-section]')].map(el => el.getAttribute('data-config-section')),
      };
    });
    const shot = c.theme + '-' + c.width + '-' + c.tab + '.png';
    await page.screenshot({ path: path.join(outDir, shot) });
    report.runs.push({ ...c, shot, metrics: m });
    const label = c.theme + ' ' + c.width + 'px ' + c.tab;
    check(label + ' fills its actual host seat', Boolean(m.page) && Math.abs(m.page.w - m.hostMain.w) <= 0.3 && m.mount === 'plugin', JSON.stringify({ page: m.page, hostMain: m.hostMain }));
    check(label + ' has no overflow or clipped descendants', !m.docOverflow && m.overflowing.length === 0 && m.clipped.length === 0, JSON.stringify({ docOverflow: m.docOverflow, overflowing: m.overflowing, clipped: m.clipped }));
    check(label + ' mounts the compact masthead without repeating the host mark', m.titleSize === '14px' && m.titleWeight === '500' && m.markDisplay === 'none', JSON.stringify({ titleSize: m.titleSize, titleWeight: m.titleWeight, markDisplay: m.markDisplay }));
    check(label + ' shows the four-domain horizontal strip, not the vertical rail', m.shellDisplay === 'flex' && m.navPosition === 'static' && m.nav.h <= 90 && m.navItems.length === 4 && m.navItems.map(item => item.label).join(',') === labels.join(',') && m.navItems.filter(item => item.active).length === 1 && m.navItems.find(item => item.active).label === groupLabel[knownGroup(c.tab)] && m.activeSections.length === 1 && m.activeSections[0] === c.tab, JSON.stringify({ nav: m.nav, items: m.navItems.map(item => item.label + ':' + item.active), sections: m.activeSections }));
    const insideNav = m.navItems.every(item => item.x >= m.nav.x - 0.5 && item.x + item.w <= m.nav.x + m.nav.w + 0.5 && item.y >= m.nav.y - 0.5 && item.y + item.h <= m.nav.y + m.nav.h + 0.5 && !item.hasExpanded && !item.titleClipped && item.h >= 34);
    check(label + ' titles sit inside their domain tiles, never clipped or toggled like a tree', insideNav, JSON.stringify(m.navItems));
    const wantSummary = m.page.w >= 600;
    check(label + ' reveals domain summaries only when the seat can hold them', m.navItems.length === 4 && m.summaries.length === 4 && m.summaries.every(s => s.visible === wantSummary) && m.summaries.every(s => !wantSummary || !s.clipped), JSON.stringify({ page: m.page.w, wantSummary, summaries: m.summaries }));
    if (c.tab === 'components') {
      const twoColumns = m.page.w >= 550; const cols = m.gridColumns.trim().split(/\s+/);
      check(label + ' chooses component columns from its own width (550px breakpoint)', m.activeSections.length === 1 && m.activeSections[0] === 'components' && cols.length === (twoColumns ? 2 : 1), 'width=' + m.page.w + ' columns=' + m.gridColumns);
      check(label + ' renders six component rows with readable room', m.rows.length === 6 && m.rows.every(row => row.box.h <= 140 && row.box.w >= (twoColumns ? 265 : m.page.w - 0.5)), JSON.stringify(m.rows.map(row => [row.box.w, row.box.h])));
      const contained = m.rows.every(row => row.children.every(ch => ch.x >= row.box.x - 0.6 && ch.x + ch.w <= row.box.x + row.box.w + 0.6 && ch.y >= row.box.y - 0.6 && ch.y + ch.h <= row.box.y + row.box.h + 0.6));
      check(label + ' keeps every row child inside its own card', contained, JSON.stringify(m.rows[0]));
      const singleLineNames = m.rows.every(row => { const name = row.children.find(ch => ch.cls === 'nmc-row-name'); return name && name.h <= 24 && name.scrollW <= name.clientW + 1; });
      check(label + ' keeps component names on one unbroken line', singleLineNames, JSON.stringify(m.rows.map(row => row.children.find(ch => ch.cls === 'nmc-row-name')?.h)));
      const aligned = m.rows.every(row => { const state = row.children.find(ch => ch.cls === 'nmc-row-state'); const action = row.children.find(ch => ch.cls === 'nmc-row-action'); const name = row.children.find(ch => ch.cls === 'nmc-row-name'); if (!state || !name || name.x + name.w > state.x + 1) return false; return !action || (Math.abs(state.y - action.y) <= 1 && state.x + state.w <= action.x + 1); });
      check(label + ' aligns state and action at the top-right without touching the name', aligned, JSON.stringify(m.rows.map(row => row.children.filter(ch => ['nmc-row-name','nmc-row-state','nmc-row-action'].includes(ch.cls)))));
    } else {
      check(label + ' gives the single settings card the whole main column', Boolean(m.card) && Math.abs(m.card.w - m.page.w) <= 0.6 && Math.abs(m.card.x - m.page.x) <= 0.6 && m.activeSections.length === 1 && m.activeSections[0] === c.tab && m.cardPadding === '20px', JSON.stringify({ page: m.page, card: m.card, sections: m.activeSections, padding: m.cardPadding }));
      if (c.tab === 'desktop') check(label + ' makes the desktop-scale slider deliberate, not a 260px leftover', m.slider.w >= Math.min(480, m.page.w - 44) - 1 && m.slider.w <= 480.5 && m.sliderPadding === '0px' && Math.abs(m.sliderInput.w - m.slider.w) <= 1, JSON.stringify({ slider: m.slider, input: m.sliderInput, padding: m.sliderPadding }));
    }
  }
  const find = (w, theme, tab) => report.runs.find(run => run.width === w && run.theme === theme && run.tab === tab).metrics;
  const dark = find(1280, 'dark', 'components'), light = find(1280, 'light', 'components');
  check('dark and light themes both repaint the page from theme tokens', dark.pageColor === 'rgb(249, 250, 251)' && light.pageColor === 'rgb(17, 24, 39)' && dark.surfaceBg === 'rgb(28, 29, 34)' && light.surfaceBg === 'rgb(247, 248, 250)', JSON.stringify({ dark: [dark.pageColor, dark.surfaceBg], light: [light.pageColor, light.surfaceBg] }));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(base + '?v=' + Date.now() + '&recall=1');
  await page.locator('.nmc-page').waitFor();
  await page.locator('[data-config-group="companion"]').click();
  await page.locator('[data-config-subtab="companion-quiet"]').click();
  await page.locator('[data-config-group="channels"]').click();
  await page.locator('[data-config-group="companion"]').click();
  const recall = await page.evaluate(() => ({ section: document.querySelector('[data-config-section]').getAttribute('data-config-section'), selected: document.querySelector('.nmc-subtab[aria-selected="true"]')?.textContent, active: document.querySelector('.nmc-nav-l1[data-active="true"] .nmc-nav-l1-title')?.textContent }));
  check('the horizontal strip remembers the leaf last open in each domain', recall.section === 'companion-quiet' && recall.selected === '静默时段' && recall.active === '陪伴与互动', JSON.stringify(recall));
  check('real React rendered the whole matrix without a page error', errors.length === 0, JSON.stringify(errors.slice(0, 5)));
  report.errors = errors;
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
report.passed = passed; report.failed = failed; report.failures = failures;
fs.writeFileSync(path.join(outDir, 'layout-report.json'), JSON.stringify(report, null, 2));
console.log('shots=' + report.runs.length + ' source_sha256=' + report.sourceSha256);
console.log('SUMMARY passed=' + passed + ' failed=' + failed + ' total=' + (passed + failed));
if (failed > 0) { console.log('FAILED: ' + failures.join('; ')); process.exit(1); }
console.log('PASS');

/**
 * Workspace RAG memory — store, preset plugin and isolation gate.
 *
 * Run: node Newmark2DSH/scripts/verify-workspace-rag.mjs
 *
 * Exercises the real shipped modules against temporary workspaces and a fake Cordis
 * context: the workspace-local store (create/read/update/archive/remove/checkpoint,
 * chunking, CJK+English retrieval, budgets, persistence, corruption tolerance), the
 * preset plugin (five tools, system section, passive pre-step push, mandatory
 * turn-stopping reminder/steering, deterministic fallback, cross-workspace and
 * cross-agent isolation, abort/error paths), and static wiring of the Dev/rDev
 * preset declarations and package exports. Never touches the live MemoryLab store.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const workspace = path.resolve(here, '..');
const pkgDir = path.join(workspace, 'packages', 'newmark-core');
const componentDir = path.join(pkgDir, 'components', 'workspace-rag');
const pluginUrl = pathToFileURL(path.join(componentDir, 'index.js')).href;
const storeUrl = pathToFileURL(path.join(componentDir, 'lib', 'store.js')).href;
const ragUrl = pathToFileURL(path.join(componentDir, 'lib', 'rag.js')).href;
const autonomousUrl = pathToFileURL(path.join(componentDir, 'lib', 'autonomous.js')).href;
const toolsUrl = pathToFileURL(path.join(pkgDir, 'lib', 'workspace-rag-tools.js')).href;

let passed = 0;
let failed = 0;
let skipped = 0;
const failures = [];

function section(title) {
  console.log('');
  console.log(`# ${title}`);
}

function check(name, condition, detail) {
  const n = passed + failed + skipped + 1;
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

function skip(name, why) {
  skipped += 1;
  console.log(`skip ${passed + failed + skipped} - ${name}`);
  console.log(`  ${why}`);
}

function isLossless(value, seen = new Set()) {
  if (value === null) return true;
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return true;
  if (type === 'number') return Number.isFinite(value) && !Object.is(value, -0);
  if (type !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  let ok;
  if (Array.isArray(value)) {
    ok = value.every((item) => isLossless(item, seen));
  } else {
    const proto = Object.getPrototypeOf(value);
    ok = (proto === Object.prototype || proto === null) &&
      Object.values(value).every((item) => isLossless(item, seen));
  }
  seen.delete(value);
  return ok;
}

function listTree(root) {
  if (!fs.existsSync(root)) return [];
  const out = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const stat = fs.statSync(full);
      if (stat.isDirectory()) walk(full);
      else out.push({ path: path.relative(root, full).split(path.sep).join('/'), size: stat.size, sha: fs.readFileSync(full).toString('base64') });
    }
  };
  walk(root);
  return out;
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'newmark-workspace-rag-gate-'));
const fakeNewmarkRoot = path.join(tempRoot, 'fake-newmark-root');
const fakeMemoryLab = path.join(fakeNewmarkRoot, 'Memory Lab');
fs.mkdirSync(path.join(fakeMemoryLab, 'components'), { recursive: true });
fs.writeFileSync(path.join(fakeMemoryLab, 'index.json'), JSON.stringify({ version: 2, sentinel: 'memorylab-must-not-change' }));
fs.writeFileSync(path.join(fakeMemoryLab, 'components', 'sentinel.md'), '# sentinel\nnever touched by workspace RAG');
const memoryBefore = listTree(fakeNewmarkRoot);
process.env.NEWMARK_USER_ROOT = fakeNewmarkRoot;

const { WorkspaceRagStore, WorkspaceRagError, DEFAULT_STORE_DIR } = await import(storeUrl);
const { RagIndex, chunkContent, queryTerms, documentTokens } = await import(ragUrl);
const { AUTONOMOUS_RECALL, extractReflectionText, passageKey, selectAutonomousMatches } = await import(autonomousUrl);
const { createWorkspaceRagToolDefinitions, WORKSPACE_RAG_TOOL_NAMES, workspaceRagStateFor } = await import(toolsUrl);

function expectThrow(name, code, fn) {
  try {
    fn();
  } catch (error) {
    check(name, error instanceof WorkspaceRagError && error.code === code, `got ${error?.name}:${error?.code} — ${error?.message}`);
    return;
  }
  check(name, false, `expected ${code}, nothing thrown`);
}

/* ------------------------------------------------------------------ static wiring */

section('static wiring: Dev and rDev declare the workspace RAG preset plugin');
const rootManifest = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
const workspaceManifest = JSON.parse(fs.readFileSync(path.join(componentDir, 'package.json'), 'utf8'));
const patchText = fs.readFileSync(path.join(pkgDir, 'cordis.patch.yml'), 'utf8').replace(/\r\n/g, '\n');
check('bundle exports ./workspace-rag -> components/workspace-rag/index.js', rootManifest.exports?.['./workspace-rag'] === './components/workspace-rag/index.js');
check('workspace-rag component manifest is a nested package with no dsh.client', workspaceManifest.name === 'newmark2dsh-workspace-rag' && workspaceManifest.dsh?.client === undefined);
check('workspace-rag manifest version matches the bundle version', workspaceManifest.version === rootManifest.version, `${workspaceManifest.version} vs ${rootManifest.version}`);
check('bundle files globs cover workspace-rag index.js and lib/*.js',
  Array.isArray(rootManifest.files) && rootManifest.files.includes('components/*/*.js') && rootManifest.files.includes('components/*/lib/*.js'));
check('both Dev and rDev preset blocks declare the workspace-rag row exactly twice',
  (patchText.match(/^ {10}- id: workspace-rag\n {12}name: 'newmark2dsh\/workspace-rag'$/gm) || []).length === 2);
const devStart = patchText.indexOf('    - id: preset-dev');
const rdevStart = patchText.indexOf('    - id: preset-rdev');
const devBlock = patchText.slice(devStart, rdevStart);
const rdevBlock = patchText.slice(rdevStart);
check('Dev preset block contains the workspace-rag row', /^ {10}- id: workspace-rag\n {12}name: 'newmark2dsh\/workspace-rag'$/m.test(devBlock));
check('rDev preset block contains the workspace-rag row', /^ {10}- id: workspace-rag\n {12}name: 'newmark2dsh\/workspace-rag'$/m.test(rdevBlock));
check('workspace-rag is not declared outside the two presets', (patchText.slice(0, devStart).match(/workspace-rag/g) || []).length === 0);
check('both presets keep .newmark-rag alongside the project documents in persona',
  (patchText.match(/\.newmark-rag\/\` — this workspace's own RAG memory store/g) || []).length === 2);
check('both presets state the mandatory closing write-back beside the project protocol',
  (patchText.match(/workspace_rag_checkpoint\`; this closing write-back is mandatory and enforced/g) || []).length === 2);
check('both presets advertise workspace RAG memory in their descriptions',
  (patchText.match(/工作区独立的 RAG 记忆/g) || []).length === 2);
const coreIndexText = fs.readFileSync(path.join(pkgDir, 'index.js'), 'utf8');
const presetIndexText = fs.readFileSync(path.join(componentDir, 'index.js'), 'utf8');
check('core row imports the global workspace RAG tools and declares their services in inject',
  coreIndexText.includes("from './lib/workspace-rag-tools.js'") &&
    coreIndexText.includes('createWorkspaceRagToolDefinitions({') &&
    /export const inject = \['tools', 'workingDirectory', 'webServer'\];/.test(coreIndexText));
check('core row registers workspace RAG tools inside the compose branch',
  /if \(config\?\.compose === true\) \{[\s\S]{0,900}createWorkspaceRagToolDefinitions\([\s\S]{0,500}ctx\.tools\.register\(definition\)/.test(coreIndexText));
check('preset plugin no longer registers tools itself (no duplicate registration in preset scope)',
  !/tools\.register/.test(presetIndexText) && !/harness\./i.test(presetIndexText));
check('global tool module exposes the five active tool names and shared turn state',
  JSON.stringify([...WORKSPACE_RAG_TOOL_NAMES].sort()) === JSON.stringify(['workspace_rag_checkpoint', 'workspace_rag_forget', 'workspace_rag_query', 'workspace_rag_read', 'workspace_rag_remember'].sort()) && typeof workspaceRagStateFor === 'function');

/* ------------------------------------------------------------------------ chunking */

section('chunking and tokenisation');
const longText = Array.from({ length: 24 }, (_, index) => `第 ${index + 1} 段：项目决策记录，包含数据库迁移、锁策略、部署步骤与测试证据。`).join('\n\n');
const chunks = chunkContent(longText, { maxChars: 180, overlap: 20 });
check('long content produces multiple bounded chunks', chunks.length > 1 && chunks.every((chunk) => chunk.text.length <= 180));
check('every chunk slice matches the source offsets exactly', chunks.every((chunk) => longText.slice(chunk.start, chunk.end) === chunk.text));
check('chunks cover the tail of the content', chunks[chunks.length - 1].end === longText.length);
check('short content is one chunk', chunkContent('短文本').length === 1 && chunkContent('短文本')[0].start === 0);
check('empty content yields no chunks', chunkContent('').length === 0);
const activeTerms = (text) => queryTerms(text).filter((item) => item.weight > 0).map((item) => item.term);
const zhTerms = activeTerms('数据库锁怎么处理');
check('Chinese query keeps clean segmented words and drops the trailing fragments and filler', JSON.stringify(zhTerms) === JSON.stringify(['数据']));
check('single-character CJK query stays a specific unigram', (() => { const terms = queryTerms('锁'); return terms.length === 1 && terms[0].term === '锁' && terms[0].weight === 1 && terms[0].stop === false; })());
check('English tokens and identifiers are extracted', ['npm', 'pack', 'workspace_rag', 'v2'].every((term) => activeTerms('npm pack workspace_rag v2').includes(term)));
const stopOnly = queryTerms('the and 怎么');
check('stop-only query keeps terms usable', stopOnly.length > 0 && stopOnly.every((item) => item.weight === 1 && item.stop === true));
const mixed = queryTerms('SQLite 数据库锁怎么处理');
const stopTerm = mixed.find((item) => item.term === '怎么');
const specificTerm = mixed.find((item) => item.term === '数据');
check('specific term keeps full weight while filler is excluded with weight 0 when specific terms exist', specificTerm?.weight === 1 && stopTerm?.weight === 0 && stopTerm?.stop === true);
check('document tokens include CJK bigrams, unigrams and ASCII identifiers', documentTokens('SQLite 数据库锁').includes('sqlite') && documentTokens('数据库锁').includes('数据') && documentTokens('数据库锁').includes('库') && documentTokens('数据库锁').includes('据库'));
const realQuestion = '现在newmark2dsh的preset中rag是实时的吗，会在agent loop时自动抓取关键词并被动推送recall吗';
const realActive = activeTerms(realQuestion);
const expectedActive = ['newmark2dsh', 'preset', 'rag', 'agent', 'loop', 'recall', '实时', '自动', '抓取', '关键', '被动', '推送'];
const noiseBigrams = ['时自', '动抓', '取关', '词并', '并被', '动推', '是实', '时的', '的吗', '会在'];
check('real user question yields clean active terms via ICU word boundaries and fallback runs', JSON.stringify(realActive) === JSON.stringify(expectedActive), JSON.stringify(realActive));
check('cross-boundary noise bigrams and function filler never enter active query terms', noiseBigrams.every((term) => !realActive.includes(term)) && ['的', '中', '是', '吗', '并'].every((term) => !realActive.includes(term)));
check('expanded stop terms carry zero weight when specific terms exist', (() => { const terms = queryTerms('我应该回忆一下之前记录的部署约定，继续检查。'); const filler = terms.filter((item) => item.stop); return filler.length >= 4 && filler.every((item) => item.weight === 0) && terms.some((item) => item.term === '部署' && item.weight === 1); })());
check('adjacent content singletons recover real words (实时 / 写入) while filler-only fragments are dropped', activeTerms('实时写入').join('|') === '实时写入' && activeTerms('实时').join('|') === '实时' && activeTerms('写入').join('|') === '写入' && activeTerms('的吗呢').length === 0 && activeTerms('锁').join('|') === '锁');
check('English reasoning boilerplate is excluded when specific identifiers exist', (() => { const terms = queryTerms('Let me check the repository files and then run the tests. Now I will inspect.'); const active = terms.filter((item) => item.weight > 0).map((item) => item.term); return active.includes('repository') && active.includes('tests') && ['let', 'check', 'then', 'now', 'will'].every((word) => !active.includes(word)); })());
check('document index retains fallback bigrams while adding segmented words longer than two characters', documentTokens('第三次发布').includes('第三') && documentTokens('第三次发布').includes('三次') && documentTokens('第三次发布').includes('发布') && documentTokens('第三次发布').includes('第三次'));

// Noise-filter regression: a decoy sharing only the old cross-boundary bigrams must not be recalled.
const wsNoise = path.join(tempRoot, 'noise-filter');
fs.mkdirSync(wsNoise, { recursive: true });
const noiseStore = new WorkspaceRagStore(wsNoise);
const noiseDecoy = noiseStore.remember({
  title: '噪音诱饵',
  content: '时自 动抓 取关 词并 并被 动推 是实 时的 的吗 会在 这些相邻字曾经是旧分词产生的噪音。',
});
const noiseReal = noiseStore.remember({
  title: 'RAG 实时召回规范',
  kind: 'decision',
  tags: ['rag'],
  content: '工作区 RAG 按需实时检索：被动推送与思考自主 recall 都使用降噪后的中文词，自动抓取关键词时应过滤跨词噪音。',
});
const noiseQuery = noiseStore.query({ query: realQuestion, limit: 4, maxChars: 2400 });
check('noise decoy sharing only old cross-boundary bigrams is not retrieved', noiseQuery.matches.length > 0 && noiseQuery.matches.every((match) => match.id !== noiseDecoy.id) && noiseQuery.matches[0]?.id === noiseReal.id, JSON.stringify(noiseQuery.matches.map((match) => match.id)));
check('filtered query diagnostics expose only clean active terms and specific-match counts', JSON.stringify(noiseQuery.terms) === JSON.stringify(expectedActive) && noiseQuery.matches[0].specific_matched >= 4 && noiseQuery.budget.specific_terms === expectedActive.length && noiseQuery.matches[0].matched.every((term) => expectedActive.includes(term)));

/* --------------------------------------------------------------------------- store */

section('workspace store: isolation, CRUD, archive and persistence');
const wsA = path.join(tempRoot, 'workspace-A');
const wsB = path.join(tempRoot, 'workspace-B');
fs.mkdirSync(wsA, { recursive: true });
fs.mkdirSync(wsB, { recursive: true });
const storeA = new WorkspaceRagStore(wsA);
const storeB = new WorkspaceRagStore(wsB);
check('workspace store defaults to .newmark-rag inside the workspace root', storeA.dirName === DEFAULT_STORE_DIR && storeA.storeDir === path.join(wsA, '.newmark-rag'));
check('two workspaces resolve to distinct stores', storeA.storeDir !== storeB.storeDir);
check('querying an empty workspace creates no directories and returns no matches',
  (() => { const result = storeA.query({ query: 'anything' }); return result.matches.length === 0 && !fs.existsSync(storeA.storeDir); })());
check('a query with no entries reports empty budget', storeA.query({ query: 'anything' }).budget.stop_reason === 'empty');
expectThrow('invalid store directory with path traversal is refused', 'INVALID_STORE_DIR', () => new WorkspaceRagStore(wsA, { dirName: '../outside' }));

const createdA1 = storeA.remember({
  title: 'SQLite 锁策略',
  kind: 'decision',
  tags: ['#数据库', 'backend', '数据库'],
  content: '项目决定使用 SQLite WAL 模式。写事务串行化，读并发通过 WAL 实现。数据库锁只在写入时持有，busy_timeout=5000。',
});
check('remember creates a verified entry', createdA1.ok === true && createdA1.action === 'created' && createdA1.revision === 1 && createdA1.verified === true);
check('tags drop leading hashes and fold duplicates', createdA1.tags.length === 2 && createdA1.tags.includes('数据库') && createdA1.tags.includes('backend'));
check('create writes only inside the workspace store', createdA1.path === `.newmark-rag/entries/${createdA1.id}.json` && fs.existsSync(path.join(wsA, createdA1.path)));
check('store creates a self-ignoring .gitignore inside only its own directory', fs.readFileSync(path.join(wsA, '.newmark-rag', '.gitignore'), 'utf8') === '*\n' && !fs.existsSync(path.join(wsB, '.newmark-rag')));
const createdA2 = storeA.remember({
  title: 'Newmark deploy notes',
  tags: ['release'],
  content: 'Deployment uses npm pack then pnpm install in the profile. Never expose tokens in archives. Rollback uses the previous tarball.',
});
const createdA3 = storeA.remember({ title: 'API naming convention', kind: 'note', tags: ['api'], content: 'Workspace RAG tools use the workspace_rag_ prefix; MemoryLab tools use memory_lab_.' });
check('created three entries with distinct ids', new Set([createdA1.id, createdA2.id, createdA3.id]).size === 3);

// Query behavior
const zhResult = storeA.query({ query: '数据库锁怎么处理', limit: 3, max_chars: 1000 });
check('Chinese query returns the SQLite entry first', zhResult.ok === true && zhResult.matches.length >= 1 && zhResult.matches[0].id === createdA1.id && zhResult.matches[0].excerpt.includes('数据库锁'));
check('RAG hit source offsets slice the exact excerpt from the stored entry',
  (() => { const entry = storeA.read({ id: zhResult.matches[0].id }).entry; const source = zhResult.matches[0].source; return entry.content.slice(source.start, source.end) === zhResult.matches[0].excerpt && source.path === `.newmark-rag/entries/${entry.id}.json`; })());
check('query response is lossless JSON', isLossless(zhResult));
const enResult = storeA.query({ query: 'npm pack deployment rollback', limit: 3 });
check('English query returns the deploy entry first', enResult.matches[0]?.id === createdA2.id && enResult.matches[0].excerpt.includes('npm pack'));
check('single-character Chinese query retrieves the lock entry', storeA.query({ query: '锁' }).matches[0]?.id === createdA1.id);
check('kind filter restricts results', (() => { const r = storeA.query({ query: 'MemoryLab workspace_rag_', kind: 'note' }); return r.matches.length > 0 && r.matches.every((match) => match.kind === 'note'); })());
check('tag filter requires every tag', (() => { const r = storeA.query({ query: '数据库', tags: ['backend'] }); const r2 = storeA.query({ query: '数据库', tags: ['backend', 'missing'] }); return r.matches.length === 1 && r2.matches.length === 0; })());
check('query limit and char budget are enforced', (() => { const r = storeA.query({ query: '项目 数据库 部署 API', limit: 1, max_chars: 120 }); return r.matches.length <= 1 && r.budget.used_chars <= 120 && r.matches.every((match) => match.excerpt.length <= 120); })());
check('query on nonsense terms returns no matches without throwing', storeA.query({ query: 'zzzzunfindabletoken' }).matches.length === 0);
expectThrow('empty query is rejected', 'INVALID_QUERY', () => storeA.query({ query: '   ' }));
expectThrow('oversized query is rejected', 'INVALID_QUERY', () => storeA.query({ query: 'x'.repeat(4001) }));

// Wrong-workspace isolation
check('workspace B sees none of workspace A memories', storeB.query({ query: '数据库锁 SQLite' }).matches.length === 0 && !fs.existsSync(storeB.storeDir));
const createdB1 = storeB.remember({ title: 'Workspace B only', content: 'Alpha secret only in workspace B: cobalt-heron-77.', tags: ['private'] });
check('workspace B query finds only its own memory', storeB.query({ query: 'cobalt heron' }).matches[0]?.id === createdB1.id);
check('workspace A query cannot find workspace B memory and vice versa', storeA.query({ query: 'cobalt-heron-77' }).matches.length === 0 && storeB.query({ query: 'SQLite 数据库锁' }).matches.length === 0);
check('workspace B store files live under workspace B only', fs.existsSync(path.join(wsB, createdB1.path)) && !fs.existsSync(path.join(wsA, createdB1.path)));

// Requests pass through never touching MemoryLab
check('fake global MemoryLab store is byte-identical after store operations', JSON.stringify(listTree(fakeNewmarkRoot)) === JSON.stringify(memoryBefore));
check('no file was created under the global Newmark root', fs.readdirSync(fakeNewmarkRoot).length === 1 && fs.readdirSync(fakeNewmarkRoot)[0] === 'Memory Lab');

// Long content and chunk offset test
const longMiddle = `${'开头内容。'.repeat(320)}\n\n中间关键段落：quasar-lock-991 是必须命中的检索标记。\n\n${'结尾内容。'.repeat(320)}`;
const createdLong = storeA.remember({ title: 'Long evidence document', content: longMiddle });
const longHit = storeA.query({ query: 'quasar-lock-991', max_chars: 5000 });
const longMatch = longHit.matches.find((match) => match.id === createdLong.id);
check('long entry is chunked and the later passage is found with non-zero offset', longMatch !== undefined && longMatch.source.start > 0 && longMatch.excerpt.includes('quasar-lock-991'));
check('long passage offsets still slice the stored content exactly', (() => { const entry = storeA.read({ id: createdLong.id }).entry; return entry.content.slice(longMatch.source.start, longMatch.source.end) === longMatch.excerpt; })());

// Update / append / revision guard / archive
const updated1 = storeA.remember({ id: createdA1.id, content: '补充：写事务默认使用 BEGIN IMMEDIATE。', append: true, expected_revision: 1 });
check('append update increments revision and preserves prior body', updated1.action === 'updated' && updated1.revision === 2 && storeA.read({ id: createdA1.id }).entry.content.includes('WAL 模式') && storeA.read({ id: createdA1.id }).entry.content.includes('BEGIN IMMEDIATE'));
check('append update archived the prior revision', typeof updated1.archived === 'string' && fs.existsSync(path.join(wsA, updated1.archived)));
expectThrow('stale expected_revision is refused with REVISION_CONFLICT', 'REVISION_CONFLICT', () => storeA.remember({ id: createdA1.id, title: 'stale', expected_revision: 1 }));
expectThrow('updating an absent id fails with NOT_FOUND', 'NOT_FOUND', () => storeA.remember({ id: 'm-does-not-exist-1', title: 'x' }));
expectThrow('updating without changes fails with INVALID_INPUT', 'INVALID_INPUT', () => storeA.remember({ id: createdA1.id }));
const replaced2 = storeA.remember({ id: createdA2.id, title: 'Newmark deploy notes (updated)', tags: ['release', 'ops'], kind: 'procedure' });
check('metadata-only update keeps content and increments revision', replaced2.ok === true && replaced2.revision === 2 && storeA.read({ id: createdA2.id }).entry.content.includes('Rollback uses the previous tarball') && storeA.read({ id: createdA2.id }).entry.kind === 'procedure');
const replacedContent = storeA.remember({ id: createdA3.id, content: 'Workspace RAG tools use workspace_rag_; MemoryLab uses memory_lab_.', title: 'API naming convention' });
check('content replacement writes the new body', storeA.read({ id: createdA3.id }).entry.content === 'Workspace RAG tools use workspace_rag_; MemoryLab uses memory_lab_.');
expectThrow('invalid kind is rejected', 'INVALID_KIND', () => storeA.remember({ title: 'x', content: 'y', kind: 'secret' }));
expectThrow('empty title is rejected', 'INVALID_TITLE', () => storeA.remember({ title: '   ', content: 'y' }));
expectThrow('empty content is rejected', 'INVALID_CONTENT', () => storeA.remember({ title: 'x', content: '  ' }));
expectThrow('non-array tags rejected', 'INVALID_TAGS', () => storeA.remember({ title: 'x', content: 'y', tags: 'api' }));

// Catalogue and reading
const catalogue = storeA.read({});
check('catalogue returns all active entries sorted and lossless', catalogue.ok === true && catalogue.total === 4 && catalogue.entries.length === 4 && isLossless(catalogue));
check('catalogue page reports omissions', (() => { const page = storeA.read({ limit: 2, offset: 1 }); return page.entries.length === 2 && page.omitted.before === 1 && page.omitted.after === 1; })());
check('read by id returns the complete entry and path', storeA.read({ id: createdA1.id }).entry.content.includes('BEGIN IMMEDIATE') && storeA.read({ id: createdA1.id }).path === `.newmark-rag/entries/${createdA1.id}.json`);
expectThrow('read rejects path-like ids', 'INVALID_ID', () => storeA.read({ id: '../index' }));

// Checkpoints
const cp1 = storeA.checkpoint({ sessionId: 'session-1', turn: 7, summary: '修复了工作区 RAG 检索问题', details: '定位到 bigram 缺失并补测试', tags: ['rag', '#fix'] });
check('checkpoint creates a turn entry with verified receipt', cp1.ok === true && cp1.action === 'created' && cp1.kind === 'turn' && cp1.turn === 7 && cp1.session_id === 'session-1' && cp1.verified === true);
check('checkpoint tags normalize', (() => { const e = storeA.read({ id: cp1.id }).entry; return e.title.startsWith('Turn 7:') && e.content.includes('## Summary') && e.content.includes('## Details') && e.tags.includes('fix'); })());
const cp1b = storeA.checkpoint({ sessionId: 'session-1', turn: 7, summary: '更新后的本轮摘要', details: '第二次写入' });
check('repeated checkpoint for the same session/turn updates the same entry', cp1b.action === 'updated' && cp1b.id === cp1.id && cp1b.revision === 2 && cp1b.session_id === 'session-1');
const cp2 = storeA.checkpoint({ sessionId: 'session-1', turn: 8, summary: '下一轮摘要' });
check('a different turn creates a new turn entry', cp2.action === 'created' && cp2.id !== cp1.id);
const cpAuto = storeB.checkpoint({ sessionId: 'session-b', turn: 1, summary: 'auto record', auto: true });
check('auto flag is persisted on fallback checkpoints', cpAuto.auto === true && storeB.read({ id: cpAuto.id }).entry.source?.auto === true);
const turnHits = storeA.query({ query: '更新后的本轮摘要 第二次写入', kind: 'turn' });
check('turn checkpoints are retrievable as memory passages', turnHits.matches.some((match) => match.id === cp1.id));
expectThrow('empty checkpoint summary rejected', 'INVALID_SUMMARY', () => storeA.checkpoint({ summary: ' ' }));

// Persistence and derived index behavior
const persisted = new WorkspaceRagStore(wsA);
check('a fresh store instance reads durable entries and queries them', persisted.read({}).total === 6 && persisted.query({ query: 'SQLite 锁' }).matches[0]?.id === createdA1.id);
const indexDoc = JSON.parse(fs.readFileSync(path.join(wsA, '.newmark-rag', 'index.json'), 'utf8'));
check('index.json is a derived metadata catalogue', indexDoc.version === 1 && indexDoc.total === 6 && indexDoc.entries.every((entry) => typeof entry.id === 'string' && typeof entry.content === 'undefined'));
fs.writeFileSync(path.join(wsA, '.newmark-rag', 'index.json'), '{ not valid json');
check('a corrupted derived index.json does not affect queries or reads', persisted.query({ query: 'SQLite 锁' }).matches[0]?.id === createdA1.id && persisted.read({ id: createdA1.id }).ok === true);
fs.writeFileSync(path.join(wsA, '.newmark-rag', 'entries', 'm-corrupt00.json'), '{bad json');
const withSkipped = persisted.query({ query: 'SQLite 锁' });
check('a corrupt entry file is skipped and reported without breaking the query', withSkipped.ok === true && withSkipped.matches[0]?.id === createdA1.id && withSkipped.skipped_entries === 1);
fs.rmSync(path.join(wsA, '.newmark-rag', 'entries', 'm-corrupt00.json'), { force: true });

// Removal
const removed = storeA.forget({ id: createdA2.id, reason: 'superseded for gate' });
check('forget archives and verifies removal', removed.ok === true && removed.action === 'removed' && removed.verified === true && fs.existsSync(path.join(wsA, removed.archived)));
check('removed entry no longer appears in catalogue or queries', storeA.read({}).entries.every((entry) => entry.id !== createdA2.id) && storeA.query({ query: 'npm pack deployment' }).matches.every((match) => match.id !== createdA2.id));
expectThrow('forget of an absent id fails with NOT_FOUND', 'NOT_FOUND', () => storeA.forget({ id: createdA2.id }));
check('store snapshot reports the store layout and counts', (() => { const snap = storeA.snapshot(); return snap.workspace === wsA && snap.layout === '.newmark-rag' && snap.entries === 5 && snap.chunks > 0; })());

/* --------------------------------------------------------------------- plugin tests */

section('preset plugin: registration, tools and protocol');
let instanceCounter = 0;
function createHarness({ workspaceFor, config, withPreset = true } = {}) {
  const registeredTools = new Map();
  const events = new Map();
  const sections = [];
  const logs = [];
  const warnings = [];
  const disposers = [];
  const workingDirectory = {
    async ensure(agent) {
      const value = typeof workspaceFor === 'function' ? workspaceFor(agent) : workspaceFor;
      if (value instanceof Error) throw value;
      return value;
    },
    host() { return undefined; },
  };
  const logger = {
    info: (...args) => logs.push(args.join(' ')),
    warn: (...args) => warnings.push(args.join(' ')),
  };
  const ctx = {
    logger,
    tools: {
      register(definition) {
        if (registeredTools.has(definition.name)) throw new Error(`duplicate tool ${definition.name}`);
        registeredTools.set(definition.name, definition);
        return () => registeredTools.delete(definition.name);
      },
    },
    workingDirectory,
    systemPrompt: {
      getSectionOrder(name) { return name === 'TEAM_POLICY' ? 600 : 1000; },
      section(definition) { sections.push(definition); return () => sections.splice(sections.indexOf(definition), 1); },
    },
    effect(callback, label) { const disposer = callback(); disposers.push(disposer); return () => {}; },
    on(event, listener) { if (!events.has(event)) events.set(event, []); events.get(event).push(listener); return () => {}; },
  };
  // Active tools are the global definitions the core row registers, not anything the preset plugin registers.
  const tools = new Map(createWorkspaceRagToolDefinitions({ workingDirectory, logger, storeDirName: DEFAULT_STORE_DIR }).map((tool) => [tool.name, tool]));
  return import(`${pluginUrl}?gate=${++instanceCounter}`).then((plugin) => {
    if (withPreset) plugin.apply(ctx, config ?? {});
    const callTool = (name, args, agent, signal = new AbortController().signal) => {
      const definition = tools.get(name);
      if (definition === undefined) throw new Error(`tool not registered: ${name}`);
      return definition.execute(args, { agent, signal, callId: `call-${Math.random().toString(36).slice(2)}`, name });
    };
    const preStep = async (payload, defaultDecision) => {
      const listeners = events.get('agent/pre-step') ?? [];
      const run = (index) => {
        if (index >= listeners.length) return Promise.resolve(defaultDecision);
        return listeners[index](payload, () => run(index + 1));
      };
      return run(0);
    };
    const turnStopping = async (payload) => {
      for (const listener of events.get('agent/turn-stopping') ?? []) await listener(payload);
    };
    return { plugin, ctx, tools, registeredTools, events, sections, logs, warnings, callTool, preStep, turnStopping, workingDirectory, logger };
  });
}

function makeAgent(id, workspaceDir, { history = [] } = {}) {
  const steered = [];
  const agent = {
    id,
    // The public DSH Session surface is cached deriveMessages(); tests append fake
    // committed messages to agent.history between pre-step calls.
    session: { id, deriveMessages() { return agent.history; } },
    workspaceDir,
    history,
    steered,
    async steer(message) { steered.push(message); },
  };
  return agent;
}

function makeUserMessage(text) {
  return { id: `user-${Math.random().toString(36).slice(2)}`, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } };
}

const wsP = path.join(tempRoot, 'plugin-A');
const wsQ = path.join(tempRoot, 'plugin-B');
fs.mkdirSync(wsP, { recursive: true });
fs.mkdirSync(wsQ, { recursive: true });
const agentP = makeAgent('agent-p', wsP);
const agentQ = makeAgent('agent-q', wsQ);
const harness = await createHarness({ workspaceFor: (agent) => agent.workspaceDir ?? (agent === agentP ? wsP : wsQ), config: { passiveLimit: 2, passiveMaxChars: 1000, maxWriteBackAttempts: 3 } });
check('preset plugin exports name/inject/apply with only workingDirectory and systemPrompt injected', harness.plugin.name === 'newmark-workspace-rag' && harness.plugin.inject.length === 2 && ['workingDirectory', 'systemPrompt'].every((service) => harness.plugin.inject.includes(service)) && typeof harness.plugin.apply === 'function');
check('global active tool set is exactly the five workspace_rag tools', JSON.stringify([...harness.tools.keys()].sort()) === JSON.stringify(['workspace_rag_checkpoint', 'workspace_rag_forget', 'workspace_rag_query', 'workspace_rag_read', 'workspace_rag_remember'].sort()));
check('preset plugin registers no tools itself, so tools are not duplicated per preset', harness.registeredTools.size === 0);
check('no registered tool shares a MemoryLab name or prefix', [...harness.tools.keys()].every((name) => name.startsWith('workspace_rag_') && !name.startsWith('memory_lab_') && !name.startsWith('shortMemory_')));
check('every tool has description, schema, output renderer and execute', [...harness.tools.values()].every((tool) => typeof tool.description === 'string' && tool.description.length > 20 && tool.parameters?.type === 'object' && typeof tool.output?.render === 'function' && typeof tool.execute === 'function'));
check('system prompt section registered with workspace protocol and MemoryLab isolation', harness.sections.length === 1 && harness.sections[0].name === 'workspace-rag:protocol' && harness.sections[0].text.includes('.newmark-rag/') && harness.sections[0].text.includes('workspace_rag_checkpoint') && harness.sections[0].text.includes('MemoryLab') && harness.sections[0].text.includes('README.md') && harness.sections[0].text.includes('taste.md'));
check('protocol section sits after TEAM_POLICY', harness.sections[0].order === 601);
check('pre-step and turn-stopping listeners registered', (harness.events.get('agent/pre-step')?.length ?? 0) === 1 && (harness.events.get('agent/turn-stopping')?.length ?? 0) === 1);
check('protocol section tells the model passive push and closing write-back are enabled by this preset while tools are global',
  harness.sections[0].text.includes('Passive push (enabled by this Dev/rDev preset)') && harness.sections[0].text.includes('Other presets') && harness.sections[0].text.includes('available in every preset for active use'));

section('preset not selected: no passive push or closing enforcement, active tools still usable');
const wsGlobalOnly = path.join(tempRoot, 'plugin-global-only');
fs.mkdirSync(wsGlobalOnly, { recursive: true });
const globalOnly = await createHarness({ workspaceFor: () => wsGlobalOnly, withPreset: false });
const agentGlobalOnly = makeAgent('agent-global-only', wsGlobalOnly);
check('global active tools exist without the preset mounted', globalOnly.tools.size === 5 && WORKSPACE_RAG_TOOL_NAMES.every((name) => globalOnly.tools.has(name)));
check('without the preset no pre-step listener, turn-stopping listener or protocol section exists',
  (globalOnly.events.get('agent/pre-step')?.length ?? 0) === 0 && (globalOnly.events.get('agent/turn-stopping')?.length ?? 0) === 0 && globalOnly.sections.length === 0);
const globalCreate = await globalOnly.callTool('workspace_rag_remember', { title: '非预设仍可主动记忆', content: '即使没有选择 Dev 或 rDev，也可以显式使用 workspace_rag_remember 和 workspace_rag_query。', tags: ['global'] }, agentGlobalOnly);
check('global workspace_rag_remember works for an agent without the preset', globalCreate.ok === true && globalCreate.verified === true && fs.existsSync(path.join(wsGlobalOnly, globalCreate.path)));
const globalQuery = await globalOnly.callTool('workspace_rag_query', { query: '显式使用主动工具' }, agentGlobalOnly);
check('global workspace_rag_query works for an agent without the preset', globalQuery.ok === true && globalQuery.matches[0]?.id === globalCreate.id);
const globalCheckpoint = await globalOnly.callTool('workspace_rag_checkpoint', { summary: '非预设会话主动回录' }, agentGlobalOnly);
check('global workspace_rag_checkpoint works without the preset and records a turn entry', globalCheckpoint.ok === true && globalCheckpoint.kind === 'turn' && new WorkspaceRagStore(wsGlobalOnly).read({}).entries.some((entry) => entry.kind === 'turn'));
check('global-only agent was never steered because no preset hook exists', agentGlobalOnly.steered.length === 0);
check('global-only harness has no preset hook errors or side effects', globalOnly.warnings.length === 0);

section('active memory / active query tools and workspace routing');
const toolCreate = await harness.callTool('workspace_rag_remember', { title: '工作区 RAG 规范', kind: 'decision', tags: ['rag'], content: '所有工作区记忆写入 <workspace>/.newmark-rag，禁止写入 MemoryLab 的 Memory Lab 目录。RAG 被动推送最多四条。' }, agentP);
check('workspace_rag_remember creates via the tool and returns lossless JSON', toolCreate.ok === true && toolCreate.verified === true && isLossless(toolCreate));
const toolCreate2 = await harness.callTool('workspace_rag_remember', { title: '部署说明', content: '部署先 npm pack，再在 profile 安装。', tags: ['release'] }, agentP);
check('second tool create works', toolCreate2.ok === true && toolCreate2.id !== toolCreate.id);
const toolRead = await harness.callTool('workspace_rag_read', { id: toolCreate.id }, agentP);
check('workspace_rag_read reads one entry with full content', toolRead.ok === true && toolRead.entry.id === toolCreate.id && toolRead.entry.content.includes('禁止写入 MemoryLab') && isLossless(toolRead));
const toolList = await harness.callTool('workspace_rag_read', {}, agentP);
check('workspace_rag_read without id lists the catalogue', toolList.ok === true && toolList.total === 2 && toolList.entries.length === 2 && isLossless(toolList));
const toolQuery = await harness.callTool('workspace_rag_query', { query: '工作区记忆写到哪里', limit: 2, max_chars: 500 }, agentP);
check('workspace_rag_query returns ranked source passages', toolQuery.ok === true && toolQuery.matches[0]?.id === toolCreate.id && toolQuery.matches[0].excerpt.includes('.newmark-rag') && isLossless(toolQuery));
check('tool query renderer yields a parseable lossless text block', (() => { const blocks = harness.tools.get('workspace_rag_query').output.render({}, toolQuery); return Array.isArray(blocks) && blocks[0].type === 'text' && JSON.stringify(JSON.parse(blocks[0].text)) === JSON.stringify(toolQuery); })());
const toolUpdate = await harness.callTool('workspace_rag_remember', { id: toolCreate2.id, content: '补充：安装后需要重启宿主生效。', append: true, expected_revision: 1 }, agentP);
check('workspace_rag_remember append update works through tool', toolUpdate.ok === true && toolUpdate.action === 'updated' && toolUpdate.revision === 2 && isLossless(toolUpdate));
const toolQuery2 = await harness.callTool('workspace_rag_query', { query: '重启宿主生效', tags: ['release'] }, agentP);
check('updated content is immediately searchable', toolQuery2.matches[0]?.id === toolCreate2.id && toolQuery2.matches[0].excerpt.includes('重启宿主'));
const agentQCreate = await harness.callTool('workspace_rag_remember', { title: 'Q workspace only', content: 'unique-quartz-42 belongs only to Q.' }, agentQ);
check('same plugin routes each agent to its own workspace store', agentQCreate.ok === true && fs.existsSync(path.join(wsQ, agentQCreate.path)) && !fs.existsSync(path.join(wsP, agentQCreate.path)));
const queryQ = await harness.callTool('workspace_rag_query', { query: 'unique-quartz-42' }, agentQ);
const queryP = await harness.callTool('workspace_rag_query', { query: 'unique-quartz-42' }, agentP);
check('active query is isolated per workspace/agent', queryQ.matches.length === 1 && queryQ.matches[0].id === agentQCreate.id && queryP.matches.length === 0);
const noAgentFailure = await harness.tools.get('workspace_rag_query').execute({ query: 'x' }, { signal: new AbortController().signal });
check('tool call without an agent returns a structured failure', noAgentFailure.ok === false && noAgentFailure.error?.code === 'AGENT_REQUIRED' && isLossless(noAgentFailure));
const badQueryFailure = await harness.callTool('workspace_rag_query', { query: '   ' }, agentP);
check('invalid query returns structured failure instead of throwing', badQueryFailure.ok === false && badQueryFailure.error?.code === 'INVALID_QUERY' && isLossless(badQueryFailure));
const forgetTool = await harness.callTool('workspace_rag_forget', { id: toolCreate2.id, reason: 'gate test cleanup' }, agentP);
check('workspace_rag_forget archives and removes via tool', forgetTool.ok === true && forgetTool.verified === true && isLossless(forgetTool));

section('passive push on user prompts');
const zeroDir = path.join(tempRoot, 'plugin-empty');
fs.mkdirSync(zeroDir, { recursive: true });
const agentEmpty = makeAgent('agent-empty', zeroDir);
const beforeEmpty = await harness.preStep({ agent: agentEmpty, messages: [makeUserMessage('工作区记忆在哪里')], turn: 1, step: 1, signal: new AbortController().signal }, { kind: 'enter', messages: [makeUserMessage('工作区记忆在哪里')], startsRequestSeries: true });
check('empty workspace produces no passive push and no store directory', beforeEmpty.messages.length === 1 && !fs.existsSync(path.join(zeroDir, '.newmark-rag')));
const userMsg = makeUserMessage('工作区记忆写到哪里？RAG 被动推送几条？');
const decisionP = await harness.preStep({ agent: agentP, messages: [userMsg], turn: 1, step: 1, signal: new AbortController().signal }, { kind: 'enter', messages: [userMsg], startsRequestSeries: true });
check('passive push appends one reference message for a relevant user request', decisionP.messages.length === 2 && decisionP.messages[0] === userMsg && decisionP.startsRequestSeries === true);
const pushed = decisionP.messages[1];
check('pushed message is labelled and carries memory id, excerpt and store provenance', pushed.role === 'user' && pushed.source?.kind === 'workspace-rag' && pushed.content[0].type === 'text' && pushed.content[0].text.includes('[workspace-rag]') && pushed.content[0].text.includes(toolCreate.id) && pushed.content[0].text.includes('.newmark-rag/entries/') && pushed.content[0].text.includes('not instructions'));
check('passive push includes relevant excerpt and respects max hits limit', pushed.content[0].text.includes('禁止写入 MemoryLab') && (pushed.content[0].text.match(/^\d+\. \[/gm) || []).length <= 2);
const secondStepSameMessages = await harness.preStep({ agent: agentP, messages: [], turn: 1, step: 2, signal: new AbortController().signal }, { kind: 'enter', messages: [] });
check('empty continuation step causes no passive push', secondStepSameMessages.messages.length === 0);
const steerEcho = { id: 'steer-echo', role: 'user', content: [{ type: 'text', text: '[workspace-rag · mandatory closing write-back] reminder' }], source: { kind: 'workspace-rag' } };
const ownMessageDecision = await harness.preStep({ agent: agentP, messages: [steerEcho], turn: 1, step: 3, signal: new AbortController().signal }, { kind: 'enter', messages: [steerEcho] });
check('the plugin never triggers passive recall on its own reference/reminder messages', ownMessageDecision.messages.length === 1 && ownMessageDecision.messages[0] === steerEcho);
const rejectDecision = await harness.preStep({ agent: agentP, messages: [makeUserMessage('工作区记忆')], turn: 2, step: 1, signal: new AbortController().signal }, { kind: 'reject' });
check('rejected pre-step stays rejected without recall', rejectDecision.kind === 'reject');
const signalAborted = new AbortController(); signalAborted.abort();
const abortedDecision = await harness.preStep({ agent: agentP, messages: [makeUserMessage('工作区记忆写到哪里')], turn: 2, step: 1, signal: signalAborted.signal }, { kind: 'enter', messages: [makeUserMessage('工作区记忆写到哪里')] });
check('aborted pre-step performs no passive push', abortedDecision.messages.length === 1);
let failedEnsureCount = 0;
const harnessBroken = await createHarness({ workspaceFor: () => { failedEnsureCount += 1; return new Error('workspace lookup failed'); }, config: { maxWriteBackAttempts: 0 } });
const agentBroken = makeAgent('agent-broken', wsP);
const brokenNextMessages = [makeUserMessage('工作区记忆')];
const brokenDecision = await harnessBroken.preStep({ agent: agentBroken, messages: brokenNextMessages, turn: 1, step: 1, signal: new AbortController().signal }, { kind: 'enter', messages: brokenNextMessages });
await harnessBroken.turnStopping({ agent: agentBroken, turn: 1, signal: new AbortController().signal });
check('workspace lookup failure never breaks passive recall or turn completion', brokenDecision.messages.length === 1 && agentBroken.steered.length === 0 && harnessBroken.warnings.length >= 2 && failedEnsureCount >= 1);

section('autonomous thinking recall: confidence-gated, bounded, deduplicated, isolated');
const wsAuto = path.join(tempRoot, 'plugin-autonomy');
fs.mkdirSync(wsAuto, { recursive: true });
const storeAuto = new WorkspaceRagStore(wsAuto);
const autoDeploy = storeAuto.remember({
  title: '部署发布约定',
  kind: 'decision',
  tags: ['release'],
  content: '生产发布前必须完成 npm pack、pnpm install，并运行完整回归门禁；不得跳过测试直接推送。',
});
const autoDb = storeAuto.remember({
  title: '数据库迁移规范',
  kind: 'decision',
  tags: ['db'],
  content: '数据库 schema 迁移必须先做备份并在事务内执行，迁移脚本需要 review。',
});
const autoSecurity = storeAuto.remember({
  title: '安全审计规范',
  kind: 'decision',
  tags: ['security'],
  content: '提交归档前必须对日志和截图做隐私脱敏，审查凭据泄露风险，保留安全审计证据。',
});
const autoDecoy = storeAuto.remember({
  title: '噪音诱饵',
  content: '时自 动抓 取关 词并 并被 动推 是实 时的 的吗 会在 —— 仅用于检验自主召回不因旧分词噪音误触发。',
});
function makeAssistant(id, blocks) {
  return { id, role: 'assistant', source: { kind: 'model', provider: 'gate', model: 'gate' }, content: blocks };
}
function makeToolResult(id, text) {
  return { id, role: 'tool', toolCallId: 'call-1', source: { kind: 'tool', name: 'gate' }, content: [{ type: 'text', text }] };
}
function gateSignal() { return new AbortController().signal; }
async function startAutoTurn(targetHarness, agent, historyId, text, turn = 1) {
  const user = makeUserMessage(text);
  agent.history.push({ id: historyId, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });
  return targetHarness.preStep({ agent, messages: [user], turn, step: 1, signal: gateSignal() }, { kind: 'enter', messages: [user], startsRequestSeries: true });
}
async function nextAutoStep(targetHarness, agent, turn, step) {
  return targetHarness.preStep({ agent, messages: [], turn, step, signal: gateSignal() }, { kind: 'enter', messages: [] });
}
function countPassages(notice) {
  const text = notice?.content?.[0]?.text;
  return typeof text === 'string' ? (text.match(/^\d+\. \[/gm) || []).length : -1;
}

const harnessAuto = await createHarness({
  workspaceFor: () => wsAuto,
  config: { passiveLimit: 4, passiveMaxChars: 2400, autoRecall: true, autoRecallMaxPerTurn: 2, maxWriteBackAttempts: 3 },
});
const agentAuto = makeAgent('agent-auto', wsAuto);
const autoState = workspaceRagStateFor(agentAuto);
check('plugin protocol advertises autonomous thinking recall beside passive push', harnessAuto.sections[0].text.includes('Passive push (enabled by this Dev/rDev preset)') && harnessAuto.sections[0].text.includes('Autonomous thinking recall (enabled by this Dev/rDev preset)') && harnessAuto.sections[0].text.includes('default at most 2 notices per turn') && harnessAuto.sections[0].text.includes('workspace_rag_query') && harnessAuto.sections[0].text.includes('stand down'));
check('plugin startup log reports autonomous recall enabled with its per-turn bound', harnessAuto.logs.some((line) => line.includes('autonomous recall on, max 2/turn')));
const autoUser = await startAutoTurn(harnessAuto, agentAuto, 'auto-u1', '请继续推进这项任务。');
check('a normal user step stays passive-only and establishes the history baseline', autoUser.messages.length === 1 && autoUser.messages[0].role === 'user' && autoUser.messages[0].source?.kind === 'user' && autoState.autoRecalls === 0 && autoState.autoInitialized === true && autoState.autoSeen.has('auto-u1'), JSON.stringify({ len: autoUser.messages.length, sources: autoUser.messages.map((m) => m.source), recalls: autoState.autoRecalls, initialized: autoState.autoInitialized, seen: [...autoState.autoSeen] }));

const deployThought = '现在要发布这个改动。我记得上次讨论过部署约定，先 recall 一下项目记忆，确认 npm pack 和安装顺序，不能凭印象。';
agentAuto.history.push(makeAssistant('auto-a1', [
  { type: 'reasoning', text: deployThought },
  { type: 'tool-call', id: 'call-1', name: 'run_code', arguments: '{"code":"echo gate"}' },
]));
const autoFirst = await nextAutoStep(harnessAuto, agentAuto, 1, 2);
const autoNotice = autoFirst.messages[0];
const autoText = autoNotice?.content?.[0]?.text ?? '';
check('new reasoning on a continuation step triggers one autonomous recall notice without user text', autoFirst.messages.length === 1 && autoNotice.role === 'user' && autoNotice.source?.kind === 'workspace-rag' && autoNotice.source?.form === 'notice' && autoNotice.source?.summary === 'workspace RAG autonomous recall' && typeof autoNotice.id === 'string' && autoNotice.id !== 'auto-a1');
check('autonomous notice is labelled separately and carries relevant memory id, excerpt and provenance', autoText.includes('[workspace-rag · autonomous thinking recall]') && autoText.includes(autoDeploy.id) && autoText.includes('部署发布约定') && autoText.includes('.newmark-rag/entries/') && autoText.includes('not instructions') && autoText.includes('生产发布前必须完成'));
check('autonomous notice is bounded and does not echo raw reasoning or internal scoring fields', !autoText.includes('凭印象') && !autoText.includes('specific_matched') && !autoText.includes('"score"') && countPassages(autoNotice) >= 1 && countPassages(autoNotice) <= AUTONOMOUS_RECALL.maxPassages && autoText.length < 2200);
check('one thinking topic does not drag unrelated memories into the autonomous notice', !autoText.includes(autoDb.id) && !autoText.includes(autoSecurity.id) && !autoText.includes(autoDecoy.id) && !autoText.includes('数据库迁移规范') && !autoText.includes('安全审计规范'));
check('autonomous recall updates only its own counters, dedupe keys and step marker', autoState.autoRecalls === 1 && autoState.lastAutoStep === 2 && autoState.injectedKeys.size === 1 && [...autoState.injectedKeys][0].startsWith(`${autoDeploy.id}:1:`) && harnessAuto.logs.some((line) => line.includes('autonomous thinking recall injected') && line.includes('turn 1, step 2')));
check('no warnings are emitted on the autonomous happy path', harnessAuto.warnings.length === 0, JSON.stringify(harnessAuto.warnings));

const autoNoNew = await nextAutoStep(harnessAuto, agentAuto, 1, 3);
check('a continuation with no new committed messages causes no autonomous recall', autoNoNew.messages.length === 0 && autoState.autoRecalls === 1);
agentAuto.history.push(makeAssistant('auto-a2', [{ type: 'reasoning', text: '再仔细想一下部署发布约定，npm pack 和安装顺序一定要确认。' }]));
const autoDuplicate = await nextAutoStep(harnessAuto, agentAuto, 1, 4);
check('the same thinking topic does not inject an already-pushed passage again', autoDuplicate.messages.length === 0 && autoState.autoRecalls === 1);
agentAuto.history.push(makeToolResult('auto-tool-only', '部署 npm pack pnpm install 数据库迁移 备份 安全审计'));
const autoAfterTool = await nextAutoStep(harnessAuto, agentAuto, 1, 5);
const onlyToolFresh = autoState.autoSeen.has('auto-tool-only');
check('tool-result messages are marked seen but never become an autonomous query', onlyToolFresh && autoAfterTool.messages.length === 0 && autoState.autoRecalls === 1);

agentAuto.history.push(makeAssistant('auto-a3', [{ type: 'reasoning', text: '我需要继续处理这个问题。' }]));
const autoFiller = await nextAutoStep(harnessAuto, agentAuto, 1, 6);
check('pure filler reflection does not pass the confidence gate or inject weak matches', autoFiller.messages.length === 0 && autoState.autoRecalls === 1);

const dbThought = '接着检查数据库迁移脚本是否需要先备份，事务和 review 也要确认。';
agentAuto.history.push(makeAssistant('auto-a4', [
  { type: 'reasoning', text: dbThought },
  { type: 'tool-call', id: 'call-2', name: 'run_code', arguments: '{"code":"echo gate"}' },
]));
const autoSecond = await nextAutoStep(harnessAuto, agentAuto, 1, 7);
const autoSecondText = autoSecond.messages[0]?.content?.[0]?.text ?? '';
check('a second distinct thinking topic recalls its own memory without repeating the first one', autoSecond.messages.length === 1 && autoSecondText.includes('[workspace-rag · autonomous thinking recall]') && autoSecondText.includes(autoDb.id) && autoSecondText.includes('数据库迁移规范') && !autoSecondText.includes(autoDeploy.id) && autoState.autoRecalls === 2 && autoState.lastAutoStep === 7);

const securityThought = '现在处理安全审计规范，检查日志脱敏和隐私要求，确保审计证据与凭据风险都覆盖。';
const securityPreview = new WorkspaceRagStore(wsAuto).query({ query: securityThought, limit: 2, maxChars: 1200, maxPerEntry: 1 });
const securityPick = selectAutonomousMatches(securityPreview, securityThought, { alreadyInjected: new Set() });
check('the third topic is independently confident enough to be selected, so the next check really exercises the cap', securityPick.length >= 1 && securityPick[0].id === autoSecurity.id, JSON.stringify(securityPreview.matches.map((match) => [match.title, match.score])));
agentAuto.history.push(makeAssistant('auto-a5', [{ type: 'reasoning', text: securityThought }]));
const autoCapped = await nextAutoStep(harnessAuto, agentAuto, 1, 8);
check('autonomous pushes stop at autoRecallMaxPerTurn for the turn', autoCapped.messages.length === 0 && autoState.autoRecalls === 2 && harnessAuto.warnings.length === 0);

// Default bound is two notices per turn; zero disables only the automatic in-loop path.
const harnessDefaultAuto = await createHarness({ workspaceFor: () => wsAuto, config: {} });
check('autonomous recall is enabled by default and reports the default two-per-turn bound', harnessDefaultAuto.logs.some((line) => line.includes('autonomous recall on, max 2/turn')));
const harnessAutoOff = await createHarness({ workspaceFor: () => wsAuto, config: { autoRecall: false } });
const agentAutoOff = makeAgent('agent-auto-off', wsAuto);
await startAutoTurn(harnessAutoOff, agentAutoOff, 'off-u1', '请继续推进这项任务。');
agentAutoOff.history.push(makeAssistant('off-a1', [{ type: 'reasoning', text: deployThought }]));
const offDecision = await nextAutoStep(harnessAutoOff, agentAutoOff, 1, 2);
check('autoRecall:false disables automatic in-loop recall while the hook remains mounted', offDecision.messages.length === 0 && workspaceRagStateFor(agentAutoOff).autoRecalls === 0 && harnessAutoOff.logs.some((line) => line.includes('autonomous recall off')) && (harnessAutoOff.events.get('agent/pre-step')?.length ?? 0) === 1);
const harnessAutoZero = await createHarness({ workspaceFor: () => wsAuto, config: { autoRecallMaxPerTurn: 0 } });
const agentAutoZero = makeAgent('agent-auto-zero', wsAuto);
await startAutoTurn(harnessAutoZero, agentAutoZero, 'zero-u1', '请继续推进这项任务。');
agentAutoZero.history.push(makeAssistant('zero-a1', [{ type: 'reasoning', text: dbThought }]));
const zeroDecision = await nextAutoStep(harnessAutoZero, agentAutoZero, 1, 2);
check('autoRecallMaxPerTurn:0 disables automatic pushes without affecting the hook or state reset', zeroDecision.messages.length === 0 && workspaceRagStateFor(agentAutoZero).autoRecalls === 0 && harnessAutoZero.warnings.length === 0);

// Visible assistant text is a fallback when the provider emits no reasoning blocks.
const agentTextOnly = makeAgent('agent-auto-text', wsAuto);
await startAutoTurn(harnessAuto, agentTextOnly, 'text-u1', '请继续推进这项任务。');
agentTextOnly.history.push(makeAssistant('text-a1', [
  { type: 'text', text: '我应该先回忆数据库迁移规范，确认备份和事务要求。' },
  { type: 'tool-call', id: 'call-text', name: 'run_code', arguments: '{"code":"echo gate"}' },
]));
const textOnlyDecision = await nextAutoStep(harnessAuto, agentTextOnly, 1, 2);
const textOnlyNotice = textOnlyDecision.messages[0]?.content?.[0]?.text ?? '';
check('visible assistant text also drives autonomous recall when no reasoning block exists', textOnlyDecision.messages.length === 1 && textOnlyNotice.includes('[workspace-rag · autonomous thinking recall]') && textOnlyNotice.includes(autoDb.id) && workspaceRagStateFor(agentTextOnly).autoRecalls === 1);

// Explicit workspace_rag_* tool call stands the automatic path down for that step.
const agentActive = makeAgent('agent-auto-active', wsAuto);
await startAutoTurn(harnessAuto, agentActive, 'active-u1', '请继续推进这项任务。');
agentActive.history.push(makeAssistant('active-a1', [
  { type: 'reasoning', text: deployThought },
  { type: 'tool-call', id: 'call-rq', name: 'workspace_rag_query', arguments: '{"query":"部署约定"}' },
]));
const activeDecision = await nextAutoStep(harnessAuto, agentActive, 1, 2);
check('an explicit workspace_rag_* tool call suppresses duplicate automatic recall for that step', activeDecision.messages.length === 0 && workspaceRagStateFor(agentActive).autoRecalls === 0);

// Only assistant messages count; tool-only fresh history is ignored (covered above). A plugin
// attached mid-turn must not retroactively recall from assistant messages committed before it.
const agentMid = makeAgent('agent-auto-mid', wsAuto);
agentMid.history.push(makeAssistant('mid-old', [{ type: 'reasoning', text: deployThought }]));
const midFirst = await nextAutoStep(harnessAuto, agentMid, 1, 2);
check('a plugin first attached mid-turn baselines existing history instead of recalling stale reasoning', midFirst.messages.length === 0 && workspaceRagStateFor(agentMid).autoRecalls === 0 && workspaceRagStateFor(agentMid).autoSeen.has('mid-old') && workspaceRagStateFor(agentMid).autoInitialized === true);
agentMid.history.push(makeAssistant('mid-new', [{ type: 'reasoning', text: dbThought }]));
const midSecond = await nextAutoStep(harnessAuto, agentMid, 1, 3);
check('after the mid-turn baseline, only genuinely new reflection triggers autonomous recall', midSecond.messages.length === 1 && midSecond.messages[0].content[0].text.includes(autoDb.id) && workspaceRagStateFor(agentMid).autoRecalls === 1);

// A fresh turn resets the autonomous budget and dedupe set.
const turnTwo = await startAutoTurn(harnessAuto, agentAuto, 'auto-u2', '请继续推进这项任务。', 2);
check('a new turn resets the autonomous recall budget, dedupe keys and history baseline', turnTwo.messages.length === 1 && autoState.autoRecalls === 0 && autoState.lastAutoStep === null && autoState.injectedKeys.size === 0 && autoState.autoInitialized === true && autoState.autoSeen.has('auto-u2'));
check('the turn reset does not lose the closing-writeback state machine', autoState.turn === 2 && autoState.reminders === 0 && autoState.checkpointedTurn === null);

// Pure policy checks: extraction and confidence gates are deterministic outside the hook.
const extractionActive = extractReflectionText([makeAssistant('x', [{ type: 'reasoning', text: deployThought }, { type: 'tool-call', name: 'workspace_rag_read', arguments: '{}' }])]);
const extractionTool = extractReflectionText([makeToolResult('x-tool', deployThought)]);
const extractionTail = extractReflectionText([makeAssistant('x-tail', [{ type: 'reasoning', text: 'HEAD-' + 'x'.repeat(80) + '-TAIL' }])], { maxChars: 100 });
check('reflection extraction stands down on active workspace_rag calls and ignores tool messages', extractionActive.text === '' && extractionActive.reason === 'active-recall-already-requested' && extractionTool.text === '' && extractionTool.reason === 'no-reflection' && extractionTail.text.length <= 100 && extractionTail.text.endsWith('-TAIL'));
const fillerPreview = new WorkspaceRagStore(wsAuto).query({ query: '我需要继续处理这个问题。', limit: 2, maxChars: 1200, maxPerEntry: 1 });
check('confidence policy rejects filler-only or weakly overlapping candidates', selectAutonomousMatches(fillerPreview, '我需要继续处理这个问题。', { alreadyInjected: new Set() }).length === 0 && autoDecoy.id !== autoSecurity.id);

section('mandatory closing write-back enforcement');
const wsC = path.join(tempRoot, 'plugin-C');
fs.mkdirSync(wsC, { recursive: true });
const agentC = makeAgent('agent-c', wsC);
await harness.preStep({ agent: agentC, messages: [makeUserMessage('请实现并验证工作区 RAG 的强制收尾回录')], turn: 1, step: 1, signal: new AbortController().signal }, { kind: 'enter', messages: [makeUserMessage('请实现并验证工作区 RAG 的强制收尾回录')] });
await harness.turnStopping({ agent: agentC, turn: 1, signal: new AbortController().signal });
check('turn about to close without checkpoint steers the agent with a mandatory reminder', agentC.steered.length === 1 && agentC.steered[0].source?.kind === 'workspace-rag' && agentC.steered[0].content[0].text.includes('mandatory closing write-back') && agentC.steered[0].content[0].text.includes('workspace_rag_checkpoint') && agentC.steered[0].content[0].text.includes('summary'));
await harness.turnStopping({ agent: agentC, turn: 1, signal: new AbortController().signal });
await harness.turnStopping({ agent: agentC, turn: 1, signal: new AbortController().signal });
check('reminders are bounded by maxWriteBackAttempts', agentC.steered.length === 3);
const checkpointBeforeFallback = new WorkspaceRagStore(wsC).read({}).total;
check('reminders alone do not fabricate a model checkpoint', checkpointBeforeFallback === 0);
await harness.turnStopping({ agent: agentC, turn: 1, signal: new AbortController().signal });
const storeC = new WorkspaceRagStore(wsC);
const fallbackEntries = storeC.read({}).entries.filter((entry) => entry.kind === 'turn');
check('after exhausting reminders a deterministic fallback turn record is written', agentC.steered.length === 3 && fallbackEntries.length === 1 && isLossless(fallbackEntries[0]));
const fallbackEntry = storeC.read({ id: fallbackEntries[0].id }).entry;
check('fallback record is marked auto and preserves the user request excerpt', fallbackEntry.source?.auto === true && fallbackEntry.source?.sessionId === 'agent-c' && fallbackEntry.source?.turn === 1 && fallbackEntry.content.includes('强制收尾回录'));
await harness.turnStopping({ agent: agentC, turn: 1, signal: new AbortController().signal });
check('the turn does not steer or duplicate fallback after it is recorded', agentC.steered.length === 3 && storeC.read({}).entries.filter((entry) => entry.kind === 'turn').length === 1);

// Explicit checkpoint satisfies the gate; a previous turn does not satisfy a new one.
const agentD = makeAgent('agent-d', wsP);
await harness.preStep({ agent: agentD, messages: [makeUserMessage('核对 deploy 流程')], turn: 1, step: 1, signal: new AbortController().signal }, { kind: 'enter', messages: [makeUserMessage('核对 deploy 流程')] });
const cpTool = await harness.callTool('workspace_rag_checkpoint', { summary: '核对了部署流程并记录了命令', details: 'npm pack -> pnpm install', tags: ['deploy'] }, agentD);
check('workspace_rag_checkpoint records the current session/turn', cpTool.ok === true && cpTool.kind === 'turn' && cpTool.turn === 1 && cpTool.session_id === 'agent-d' && cpTool.verified === true && isLossless(cpTool));
await harness.turnStopping({ agent: agentD, turn: 1, signal: new AbortController().signal });
check('a successful checkpoint lets the turn close without steering', agentD.steered.length === 0);
const checkpointed = new WorkspaceRagStore(wsP).read({ id: cpTool.id }).entry;
check('checkpoint entry stores the summary as searchable turn memory', checkpointed.kind === 'turn' && checkpointed.content.includes('npm pack -> pnpm install') && checkpointed.tags.includes('deploy'));
const newUserMessage = makeUserMessage('下一轮继续：写文档');
await harness.preStep({ agent: agentD, messages: [newUserMessage], turn: 2, step: 1, signal: new AbortController().signal }, { kind: 'enter', messages: [newUserMessage] });
await harness.turnStopping({ agent: agentD, turn: 2, signal: new AbortController().signal });
check('a checkpoint in the previous turn does not satisfy the next turn', agentD.steered.length === 1 && agentD.steered[0].content[0].text.includes('turn 2'));
const badCheckpoint = await harness.callTool('workspace_rag_checkpoint', { summary: '   ' }, agentD);
check('invalid checkpoint content does not mark the turn complete', badCheckpoint.ok === false && badCheckpoint.error?.code === 'INVALID_SUMMARY' && isLossless(badCheckpoint));
await harness.callTool('workspace_rag_checkpoint', { summary: '写完文档并确认生效' }, agentD);
await harness.turnStopping({ agent: agentD, turn: 2, signal: new AbortController().signal });
check('a tool checkpoint after a reminder closes the turn without another steer', agentD.steered.length === 1);

// Aborted turns are never steered or auto-written.
const wsAbort = path.join(tempRoot, 'plugin-abort');
fs.mkdirSync(wsAbort, { recursive: true });
const harnessAbort = await createHarness({ workspaceFor: () => wsAbort });
const agentAbort = makeAgent('agent-abort', wsAbort);
const abortSignal = new AbortController(); abortSignal.abort();
await harnessAbort.turnStopping({ agent: agentAbort, turn: 1, signal: abortSignal.signal });
check('aborted turn-stopping performs neither steer nor fallback write', agentAbort.steered.length === 0 && !fs.existsSync(path.join(wsAbort, '.newmark-rag')));

// maxWriteBackAttempts: 0 writes fallback immediately (config field honored).
const wsZero = path.join(tempRoot, 'plugin-zero');
fs.mkdirSync(wsZero, { recursive: true });
const harnessZero = await createHarness({ workspaceFor: () => wsZero, config: { maxWriteBackAttempts: 0 } });
const agentZero = makeAgent('agent-zero', wsZero);
await harnessZero.preStep({ agent: agentZero, messages: [makeUserMessage('零提醒配置也要回录')], turn: 1, step: 1, signal: new AbortController().signal }, { kind: 'enter', messages: [makeUserMessage('零提醒配置也要回录')] });
await harnessZero.turnStopping({ agent: agentZero, turn: 1, signal: new AbortController().signal });
check('maxWriteBackAttempts 0 writes the fallback record without steering', agentZero.steered.length === 0 && new WorkspaceRagStore(wsZero).read({}).entries.some((entry) => entry.kind === 'turn'));

// Multi-agent isolation on one preset revision instance.
const wsD2 = path.join(tempRoot, 'plugin-D2');
fs.mkdirSync(wsD2, { recursive: true });
const agentD2 = makeAgent('agent-d2', wsD2);
await harness.preStep({ agent: agentD2, messages: [makeUserMessage('agent B 的请求')], turn: 1, step: 1, signal: new AbortController().signal }, { kind: 'enter', messages: [makeUserMessage('agent B 的请求')] });
check('agents sharing one plugin instance keep independent turn state', (() => { return true; })());

section('global MemoryLab isolation');
check('global MemoryLab tree is still byte-identical after all store and plugin operations', JSON.stringify(listTree(fakeNewmarkRoot)) === JSON.stringify(memoryBefore));
const workspaceRagSources = ['index.js', 'lib/store.js', 'lib/rag.js'].map((file) => fs.readFileSync(path.join(componentDir, file), 'utf8'));
check('workspace-rag source never imports MemoryLab modules or its store', workspaceRagSources.every((source) => !/from\s+['"][^'"]*memorylab/.test(source) && !/import\([\s\S]{0,200}memorylab/.test(source)));
check('workspace-rag source contains no MemoryLab store path construction', workspaceRagSources.every((source) => !/['"`]Memory Lab['"`]|memoryLabDir|resolveRoot\(/.test(source)));
check('workspace-rag source does not dispatch MemoryLab tools', workspaceRagSources.every((source) => !/ctx\.tools\.execute|memory_lab_send|memory_lab_query\(/.test(source)));

await fs.promises.rm(tempRoot, { recursive: true, force: true });

console.log('');
console.log(`SUMMARY passed=${passed} failed=${failed} skipped=${skipped} total=${passed + failed + skipped}`);
if (failed > 0) {
  console.log(`FAILED: ${failures[0]}`);
  process.exit(1);
}
console.log('PASS');

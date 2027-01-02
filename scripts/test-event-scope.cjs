// Deterministic, offline tests for the LD event-scope rollout. Synthetic data only; axios is stubbed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ts = require('typescript');

const load = (file, requireMap = {}, env = {}) => {
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 } }).outputText;
  const module = { exports: {} };
  const context = { TextEncoder, module, exports: module.exports, process: { env }, require: (name) => { if (name in requireMap) return requireMap[name]; throw new Error(`unexpected require ${name}`); } };
  vm.runInNewContext(code, context);
  return module.exports;
};

const E = load('lib/eventScope.ts');
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let passed = 0;
const test = (name, fn) => { fn(); passed += 1; };
const plain = (v) => JSON.parse(JSON.stringify(v));

test('event param parsing defaults to policy', () => {
  assert.equal(E.parseEventParam(undefined), 'policy');
  assert.equal(E.parseEventParam(''), 'policy');
  assert.equal(E.parseEventParam('bogus'), 'policy');
  assert.equal(E.parseEventParam('LD'), 'ld');
  assert.equal(E.parseEventParam(['all', 'ld']), 'all');
  assert.equal(E.parseEventParam('policy'), 'policy');
});

test('build flag requires the literal string true', () => {
  assert.equal(E.isLdBuildEnabled('true'), true);
  ['TRUE', '1', 'yes', '', undefined].forEach((v) => assert.equal(E.isLdBuildEnabled(v), false));
});

const ready = { ld_enabled: false, scope_contract: 'ld-v1', scopes: { policy: true, ld: true, all: false } };
test('legacy flags and mixed contracts never open LD', () => {
  assert.equal(E.serverLdFlag(ready), true);
  assert.equal(E.serverLdFlag({ ld_enabled: true }), false);
  assert.equal(E.serverLdFlag({ ...ready, scopes: { ...ready.scopes, all: true } }), false);
  assert.equal(E.serverLdFlag({ ...ready, scope_contract: 'unknown' }), false);
  [{ ld_enabled: 'true' }, { ld_enabled: 1 }, {}, null, undefined].forEach((v) => assert.equal(E.serverLdFlag(v), false));
});

test('gate and scope decisions fail closed', () => {
  assert.equal(E.ldGate(false, true), 'disabled');
  assert.equal(E.ldGate(true, undefined), 'pending');
  assert.equal(E.ldGate(true, false), 'disabled');
  assert.equal(E.ldGate(true, true), 'enabled');
  assert.deepEqual(plain(E.decideScope('policy', 'disabled')), { action: 'request', scope: 'policy' });
  assert.deepEqual(plain(E.decideScope('policy', 'pending')), { action: 'request', scope: 'policy' });
  assert.deepEqual(plain(E.decideScope('ld', 'disabled')), { action: 'blocked', requested: 'ld' });
  assert.deepEqual(plain(E.decideScope('all', 'disabled')), { action: 'blocked', requested: 'all' });
  assert.deepEqual(plain(E.decideScope('ld', 'pending')), { action: 'wait' });
  assert.deepEqual(plain(E.decideScope('all', 'enabled')), { action: 'blocked', requested: 'all' });
});

test('API URLs encode every value', () => {
  const url = E.buildApiUrl('http://x', '/query', { search: 'a&b=c #d+e%f é', cursor: 0, exclude_schools: 'A & M,B/C', skip: undefined });
  assert.equal(url, 'http://x/query?search=a%26b%3Dc%20%23d%2Be%25f%20%C3%A9&cursor=0&exclude_schools=A%20%26%20M%2CB%2FC');
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('search'), 'a&b=c #d+e%f é');
  assert.equal(E.buildApiUrl('http://x', '/query', { search: '', cursor: 0 }), 'http://x/query?search=&cursor=0');
});

test('safeDecode tolerates stray percent signs', () => {
  assert.equal(E.safeDecode('foo%20bar'), 'foo bar');
  assert.equal(E.safeDecode('100%'), '100%');
  assert.equal(E.safeDecode(encodeURI('100% a&b')), '100% a&b');
});

test('URL merging canonicalises policy and resets', () => {
  const current = { search: 'x', event: 'ld', scope_contract: 'ld-v1', exclude_division: 'ndtceda', junk: 'z' };
  assert.deepEqual(plain(E.mergeUrlParams(current, {})), { search: 'x', event: 'ld', exclude_division: 'ndtceda' });
  assert.deepEqual(plain(E.mergeUrlParams(current, {}, ['event'])), { search: 'x', exclude_division: 'ndtceda' });
  assert.deepEqual(plain(E.mergeUrlParams(current, { event: 'policy' })), { search: 'x', exclude_division: 'ndtceda' });
  assert.deepEqual(plain(E.mergeUrlParams({ search: 'x', event: 'nonsense' }, {})), { search: 'x' });
  assert.deepEqual(plain(E.mergeUrlParams({ search: 'x' }, { event: 'all', search: 'y' })), { search: 'y', event: 'all' });
});

test('filter params name the event and convert dates', () => {
  const p = E.buildFilterParams({ search: 'ignored', start_date: '2025-01-02', end_date: 'not a date', exclude_division: 'hspolicy', exclude_sides: 'Aff' }, 'all');
  assert.deepEqual(plain(p), { event: 'all', start_date: 1735776000, exclude_sides: 'Aff', exclude_division: 'hspolicy' });
  assert.deepEqual(plain(E.buildFilterParams({}, 'policy')), { event: 'policy' });
  assert.notEqual(E.scopeKey(E.buildFilterParams({}, 'ld')), E.scopeKey(E.buildFilterParams({}, 'all')));
  assert.equal(E.scopeKey({ b: 1, a: 2 }), E.scopeKey({ a: 2, b: 1 }));
});

const policy = (n, extra = {}) => ({ id: `p${n}`, occurrence_id: uuid(n), event: 'policy', division: 'hspolicy', tag: `Tag ${n}`, cite: `Cite 2025 ${n}`, download_url: `https://example.invalid/p${n}.docx`, ...extra });
const ld = (n, extra = {}) => ({ id: `l${n}`, occurrence_id: uuid(1000 + n), event: 'ld', division: 'hsld', year: '26', tag: `LD tag ${n}`, cite: `LD cite 2025 ${n}`, download_url: `https://example.invalid/l${n}.docx`, s3_url: 's3://x', ...extra });

test('normalisation keeps only in-scope, consistent results', () => {
  const raw = [policy(1), ld(1), policy(2, { division: 'ndtceda' })];
  assert.deepEqual(plain(E.normalizeResults(raw, 'policy', {}).results.map((r) => r.id)), ['p1', 'p2']);
  assert.deepEqual(plain(E.normalizeResults(raw, 'ld', {}).results.map((r) => r.id)), ['l1']);
  assert.deepEqual(plain(E.normalizeResults(raw, 'all', {}).results.map((r) => r.id)), []);
  // old server without event field: policy-only scope accepts, LD/All reject
  const legacy = [{ id: 'old1', tag: 't', cite: 'c 2020', division: 'ndtceda' }];
  assert.equal(E.normalizeResults(legacy, 'policy', {}).results[0].event, 'policy');
  assert.equal(E.normalizeResults(legacy, 'ld', {}).results.length, 0);
  assert.equal(E.normalizeResults(legacy, 'all', {}).results.length, 0);
  // event/division disagreement is rejected
  assert.equal(E.normalizeResults([ld(2, { division: 'hspolicy' })], 'ld', {}).results.length, 0);
  assert.equal(E.normalizeResults([policy(3, { division: 'hsld' })], 'policy', {}).results.length, 0);
  assert.equal(E.normalizeResults([{ ...policy(4), event: undefined, division: 'hsld' }], 'policy', {}).results.length, 0);
  assert.equal(E.normalizeResults([ld(6, { year: '2025' }), ld(7, { division: undefined })], 'ld', {}).results.length, 0);
  // LD requires a valid occurrence id
  assert.equal(E.normalizeResults([ld(3, { occurrence_id: undefined })], 'ld', {}).results.length, 0);
  assert.equal(E.normalizeResults([ld(4, { occurrence_id: 'not-a-uuid' })], 'ld', {}).results.length, 0);
  assert.equal(E.normalizeResults(null, 'ld', {}).results.length, 0);
  assert.equal(E.normalizeResults([null, { id: 3 }], 'policy', {}).dropped, 2);
});

test('LD results never carry download or source links', () => {
  const [r] = E.normalizeResults([ld(1)], 'ld', {}).results;
  assert.equal(r.download_url, undefined);
  assert.equal(r.s3_url, undefined);
  const [p] = E.normalizeResults([policy(1)], 'policy', {}).results;
  assert.equal(p.download_url, 'https://example.invalid/p1.docx');
});

test('division exclusion: hspolicy excludes hsld, ndtceda excludes college only', () => {
  const raw = [policy(1), policy(2, { division: 'ndtceda' }), ld(1)];
  assert.deepEqual(plain(E.normalizeResults(raw, 'policy', { exclude_division: 'hspolicy' }).results.map((r) => r.id)), ['p2']);
  assert.deepEqual(plain(E.normalizeResults(raw, 'policy', { exclude_division: 'ndtceda' }).results.map((r) => r.id)), ['p1']);
  assert.deepEqual(plain(E.normalizeResults(raw, 'ld', { exclude_division: 'hspolicy,ndtceda' }).results.map((r) => r.id)), []);
});

test('card keys include scope, event and occurrence', () => {
  const a = { id: 'x', event: 'policy', occurrence_id: uuid(1) };
  const b = { id: 'x', event: 'ld', occurrence_id: uuid(1) };
  const c = { id: 'x', event: 'policy', occurrence_id: uuid(2) };
  const keys = new Set([E.cardKey('s1', a), E.cardKey('s1', b), E.cardKey('s1', c), E.cardKey('s2', a)]);
  assert.equal(keys.size, 4);
});

test('card params mirror filters and pin the result event', () => {
  const filters = E.buildFilterParams({ exclude_division: 'ndtceda', exclude_years: '18' }, 'ld');
  assert.throws(() => E.buildCardParams({ id: 'p', event: 'policy' }, filters));
  const params = E.buildCardParams({ id: 'l1', event: 'ld', occurrence_id: uuid(7) }, filters);
  assert.deepEqual(plain(params), { event: 'ld', scope_contract: 'ld-v1', exclude_division: 'ndtceda', exclude_years: '18', id: 'l1', occurrence_id: uuid(7) });
  const url = E.buildApiUrl('http://x', '/card', params);
  assert.match(url, /^http:\/\/x\/card\?event=ld&scope_contract=ld-v1&exclude_division=ndtceda&exclude_years=18&id=l1&occurrence_id=/);
  assert.equal('occurrence_id' in E.buildCardParams({ id: 'p', event: 'policy' }, { event: 'policy' }), false);
});

test('card validation rejects wrong-event and wrong-occurrence cards', () => {
  const ldResult = { id: 'l1', event: 'ld', occurrence_id: uuid(1) };
  const good = { ...ready, id: 'l1', event: 'ld', occurrence_id: uuid(1), division: 'hsld', year: '26', body: ['b'], download_url: 'u', s3_url: 's' };
  assert.equal(E.validateCard({ ...good, scope_contract: undefined }, ldResult), undefined);
  const v = E.validateCard(good, ldResult);
  assert.equal(v.event, 'ld');
  assert.equal(v.download_url, undefined);
  assert.equal(v.s3_url, undefined);
  assert.equal(E.validateCard({ ...good, event: 'policy' }, ldResult), undefined);
  assert.equal(E.validateCard({ ...good, event: undefined }, ldResult), undefined);
  assert.equal(E.validateCard({ ...good, occurrence_id: uuid(2) }, ldResult), undefined);
  assert.equal(E.validateCard({ ...good, id: 'other' }, ldResult), undefined);
  assert.equal(E.validateCard({ ...good, division: 'hspolicy' }, ldResult), undefined);
  assert.equal(E.validateCard({ ...good, body: undefined }, ldResult), undefined);
  const pResult = { id: 'p1', event: 'policy' };
  assert.ok(E.validateCard({ id: 'p1', body: [] }, pResult)); // legacy card
  assert.equal(E.validateCard({ id: 'p1', body: [], event: 'ld' }, pResult), undefined);
  assert.equal(E.validateCard({ id: 'p1', body: [], division: 'hsld' }, pResult), undefined);
  assert.equal(E.validateCard({ id: 'p1', body: [] }, pResult).download_url, undefined);
  assert.equal(E.validateCard({ id: 'p1', body: [], download_url: 'u' }, pResult).download_url, 'u');
});

test('LD sources are canonical and stay attached to one exact occurrence', () => {
  const prefix = 'https://api.opencaselist.com/v1/download?path=';
  const path = 'hsld26/Example/Test/File & Note #1 ?.docx';
  const link = prefix + encodeURIComponent(path);
  const other = prefix + encodeURIComponent('hsld26/Example/Second/File.docx');
  const row = ld(1, { download_url: link, side: 'A', school: 'hidden' });
  const result = E.normalizeResults([row], 'ld', {}).results[0];
  assert.equal(result.download_url, link);
  assert.equal(result.school, undefined);
  assert.equal(result.side, undefined);
  assert.equal(result.s3_url, undefined);
  const card = { ...ready, ...row, body: ['test'], filename: 'untrusted' };
  assert.equal(E.validateCard(card, result).download_url, link);
  assert.equal(E.validateCard(card, result).filename, undefined);
  assert.equal(E.validateCard({ ...card, occurrence_id: uuid(5) }, result), undefined);
  assert.equal(E.validateCard({ ...card, download_url: null }, result).download_url, undefined);
  const [merged] = E.mergeDuplicateResults([result, ld(2, { download_url: other })], () => 1);
  assert.equal(merged.download_url, link);
  for (const bad of [[link], link + '&a=1', link + '#foo', link.replace('api.', 'api.fake.'),
    link.replace('https:', 'http:'), prefix + '%ZZ', prefix + encodeURIComponent(encodeURIComponent(path)),
    ...['hsld25/a/b/x.docx', 'hsld26/../b/x.docx', 'hsld26/a/b/x.exe', 'hsld26/a/b/x\n.docx',
      'hsld26/a/b/x\\y.docx', 'hsld26/a/b/%2e.docx'].map((x) => prefix + encodeURIComponent(x))]) {
    assert.equal(E.normalizeResults([{ ...row, download_url: bad }], 'ld', {}).results[0].download_url, undefined);
    assert.equal(E.validateCard({ ...card, download_url: bad }, result).download_url, undefined);
  }
});

test('duplicate merging never crosses events', () => {
  const same = () => 1;
  const results = [policy(1), ld(1), policy(2)].map((row) =>
    E.normalizeResults([{ ...row, tag: 'T', cite: 'C 2020' }], row.event, {}).results[0]);
  const merged = E.mergeDuplicateResults(results, same);
  assert.deepEqual(plain(merged.map((r) => r.id)), ['p1', 'l1']);
  assert.deepEqual(plain(merged[0].download_url), ['https://example.invalid/p1.docx', 'https://example.invalid/p2.docx']);
  assert.equal(merged[1].download_url, undefined);
  const lds = E.normalizeResults([ld(1), ld(2)], 'ld', {}).results;
  const mergedLd = E.mergeDuplicateResults(lds, same);
  assert.equal(mergedLd.length, 1);
  assert.equal(mergedLd[0].download_url, undefined);
  assert.equal(E.mergeDuplicateResults(results, () => 0).length, 3);
});

test('paging appends without repeats', () => {
  const page1 = E.normalizeResults([policy(1), policy(2)], 'policy', {}).results;
  const page2 = E.normalizeResults([policy(2), policy(3), policy(3)], 'policy', {}).results;
  assert.deepEqual(plain(E.appendPage(page1, page2).map((r) => r.id)), ['p1', 'p2', 'p3']);
  // same id with a different occurrence is a different row
  const page3 = E.normalizeResults([policy(1, { occurrence_id: uuid(99) })], 'policy', {}).results;
  assert.equal(E.appendPage(page1, page3).length, 3);
});

test('analytics only sees policy searches, without event', () => {
  assert.deepEqual(plain(E.analyticsProps({ search: 'x' })), { search: 'x' });
  assert.equal(E.analyticsProps({ search: 'x', event: 'ld' }), undefined);
  assert.equal(E.analyticsProps({ search: 'x', event: 'all' }), undefined);
});

test('request tracker discards stale responses (search, scope change, back/forward)', () => {
  const tracker = E.createRequestTracker();
  const shown = [];
  const pending = [];
  const request = (label) => { const g = tracker.next(); pending.push({ g, label }); };
  const resolve = (label) => { const p = pending.find((x) => x.label === label); if (tracker.isCurrent(p.g)) shown.push(label); };
  request('policy:a'); request('ld:a'); // scope change before first returns
  resolve('policy:a'); resolve('ld:a');
  assert.deepEqual(shown, ['ld:a']);
  request('back:policy:a'); request('forward:ld:a');
  resolve('forward:ld:a'); resolve('back:policy:a');
  assert.deepEqual(shown, ['ld:a', 'forward:ld:a']);
});

const D = load('lib/divisions.ts', { './eventScope': E, './constants': load('lib/constants.ts') });
test('division multiselect supports every nonempty subset and preserves legacy links', () => {
  assert.deepEqual(plain(D.scopeFor({}, true).active), ['ndtceda', 'hspolicy', 'hsld']);
  for (let mask = 1; mask <= 7; mask += 1) {
    const active = D.all.filter((d, i) => mask & (1 << i));
    const divisions = active.join(',');
    const plan = D.scopeFor({ divisions }, true);
    assert.deepEqual(plain(plan.active), plain(active));
    assert.equal(plan.params.contract, 'library-v1');
    assert.equal(plan.params.divisions, divisions);
    assert.deepEqual(plain(E.mergeUrlParams({ search: 'a&b' }, { divisions })), { search: 'a&b', divisions });
  }
  assert.deepEqual(plain(D.selection({ event: 'ld' })), ['hsld']);
  assert.deepEqual(plain(D.selection({ event: 'ld', exclude_division: 'ndtceda' })), ['hsld']);
  assert.deepEqual(plain(D.selection({ event: 'ld', exclude_division: 'hspolicy' })), []);
  assert.deepEqual(plain(D.selection({ exclude_division: 'ndtceda' })), ['hspolicy']);
  assert.deepEqual(plain(D.selection({ event: 'policy' })), ['ndtceda', 'hspolicy']);
  assert.deepEqual(plain(D.selection({ divisions: 'unknown' })), []);
  assert.deepEqual(plain(D.selection({ event: 'ld', divisions: 'ndtceda' })), []);
});
test('division changes replace legacy scope and retain search filters in canonical order', () => {
  const current = { event: 'policy', exclude_division: 'ndtceda', search: 'a&b', exclude_years: '25' };
  const selected = D.selection({ divisions: 'hsld,ndtceda' });
  const next = E.mergeUrlParams(current, { divisions: selected.join(',') }, ['exclude_division', 'event']);
  assert.deepEqual(plain(next), { search: 'a&b', exclude_years: '25', divisions: 'ndtceda,hsld' });
  assert.deepEqual(plain(D.scopeFor(next, true).active), ['ndtceda', 'hsld']);
  assert.deepEqual(plain(D.selection({ divisions: '' })), []);
});

test('unavailable LD stays gated and all divisions support the same filters', () => {
  assert.equal(D.scopeFor({}, false).unavailable, true);
  assert.deepEqual(plain(D.scopeFor({ divisions: 'hsld' }, false).active), []);
  for (const params of [{ exclude_schools: 'Sample' }, { exclude_sides: 'Aff' }, { exclude_years: '26' }, { use_personal: 'true' }]) {
    const plan = D.scopeFor(params, true);
    assert.deepEqual(plain(plan.active), plain(D.all));
    assert.deepEqual(plain(plan.params), { contract: D.contract, divisions: D.all.join(','), ...params });
    assert.equal(D.scopeFor({ ...params, divisions: 'hsld' }, true).active.length, 1);
  }
  const plan = D.scopeFor({ divisions: 'ndtceda,hsld', cite_match: 'a%', exclude_years: '25' }, true);
  assert.equal(plan.params.divisions, 'ndtceda,hsld');
  assert.equal(plan.params.event, undefined);
  assert.equal(plan.params.cite_match, 'a%');
});
test('reject incomplete, mis-scoped, repeated and changed pages', () => {
  const plan = D.scopeFor({}, true);
  const row = { event: 'ld', id: 'shared', occurrence_id: uuid(9), division: 'hsld', year: '26' };
  const payload = { ...ready, contract: D.contract, divisions: [...D.all].sort(), complete: true, snapshot: 's', results: [row], count: 2, cursor: 1 };
  assert.equal(D.readPage(payload, plan, 0).next, 1);
  assert.equal(D.readPage({ ...payload, cursor: 1 }, plan, 1, 's').next, null);
  assert.throws(() => D.readPage({ ...payload, cursor: 1 }, plan, 1, 'old'));
  for (const changes of [{ complete: false }, { divisions: ['hsld'] }, { cursor: 4 }, { cursor: null }, { snapshot: null },
    { results: [{ ...row, event: 'policy' }] }, { results: [row, row], cursor: null }]) {
    assert.throws(() => D.readPage({ ...payload, ...changes }, plan, 0));
  }
});
test('seven filtered division sets retain historical sources and personal opt-in', () => {
  const params = { exclude_years: '26', exclude_schools: 'Other', exclude_sides: 'Neg', use_personal: 'true' };
  const file = 'Example-Test-Aff-Open-R1.docx';
  const url = 'https://api.opencaselist.com/v1/download?path=' + encodeURIComponent(`hsld25/Example/Test/${file}`);
  for (let mask = 1; mask < 8; mask += 1) {
    const selected = D.all.filter((d, i) => mask & (1 << i));
    const plan = D.scopeFor({ ...params, divisions: selected.join(',') }, true);
    const results = selected.map((division, i) => ({
      id: division, event: division === 'hsld' ? 'ld' : 'policy', occurrence_id: uuid(i), division,
      school: 'Example', side: 'A', year: '25', download_url: division === 'hsld' ? url : 'policy.docx',
    }));
    results.push({ id: 'mine', event: 'policy', occurrence_id: uuid(9), source: 'personal' });
    const page = { ...ready, contract: D.contract, divisions: [...selected].sort(), complete: true, results, snapshot: 's', cursor: results.length };
    const parsed = D.readPage(page, plan, 0).results;
    assert.deepEqual(plain(parsed.map((r) => r.division)), [...selected, 'personal']);
    assert.throws(() => D.readPage(page, D.scopeFor({ divisions: selected.join(',') }, true), 0));
    for (const item of parsed.slice(0, -1)) {
      assert.deepEqual([item.school, item.side, item.year], ['Example', 'A', '25']);
      const card = { ...ready, ...item, filename: file, team: 'Test', body: [] };
      assert.equal(E.validateCard(card, item).team, 'Test');
      if (item.event === 'ld') {
        assert.equal(E.validateCard({ ...card, year: '24' }, item), undefined);
        assert.equal(E.validateCard({ ...card, filename: 'different' }, item).school, undefined);
      }
    }
  }
});

test('single school and empty selection keep search, card and paging URLs short', () => {
  const names = Array.from({ length: 774 }, (_, i) => `Example academy ${i}`);
  names[4] = 'North & East, District';
  for (const selected of [[], [names[4]], [names[772]], names.slice(1), names]) {
    const filter = D.schoolFilter(names, selected);
    const url = E.mergeUrlParams({ search: 'example' }, filter);
    assert.deepEqual([...D.selectedSchools(url, names)], selected);
    const plan = D.scopeFor(url, true);
    for (const path of ['/query', '/card']) {
      assert.ok(E.buildApiUrl('https://test.invalid', path, { ...plan.params,
        id: 'a'.repeat(64), occurrence_id: uuid(4), snapshot: 'x'.repeat(64), cursor: 50 }).length < 600);
    }
  }
  assert.equal(D.schoolFilter(names, []).include_schools, '[]');
  assert.equal(D.schoolFilter(names, names.slice(1)).exclude_schools, names[0]);
});

test('api service builds encoded /query and /card URLs (axios stubbed, no network)', () => {
  const calls = [];
  const axios = { get: async (url) => { calls.push(url); return { data: url.includes('/card') ? { id: 'l1' } : { ...ready, results: [], cursor: 5 } }; }, post: async () => { throw new Error('no post'); } };
  const api = load('services/api.ts', { axios: { default: axios, ...axios }, '../lib/eventScope': E }, { NODE_ENV: 'development' });
  return Promise.all([
    assert.rejects(api.search('a', 0, { event: 'all' })),
    assert.rejects(api.getCard({ id: 'x', event: 'ld' })),
    api.search('a&b #c', 0, { event: 'ld', scope_contract: 'ld-v1', exclude_division: 'hspolicy' }).then((r) => {
      assert.equal(E.serverLdFlag(r), true);
      assert.equal(r.cursor, 5);
    }),
    api.getCard({ id: 'l1', occurrence_id: uuid(1), event: 'ld', scope_contract: 'ld-v1', exclude_division: 'ndtceda' }),
  ]).then(() => {
    assert.equal(calls[0], 'http://localhost:5001/query?search=a%26b%20%23c&cursor=0&event=ld&scope_contract=ld-v1&exclude_division=hspolicy');
    assert.equal(calls[1], `http://localhost:5001/card?id=l1&occurrence_id=${uuid(1)}&event=ld&scope_contract=ld-v1&exclude_division=ndtceda`);
    passed += 1;
    console.log(`${passed} event-scope tests passed`);
  }).catch((e) => { console.error(e); process.exit(1); });
});

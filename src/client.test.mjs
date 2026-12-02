import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

async function load(name) {
  const source = await readFile(new URL(`./${name}.ts`, import.meta.url), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  return import(`data:text/javascript,${encodeURIComponent(output)}`);
}

const { makeTeamSession, browserKey, NO_ACCESS, NO_STORAGE, OFFLINE } = await load('team-session');
const { parseRoute, shareLink, appBase } = await load('route');
const { nextOperation } = await load('operation');
const { isCurrentDetail } = await load('detail-requests');

const key = char => char.repeat(64);
const json = (status, body) => new Response(JSON.stringify(body), { status });

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)) };
}

function harness({ teams, storage = memoryStorage(), keys = [key('1'), key('2'), key('3'), key('4')] }) {
  const calls = [];
  const fetch = async (url, init) => {
    const token = init.headers.Authorization.slice(7);
    calls.push({ url, token, headers: init.headers, cache: init.cache });
    const team = teams[token];
    if (typeof team === 'function') return team(url);
    if (!team) return json(401, { error: 'Geen toegang tot dit team.' });
    if (url.endsWith('/api/team')) return json(200, team);
    return json(200, { teamId: team.teamId, teamName: team.teamName, round: null });
  };
  let next = 0;
  const deps = { fetch, storage: () => storage, createKey: () => keys[next++], apiOrigin: '' };
  return { calls, storage, session: token => makeTeamSession(token, deps) };
}

const oc = { teamId: 'online-concepts', teamName: 'Online Concepts' };
const utrecht = { teamId: 'utrecht', teamName: 'Utrecht' };

test('detail requests reject old teams, generations and views', () => {
  assert.equal(isCurrentDetail('a', 3, 'detail', 'a', 3, 'detail'), true);
  assert.equal(isCurrentDetail('b', 2, 'detail', 'a', 2, 'detail'), false);
  assert.equal(isCurrentDetail('a', 3, 'detail', 'a', 1, 'detail'), false);
  assert.equal(isCurrentDetail('a', 3, 'history', 'a', 3, 'detail'), false);
  assert.equal(isCurrentDetail('a', 5, 'history', 'a', 4, 'history'), false);
});

test('team and admin links of one team share a browser identity', async () => {
  const h = harness({ teams: { team: { ...utrecht, isAdmin: false }, admin: { ...utrecht, isAdmin: true } } });
  await h.session('team').request('/api/round', AbortSignal.timeout(1000));
  await h.session('admin').request('/api/round', AbortSignal.timeout(1000));
  const rounds = h.calls.filter(call => call.url === '/api/round');
  assert.equal(rounds.length, 2);
  assert.equal(rounds[0].headers['X-Participant-Key'], rounds[1].headers['X-Participant-Key']);
  assert.equal(rounds[0].headers['X-Starter-Key'], rounds[1].headers['X-Starter-Key']);
  assert.equal(h.storage.data.get('lunchkiezer:utrecht:participant'), key('1'));
});

test('different teams never share or migrate an identity', async () => {
  const storage = memoryStorage({ 'lunchkiezer:utrecht-team:participant': key('a'), 'lunchkiezer:utrecht-team:starter': key('b') });
  const h = harness({ storage, teams: { 'utrecht-team': { ...utrecht, isAdmin: false }, oc: { ...oc, isAdmin: false } } });
  await h.session('utrecht-team').request('/api/round', AbortSignal.timeout(1000));
  await h.session('oc').request('/api/round', AbortSignal.timeout(1000));
  const [u, o] = h.calls.filter(call => call.url === '/api/round');
  assert.notEqual(u.headers['X-Participant-Key'], key('a'));
  assert.notEqual(u.headers['X-Participant-Key'], o.headers['X-Participant-Key']);
  assert.notEqual(u.headers['X-Starter-Key'], o.headers['X-Starter-Key']);
});

test('team keys are reused without migrating old per-token keys', () => {
  const existing = memoryStorage({ 'lunchkiezer:online-concepts:participant': key('a'), 'lunchkiezer:tok:participant': key('b') });
  assert.equal(browserKey(existing, () => key('9'), 'online-concepts', 'participant'), key('a'));
  const legacy = memoryStorage({ 'lunchkiezer:tok:starter': key('c') });
  assert.equal(browserKey(legacy, () => key('9'), 'online-concepts', 'starter'), key('9'));
  assert.equal(legacy.data.get('lunchkiezer:tok:starter'), key('c'));
  const invalid = memoryStorage({ 'lunchkiezer:online-concepts:starter': 'nope' });
  assert.equal(browserKey(invalid, () => key('9'), 'online-concepts', 'starter'), key('9'));
});

test('team context resolves before storage and reports blocked storage', async () => {
  const blocked = () => { throw new DOMException('denied', 'SecurityError'); };
  const calls = [];
  const session = makeTeamSession('team', {
    fetch: async (url, init) => { calls.push({ url, init }); return json(200, { ...utrecht, isAdmin: false }); },
    storage: blocked, createKey: () => key('1'), apiOrigin: '',
  });
  assert.deepEqual(await session.context(), { ...utrecht, isAdmin: false });
  assert.deepEqual(await session.request('/api/round', AbortSignal.timeout(1000)), { error: NO_STORAGE, retryable: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/team');
  assert.equal(calls[0].init.cache, 'no-store');
  assert.equal(calls[0].init.headers['X-Participant-Key'], undefined);
});

test('history checks the team and loads without browser storage or identity headers', async () => {
  const calls = [];
  const session = makeTeamSession('team', {
    fetch: async (url, init) => {
      calls.push({ url, init });
      return url.endsWith('/api/team') ? json(200, { ...utrecht, isAdmin: false }) : json(200, { entries: [], nextCursor: null });
    },
    storage: () => { throw new DOMException('denied', 'SecurityError'); },
    createKey: () => { throw new Error('unexpected identity'); }, apiOrigin: '',
  });
  assert.ok('error' in await session.history('online-concepts', null, AbortSignal.timeout(1000)));
  assert.deepEqual(await session.history('utrecht', '2026-01-01', AbortSignal.timeout(1000)), { data: { entries: [], nextCursor: null } });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, '/api/history?before=2026-01-01');
  assert.deepEqual(calls[1].init.headers, { Authorization: 'Bearer team' });
  assert.equal(calls[1].init.cache, 'no-store');
});

test('concurrent requests share one lookup; failed lookups are retried', async () => {
  let attempts = 0;
  const h = harness({ teams: { team: url => {
    if (url.endsWith('/api/team')) return ++attempts === 1 ? Promise.reject(new TypeError('Failed to fetch')) : json(200, { ...utrecht, isAdmin: false });
    return json(200, { ...utrecht, round: null });
  } } });
  const session = h.session('team');
  const first = await Promise.all([session.request('/api/round', AbortSignal.timeout(1000)), session.request('/api/history', AbortSignal.timeout(1000))]);
  assert.deepEqual(first, [{ error: OFFLINE, retryable: true }, { error: OFFLINE, retryable: true }]);
  assert.equal(attempts, 1);
  await Promise.all([session.request('/api/round', AbortSignal.timeout(1000)), session.request('/api/history', AbortSignal.timeout(1000))]);
  assert.equal(attempts, 2);
  assert.equal(h.calls.filter(call => call.url !== '/api/team').length, 2);
});

test('unknown links and revoked links lose access', async () => {
  const h = harness({ teams: {} });
  assert.deepEqual(await h.session('bad').request('/api/round', AbortSignal.timeout(1000)), { error: NO_ACCESS, retryable: false });
  assert.equal(h.storage.data.size, 0);
  let revoked = false;
  const r = harness({ teams: { team: url => url.endsWith('/api/team') ? json(200, { ...utrecht, isAdmin: false })
    : revoked ? json(401, { error: 'x' }) : json(200, { ...utrecht }) } });
  const session = r.session('team');
  await session.request('/api/round', AbortSignal.timeout(1000));
  revoked = true;
  assert.deepEqual(await session.request('/api/round', AbortSignal.timeout(1000)), { error: NO_ACCESS, retryable: false });
  revoked = false;
  await session.request('/api/round', AbortSignal.timeout(1000));
  assert.equal(r.calls.filter(call => call.url === '/api/team').length, 2);
});

test('a round for another team than the resolved one is rejected', async () => {
  const h = harness({ teams: { team: url => url.endsWith('/api/team') ? json(200, { ...utrecht, isAdmin: false }) : json(200, { ...oc }) } });
  const outcome = await h.session('team').request('/api/round', AbortSignal.timeout(1000));
  assert.equal(outcome.retryable, true);
  assert.ok('error' in outcome);
});

test('central route is distinct and share links use the own origin and path', () => {
  assert.deepEqual(parseRoute('#beheer/abc'), { kind: 'central', token: 'abc' });
  assert.deepEqual(parseRoute('#abc'), { kind: 'team', token: 'abc' });
  assert.deepEqual(parseRoute(''), { kind: 'team', token: '' });
  const base = appBase({ origin: 'https://lunch.example', pathname: '/app/' });
  assert.equal(shareLink(base, 'tok'), 'https://lunch.example/app/#tok');
});

test('retrying a failed create keeps its operation ID; a new name or create gets a new one', () => {
  const first = nextOperation(null, 'Utrecht', 'op-1');
  assert.deepEqual(first, { name: 'Utrecht', operationId: 'op-1' });
  assert.equal(nextOperation(first, 'Utrecht', 'op-2'), first);
  assert.deepEqual(nextOperation(first, 'Amsterdam', 'op-3'), { name: 'Amsterdam', operationId: 'op-3' });
  assert.deepEqual(nextOperation(null, 'Utrecht', 'op-4'), { name: 'Utrecht', operationId: 'op-4' });
});

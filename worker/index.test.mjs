import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { Miniflare } from 'miniflare';

const source = await readFile(new URL('./index.ts', import.meta.url), 'utf8');
const script = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const initial = await readFile(new URL('./migrations/0001_initial.sql', import.meta.url), 'utf8');
const weekly = await readFile(new URL('./migrations/0002_weekly.sql', import.meta.url), 'utf8');
const multiteam = await readFile(new URL('./migrations/0003_multiteam.sql', import.meta.url), 'utf8');
const key = char => char.repeat(64);
const alice = { participant: key('a'), starter: key('b') };
const bob = { participant: key('c'), starter: key('d') };
const carol = { participant: key('e'), starter: key('f') };

async function fixture(t, { migrate = true, admin = 'admin-token', bindings = {} } = {}) {
  const mf = new Miniflare({ modules: true, script, compatibilityDate: '2026-01-01',
    d1Databases: ['DB'], bindings: { TEAM_TOKEN: 'team-token', ADMIN_TOKEN: admin, CENTRAL_TOKEN: key('1'), CREDENTIAL_KEY: key('2'), FRONTEND_ORIGIN: 'https://lunch.example', ...bindings } });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB');
  await db.batch(initial.split(';').map(s => s.trim()).filter(Boolean).map(s => db.prepare(s)));
  async function upgrade() {
    const [tables, trigger] = weekly.split('CREATE TRIGGER');
    await db.batch([...tables.split(';').map(s => s.trim()).filter(Boolean), `CREATE TRIGGER${trigger}`].map(s => db.prepare(s)));
    await db.batch(multiteam.split(';').map(s => s.trim()).filter(Boolean).map(s => db.prepare(s)));
  }
  if (migrate) await upgrade();
  async function request(identity = alice, body, token = 'team-token', path = '/api/round', extra = {}) {
    const response = await mf.dispatchFetch(`http://localhost${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${token}`, 'X-Participant-Key': identity.participant,
        'X-Starter-Key': identity.starter, 'Content-Type': 'application/json', ...extra },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json(), headers: response.headers };
  }
  async function action(identity, action, data = {}, token) { return request(identity, { action, ...data }, token); }
  async function setup() {
    const started = await action(alice, 'start');
    assert.equal(started.status, 200);
    const roundId = started.body.round.id;
    assert.equal((await action(alice, 'join', { roundId, name: 'Alice' })).status, 200);
    for (const name of ['A', 'B', 'C']) assert.equal((await action(alice, 'propose', { roundId, placeId: name, name })).status, 200);
    return roundId;
  }
  return { request, action, setup, upgrade, db, mf };
}

test('access, settings, CORS and colliding secrets', async t => {
  const { request, action, mf } = await fixture(t);
  assert.equal((await request(alice, undefined, 'bad')).status, 401);
  assert.equal((await action(alice, 'setLunchDays', { days: [1] })).status, 403);
  assert.equal((await action(alice, 'setLunchDays', { days: [1, 1] }, 'admin-token')).status, 400);
  assert.equal((await action(alice, 'setLunchDays', { days: [0] }, 'admin-token')).status, 400);
  const saved = await action(alice, 'setLunchDays', { days: [7, 2] }, 'admin-token');
  assert.deepEqual(saved.body.fixedDays, [2, 7]);
  assert.equal(saved.body.isAdmin, true);
  assert.deepEqual((await request()).body.fixedDays, [2, 7]);
  assert.deepEqual((await action(alice, 'setLunchDays', { days: [] }, 'admin-token')).body.fixedDays, []);
  const allowed = await request(alice, undefined, 'team-token', '/api/history', { Origin: 'https://lunch.example' });
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://lunch.example');
  assert.equal(allowed.headers.get('cache-control'), 'no-store');
  assert.equal((await request(alice, undefined, 'team-token', '/api/history', { Origin: 'https://other.example' })).headers.get('access-control-allow-origin'), null);
  assert.equal((await mf.dispatchFetch('http://localhost/api/history', { method: 'OPTIONS', headers: { Origin: 'https://lunch.example' } })).status, 204);
  const collision = await fixture(t, { admin: 'team-token' });
  assert.equal((await collision.request()).body.isAdmin, false);
  assert.equal((await collision.action(alice, 'setLunchDays', { days: [1] })).status, 403);
});

test('retrying a lost start or proposal response preserves the round and place', async t => {
  const { action, setup } = await fixture(t);
  const roundId = await setup();
  const restarted = await action(alice, 'start');
  assert.equal(restarted.status, 200);
  assert.equal(restarted.body.round.id, roundId);
  assert.equal(restarted.body.round.isStarter, true);
  assert.equal((await action(bob, 'start')).status, 409);
  const proposal = await action(alice, 'propose', { roundId, placeId: 'A', name: 'A' });
  assert.equal(proposal.status, 200);
  assert.deepEqual(proposal.body.round.places.map(place => place.id), ['A', 'B', 'C']);
  assert.equal((await action(alice, 'propose', { roundId, placeId: 'A', name: 'Different' })).status, 409);
});

test('decision freezes finalists, carries votes, and requires a unique leader', async t => {
  const { request, action, setup } = await fixture(t);
  const roundId = await setup();
  for (const [person, name, placeId] of [[alice, 'Alice', 'A'], [bob, 'Bob', 'B'], [carol, 'Carol', 'C']]) {
    assert.equal((await action(person, 'join', { roundId, name })).status, 200);
    assert.equal((await action(person, 'vote', { roundId, placeId, phase: 'open' })).status, 200);
  }
  const dave = { participant: key('1'), starter: key('2') }, eve = { participant: key('3'), starter: key('4') };
  for (const [person, name, placeId] of [[dave, 'Dave', 'A'], [eve, 'Eve', 'B']]) {
    await action(person, 'join', { roundId, name });
    await action(person, 'vote', { roundId, placeId, phase: 'open' });
  }
  const starterBefore = (await request(alice)).body.round;
  const voterBefore = (await request(bob)).body.round;
  const adminBefore = (await request(bob, undefined, 'admin-token')).body.round;
  assert.equal(starterBefore.votesReceived, 5);
  assert.equal(adminBefore.votesReceived, 5);
  assert.equal(voterBefore.votesReceived, null);
  assert.equal(voterBefore.participantCount, null);
  for (const round of [starterBefore, voterBefore, adminBefore]) {
    assert.equal(round.decisionStanding, null);
    assert.equal(round.result, null);
    assert.deepEqual(round.places, [{ id: 'A', name: 'A' }, { id: 'B', name: 'B' }, { id: 'C', name: 'C' }]);
  }
  const closed = await action(bob, 'close', { roundId, phase: 'open' }, 'admin-token');
  assert.equal(closed.status, 200);
  assert.equal(closed.body.round.phase, 'decision');
  assert.equal(closed.body.round.isStarter, false);
  assert.equal(closed.body.round.canClose, false);
  assert.deepEqual(closed.body.round.places.map(p => p.id), ['A', 'B']);
  const tiedStanding = [{ id: 'A', name: 'A', votes: 2 }, { id: 'B', name: 'B', votes: 2 }];
  assert.deepEqual(closed.body.round.decisionStanding, tiedStanding);
  assert.equal(closed.body.round.votesReceived, null);
  assert.equal(closed.body.round.participantCount, null);
  assert.deepEqual((await request(bob)).body.round.decisionStanding, tiedStanding);
  assert.equal((await request(carol)).body.round.ownVote, null);
  assert.equal((await request(alice)).body.round.ownVote, 'A');
  assert.equal((await action(alice, 'resolve', { roundId, placeId: 'A' })).status, 400);
  assert.equal((await action(bob, 'resolve', { roundId, placeId: 'A' })).status, 400);
  assert.equal((await action(bob, 'resolve', { roundId, placeId: 'A' }, 'admin-token')).status, 400);
  assert.equal((await action(alice, 'close', { roundId, phase: 'decision' })).status, 409);
  assert.equal((await action(alice, 'close', { roundId, phase: 'open' })).status, 409);
  assert.equal((await action(carol, 'vote', { roundId, placeId: 'A', phase: 'open' })).status, 409);
  assert.equal((await action(carol, 'vote', { roundId, placeId: 'C', phase: 'decision' })).status, 409);
  assert.equal((await action(carol, 'propose', { roundId, placeId: 'D', name: 'D' })).status, 409);
  const newcomer = { participant: key('5'), starter: key('6') };
  const beforeJoining = (await request(newcomer)).body.round;
  assert.deepEqual(beforeJoining.places.map(p => p.id), ['A', 'B']);
  assert.equal(beforeJoining.decisionStanding, null);
  assert.equal((await action(newcomer, 'join', { roundId, name: 'New' })).status, 200);
  assert.deepEqual((await request(newcomer)).body.round.decisionStanding, tiedStanding);
  assert.equal((await action(carol, 'vote', { roundId, placeId: 'A', phase: 'decision' })).status, 200);
  assert.equal((await request(alice)).body.round.canClose, true);
  assert.equal((await request(bob)).body.round.canClose, false);
  const results = await Promise.all([action(alice, 'close', { roundId, phase: 'decision' }), action(bob, 'close', { roundId, phase: 'decision' }, 'admin-token')]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const round = (await request()).body.round;
  assert.equal(round.result.winnerId, 'A');
  assert.equal(round.result.decidedInRunoff, true);
  assert.equal(round.decisionStanding, null);
  assert.equal(round.votesReceived, null);
  assert.deepEqual(round.result.totals.map(p => [p.id, p.votes]), [['A', 3], ['B', 2]]);
});

test('admin can participate or close without joining, while starter keeps close access', async t => {
  const { action, request, setup } = await fixture(t);
  const roundId = await setup();
  assert.equal((await action(bob, 'close', { roundId, phase: 'open' }, 'admin-token')).status, 409);
  assert.equal((await action(alice, 'close', { roundId, phase: 'open' })).status, 409);
  assert.equal((await action(bob, 'join', { roundId, name: 'Bob' }, 'admin-token')).status, 200);
  assert.equal((await action(bob, 'vote', { roundId, phase: 'open', placeId: 'A' }, 'admin-token')).status, 200);
  for (const { body: { round } } of [await request(alice), await request(carol, undefined, 'admin-token')]) {
    assert.equal(round.canClose, true);
    assert.equal(round.votesReceived, 1);
    assert.equal(round.participantCount, 2);
  }
  assert.equal((await action(carol, 'close', { roundId, phase: 'open' }, 'admin-token')).status, 200);
  const result = (await request(alice)).body.round;
  assert.equal(result.isStarter, true);
  assert.equal(result.canClose, false);
  assert.equal(result.participantCount, null);
  assert.equal(result.result.decidedInRunoff, false);
  assert.deepEqual(result.result.totals.map(p => [p.id, p.votes]), [['A', 1], ['B', 0], ['C', 0]]);
});

test('only the starter or admin can restart; retries leave the replacement intact', async t => {
  const { action, request, setup, db } = await fixture(t);
  const roundId = await setup();
  await action(bob, 'join', { roundId, name: 'Bob' });
  await action(alice, 'vote', { roundId, phase: 'open', placeId: 'A' });
  await action(bob, 'vote', { roundId, phase: 'open', placeId: 'B' });
  assert.equal((await action(alice, 'close', { roundId, phase: 'open' })).body.round.phase, 'decision');
  assert.equal((await action(bob, 'restart', { roundId })).status, 409);
  assert.equal((await request()).body.round.phase, 'decision');

  const restarted = await action(carol, 'restart', { roundId }, 'admin-token');
  assert.equal(restarted.status, 200);
  const fresh = restarted.body.round;
  assert.notEqual(fresh.id, roundId);
  assert.equal(fresh.phase, 'open');
  assert.deepEqual(fresh.places, []);
  assert.equal(fresh.votesReceived, 0);
  assert.equal(fresh.participantCount, 0);
  assert.equal(fresh.decisionStanding, null);
  const starter = (await request(alice)).body.round;
  assert.equal(starter.isStarter, true);
  assert.equal(starter.ownName, null);
  assert.equal(starter.ownVote, null);
  assert.equal((await request(bob)).body.round.ownName, null);
  assert.equal(await db.prepare('SELECT COUNT(*) AS count FROM finalists WHERE round_id = ?').bind(roundId).first('count'), 0);
  assert.equal((await action(bob, 'vote', { roundId, phase: 'decision', placeId: 'A' })).status, 409);
  assert.equal((await action(alice, 'join', { roundId: fresh.id, name: 'Alice' })).status, 200);
  assert.equal((await action(bob, 'restart', { roundId })).status, 409);
  const retried = await action(alice, 'restart', { roundId });
  assert.equal(retried.status, 200);
  assert.equal(retried.body.round.id, fresh.id);
  assert.equal(retried.body.round.ownName, 'Alice');

  const next = await action(alice, 'restart', { roundId: fresh.id });
  assert.equal(next.status, 200);
  assert.notEqual(next.body.round.id, fresh.id);
  assert.equal((await action(alice, 'restart', { roundId })).status, 409);
});

test('restart and close cannot both replace an unfinished round', async t => {
  const { action, request, setup } = await fixture(t);
  const roundId = await setup();
  assert.equal((await action(alice, 'vote', { roundId, phase: 'open', placeId: 'A' })).status, 200);
  const [restart, close] = await Promise.all([
    action(carol, 'restart', { roundId, phase: 'open' }, 'admin-token'),
    action(alice, 'close', { roundId, phase: 'open' }),
  ]);
  assert.deepEqual([restart.status, close.status].sort(), [200, 409]);
  const current = (await request()).body.round;
  if (close.status === 200) {
    assert.equal(current.id, roundId);
    assert.equal(current.result.winnerId, 'A');
  } else {
    assert.notEqual(current.id, roundId);
    assert.equal(current.phase, 'open');
    assert.deepEqual(current.places, []);
  }
});

test('a confirmed result restart removes only that result; stale and unauthorized requests cannot remove it', async t => {
  const { action, request, setup, db } = await fixture(t);
  const history = () => request(alice, undefined, 'team-token', '/api/history');
  await db.batch([
    db.prepare(`INSERT INTO rounds (id, team_id, date, starter_key_hash, phase, winner_id)
      VALUES ('previous', 'online-concepts', '2025-11-18', 'old-starter', 'result', 'old-place')`),
    db.prepare(`INSERT INTO places (round_id, id, name) VALUES ('previous', 'old-place', 'Previous winner')`),
  ]);
  const previous = { date: '2025-11-18', placeName: 'Previous winner' };
  const roundId = await setup();
  assert.equal((await action(alice, 'vote', { roundId, phase: 'open', placeId: 'A' })).status, 200);
  assert.equal((await action(bob, 'join', { roundId, name: 'Bob' })).status, 200);
  assert.equal((await action(bob, 'vote', { roundId, phase: 'open', placeId: 'B' })).status, 200);
  assert.equal((await action(alice, 'close', { roundId, phase: 'open' })).body.round.phase, 'decision');
  assert.equal((await action(bob, 'vote', { roundId, phase: 'decision', placeId: 'A' })).status, 200);
  const closed = await action(alice, 'close', { roundId, phase: 'decision' });
  assert.equal(closed.status, 200);
  assert.equal(closed.body.round.result.decidedInRunoff, true);
  for (const phase of [undefined, 'open', 'decision']) {
    assert.equal((await action(carol, 'restart', { roundId, phase }, 'admin-token')).status, 409);
  }
  assert.equal((await action(bob, 'restart', { roundId, phase: 'result' })).status, 409);
  assert.deepEqual((await request()).body.round, closed.body.round);
  assert.deepEqual((await history()).body.entries, [{ date: closed.body.date, placeName: 'A' }, previous]);

  const restarted = await action(carol, 'restart', { roundId, phase: 'result' }, 'admin-token');
  assert.equal(restarted.status, 200);
  const fresh = restarted.body.round;
  assert.notEqual(fresh.id, roundId);
  assert.equal(fresh.phase, 'open');
  assert.equal(fresh.result, null);
  assert.equal(fresh.participantCount, 0);
  assert.deepEqual(fresh.places, []);
  assert.equal((await request(alice)).body.round.isStarter, true);
  assert.equal((await request(alice)).body.round.ownName, null);
  assert.equal(await db.prepare('SELECT COUNT(*) AS count FROM finalists WHERE round_id = ?').bind(roundId).first('count'), 0);
  assert.deepEqual((await history()).body.entries, [previous]);

  assert.equal((await action(alice, 'join', { roundId: fresh.id, name: 'Alice' })).status, 200);
  assert.equal((await action(alice, 'propose', { roundId: fresh.id, placeId: 'C', name: 'C' })).status, 200);
  assert.equal((await action(alice, 'vote', { roundId: fresh.id, phase: 'open', placeId: 'C' })).status, 200);
  assert.equal((await action(alice, 'close', { roundId: fresh.id, phase: 'open' })).status, 200);
  for (const phase of [null, 'tie', 0]) {
    assert.equal((await action(alice, 'restart', { roundId, phase })).status, 400);
  }
  const retry = await action(alice, 'restart', { roundId, phase: 'result' });
  assert.equal(retry.status, 200);
  assert.equal(retry.body.round.id, fresh.id);
  assert.equal(retry.body.round.result.winnerId, 'C');
  assert.deepEqual((await history()).body.entries, [{ date: closed.body.date, placeName: 'C' }, previous]);
});

test('stale vote racing close cannot cross phase', async t => {
  const { action, setup, request } = await fixture(t);
  const roundId = await setup();
  await action(bob, 'join', { roundId, name: 'Bob' });
  await action(alice, 'vote', { roundId, placeId: 'A', phase: 'open' });
  const [vote, close] = await Promise.all([action(bob, 'vote', { roundId, placeId: 'B', phase: 'open' }), action(alice, 'close', { roundId, phase: 'open' })]);
  assert.equal(close.status, 200);
  const round = (await request()).body.round;
  if (vote.status === 200) assert.equal(round.phase, 'decision');
  else { assert.equal(vote.status, 409); assert.equal(round.result.winnerId, 'A'); }
});

test('decision vote racing close is counted or rejected without changing the winner afterward', async t => {
  const { action, setup, request } = await fixture(t);
  const roundId = await setup();
  await action(bob, 'join', { roundId, name: 'Bob' });
  await action(carol, 'join', { roundId, name: 'Carol' });
  await action(alice, 'vote', { roundId, placeId: 'A', phase: 'open' });
  await action(bob, 'vote', { roundId, placeId: 'B', phase: 'open' });
  await action(alice, 'close', { roundId, phase: 'open' });
  await action(carol, 'vote', { roundId, placeId: 'A', phase: 'decision' });
  const [vote, close] = await Promise.all([
    action(carol, 'vote', { roundId, placeId: 'B', phase: 'decision' }),
    action(alice, 'close', { roundId, phase: 'decision' }),
  ]);
  assert.ok([200, 409].includes(vote.status));
  assert.equal(close.status, 200);
  const round = (await request()).body.round;
  assert.equal(round.phase, 'result');
  assert.equal(round.result.winnerId, vote.status === 200 ? 'B' : 'A');
  assert.equal((await action(alice, 'close', { roundId, phase: 'decision' })).status, 409);
});

test('migration preserves finalized data and backfills only existing ties', async t => {
  const { db, upgrade } = await fixture(t, { migrate: false });
  await db.batch([
    db.prepare("INSERT INTO rounds (id,team_id,date,starter_key_hash,phase,winner_id,decided_by_starter) VALUES ('old','online-concepts','2025-01-01','s','result','A',1),('tie','online-concepts','2025-01-02','s','tie',NULL,0)"),
    db.prepare("INSERT INTO places VALUES ('old','A','Old'),('tie','A','A'),('tie','B','B'),('tie','C','C')"),
    db.prepare("INSERT INTO participants VALUES ('tie','1','1'),('tie','2','2'),('tie','3','3'),('tie','4','4'),('tie','5','5')"),
    db.prepare("INSERT INTO votes VALUES ('tie','1','A'),('tie','2','A'),('tie','3','B'),('tie','4','B'),('tie','5','C')"),
  ]);
  await upgrade();
  assert.deepEqual((await db.prepare('SELECT * FROM finalists ORDER BY place_id').all()).results.map(r => r.place_id), ['A', 'B']);
  const old = await db.prepare("SELECT phase,winner_id,decided_by_starter,decided_in_runoff FROM rounds WHERE id='old'").first();
  assert.deepEqual(old, { phase: 'result', winner_id: 'A', decided_by_starter: 1, decided_in_runoff: 0 });
});

test('history is team-scoped, finalized-only, exclusive and paginated', async t => {
  const { db, request } = await fixture(t);
  for (let day = 1; day <= 25; day++) {
    const date = `2025-01-${String(day).padStart(2, '0')}`;
    await db.batch([db.prepare('INSERT INTO rounds (id,team_id,date,starter_key_hash,phase,winner_id) VALUES (?, ?, ?, ?, ?, ?)').bind(date, 'online-concepts', date, 's', 'result', 'A'), db.prepare('INSERT INTO places VALUES (?, ?, ?)').bind(date, 'A', `Place ${day}`)]);
  }
  await db.prepare("INSERT INTO rounds (id,team_id,date,starter_key_hash,phase) VALUES ('open','online-concepts','2025-02-01','s','open'),('tie','online-concepts','2025-02-02','s','tie')").run();
  const first = await request(alice, undefined, 'team-token', '/api/history');
  assert.equal(first.body.entries.length, 20);
  assert.equal(first.body.entries[0].date, '2025-01-25');
  assert.equal(first.body.nextCursor, '2025-01-06');
  const next = await request(alice, undefined, 'admin-token', `/api/history?before=${first.body.nextCursor}`);
  assert.deepEqual(next.body.entries.map(e => e.date), ['2025-01-05', '2025-01-04', '2025-01-03', '2025-01-02', '2025-01-01']);
  assert.equal(next.body.nextCursor, null);
  assert.equal((await request(alice, undefined, 'team-token', '/api/history?before=2025-02-30')).status, 400);
});

test('central creation is idempotent and credentials are unique, encrypted and recoverable', async t => {
  const { request, db } = await fixture(t);
  const create = (name, operationId) => request(alice, { name, operationId }, key('1'), '/api/central/teams');
  const [first, retry] = await Promise.all([create('Team A', 'operation-a'), create('Team A', 'operation-a')]);
  assert.equal(first.status, 200);
  assert.deepEqual(retry.body, first.body);
  assert.equal((await create('Other name', 'operation-a')).status, 409);
  const second = await create('Team B', 'operation-b');
  assert.equal(second.status, 200);
  const list = await request(alice, undefined, key('1'), '/api/central/teams');
  assert.equal(list.headers.get('cache-control'), 'no-store');
  const legacy = list.body.teams.find(team => team.teamId === 'online-concepts');
  assert.equal(legacy.teamToken, 'team-token');
  assert.equal(legacy.adminToken, 'admin-token');
  const teamA = list.body.teams.find(team => team.teamId === first.body.teamId);
  const teamB = list.body.teams.find(team => team.teamId === second.body.teamId);
  const tokens = [teamA.teamToken, teamA.adminToken, teamB.teamToken, teamB.adminToken];
  assert.equal(new Set(tokens).size, 4);
  for (const token of tokens) assert.match(token, /^[a-f0-9]{64}$/);
  const rows = (await db.prepare('SELECT * FROM team_credentials').all()).results;
  assert.equal(rows.length, 4);
  for (const token of tokens) assert.ok(!JSON.stringify(rows).includes(token));
  assert.deepEqual((await request(alice, undefined, key('1'), '/api/central/teams')).body, list.body);
  assert.equal((await request(alice, undefined, teamA.teamToken, '/api/central/teams')).status, 401);
  assert.equal((await request(alice, undefined, key('1'), '/api/team')).status, 401);
  const context = await request({}, undefined, teamA.adminToken, '/api/team');
  assert.deepEqual(context.body, { teamId: teamA.teamId, teamName: 'Team A', isAdmin: true });
  assert.equal((await request({}, undefined, teamA.teamToken, '/api/team')).body.isAdmin, false);
});

test('credentials survive a Worker restart with the same database and key', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'lunchkiezer-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const options = { modules: true, script, compatibilityDate: '2026-01-01', d1Databases: ['DB'], d1Persist: dir,
    bindings: { TEAM_TOKEN: 'team-token', ADMIN_TOKEN: 'admin-token', CENTRAL_TOKEN: key('1'), CREDENTIAL_KEY: key('2') } };
  let mf = new Miniflare(options);
  const db = await mf.getD1Database('DB');
  await db.batch(initial.split(';').map(s => s.trim()).filter(Boolean).map(s => db.prepare(s)));
  const [tables, trigger] = weekly.split('CREATE TRIGGER');
  await db.batch([...tables.split(';').map(s => s.trim()).filter(Boolean), `CREATE TRIGGER${trigger}`].map(s => db.prepare(s)));
  await db.batch(multiteam.split(';').map(s => s.trim()).filter(Boolean).map(s => db.prepare(s)));
  const call = (worker, body) => worker.dispatchFetch('http://localhost/api/central/teams', {
    method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${key('1')}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert.equal((await call(mf, { name: 'Persistent', operationId: 'persist' })).status, 200);
  const before = await (await call(mf)).json();
  await mf.dispose();
  mf = new Miniflare(options);
  t.after(() => mf.dispose());
  assert.deepEqual(await (await call(mf)).json(), before);
  const token = before.teams.find(team => team.teamName === 'Persistent').teamToken;
  assert.equal((await mf.dispatchFetch('http://localhost/api/team', { headers: { Authorization: `Bearer ${token}` } })).status, 200);
});

test('central configuration fails closed without blocking legacy credentials', async t => {
  for (const bindings of [
    { CENTRAL_TOKEN: '' }, { CENTRAL_TOKEN: 'short' }, { CREDENTIAL_KEY: '' }, { CREDENTIAL_KEY: 'bad' },
    { CENTRAL_TOKEN: 'team-token' }, { CENTRAL_TOKEN: 'admin-token' }, { CENTRAL_TOKEN: key('2') },
  ]) {
    const { request } = await fixture(t, { bindings });
    const central = await request(alice, undefined, bindings.CENTRAL_TOKEN || key('1'), '/api/central/teams');
    assert.equal(central.status, 401);
    assert.equal(central.headers.get('cache-control'), 'no-store');
    assert.equal((await request()).status, 200);
    assert.equal((await request(alice, undefined, 'admin-token')).body.isAdmin, true);
  }
  const same = key('3');
  const collision = await fixture(t, { bindings: { TEAM_TOKEN: same, CENTRAL_TOKEN: same } });
  assert.equal((await collision.request(alice, undefined, same, '/api/central/teams')).status, 401);
  assert.equal((await collision.request(alice, undefined, same, '/api/team')).body.isAdmin, false);
});

test('wrong but well-formed encryption key cannot create teams or reveal credentials', async t => {
  const first = await fixture(t);
  await first.request(alice, { name: 'A', operationId: 'a' }, key('1'), '/api/central/teams');
  const other = await fixture(t, { bindings: { CREDENTIAL_KEY: key('3') } });
  const check = await first.db.prepare('SELECT * FROM credential_key_check').first();
  await other.db.prepare('INSERT INTO credential_key_check VALUES (?, ?, ?)').bind(check.id, check.iv, check.ciphertext).run();
  assert.equal((await other.request(alice, undefined, key('1'), '/api/central/teams')).status, 401);
  assert.equal((await other.request(alice, { name: 'B', operationId: 'b' }, key('1'), '/api/central/teams')).status, 401);
  assert.equal((await other.request()).status, 200);
  assert.equal(await other.db.prepare('SELECT COUNT(*) AS n FROM teams').first('n'), 1);
});

test('team credentials isolate every round action, identity, days and history', async t => {
  const { request, action, db } = await fixture(t);
  await request(alice, { name: 'Team A', operationId: 'a' }, key('1'), '/api/central/teams');
  const list = (await request(alice, undefined, key('1'), '/api/central/teams')).body.teams;
  const team = list.find(item => item.teamName === 'Team A');
  const legacyRound = (await action(alice, 'start')).body.round.id;
  await action(alice, 'join', { roundId: legacyRound, name: 'Alice' });
  await action(alice, 'propose', { roundId: legacyRound, placeId: 'p', name: 'Place' });
  await action(alice, 'vote', { roundId: legacyRound, placeId: 'p', phase: 'open' });
  assert.equal((await request(alice, undefined, team.teamToken)).body.round, null);
  assert.equal((await action(alice, 'setLunchDays', { days: [2] }, team.adminToken)).status, 200);
  assert.deepEqual((await request()).body.fixedDays, []);
  assert.equal((await action(alice, 'setLunchDays', { days: [3] }, team.teamToken)).status, 403);
  for (const [name, data] of [
    ['join', { name: 'X' }], ['propose', { name: 'X', placeId: 'x' }],
    ['vote', { placeId: 'p', phase: 'open' }], ['close', { phase: 'open' }], ['restart', { phase: 'open' }],
  ]) assert.equal((await action(alice, name, { roundId: legacyRound, ...data }, team.adminToken)).status, 409);
  const newRound = (await action(alice, 'start', {}, team.teamToken)).body.round;
  assert.notEqual(newRound.id, legacyRound);
  assert.equal(newRound.ownName, null);
  assert.equal(newRound.isStarter, true);
  assert.equal((await action(alice, 'join', { roundId: newRound.id, name: 'Other' }, team.teamToken)).status, 200);
  assert.equal((await request()).body.round.ownName, 'Alice');
  assert.equal((await action(alice, 'close', { roundId: legacyRound, phase: 'open' })).status, 200);
  assert.equal((await request(alice, undefined, team.teamToken, '/api/history')).body.entries.length, 0);
  assert.equal((await request(alice, undefined, 'team-token', '/api/history')).body.entries.length, 1);
  assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM rounds').first('n'), 2);
});

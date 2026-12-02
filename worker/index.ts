interface Env {
  DB: D1Database;
  TEAM_TOKEN: string;
  ADMIN_TOKEN?: string;
  CENTRAL_TOKEN?: string;
  CREDENTIAL_KEY?: string;
  FRONTEND_ORIGIN?: string;
}

type Phase = 'open' | 'tie' | 'result';
type RoundRow = { id: string; phase: Phase; winner_id: string | null; decided_by_starter: number; decided_in_runoff: number; is_starter: number; own_name: string | null; own_vote: string | null; participant_count: number };
type PlaceRow = { id: string; name: string; votes: number };

const TEAM_ID = 'online-concepts';
const KEY_PATTERN = /^[a-f0-9]{64}$/;
const ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const encoder = new TextEncoder();

async function hash(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

type TeamAuth = { teamId: string; teamName: string; role: 'team' | 'admin' };

async function role(request: Request, env: Env): Promise<TeamAuth | null> {
  const token = request.headers.get('Authorization');
  if (!token?.startsWith('Bearer ')) return null;
  const [actual, team, admin] = await Promise.all([
    hash(token.slice(7)), hash(env.TEAM_TOKEN || ''), hash(env.ADMIN_TOKEN || ''),
  ]);
  let teamId: string;
  let teamRole: 'team' | 'admin';
  if (env.TEAM_TOKEN && equal(actual, team)) {
    teamId = TEAM_ID; teamRole = 'team';
  } else if (env.TEAM_TOKEN && env.ADMIN_TOKEN && !equal(team, admin) && equal(actual, admin)) {
    teamId = TEAM_ID; teamRole = 'admin';
  } else {
    if (env.CENTRAL_TOKEN && equal(actual, await hash(env.CENTRAL_TOKEN))) return null;
    const row = await env.DB.prepare('SELECT team_id, role FROM team_credentials WHERE token_hash = ?').bind(actual).first<{ team_id: string; role: 'team' | 'admin' }>();
    if (!row) return null;
    teamId = row.team_id; teamRole = row.role;
  }
  const name = await env.DB.prepare('SELECT name FROM teams WHERE id = ?').bind(teamId).first<string>('name');
  return name ? { teamId, teamName: name, role: teamRole } : null;
}

function equal(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

function today(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const part = (type: string) => parts.find(item => item.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function response(body: unknown, status: number, request: Request, env: Env): Response {
  const headers = new Headers({ 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8', 'Vary': 'Origin' });
  const origin = request.headers.get('Origin');
  if (origin && env.FRONTEND_ORIGIN && origin === env.FRONTEND_ORIGIN) {
    headers.set('Access-Control-Allow-Origin', origin);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function error(message: string, status: number, request: Request, env: Env): Response {
  return response({ error: message }, status, request, env);
}

async function project(db: D1Database, date: string, participantKey: string, starterKey: string, auth: TeamAuth) {
  const [rounds, places, days] = await db.batch([
    db.prepare(`SELECT r.id, r.phase, r.winner_id, r.decided_by_starter, r.decided_in_runoff,
      (r.starter_key_hash = ?) AS is_starter,
      (SELECT name FROM participants WHERE round_id = r.id AND key_hash = ?) AS own_name,
      (SELECT COUNT(*) FROM participants WHERE round_id = r.id) AS participant_count,
      (SELECT v.place_id FROM votes v WHERE v.round_id = r.id AND v.participant_key_hash = ?
        AND (r.phase != 'tie' AND r.decided_in_runoff = 0 OR EXISTS
          (SELECT 1 FROM finalists f WHERE f.round_id = r.id AND f.place_id = v.place_id))) AS own_vote
      FROM rounds r WHERE r.team_id = ? AND r.date = ?`).bind(starterKey, participantKey, participantKey, auth.teamId, date),
    db.prepare(`SELECT p.id, p.name, COUNT(v.place_id) AS votes
      FROM places p JOIN rounds r ON r.id = p.round_id
      LEFT JOIN votes v ON v.round_id = p.round_id AND v.place_id = p.id
      WHERE r.team_id = ? AND r.date = ? AND (r.phase != 'tie' AND r.decided_in_runoff = 0 OR EXISTS
        (SELECT 1 FROM finalists f WHERE f.round_id = r.id AND f.place_id = p.id))
      GROUP BY p.round_id, p.id, p.name ORDER BY p.name COLLATE NOCASE, p.id`).bind(auth.teamId, date),
    db.prepare('SELECT day FROM lunch_days WHERE team_id = ? ORDER BY day').bind(auth.teamId),
  ]);
  const row = rounds.results[0] as RoundRow | undefined;
  const isAdmin = auth.role === 'admin';
  const team = { teamId: auth.teamId, teamName: auth.teamName, date, isAdmin, fixedDays: (days.results as { day: number }[]).map(item => item.day) };
  if (!row) return { ...team, round: null };
  const counts = places.results as PlaceRow[];
  const max = counts.reduce((highest, place) => Math.max(highest, place.votes), 0);
  const leaders = counts.filter(place => place.votes === max && max > 0);
  const plain = (place: PlaceRow) => ({ id: place.id, name: place.name });
  const isStarter = Boolean(row.is_starter);
  const mayClose = isAdmin || isStarter;
  const showTurnout = row.phase === 'open' && mayClose;
  return {
    ...team,
    round: {
      id: row.id, phase: row.phase === 'tie' ? 'decision' : row.phase, places: counts.map(plain),
      ownName: row.own_name, ownVote: row.own_vote, isStarter,
      canClose: mayClose && (row.phase === 'open' ? max > 0 : row.phase === 'tie' && leaders.length === 1),
      votesReceived: showTurnout
        ? counts.reduce((total, place) => total + place.votes, 0) : null,
      participantCount: showTurnout ? row.participant_count : null,
      decisionStanding: row.phase === 'tie' && (mayClose || row.own_name !== null) ? counts : null,
      result: row.phase === 'result' && row.winner_id ? {
        winnerId: row.winner_id, decidedByStarter: Boolean(row.decided_by_starter),
        decidedInRunoff: Boolean(row.decided_in_runoff),
        totals: counts.map(place => ({ ...plain(place), votes: place.votes })),
      } : null,
    },
  };
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 100;
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function unhex(value: string): Uint8Array {
  if (!/^(?:[a-f0-9]{2})+$/i.test(value)) throw new Error('Invalid hex');
  return Uint8Array.from(value.match(/../g)!, pair => parseInt(pair, 16));
}

async function centralKey(request: Request, env: Env): Promise<CryptoKey | null> {
  if (!env.CENTRAL_TOKEN || !KEY_PATTERN.test(env.CENTRAL_TOKEN) || !env.CREDENTIAL_KEY || !KEY_PATTERN.test(env.CREDENTIAL_KEY)) return null;
  const [central, team, admin, key] = await Promise.all([
    hash(env.CENTRAL_TOKEN), hash(env.TEAM_TOKEN || ''), hash(env.ADMIN_TOKEN || ''), hash(env.CREDENTIAL_KEY),
  ]);
  if (equal(central, team) || equal(central, admin) || equal(central, key) || equal(key, team) || equal(key, admin)) return null;
  const token = request.headers.get('Authorization');
  if (!token?.startsWith('Bearer ') || !equal(await hash(token.slice(7)), central)) return null;
  if (await env.DB.prepare('SELECT 1 FROM team_credentials WHERE token_hash IN (?, ?, ?, ?)').bind(central, team, admin, key).first()) return null;
  const cryptoKey = await crypto.subtle.importKey('raw', unhex(env.CREDENTIAL_KEY), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const check = await seal(cryptoKey, 'lunchkiezer-key-check', 'key', 'check');
  await env.DB.prepare('INSERT OR IGNORE INTO credential_key_check (id, iv, ciphertext) VALUES (1, ?, ?)').bind(check.iv, check.ciphertext).run();
  const stored = await env.DB.prepare('SELECT iv, ciphertext FROM credential_key_check WHERE id = 1').first<{ iv: string; ciphertext: string }>();
  if (!stored) return null;
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unhex(stored.iv), additionalData: encoder.encode('key:check') }, cryptoKey, unhex(stored.ciphertext));
    if (new TextDecoder().decode(plain) !== 'lunchkiezer-key-check') return null;
  } catch { return null; }
  return cryptoKey;
}

async function seal(key: CryptoKey, token: string, teamId: string, role: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(`${teamId}:${role}`) }, key, encoder.encode(token));
  return { iv: hex(iv), ciphertext: hex(new Uint8Array(ciphertext)), tokenHash: await hash(token) };
}

async function central(request: Request, env: Env): Promise<Response> {
  const key = await centralKey(request, env);
  if (!key) return error('Geen toegang tot beheer.', 401, request, env);
  if (request.method === 'POST') {
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = await request.json();
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      body = parsed as Record<string, unknown>;
    } catch { return error('Ongeldige aanvraag.', 400, request, env); }
    if (!validName(body.name) || !validId(body.operationId)) return error('Ongeldige teamnaam of operatie-ID.', 400, request, env);
    const name = body.name.trim();
    const id = crypto.randomUUID();
    const teamToken = hex(crypto.getRandomValues(new Uint8Array(32)));
    const adminToken = hex(crypto.getRandomValues(new Uint8Array(32)));
    const [team, admin, centralHash, legacyTeam, legacyAdmin, keyHash] = await Promise.all([
      seal(key, teamToken, id, 'team'), seal(key, adminToken, id, 'admin'), hash(env.CENTRAL_TOKEN!), hash(env.TEAM_TOKEN || ''), hash(env.ADMIN_TOKEN || ''), hash(env.CREDENTIAL_KEY!),
    ]);
    if (equal(team.tokenHash, admin.tokenHash) || [centralHash, legacyTeam, legacyAdmin, keyHash].some(value => equal(value, team.tokenHash) || equal(value, admin.tokenHash))) return error('Er ging iets mis. Probeer het opnieuw.', 500, request, env);
    await env.DB.batch([
      env.DB.prepare('INSERT INTO teams (id, name) SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM team_creations WHERE operation_id = ?)').bind(id, name, body.operationId),
      ...([['team', team], ['admin', admin]] as const).map(([role, credential]) => env.DB.prepare(`INSERT INTO team_credentials (team_id, role, token_hash, iv, ciphertext)
        SELECT id, ?, ?, ?, ? FROM teams WHERE id = ?`).bind(role, credential.tokenHash, credential.iv, credential.ciphertext, id)),
      env.DB.prepare('INSERT INTO team_creations (operation_id, team_id) SELECT ?, id FROM teams WHERE id = ?').bind(body.operationId, id),
    ]);
    const created = await env.DB.prepare(`SELECT t.id, t.name FROM teams t JOIN team_creations c ON c.team_id = t.id WHERE c.operation_id = ?`).bind(body.operationId).first<{ id: string; name: string }>();
    if (!created) throw new Error('Missing team');
    if (created.name !== name) return error('Operatie-ID is al gebruikt.', 409, request, env);
    return response({ teamId: created.id, teamName: created.name }, 200, request, env);
  }
  if (request.method !== 'GET') return error('Methode niet toegestaan.', 405, request, env);
  const teams = await env.DB.prepare('SELECT id, name FROM teams ORDER BY name COLLATE NOCASE, id').all<{ id: string; name: string }>();
  const credentials = await env.DB.prepare('SELECT team_id, role, token_hash, iv, ciphertext FROM team_credentials').all<{ team_id: string; role: string; token_hash: string; iv: string; ciphertext: string }>();
  const tokens = new Map<string, { teamToken?: string; adminToken?: string }>();
  for (const row of credentials.results) {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unhex(row.iv), additionalData: encoder.encode(`${row.team_id}:${row.role}`) }, key, unhex(row.ciphertext));
    const token = new TextDecoder().decode(plain);
    if (!equal(await hash(token), row.token_hash)) throw new Error('Invalid credential');
    const pair = tokens.get(row.team_id) || {};
    if (row.role === 'team') pair.teamToken = token;
    else if (row.role === 'admin') pair.adminToken = token;
    tokens.set(row.team_id, pair);
  }
  return response({ teams: teams.results.map(team => ({ teamId: team.id, teamName: team.name,
    ...(team.id === TEAM_ID ? { teamToken: env.TEAM_TOKEN || null, adminToken: env.TEAM_TOKEN && env.ADMIN_TOKEN && env.ADMIN_TOKEN !== env.TEAM_TOKEN ? env.ADMIN_TOKEN : null } : tokens.get(team.id)) })) }, 200, request, env);
}

async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (!['/api/round', '/api/history', '/api/team', '/api/central/teams'].includes(url.pathname)) return error('Niet gevonden.', 404, request, env);
  if (request.method === 'OPTIONS') {
    const origin = request.headers.get('Origin');
    if (!origin || !env.FRONTEND_ORIGIN || origin !== env.FRONTEND_ORIGIN) return error('Herkomst niet toegestaan.', 403, request, env);
    return new Response(null, { status: 204, headers: {
      'Cache-Control': 'no-store', 'Vary': 'Origin', 'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Participant-Key, X-Starter-Key',
    } });
  }
  if (request.method !== 'GET' && request.method !== 'POST') return error('Methode niet toegestaan.', 405, request, env);
  if (url.pathname === '/api/central/teams') return central(request, env);
  const auth = await role(request, env);
  if (!auth) return error('Geen toegang tot dit team.', 401, request, env);
  if (url.pathname === '/api/team') {
    if (request.method !== 'GET') return error('Methode niet toegestaan.', 405, request, env);
    return response({ teamId: auth.teamId, teamName: auth.teamName, isAdmin: auth.role === 'admin' }, 200, request, env);
  }
  if (url.pathname === '/api/history') {
    if (request.method !== 'GET') return error('Methode niet toegestaan.', 405, request, env);
    const before = url.searchParams.get('before');
    if (before !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(before) || !Number.isFinite(Date.parse(before)) || new Date(before).toISOString().slice(0, 10) !== before)) {
      return error('Ongeldige datum.', 400, request, env);
    }
    const rows = await env.DB.prepare(`SELECT r.date, p.name AS placeName FROM rounds r
      JOIN places p ON p.round_id = r.id AND p.id = r.winner_id
      WHERE r.team_id = ? AND r.phase = 'result' AND (? IS NULL OR r.date < ?)
      ORDER BY r.date DESC LIMIT 21`).bind(auth.teamId, before, before).all<{ date: string; placeName: string }>();
    const entries = rows.results.slice(0, 20);
    return response({ entries, nextCursor: rows.results.length > 20 ? entries[entries.length - 1].date : null }, 200, request, env);
  }
  const participant = request.headers.get('X-Participant-Key');
  const starter = request.headers.get('X-Starter-Key');
  if (!participant || !starter || !KEY_PATTERN.test(participant) || !KEY_PATTERN.test(starter)) {
    return error('Ongeldige deelnemerssleutel of startersleutel.', 400, request, env);
  }
  const [participantKey, starterKey] = await Promise.all([hash(participant), hash(starter)]);
  const date = today();
  if (request.method === 'GET') return response(await project(env.DB, date, participantKey, starterKey, auth), 200, request, env);

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    body = parsed as Record<string, unknown>;
  } catch {
    return error('Ongeldige aanvraag.', 400, request, env);
  }

  if (body.action === 'setLunchDays') {
    if (auth.role !== 'admin') return error('Geen toegang tot instellingen.', 403, request, env);
    if (!Array.isArray(body.days) || body.days.some(day => !Number.isInteger(day) || day < 1 || day > 7) || new Set(body.days).size !== body.days.length) {
      return error('Ongeldige lunchdagen.', 400, request, env);
    }
    await env.DB.batch([
      env.DB.prepare('DELETE FROM lunch_days WHERE team_id = ?').bind(auth.teamId),
      ...body.days.map(day => env.DB.prepare('INSERT INTO lunch_days (team_id, day) VALUES (?, ?)').bind(auth.teamId, day)),
    ]);
    return response(await project(env.DB, date, participantKey, starterKey, auth), 200, request, env);
  }

  if (body.action === 'start') {
    await env.DB.prepare(`INSERT INTO rounds (id, team_id, date, starter_key_hash)
      VALUES (?, ?, ?, ?) ON CONFLICT(team_id, date) DO NOTHING`).bind(crypto.randomUUID(), auth.teamId, date, starterKey).run();
    const round = await env.DB.prepare('SELECT starter_key_hash FROM rounds WHERE team_id = ? AND date = ?').bind(auth.teamId, date).first<{ starter_key_hash: string }>();
    if (round?.starter_key_hash !== starterKey) return error('Er is vandaag al een lunchronde gestart.', 409, request, env);
    return response(await project(env.DB, date, participantKey, starterKey, auth), 200, request, env);
  }

  if (!validId(body.roundId)) return error('Ongeldige lunchronde.', 400, request, env);
  const roundId = body.roundId;
  if (body.action === 'restart') {
    const phase = body.phase;
    if (phase !== undefined && phase !== 'open' && phase !== 'decision' && phase !== 'result') {
      return error('Ongeldige fase.', 400, request, env);
    }
    const isAdmin = auth.role === 'admin';
    const replacementId = await hash(`lunchkiezer:restart:${roundId}`);
    const identity = 'id = ?1 AND team_id = ?2 AND date = ?3 AND (starter_key_hash = ?4 OR ?5 = 1)';
    const guard = `${identity} AND (phase = ?6 OR (?6 IS NULL AND phase IN ('open', 'tie')))`;
    const args = [roundId, auth.teamId, date, starterKey, isAdmin ? 1 : 0, phase === 'decision' ? 'tie' : phase ?? null] as const;
    const writes = await env.DB.batch([
      ...['votes', 'finalists', 'places', 'participants'].map(table =>
        env.DB.prepare(`DELETE FROM ${table} WHERE round_id = ?1
          AND EXISTS (SELECT 1 FROM rounds WHERE ${guard})`).bind(...args)),
      env.DB.prepare(`UPDATE rounds
        SET id = ?7, phase = 'open', winner_id = NULL, decided_by_starter = 0, decided_in_runoff = 0
        WHERE ${guard}`).bind(...args, replacementId),
    ]);
    if (!writes.at(-1)?.meta.changes) {
      const replacement = await env.DB.prepare(`SELECT id FROM rounds WHERE ${identity}`)
        .bind(replacementId, auth.teamId, date, starterKey, isAdmin ? 1 : 0).first('id');
      if (!replacement) return error('Deze ronde kan niet opnieuw worden gestart. Controleer de huidige ronde.', 409, request, env);
    }
    return response(await project(env.DB, date, participantKey, starterKey, auth), 200, request, env);
  }

  let statement: D1PreparedStatement;
  switch (body.action) {
    case 'join':
      if (!validName(body.name)) return error('Vul een geldige voornaam in.', 400, request, env);
      statement = env.DB.prepare(`INSERT INTO participants (round_id, key_hash, name)
        SELECT id, ?, ? FROM rounds WHERE id = ? AND team_id = ? AND date = ? AND phase IN ('open', 'tie')
        ON CONFLICT(round_id, key_hash) DO UPDATE SET name = excluded.name`).bind(participantKey, body.name.trim(), roundId, auth.teamId, date);
      break;
    case 'propose':
      if (!validId(body.placeId) || !validName(body.name)) return error('Vul een geldige lunchplek in.', 400, request, env);
      statement = env.DB.prepare(`INSERT INTO places (round_id, id, name)
        SELECT r.id, ?, ? FROM rounds r WHERE r.id = ? AND r.team_id = ? AND r.date = ? AND r.phase = 'open'
        AND EXISTS (SELECT 1 FROM participants WHERE round_id = r.id AND key_hash = ?)
        ON CONFLICT(round_id, id) DO UPDATE SET name = excluded.name
        WHERE places.name = excluded.name`).bind(body.placeId, body.name.trim(), roundId, auth.teamId, date, participantKey);
      break;
    case 'vote':
      if (!validId(body.placeId) || (body.phase !== 'open' && body.phase !== 'decision')) return error('Kies een geldige lunchplek en fase.', 400, request, env);
      statement = env.DB.prepare(`INSERT INTO votes (round_id, participant_key_hash, place_id)
        SELECT r.id, ?, p.id FROM rounds r JOIN places p ON p.round_id = r.id AND p.id = ?
        WHERE r.id = ? AND r.team_id = ? AND r.date = ? AND r.phase = ?
        AND (r.phase = 'open' OR EXISTS (SELECT 1 FROM finalists f WHERE f.round_id = r.id AND f.place_id = p.id))
        AND EXISTS (SELECT 1 FROM participants WHERE round_id = r.id AND key_hash = ?)
        ON CONFLICT(round_id, participant_key_hash) DO UPDATE SET place_id = excluded.place_id`).bind(participantKey, body.placeId, roundId, auth.teamId, date, body.phase === 'decision' ? 'tie' : 'open', participantKey);
      break;
    case 'close':
      if (body.phase !== 'open' && body.phase !== 'decision') return error('Ongeldige fase.', 400, request, env);
      statement = env.DB.prepare(`WITH tally AS (
        SELECT v.place_id, COUNT(*) AS votes FROM votes v WHERE v.round_id = ?1
        AND (?4 = 'open' OR EXISTS (
          SELECT 1 FROM finalists f WHERE f.round_id = v.round_id AND f.place_id = v.place_id))
        GROUP BY v.place_id
      ), outcome AS (
        SELECT CASE WHEN COUNT(*) = 1 THEN MIN(place_id) END AS winner_id
        FROM tally WHERE votes = (SELECT MAX(votes) FROM tally)
      )
      UPDATE rounds SET
        phase = CASE WHEN outcome.winner_id IS NULL THEN 'tie' ELSE 'result' END,
        winner_id = outcome.winner_id,
        decided_in_runoff = CASE WHEN rounds.phase = 'tie' THEN 1 ELSE 0 END
      FROM outcome
      WHERE rounds.id = ?1 AND team_id = ?2 AND date = ?3 AND rounds.phase = ?4
        AND (starter_key_hash = ?5 OR ?6 = 1)
        AND EXISTS (SELECT 1 FROM tally)
        AND (rounds.phase = 'open' OR outcome.winner_id IS NOT NULL)`).bind(roundId, auth.teamId, date, body.phase === 'decision' ? 'tie' : 'open', starterKey, auth.role === 'admin' ? 1 : 0);
      break;
    default:
      return error('Onbekende actie.', 400, request, env);
  }
  const result = await statement.run();
  if (!result.meta.changes) return error('Deze actie is niet mogelijk voor deze lunchronde.', 409, request, env);
  return response(await project(env.DB, date, participantKey, starterKey, auth), 200, request, env);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handle(request, env);
    } catch {
      return error('Er ging iets mis. Probeer het opnieuw.', 500, request, env);
    }
  },
};

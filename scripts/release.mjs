import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const accountPattern = /^[0-9a-f]{32}$/i;

export function targets(config, vars, environment) {
  if (!['test', 'production'].includes(environment)) throw new Error('Invalid environment');
  const account = vars.CLOUDFLARE_ACCOUNT_ID;
  const ids = { test: vars.TEST_D1_ID, production: vars.PRODUCTION_D1_ID };
  if (!accountPattern.test(account || '') || !uuid.test(ids.test || '') || !uuid.test(ids.production || '') || ids.test.toLowerCase() === ids.production.toLowerCase()) {
    throw new Error('Invalid account or D1 IDs; databases must be distinct');
  }
  for (const [name, worker] of [['test', 'lunchkiezer-test'], ['production', 'lunchkiezer-production']]) {
    const target = config.env?.[name];
    if (target?.name !== worker || target.d1_databases?.length !== 1 || target.d1_databases[0].binding !== 'DB' || target.d1_databases[0].database_name !== worker || target.d1_databases[0].migrations_dir !== 'worker/migrations') {
      throw new Error(`Unexpected ${name} target`);
    }
  }
  const target = config.env[environment];
  target.d1_databases[0].database_id = ids[environment];
  config.account_id = account;
  return { account, worker: target.name, database: target.d1_databases[0].database_name, id: ids[environment] };
}

async function api(url, token) {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`API request failed: ${response.status}`);
  const data = await response.json();
  if (!data.success) throw new Error('Cloudflare API returned an error');
  return data.result;
}

export async function fresh() {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_SHA } = process.env;
  if (!GITHUB_API_URL || !GITHUB_REPOSITORY || !GITHUB_TOKEN || !/^[0-9a-f]{40}$/.test(GITHUB_SHA || '') || process.env.GITHUB_RUN_ATTEMPT !== '1') throw new Error('Invalid release context or rerun');
  const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/git/ref/heads/main`, {
    headers: { Authorization: `Bearer ${GITHUB_TOKEN}`, Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000),
  });
  if (!response.ok || (await response.json()).object?.sha !== GITHUB_SHA) throw new Error('Release SHA is not the current main SHA');
}

async function prepare(environment) {
  const config = JSON.parse(await readFile('wrangler.jsonc', 'utf8'));
  const target = targets(config, process.env, environment);
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!token) throw new Error('Missing Cloudflare token');
  const root = `https://api.cloudflare.com/client/v4/accounts/${target.account}`;
  const db = await api(`${root}/d1/database/${target.id}`, token);
  if (db.uuid?.toLowerCase() !== target.id.toLowerCase() || db.name !== target.database) throw new Error('Cloudflare D1 target does not match');
  await api(`${root}/workers/scripts/${target.worker}/deployments`, token);
  if (environment === 'test') {
    const subdomain = await api(`${root}/workers/subdomain`, token);
    if (!/^[a-z0-9-]+$/.test(subdomain.subdomain || '')) throw new Error('Invalid workers.dev subdomain');
    const expected = `https://${target.worker}.${subdomain.subdomain}.workers.dev`;
    if (process.env.TEST_ORIGIN !== expected) throw new Error('Test origin does not match target Worker');
  }
  await writeFile('.release.wrangler.json', `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  console.log(`Validated ${environment}: account ${target.account}, Worker ${target.worker}, D1 ${target.database} (${target.id})`);
}

export async function smoke(wait = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  const origin = process.env.TEST_ORIGIN;
  const token = process.env.SMOKE_TEAM_TOKEN;
  if (!origin || !token) throw new Error('Missing test origin or smoke token');
  const request = async (path, headers = {}) => {
    const response = await fetch(`${origin}${path}`, { headers, redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`Smoke ${path}: HTTP ${response.status}`);
    return response;
  };
  let response;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      response = await fetch(`${origin}/`, { redirect: 'error', signal: AbortSignal.timeout(15000) });
    } catch (error) {
      if (attempt === 3 || !(error.name === 'TimeoutError' || ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT'].includes(error.cause?.code))) throw error;
    }
    if (response && (![502, 503, 504].includes(response.status) || attempt === 3)) break;
    await response?.body?.cancel();
    response = undefined;
    await wait(2000);
  }
  if (!response.ok) throw new Error(`Smoke /: HTTP ${response.status}`);
  const html = await response.text();
  if (html !== await readFile('dist/index.html', 'utf8')) throw new Error('Test HTML differs from release artifact');
  const asset = html.match(/\bsrc="(?:\.\/|\/)(assets\/[^"?#]+\.js)"/);
  if (!asset) throw new Error('No entry script in release HTML');
  const body = Buffer.from(await (await request(`/${asset[1]}`)).arrayBuffer());
  if (!body.equals(await readFile(`dist/${asset[1]}`))) throw new Error('Test script differs from release artifact');
  const team = await (await request('/api/team', { Authorization: `Bearer ${token}` })).json();
  if (team.teamId !== 'online-concepts') throw new Error('Test API or database returned an unexpected team');
  console.log('Test assets and authenticated D1-backed API passed');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv[2] === 'fresh') await fresh();
    else if (process.argv[2] === 'prepare') await prepare(process.argv[3]);
    else if (process.argv[2] === 'smoke') await smoke();
    else throw new Error('Unknown command');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fresh, targets } from './release.mjs';

const config = JSON.parse(await readFile('wrangler.jsonc', 'utf8'));
const vars = {
  CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32),
  TEST_D1_ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  PRODUCTION_D1_ID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
};

test('selects and binds only the requested environment', () => {
  for (const name of ['test', 'production']) {
    const copy = structuredClone(config);
    const result = targets(copy, vars, name);
    assert.equal(result.worker, `lunchkiezer-${name}`);
    assert.equal(copy.account_id, vars.CLOUDFLARE_ACCOUNT_ID);
    assert.equal(copy.env[name].d1_databases[0].database_id, vars[name === 'test' ? 'TEST_D1_ID' : 'PRODUCTION_D1_ID']);
  }
});

test('rejects invalid or shared account and database targets', () => {
  for (const changes of [
    { CLOUDFLARE_ACCOUNT_ID: '' },
    { TEST_D1_ID: '' },
    { PRODUCTION_D1_ID: vars.TEST_D1_ID.toUpperCase() },
  ]) assert.throws(() => targets(structuredClone(config), { ...vars, ...changes }, 'test'));
  assert.throws(() => targets(structuredClone(config), vars, 'unknown'));
});

test('rejects changed worker names, database names and bindings', () => {
  for (const change of [
    c => { c.env.production.name = 'lunchkiezer-test'; },
    c => { c.env.test.d1_databases[0].database_name = 'lunchkiezer-production'; },
    c => { c.env.test.d1_databases[0].binding = 'OTHER'; },
    c => { c.env.test.d1_databases.push({ binding: 'DB2' }); },
  ]) {
    const copy = structuredClone(config);
    change(copy);
    assert.throws(() => targets(copy, vars, 'test'));
  }
});

test('requires a first-attempt release at the current main SHA', async () => {
  const saved = { ...process.env };
  const fetch = globalThis.fetch;
  try {
    Object.assign(process.env, {
      GITHUB_API_URL: 'https://api.example.test', GITHUB_REPOSITORY: 'owner/repo',
      GITHUB_TOKEN: 'test-token', GITHUB_SHA: 'a'.repeat(40), GITHUB_RUN_ATTEMPT: '1',
    });
    globalThis.fetch = async () => new Response(JSON.stringify({ object: { sha: 'a'.repeat(40) } }));
    await fresh();
    globalThis.fetch = async () => new Response(JSON.stringify({ object: { sha: 'b'.repeat(40) } }));
    await assert.rejects(fresh(), /not the current main/);
    process.env.GITHUB_RUN_ATTEMPT = '2';
    await assert.rejects(fresh(), /rerun/);
  } finally {
    process.env = saved;
    globalThis.fetch = fetch;
  }
});

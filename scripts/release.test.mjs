import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fresh, smoke, targets } from './release.mjs';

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

test('smoke retries only initial transient availability failures', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lunch-smoke-'));
  const cwd = process.cwd();
  const saved = { ...process.env };
  const fetch = globalThis.fetch;
  try {
    await mkdir(join(dir, 'dist/assets'), { recursive: true });
    const html = '<script src="/assets/main.js"></script>';
    await writeFile(join(dir, 'dist/index.html'), html);
    await writeFile(join(dir, 'dist/assets/main.js'), 'script');
    process.chdir(dir);
    Object.assign(process.env, { TEST_ORIGIN: 'https://example.test', SMOKE_TEAM_TOKEN: 'token' });
    const calls = [];
    let waits = 0;
    globalThis.fetch = async (url, options) => {
      calls.push([url, options]);
      if (calls.length === 1) return new Response(null, { status: 503 });
      if (calls.length === 2) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
      if (url.endsWith('/assets/main.js')) return new Response('script');
      if (url.endsWith('/api/team')) return Response.json({ teamId: 'online-concepts' });
      return new Response(html);
    };
    await smoke(async () => { waits++; });
    assert.equal(waits, 2);
    assert.equal(calls.length, 5);
    assert.equal(calls[4][1].headers.Authorization, 'Bearer token');

    for (const code of ['UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT']) {
      let count = 0;
      globalThis.fetch = async url => {
        count++;
        if (count === 1) throw Object.assign(new TypeError('fetch failed'), { cause: { code } });
        if (url.endsWith('/')) return new Response(html);
        if (url.endsWith('/assets/main.js')) return new Response('script');
        return Response.json({ teamId: 'online-concepts' });
      };
      await smoke(async () => {});
      assert.equal(count, 4);
      count = 0;
      globalThis.fetch = async () => {
        count++;
        throw Object.assign(new TypeError('fetch failed'), { cause: { code } });
      };
      await assert.rejects(smoke(async () => {}), error => error.cause?.code === code);
      assert.equal(count, 4);
    }

    let count = 0;
    globalThis.fetch = async () => { count++; return new Response(null, { status: 503 }); };
    await assert.rejects(smoke(async () => {}), /HTTP 503/);
    assert.equal(count, 4);
    count = 0;
    globalThis.fetch = async () => { count++; return new Response(null, { status: 403 }); };
    await assert.rejects(smoke(async () => {}), /HTTP 403/);
    assert.equal(count, 1);
    count = 0;
    globalThis.fetch = async () => {
      count++;
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'CERT_HAS_EXPIRED' } });
    };
    await assert.rejects(smoke(async () => {}), error => error.cause?.code === 'CERT_HAS_EXPIRED');
    assert.equal(count, 1);
    count = 0;
    globalThis.fetch = async () => { count++; return new Response('wrong'); };
    await assert.rejects(smoke(async () => {}), /HTML differs/);
    assert.equal(count, 1);
    count = 0;
    globalThis.fetch = async url => {
      count++;
      return url.endsWith('/') ? new Response(html) : new Response(null, { status: 503 });
    };
    await assert.rejects(smoke(async () => {}), /assets\/main.js: HTTP 503/);
    assert.equal(count, 2);
    count = 0;
    globalThis.fetch = async url => {
      count++;
      if (url.endsWith('/')) return new Response(html);
      if (url.endsWith('/assets/main.js')) return new Response('wrong');
      throw new Error('unexpected API request');
    };
    await assert.rejects(smoke(async () => {}), /script differs/);
    assert.equal(count, 2);
    count = 0;
    globalThis.fetch = async url => {
      count++;
      if (url.endsWith('/')) return new Response(html);
      if (url.endsWith('/assets/main.js')) return new Response('script');
      return new Response(null, { status: 503 });
    };
    await assert.rejects(smoke(async () => {}), /api\/team: HTTP 503/);
    assert.equal(count, 3);
    count = 0;
    globalThis.fetch = async url => {
      count++;
      if (url.endsWith('/')) return new Response(html);
      if (url.endsWith('/assets/main.js')) return new Response('script');
      return new Response(null, { status: 401 });
    };
    await assert.rejects(smoke(async () => {}), /api\/team: HTTP 401/);
    assert.equal(count, 3);
  } finally {
    process.chdir(cwd);
    process.env = saved;
    globalThis.fetch = fetch;
    await rm(dir, { recursive: true, force: true });
  }
});

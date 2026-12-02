import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve('.');
const wrangler = path.join(root, 'node_modules/wrangler/bin/wrangler.js');

test('local Worker starts without assets; release environments route assets and API', { timeout: 60000 }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'lunchkiezer-wrangler-'));
  let child;
  try {
    await cp(path.join(root, 'wrangler.jsonc'), path.join(dir, 'wrangler.jsonc'));
    await cp(path.join(root, 'worker'), path.join(dir, 'worker'), { recursive: true });
    const config = JSON.parse(await readFile(path.join(dir, 'wrangler.jsonc'), 'utf8'));
    assert.equal(config.assets, undefined);
    for (const name of ['test', 'production']) {
      assert.deepEqual(config.env[name].assets, {
        directory: './dist', not_found_handling: 'single-page-application', run_worker_first: ['/api', '/api/*'],
      });
    }

    const env = { PATH: process.env.PATH, HOME: dir, CI: 'true', WRANGLER_SEND_METRICS: 'false' };
    const run = async args => {
      const { promise, resolve } = Promise.withResolvers();
      const process = spawn(globalThis.process.execPath, [wrangler, ...args], { cwd: dir, env });
      let output = '';
      process.stdout.on('data', data => { output += data; });
      process.stderr.on('data', data => { output += data; });
      process.on('error', error => resolve({ error, output }));
      process.on('exit', code => resolve({ code, output }));
      const result = await promise;
      assert.equal(result.error, undefined, result.output);
      assert.equal(result.code, 0, result.output);
      return result.output;
    };

    const start = async args => {
      child = spawn(process.execPath, [wrangler, 'dev', '--local', '--port', '0', '--inspector-port', '0', ...args], { cwd: dir, env });
      let output = '';
      return new Promise((resolve, reject) => {
        const inspect = data => {
          output += data;
          const match = output.match(/Ready on (http:\/\/[^\s]+)/);
          if (match) resolve(match[1]);
        };
        child.stdout.on('data', inspect);
        child.stderr.on('data', inspect);
        child.on('error', reject);
        child.on('exit', code => reject(new Error(`Worker exited ${code}: ${output}`)));
      });
    };
    const stop = async () => {
      const exited = new Promise(resolve => child.on('exit', resolve));
      child.kill('SIGTERM');
      await exited;
      child = undefined;
    };
    await start([]);
    await stop();

    await mkdir(path.join(dir, 'dist'));
    await writeFile(path.join(dir, 'dist/index.html'), '<!doctype html><title>Fixture</title>');
    for (const name of ['test', 'production']) {
      const result = await run(['deploy', '--env', name, '--dry-run', '--outdir', path.join(dir, `out-${name}`)]);
      assert.match(result, /Read 1 files? from the assets directory/);
      assert.match(result, new RegExp(`lunchkiezer-${name}`));
      const origin = await start(['--env', name]);
      const html = await fetch(origin);
      assert.equal(html.status, 200);
      assert.match(await html.text(), /Fixture/);
      for (const route of ['/api', '/api/not-found']) {
        const response = await fetch(`${origin}${route}`);
        assert.equal(response.status, 404);
        assert.match(response.headers.get('content-type'), /application\/json/);
      }
      await stop();
    }
  } finally {
    if (child) child.kill('SIGTERM');
    await rm(dir, { recursive: true, force: true });
  }
});

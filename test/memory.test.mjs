// HTTP mode used to pin a ToastMCPServer (and its SIGINT listener) on every
// /mcp call. These checks fail if that retainer comes back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ToastMCPServer } from '../dist/server.js';

const pkg = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8')
);

test('constructing servers does not add a SIGINT listener per instance', async () => {
  const before = process.listenerCount('SIGINT');
  const held = [];
  for (let i = 0; i < 8; i++) {
    held.push(
      new ToastMCPServer({
        clientId: 'test-client',
        clientSecret: 'test-secret',
        environment: 'sandbox',
      })
    );
  }
  assert.equal(process.listenerCount('SIGINT'), before);
  await Promise.all(held.map((server) => server.close()));
  assert.equal(process.listenerCount('SIGINT'), before);
});

test('repeated /mcp calls do not grow heap or SIGINT listeners', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'toast-mcp-heap-'));
  const sampler = join(dir, 'sampler.cjs');
  writeFileSync(
    sampler,
    `process.on('SIGUSR2', () => {
      if (typeof global.gc === 'function') global.gc();
      const m = process.memoryUsage();
      console.error('[heap] ' + JSON.stringify({
        heapUsed: m.heapUsed,
        sigint: process.listenerCount('SIGINT'),
      }));
    });
`
  );

  const port = 22000 + Math.floor(Math.random() * 10000);
  const secret = 'memory-test-secret-value';
  const child = spawn(
    process.execPath,
    ['--expose-gc', '--require', sampler, 'dist/main.js'],
    {
      cwd: new URL('..', import.meta.url).pathname,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TMPDIR: process.env.TMPDIR,
        TOAST_MCP_MODE: 'http',
        TOAST_MCP_PORT: String(port),
        TOAST_MCP_SECRET: secret,
        TOAST_CLIENT_ID: 'memory-test-client',
        TOAST_CLIENT_SECRET: 'memory-test-secret',
        TOAST_RESTAURANT_GUID: '11111111-1111-1111-1111-111111111111',
        TOAST_ENVIRONMENT: 'sandbox',
        TOAST_LOCATIONS: JSON.stringify({
          Montrose: '11111111-1111-1111-1111-111111111111',
          Washington: '22222222-2222-2222-2222-222222222222',
        }),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  let stderr = '';
  const heapLines = [];
  let heapWait;
  child.stderr.on('data', (buf) => {
    stderr += buf.toString();
    if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
    for (const line of buf.toString().split('\n')) {
      if (line.startsWith('[heap] ')) {
        heapLines.push(JSON.parse(line.slice('[heap] '.length)));
        heapWait?.();
      }
    }
  });

  const base = `http://127.0.0.1:${port}`;
  const initBody = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'memory-test', version: '0.0.1' },
    },
  };
  const listBody = { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} };

  function parseMcp(text) {
    const data = text
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    const raw = data.length ? data[data.length - 1] : text;
    return JSON.parse(raw);
  }

  async function post(pathname, body, headers = {}) {
    const res = await fetch(`${base}${pathname}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, text };
  }

  async function sample() {
    const n = heapLines.length;
    child.kill('SIGUSR2');
    for (let i = 0; i < 20; i++) {
      if (heapLines.length > n) return heapLines[heapLines.length - 1];
      await new Promise((resolve) => {
        heapWait = resolve;
        setTimeout(resolve, 100);
      });
    }
    throw new Error('heap sample timed out');
  }

  try {
    let up = false;
    for (let i = 0; i < 50; i++) {
      try {
        const res = await fetch(`${base}/health`);
        if (res.ok) {
          up = true;
          break;
        }
      } catch {
        await delay(100);
      }
    }
    assert.equal(up, true, `server did not start\n${stderr.slice(-2000)}`);

    const healthRes = await fetch(`${base}/health`);
    const health = await healthRes.json();
    assert.deepEqual(health, {
      status: 'ok',
      service: 'toast-mcp-server',
      version: pkg.version,
    });

    const bare = await post('/mcp', listBody);
    assert.equal(bare.status, 401);

    const getMcp = await fetch(`${base}/mcp`);
    assert.equal(getMcp.status, 405);

    const authed = await post('/mcp', initBody, { authorization: `Bearer ${secret}` });
    assert.equal(authed.status, 200);
    const initialized = parseMcp(authed.text);
    assert.equal(initialized.result.serverInfo.version, pkg.version);

    const listed = await post(`/${secret}/mcp`, listBody);
    assert.equal(listed.status, 200);
    const tools = parseMcp(listed.text).result.tools.map((tool) => tool.name);
    // 56 read tools plus toast_get_locations. The 21 write tools stay
    // unregistered unless TOAST_ENABLE_WRITE_TOOLS / TOAST_WRITE_TOOLS is set.
    // (A deploy that allowlists 3 writes logs "59 tools (18 write tools disabled)".)
    assert.equal(tools.length, 57);
    assert.ok(tools.includes('toast_get_locations'));
    assert.ok(tools.includes('toast_list_orders'));
    assert.equal(tools.includes('toast_create_order'), false);
    assert.match(stderr, /Registered 56 tools \(21 write tools disabled\)/);
    assert.match(stderr, /Locations configured: Montrose, Washington/);

    // Warm the route, then measure retained heap across a few hundred calls.
    for (let i = 0; i < 5; i++) {
      await post(`/${secret}/mcp`, initBody);
      await post(`/${secret}/mcp`, listBody);
    }
    const before = await sample();

    const rounds = 150;
    for (let i = 0; i < rounds; i++) {
      const init = await post(`/${secret}/mcp`, initBody);
      const list = await post(`/${secret}/mcp`, listBody);
      if (init.status !== 200 || list.status !== 200) {
        throw new Error(`request failed at round ${i}: ${init.status}/${list.status}`);
      }
    }
    const after = await sample();

    assert.equal(
      after.sigint,
      before.sigint,
      `SIGINT listeners grew from ${before.sigint} to ${after.sigint}`
    );
    const growth = after.heapUsed - before.heapUsed;
    assert.ok(
      growth < 32 * 1024 * 1024,
      `heap grew ${(growth / 1024 / 1024).toFixed(1)}MB across ${rounds * 2} requests ` +
        `(before ${(before.heapUsed / 1024 / 1024).toFixed(1)}MB, after ${(after.heapUsed / 1024 / 1024).toFixed(1)}MB)`
    );
  } finally {
    child.kill('SIGTERM');
    await delay(200);
    if (child.exitCode === null) child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

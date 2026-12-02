'use strict';
// The image WebManager builds (Dockerfile) holds only what its COPY lines name. Start server.js from a
// folder laid out the same way, so a file the app reads at start-up but the image leaves out (like
// package.json for the health check's version) fails here instead of on the live site.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { freePort } = require('./helpers');
const { readVersion } = require('../src/app');

const ROOT = path.join(__dirname, '..');

// [source, destination] for every COPY line (sources relative to the repo, destination relative to WORKDIR)
function copies() {
  const out = [];
  for (const line of fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8').split('\n')) {
    const m = /^COPY\s+(.*)$/.exec(line.trim());
    if (!m) continue;
    const parts = m[1].split(/\s+/).filter((p) => !p.startsWith('--'));
    const dest = parts.pop();
    for (const src of parts) out.push([src, dest]);
  }
  return out;
}

test('the image copies what the app reads at start-up, including package.json', () => {
  const srcs = copies().map(([s]) => s);
  for (const need of ['server.js', 'src', 'public', 'package.json']) assert.ok(srcs.includes(need), `Dockerfile copies ${need}`);
  const ignored = fs.readFileSync(path.join(ROOT, '.dockerignore'), 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
  assert.ok(!ignored.includes('package.json') && !ignored.includes('*.json'), '.dockerignore keeps package.json');
});

test('server.js starts from the image layout and reports its version', { timeout: 30000 }, async () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'mhs-image-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'mhs-image-data-'));
  for (const [src, dest] of copies()) {
    const to = dest === './' || dest === '.' ? path.join(app, path.basename(src)) : path.join(app, dest);
    fs.cpSync(path.join(ROOT, src), to, { recursive: true });
  }
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: app, env: { PATH: process.env.PATH, NODE_ENV: 'production', DATA_DIR: data, PORT: String(port), HOST: '127.0.0.1' }
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  try {
    let res = null;
    for (let i = 0; i < 100 && !res; i++) {
      if (child.exitCode !== null) break;
      res = await fetch(`http://127.0.0.1:${port}/api/health`).catch(() => null);
      if (!res) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(res, `the server answered (log: ${log.slice(0, 400)})`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, version: require('../package.json').version });
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => (child.exitCode !== null ? r() : child.on('exit', r)));
    fs.rmSync(app, { recursive: true, force: true });
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('a missing package.json never stops the app: the version is "unknown"', () => {
  assert.equal(readVersion(path.join(os.tmpdir(), 'no-such-dir', 'package.json')), 'unknown');
  assert.equal(readVersion(path.join(ROOT, 'package.json')), require('../package.json').version);
});

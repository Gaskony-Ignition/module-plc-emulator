// The settings run.js refuses before it loads or starts anything. No gateway and no Docker: run.js is started with a PATH that
// holds no programs, so it could not start a gateway even if a refusal were missing.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let empty;
before(() => { empty = fs.mkdtempSync(path.join(os.tmpdir(), 'plc-run-')); });
after(() => { if (empty) fs.rmSync(empty, { recursive: true, force: true }); });

function run(settings) {
  const env = { ...process.env, PATH: empty };
  for (const k of ['PLC_MODL', 'ONLY', 'REUSE_GATEWAY_URL', 'IGNITION_IMAGE', 'NODE_TEST_CONTEXT']) delete env[k];
  const r = spawnSync(process.execPath, [path.join(__dirname, 'run.js')], { env: { ...env, ...settings }, encoding: 'utf8', timeout: 30000 });
  return { status: r.status, said: r.stderr };
}
function refused(settings, reason) {
  const r = run(settings);
  assert.strictEqual(r.status, 1);
  assert.match(r.said, reason);
}

test('a release run refuses REUSE_GATEWAY_URL', () => {
  refused({ PLC_MODL: '/nowhere.modl', REUSE_GATEWAY_URL: 'http://127.0.0.1:1' }, /^REUSE_GATEWAY_URL is set with PLC_MODL/);
});

test('a release run refuses ONLY', () => {
  refused({ PLC_MODL: '/nowhere.modl', ONLY: 'rest' }, /^ONLY is set with PLC_MODL/);
});

test('any run refuses an ONLY that names no suite', () => {
  refused({ ONLY: 'rest,uii' }, /^ONLY names no suite: uii /);
  refused({ ONLY: 'toString' }, /^ONLY names no suite: toString /);
});

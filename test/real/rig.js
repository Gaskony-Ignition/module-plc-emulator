// A throwaway Ignition 8.3 gateway in Docker with the unsigned module installed. The container is
// always removed when the run ends, including when it fails.
//
// How 8.3 takes a third-party module (verified against inductiveautomation/ignition:8.3.10):
//   1. the .modl sits in user-lib/modules, owned by the ignition user;
//   2. data/modules.json lists it with onStartup "enabled";
//   3. an unsigned module also needs -Dignition.allowunsignedmodules=true (after `--` in the container
//      arguments), and the next start shows a commissioning screen that asks to trust the unsigned
//      certificate and accept the licence. commission() clicks through that.
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..', '..');
const IMAGE = process.env.IGNITION_IMAGE || 'inductiveautomation/ignition:8.3.10'; // also runs on inductiveautomation/ignition:2027.2.0-beta4
const HOME = '/usr/local/bin/ignition';
const MODULE_ID = 'com.inductiveautomation.opcua.drivers.logixemulator';
// one container per run, so a second run (or a gateway someone left up) is never removed by this one
const NAME = process.env.GATEWAY_CONTAINER || `logix-e2e-${require('node:crypto').randomBytes(4).toString('hex')}`;
const net = require('node:net');
// A free port unless one is asked for, so a run does not clash with a gateway already on 8088.
const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.once('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(String(port))); });
});

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 10 * 60 * 1000, ...opts });
  if (r.status !== 0 && !opts.allowFail) throw new Error(`${cmd} ${args.join(' ')} failed (${r.status}):\n${r.stdout}${r.stderr}`);
  return (r.stdout || '') + (r.stderr || '');
}
const docker = (...a) => sh('docker', a);
// A command inside the container, as the gateway user (or root).
const exec = (cmd, { root = false, input } = {}) =>
  sh('docker', ['exec', '-i', ...(root ? ['-u', '0'] : []), NAME, 'sh', '-c', cmd], { input: input || '' }).trim();

// Two files per release: LogixPLCEmulator-<v>.unsigned.modl (8.3) and LogixPLCEmulator-<v>-ignition2027.unsigned.modl
// (build with ./gradlew build -Ptarget2027). A 2027 image gets the 2027 file, anything else the 8.3 file.
// WRONG_FILE=1 swaps them, for the refusal check (refusal.js). MODL=<path> names a file outright.
const is2027 = (image) => /:2027|:2028/.test(image);
function findModl(image = IMAGE, wrong = false) {
  if (process.env.MODL) return process.env.MODL;
  const want2027 = is2027(image) !== wrong;
  const dir = path.join(REPO, 'build');
  const all = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^LogixPLCEmulator-.*\.unsigned\.modl$/.test(f)) : [];
  const found = all.filter((f) => f.includes('-ignition2027') === want2027);
  if (found.length !== 1) {
    throw new Error(`expected one ${want2027 ? 'LogixPLCEmulator-*-ignition2027.unsigned.modl (./gradlew build -Ptarget2027)' : 'LogixPLCEmulator-*.unsigned.modl (./gradlew build)'} in build/, found ${found.length}`);
  }
  return path.join(dir, found[0]);
}

async function status(url) {
  try { return await (await fetch(`${url}/StatusPing`)).json(); } catch (_) { return {}; }
}
async function until(url, pred, what, seconds = 300) {
  for (let i = 0; i < seconds / 2; i++) {
    const s = await status(url);
    if (pred(s)) return s;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`gateway never reached: ${what}`);
}

async function commission(url) {
  const b = await require('./browser').launch();
  try {
    const p = await b.newPage();
    await p.goto(`${url}/welcome`, { waitUntil: 'networkidle' });
    await p.getByText('Trust', { exact: true }).click();
    await p.getByRole('button', { name: 'Trust Unsigned Module' }).click();
    // The module has no licence agreement of its own, so the page offers only the certificate step.
    await p.getByRole('button', { name: 'Finish Setup' }).click();
    await p.getByRole('button', { name: 'Start Gateway' }).click();
    await p.waitForTimeout(1500);
  } finally { await b.close(); }
}

// Asks the gateway itself (its Modules page, signed in as admin) what state the module is in, and refuses to go on
// unless it is Running. 8.3 lists it under /web/config/system.modules and 2027 under /app/platform/system/modules.
async function reportModule(url, password) {
  const L = require('./lib');
  const s = await L.session(url, 'admin', password);
  try {
    const ver = (await (await s.ctx.request.get(`${url}/StatusPing`)).json());
    let row = '';
    for (const path of ['/app/platform/system/modules', '/web/config/system.modules']) {
      const r = await s.ctx.request.get(url + path, { failOnStatusCode: false });
      if (r.status() >= 400) continue;
      await s.pg.goto(url + path, { waitUntil: 'networkidle' });
      await s.pg.getByText('Logix PLC Emulator').first().waitFor({ timeout: 30000 }).catch(() => {});
      // read as page text: 2027 lays the list out in cards, 8.3 in a table
      const text = (await s.pg.locator('body').innerText()).replace(/\s+/g, ' ');
      const i = text.indexOf('Logix PLC Emulator');
      row = i < 0 ? '' : text.slice(i, i + 90);
      if (row) break;
    }
    const health = await s.ctx.request.get(`${url}/data/logixemulator/health`, { failOnStatusCode: false });
    console.log(`module state on ${IMAGE}: "${row}" ; /health ${health.status()} ${(await health.text()).replace(/\s+/g, '')} ; StatusPing ${JSON.stringify(ver)}`);
    if (!/(running|active)/i.test(row)) throw new Error(`module is not Running/Active on ${IMAGE}: "${row}"`);
  } finally { await s.ctx.close(); }
}

// Brings a gateway up with the module installed, runs fn({url, opcUrl, password, exec}), removes it.
// KEEP_GATEWAY=1 leaves it running afterwards (development only).
async function withGateway(fn, { wrong = false } = {}) {
  const HTTP_PORT = process.env.GATEWAY_PORT || await freePort();
  const OPC_PORT = process.env.OPCUA_PORT || await freePort();
  const url = `http://localhost:${HTTP_PORT}`;
  const password = process.env.GATEWAY_PASSWORD || crypto.randomBytes(15).toString('base64url'); // random unless a development run sets one; never written to a file or logged
  sh('docker', ['rm', '-f', NAME], { allowFail: true });
  docker('run', '-d', '--name', NAME, '-p', `${HTTP_PORT}:8088`, '-p', `${OPC_PORT}:62541`, '-m', '3g',
    '-e', 'ACCEPT_IGNITION_EULA=Y', '-e', 'GATEWAY_ADMIN_USERNAME=admin', '-e', `GATEWAY_ADMIN_PASSWORD=${password}`,
    '-e', 'IGNITION_EDITION=standard', '-e', 'TZ=UTC',
    IMAGE, '-n', 'logix-e2e', '-m', '2048', '--', '-Dignition.allowunsignedmodules=true');
  try {
    await until(url, (s) => s.state === 'RUNNING', 'RUNNING after first start');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'logix-e2e-'));
    docker('cp', findModl(IMAGE, wrong), `${NAME}:${HOME}/user-lib/modules/LogixPLCEmulator-unsigned.modl`);
    docker('cp', `${NAME}:${HOME}/data/modules.json`, path.join(tmp, 'modules.json'));
    const mj = JSON.parse(fs.readFileSync(path.join(tmp, 'modules.json'), 'utf8'));
    mj[MODULE_ID] = { filename: `${HOME}/user-lib/modules/LogixPLCEmulator-unsigned.modl`, onStartup: 'enabled' };
    fs.writeFileSync(path.join(tmp, 'modules.json'), JSON.stringify(mj, null, 2));
    docker('cp', path.join(tmp, 'modules.json'), `${NAME}:${HOME}/data/modules.json`);
    // The OPC UA server listens on loopback only and refuses unencrypted channels out of the box; a client
    // outside the container needs it bound to every address and a secured channel offered.
    const sc = `${HOME}/data/config/resources/core/com.inductiveautomation.opcua/server-config/config.json`;
    docker('cp', `${NAME}:${sc}`, path.join(tmp, 'server.json'));
    const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'server.json'), 'utf8'));
    cfg.endpoint.bindAddresses = ['0.0.0.0'];
    cfg.endpoint.securityPolicies = ['None', 'Basic256Sha256'];
    cfg.endpoint.messageSecurityModes = ['None', 'SignAndEncrypt'];
    cfg.authentication.authenticationProfile = 'default'; // sign OPC UA users in against the gateway's own user source
    fs.writeFileSync(path.join(tmp, 'server.json'), JSON.stringify(cfg, null, 2));
    docker('cp', path.join(tmp, 'server.json'), `${NAME}:${sc}`);
    docker('exec', '-u', '0', NAME, 'chown', '-R', 'ignition:ignition', `${HOME}/user-lib/modules`, `${HOME}/data/modules.json`, `${HOME}/data/config`);
    docker('restart', NAME);
    if (wrong) {
      // the wrong file: the gateway may ask to trust it or refuse it first; either way just report what it did
      await until(url, (s) => s.state === 'RUNNING', 'RUNNING after the wrong file was installed');
      if ((await status(url)).details === 'COMMISSIONING') { await commission(url); await until(url, (s) => s.state === 'RUNNING' && !s.details, 'RUNNING after trusting'); }
      await new Promise((r) => setTimeout(r, 8000));
      return await fn({ url, password, exec });
    }
    await until(url, (s) => s.details === 'COMMISSIONING', 'commissioning screen for the unsigned module');
    await commission(url);
    await until(url, (s) => s.state === 'RUNNING' && !s.details, 'RUNNING with the module');
    await reportModule(url, password);
    if (process.env.KEEP_GATEWAY) console.log(`gateway kept: container ${NAME}, ${url}`);
    return await fn({ url, opcUrl: `opc.tcp://localhost:${OPC_PORT}`, password, exec });
  } finally {
    if (!process.env.KEEP_GATEWAY) sh('docker', ['rm', '-f', NAME], { allowFail: true });
  }
}
module.exports = { findModl, is2027, withGateway, commission, exec, docker, sh, until, status, REPO, NAME, HOME, MODULE_ID };

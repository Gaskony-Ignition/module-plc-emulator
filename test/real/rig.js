// A throwaway Ignition 8.3 gateway in Docker with the unsigned module installed. The container is
// always removed when the run ends, including when it fails.
//
// How 8.3 takes a third-party module (verified against inductiveautomation/ignition:8.3.10):
//   1. the .modl sits in user-lib/modules, owned by the ignition user;
//   2. data/modules.json lists it with onStartup "enabled";
//   3. an unsigned module also needs -Dignition.allowunsignedmodules=true (after `--` in the container
//      arguments), and the next start shows a commissioning screen that asks to trust the unsigned
//      certificate and accept the licence. commission() clicks through that.
//
// PLC_MODL=/absolute/path/LogixPLCEmulator-<version>.modl is the release run: it must name a SIGNED file (an unsigned one is refused;
// everyday runs use build/*.unsigned.modl). The gateway then starts WITHOUT the unsigned flag. A signed module on 8.3.10 never shows the
// commissioning page's Trust step, so the acceptance is recorded the way the gateway records it: the file goes in data/var/ignition/modl/
// and data/modules.json gets an entry keyed by the module id with the SHA-1 of the first certificate in certificates.p7b (and the licence CRC32, if module.xml
// names a licence). This route has not been run against a real signed build here: see docs/TESTING.md.
// Nothing here is written to the host by a container: there are no bind mounts, and files are
// read out of the container with `docker exec cat`, never `docker cp` out of it (which can leave files owned by the container's user).
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..', '..');
const IMAGE = process.env.IGNITION_IMAGE || 'inductiveautomation/ignition:8.3.10';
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
  // the throwaway gateway password is in the `docker run` arguments; keep it out of any error that gets printed
  const clean = (t) => String(t).replace(/(GATEWAY_ADMIN_PASSWORD=)\S+/g, '$1***');
  if (r.status !== 0 && !opts.allowFail) throw new Error(clean(`${cmd} ${args.join(' ')} failed (${r.status}):\n${r.stdout}${r.stderr}`));
  return (r.stdout || '') + (r.stderr || '');
}
const docker = (...a) => sh('docker', a);
// A command inside the container, as the gateway user (or root).
const exec = (cmd, { root = false, input } = {}) =>
  sh('docker', ['exec', '-i', ...(root ? ['-u', '0'] : []), NAME, 'sh', '-c', cmd], { input: input || '' }).trim();

// The entries of a zip (a .modl is one), read from its central directory, so no unzip tool is needed.
function zipEntries(file) {
  const b = fs.readFileSync(file);
  let e = b.length - 22;
  while (e >= 0 && b.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error(`${file} is not a zip (.modl) file`);
  const n = b.readUInt16LE(e + 10);
  let p = b.readUInt32LE(e + 16);
  const entries = {};
  for (let i = 0; i < n; i++) {
    const method = b.readUInt16LE(p + 10), csize = b.readUInt32LE(p + 20), len = b.readUInt16LE(p + 28), extra = b.readUInt16LE(p + 30), comment = b.readUInt16LE(p + 32), off = b.readUInt32LE(p + 42);
    const name = b.toString('utf8', p + 46, p + 46 + len);
    const dataAt = off + 30 + b.readUInt16LE(off + 26) + b.readUInt16LE(off + 28);
    entries[name] = () => { const raw = b.subarray(dataAt, dataAt + csize); return method === 0 ? raw : zlib.inflateRawSync(raw); };
    p += 46 + len + extra + comment;
  }
  return entries;
}
const crc32 = (buf) => { let c, crc = 0xffffffff; for (const x of buf) { c = (crc ^ x) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; };
const openssl = (args, input) => { const r = spawnSync('openssl', args, { input, encoding: null }); if (r.error || r.status !== 0) throw new Error(`openssl ${args.join(' ')} failed: ${r.error || r.stderr}`); return r.stdout; };
// The first certificate's PEM block in some text, as its DER bytes.
const firstPemCert = (text) => {
  const m = /-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/.exec(text);
  return m ? Buffer.from(m[1].replace(/\s+/g, ''), 'base64') : null;
};
// SHA-1 (hex) of the DER of the FIRST certificate in certificates.p7b. Despite the name the file may be (in this order):
// 1 text holding PEM CERTIFICATE blocks (what a signed build of this module has); 2 a PEM PKCS7 chain; 3 a DER PKCS7 chain; 4 one bare DER X.509.
function firstCertFingerprint(p7b) {
  const text = p7b.toString('latin1');
  let der = null;
  if (/-----BEGIN CERTIFICATE-----/.test(text)) der = firstPemCert(text);
  else if (/-----BEGIN PKCS7-----/.test(text)) der = firstPemCert(openssl(['pkcs7', '-print_certs'], p7b).toString());
  else {
    try { der = firstPemCert(openssl(['pkcs7', '-inform', 'DER', '-print_certs'], p7b).toString()); } catch (_) { der = null; }
    if (!der) { try { openssl(['x509', '-inform', 'DER', '-noout'], p7b); der = p7b; } catch (_) { der = null; } }
  }
  if (!der) throw new Error('certificates.p7b holds no certificate this harness can read (PEM certificates, a PKCS7 chain in PEM or DER, or a bare DER X.509)');
  return crypto.createHash('sha1').update(der).digest('hex');
}
// The release file to install: it must be signed. Returns what modules.json needs to accept it.
function modlToInstall() {
  const file = process.env.PLC_MODL;
  if (file === undefined) return { file: findModl(), signed: false };
  if (file === '') throw new Error('PLC_MODL is set but empty: give the absolute path of the signed .modl, or unset it to test the unsigned build');
  if (!path.isAbsolute(file) || !fs.existsSync(file)) throw new Error(`PLC_MODL must be the absolute path of an existing .modl file, got ${file}`);
  const z = zipEntries(file);
  if (!z['certificates.p7b']) throw new Error(`PLC_MODL ${file} is not signed (no certificates.p7b). Unset PLC_MODL to test the unsigned build.`);
  const entry = { onStartup: 'enabled', certFingerprint: firstCertFingerprint(z['certificates.p7b']()) };
  const lic = z['module.xml'] && /<license>\s*([^<\s][^<]*?)\s*<\/license>/.exec(z['module.xml']().toString('utf8'));
  if (lic) { if (!z[lic[1]]) throw new Error(`module.xml names the licence ${lic[1]} but the file has no such entry`); entry.licenseAgreementHash = crc32(z[lic[1]]()); }
  return { file, signed: true, entry };
}

function findModl() {
  const dir = path.join(REPO, 'build');
  const found = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^LogixPLCEmulator-.*\.unsigned\.modl$/.test(f)) : [];
  if (found.length !== 1) throw new Error(`expected one LogixPLCEmulator-*.unsigned.modl in build/ (run ./gradlew build), found ${found.length}`);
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

// Brings a gateway up with the module installed, runs fn({url, opcUrl, password, exec}), removes it.
// KEEP_GATEWAY=1 leaves it running afterwards (development only).
async function withGateway(fn) {
  const HTTP_PORT = process.env.GATEWAY_PORT || await freePort();
  const OPC_PORT = process.env.OPCUA_PORT || await freePort();
  const url = `http://localhost:${HTTP_PORT}`;
  const password = crypto.randomBytes(15).toString('base64url'); // never written to a file or logged
  const modl = modlToInstall(); // fail before a container exists if the file is wrong
  // a signed module goes where the gateway keeps modules it has accepted; the unsigned one where the commissioning page finds it
  const inContainer = modl.signed ? `${HOME}/data/var/ignition/modl/${path.basename(modl.file)}` : `${HOME}/user-lib/modules/LogixPLCEmulator-unsigned.modl`;
  sh('docker', ['rm', '-f', NAME], { allowFail: true });
  docker('run', '-d', '--name', NAME, '-p', `${HTTP_PORT}:8088`, '-p', `${OPC_PORT}:62541`, '-m', '3g',
    '-e', 'ACCEPT_IGNITION_EULA=Y', '-e', 'GATEWAY_ADMIN_USERNAME=admin', '-e', `GATEWAY_ADMIN_PASSWORD=${password}`,
    '-e', 'IGNITION_EDITION=standard', '-e', 'TZ=UTC',
    IMAGE, '-n', 'logix-e2e', '-m', '2048', ...(modl.signed ? [] : ['--', '-Dignition.allowunsignedmodules=true']));
  try {
    await until(url, (s) => s.state === 'RUNNING', 'RUNNING after first start');
    if (modl.signed) docker('exec', '-u', '0', NAME, 'mkdir', '-p', `${HOME}/data/var/ignition/modl`);
    docker('cp', modl.file, `${NAME}:${inContainer}`);
    // edit the two JSON files inside the container (read with cat, write with cat), so nothing is copied out to the host
    const mj = JSON.parse(exec(`cat ${HOME}/data/modules.json`));
    mj[MODULE_ID] = modl.signed ? { filename: inContainer, ...modl.entry } : { filename: inContainer, onStartup: 'enabled' };
    exec(`cat > ${HOME}/data/modules.json`, { input: JSON.stringify(mj, null, 2) });
    // The OPC UA server listens on loopback only and refuses unencrypted channels out of the box; a client
    // outside the container needs it bound to every address and a secured channel offered.
    const sc = `${HOME}/data/config/resources/core/com.inductiveautomation.opcua/server-config/config.json`;
    const cfg = JSON.parse(exec(`cat ${sc}`));
    cfg.endpoint.bindAddresses = ['0.0.0.0'];
    cfg.endpoint.securityPolicies = ['None', 'Basic256Sha256'];
    cfg.endpoint.messageSecurityModes = ['None', 'SignAndEncrypt'];
    cfg.authentication.authenticationProfile = 'default'; // sign OPC UA users in against the gateway's own user source
    exec(`cat > ${sc}`, { input: JSON.stringify(cfg, null, 2) });
    docker('exec', '-u', '0', NAME, 'chown', '-R', 'ignition:ignition', `${HOME}/user-lib/modules`, `${HOME}/data/var/ignition`, `${HOME}/data/modules.json`, `${HOME}/data/config`);
    docker('restart', NAME);
    if (modl.signed) {
      // accepted by modules.json, so there is no Trust step: the gateway must simply come up with the module running
      await until(url, (s) => s.state === 'RUNNING' && !s.details, 'RUNNING with the signed module');
      const args = JSON.parse(docker('inspect', NAME, '--format', '{{json .Args}}')).join(' ');
      if (/allowunsignedmodules/.test(args)) throw new Error('the release run must not pass the unsigned flag');
      const h = await fetch(`${url}/data/logixemulator/health`).catch(() => null);
      if (!h || h.status !== 200) throw new Error(`the signed module is not serving /data/logixemulator/health (${h ? h.status : 'no answer'}): quarantined, faulted or not loaded`);
    } else {
      await until(url, (s) => s.details === 'COMMISSIONING', 'commissioning screen for the unsigned module');
      await commission(url);
      await until(url, (s) => s.state === 'RUNNING' && !s.details, 'RUNNING with the module');
    }
    if (process.env.KEEP_GATEWAY) console.log(`gateway kept: container ${NAME}, ${url}`);
    return await fn({ url, opcUrl: `opc.tcp://localhost:${OPC_PORT}`, password, exec });
  } finally {
    if (!process.env.KEEP_GATEWAY) sh('docker', ['rm', '-f', NAME], { allowFail: true });
  }
}
module.exports = { _parse: { zipEntries, crc32, firstCertFingerprint, modlToInstall }, withGateway, commission, exec, docker, sh, until, status, REPO, NAME, HOME, MODULE_ID };

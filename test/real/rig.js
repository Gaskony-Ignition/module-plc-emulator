// A throwaway Ignition gateway in Docker (8.3, or 2027 when IGNITION_IMAGE names a 2027 image) with the module installed. The container is
// always removed when the run ends, including when it fails.
//
// How 8.3 takes a third-party module (verified against inductiveautomation/ignition:8.3.10):
//   1. the .modl sits in user-lib/modules, owned by the ignition user;
//   2. data/modules.json lists it with onStartup "enabled";
//   3. an unsigned module also needs -Dignition.allowunsignedmodules=true (after `--` in the container
//      arguments), and the next start shows a commissioning screen that asks to trust the unsigned
//      certificate and accept the licence. commission() clicks through that.
//
// PLC_MODL=/absolute/path/LogixPLCEmulator-<version>.modl is the release run: it must name a file SIGNED by gaskony-module (an unsigned one,
// one with a bad or missing signature, or one signed by another certificate is refused; everyday runs use build/*.unsigned.modl).
// The gateway then starts WITHOUT the unsigned flag. A signed module on 8.3.10 never shows the
// commissioning page's Trust step, so the acceptance is recorded the way the gateway records it: the file goes in data/var/ignition/modl/
// and data/modules.json gets an entry keyed by the module id with the SHA-1 of the first certificate in certificates.p7b (and the licence CRC32, if module.xml
// names a licence). The same route serves 2027: a certFingerprint already in modules.json skips its quarantine.
//
// Two files per release: LogixPLCEmulator-<v>.modl for 8.3 and LogixPLCEmulator-<v>-ignition2027.modl for 2027 (./gradlew build
// -Ptarget2027). A 2027 image gets the 2027 file, any other the 8.3 file; the module.xml of the file installed must require the
// image's major version, or the run stops before a container starts. withGateway(fn, { wrong: true }) installs the other
// version's file on purpose (refusal.js).
// Nothing here is written to the host by a container: there are no bind mounts, and files are
// read out of the container with `docker exec cat`, never `docker cp` out of it (which can leave files owned by the container's user).
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..', '..');
const IMAGE = process.env.IGNITION_IMAGE || 'inductiveautomation/ignition:8.3.10';
const is2027 = (image) => /:2027\./.test(image);
const HOME = '/usr/local/bin/ignition';
const MODULE_ID = 'com.inductiveautomation.opcua.drivers.logixemulator';
// SHA-256 of the gaskony-module signing certificate (public). Replace it when the key is rotated.
const SIGNER_SHA256 = 'eec9b032c61a18398290e80516912231685dafceead8d880f4770a7136fd662b';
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

// The entries of a zip (a .modl is one), so no unzip tool is needed. Java reads a zip two ways: ZipFile from the central directory
// at the end, ZipInputStream from the local headers at the start. The signature check is only worth something if both see exactly the
// entries returned here, so anything the two could read differently is refused.
function zipEntries(file) {
  const b = fs.readFileSync(file);
  const refuse = (why) => { throw new Error(`${file} ${why}`); };
  // A zip64 extra field is refused, except one that only repeats the sizes its local header already states (`sizes`): Gradle writes
  // that in the unsigned build, and both readers then see the same numbers.
  const zip64Extra = (at, len, sizes) => {
    for (let x = at; x + 4 <= at + len; x += 4 + b.readUInt16LE(x + 2)) {
      if (b.readUInt16LE(x) !== 0x0001) continue;
      const repeats = sizes && b.readUInt16LE(x + 2) === 16 && b.readBigUInt64LE(x + 4) === BigInt(sizes.usize) && b.readBigUInt64LE(x + 12) === BigInt(sizes.csize);
      if (!repeats) refuse('carries zip64 markers');
    }
  };
  const e = b.length - 22;
  if (e < 0 || b.readUInt32LE(e) !== 0x06054b50 || b.readUInt16LE(e + 20) !== 0) refuse('does not end with a zip end record without a comment');
  const n = b.readUInt16LE(e + 10), cdSize = b.readUInt32LE(e + 12), cdAt = b.readUInt32LE(e + 16);
  if (n === 0xffff || cdSize === 0xffffffff || cdAt === 0xffffffff || (e >= 20 && b.readUInt32LE(e - 20) === 0x07064b50)) refuse('carries zip64 markers');
  if (b.readUInt16LE(e + 4) !== 0 || b.readUInt16LE(e + 6) !== 0 || b.readUInt16LE(e + 8) !== n) refuse('is split across disks or its two entry counts differ');
  if (cdAt + cdSize !== e) refuse('has a central directory that does not end at the end record');

  const list = [], seen = new Set();
  let p = cdAt;
  for (let i = 0; i < n; i++) {
    if (p + 46 > e || b.readUInt32LE(p) !== 0x02014b50) refuse('has a central directory entry without its PK signature');
    const flags = b.readUInt16LE(p + 8), method = b.readUInt16LE(p + 10), crc = b.readUInt32LE(p + 16), csize = b.readUInt32LE(p + 20), usize = b.readUInt32LE(p + 24);
    const len = b.readUInt16LE(p + 28), extra = b.readUInt16LE(p + 30), comment = b.readUInt16LE(p + 32), off = b.readUInt32LE(p + 42);
    if (csize === 0xffffffff || usize === 0xffffffff || off === 0xffffffff) refuse('carries zip64 markers');
    zip64Extra(p + 46 + len, extra);
    const raw = b.subarray(p + 46, p + 46 + len), name = raw.toString('utf8');
    if (name.endsWith('/')) refuse(`holds an entry whose name ends in "/": ${name}`);
    if (seen.has(name)) refuse(`holds more than one entry named ${name}: only one of them can be verified, so the file is refused`);
    seen.add(name);
    list.push({ name, raw, flags, method, crc, csize, usize, off });
    p += 46 + len + extra + comment;
  }
  if (p !== e) refuse(`has a central directory that does not end exactly after its ${n} entries`);

  const entries = Object.create(null); // no prototype, so no entry name can hide from the signature check
  let next = 0; // the local records must follow one another from the first byte to the central directory
  for (const x of [...list].sort((a, c) => a.off - c.off)) {
    const { name, off, method, flags, csize, usize, crc } = x;
    if (off !== next) refuse(`holds bytes that no central directory entry names before ${name}`);
    if (b.readUInt32LE(off) !== 0x04034b50) refuse(`has no local header for ${name}`);
    const len = b.readUInt16LE(off + 26), extra = b.readUInt16LE(off + 28);
    const local = b.subarray(off + 30, off + 30 + len);
    if (!local.equals(x.raw)) refuse(`has a local header naming ${local.toString('utf8')} where the central directory names ${name}`);
    const descriptor = (flags & 8) !== 0; // sizes and CRC follow the data: what Gradle writes
    if (flags & 1 || !(method === 8 || (method === 0 && !descriptor && csize === usize))) refuse(`stores ${name} in a way ZipInputStream cannot read`);
    if (b.readUInt16LE(off + 6) !== flags || b.readUInt16LE(off + 8) !== method
      || (!descriptor && (b.readUInt32LE(off + 14) !== crc || b.readUInt32LE(off + 18) !== csize || b.readUInt32LE(off + 22) !== usize))) refuse(`has a local header for ${name} that disagrees with the central directory`);
    zip64Extra(off + 30 + len, extra, descriptor ? null : { csize, usize });
    const dataAt = off + 30 + len + extra;
    next = dataAt + csize;
    if (descriptor) {
      if (next + 16 > cdAt || b.readUInt32LE(next) !== 0x08074b50 || b.readUInt32LE(next + 4) !== crc || b.readUInt32LE(next + 8) !== csize || b.readUInt32LE(next + 12) !== usize) refuse(`has a data descriptor for ${name} that disagrees with the central directory`);
      next += 16;
    }
    // every entry is read now, so a file is refused whether or not the caller goes on to use that entry
    let content = b.subarray(dataAt, dataAt + csize);
    if (method === 8) {
      let inflated;
      try { inflated = zlib.inflateRawSync(content, { info: true }); } catch (err) { refuse(`has compressed data for ${name} that cannot be inflated: ${err.message}`); }
      const { buffer, engine } = inflated;
      // ZipInputStream carries on from where the compressed stream ends, not from the size the directory gives
      if (engine.bytesWritten !== csize || buffer.length !== usize) refuse(`has compressed data for ${name} that does not fill the size the directory gives`);
      content = buffer;
    }
    if (crc32(content) !== crc) refuse(`has content for ${name} that does not match its CRC`);
    entries[name] = () => content;
  }
  if (next !== cdAt) refuse('holds bytes between its last entry and the central directory');
  return entries;
}
const crc32 = (buf) => { let c, crc = 0xffffffff; for (const x of buf) { c = (crc ^ x) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; };
const openssl = (args, input) => { const r = spawnSync('openssl', args, { input, encoding: null }); if (r.error || r.status !== 0) throw new Error(`openssl ${args.join(' ')} failed: ${r.error || r.stderr}`); return r.stdout; };
// The first certificate's PEM block in some text, as its DER bytes.
const firstPemCert = (text) => {
  const m = /-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/.exec(text);
  return m ? Buffer.from(m[1].replace(/\s+/g, ''), 'base64') : null;
};
// The DER of the FIRST certificate in certificates.p7b. Despite the name the file may be (in this order):
// 1 text holding PEM CERTIFICATE blocks (what a signed build of this module has); 2 a PEM PKCS7 chain; 3 a DER PKCS7 chain; 4 one bare DER X.509.
function firstCert(p7b) {
  const text = p7b.toString('latin1');
  let der = null;
  if (/-----BEGIN CERTIFICATE-----/.test(text)) der = firstPemCert(text);
  else if (/-----BEGIN PKCS7-----/.test(text)) der = firstPemCert(openssl(['pkcs7', '-print_certs'], p7b).toString());
  else {
    try { der = firstPemCert(openssl(['pkcs7', '-inform', 'DER', '-print_certs'], p7b).toString()); } catch (_) { der = null; }
    if (!der) { try { openssl(['x509', '-inform', 'DER', '-noout'], p7b); der = p7b; } catch (_) { der = null; } }
  }
  if (!der) throw new Error('certificates.p7b holds no certificate this harness can read (PEM certificates, a PKCS7 chain in PEM or DER, or a bare DER X.509)');
  return der;
}
// SHA-1 (hex) of that certificate, the form data/modules.json records.
const firstCertFingerprint = (p7b) => crypto.createHash('sha1').update(firstCert(p7b)).digest('hex');
// Stops unless every entry of a signed file has a signature in signatures.properties (SHA256withRSA) that verifies against its
// certificate, and that certificate is gaskony-module's.
function checkSignature(file, z) {
  const refuse = (why) => { throw new Error(`PLC_MODL ${file} ${why}`); };
  const der = firstCert(z['certificates.p7b']());
  const cert = new crypto.X509Certificate(der);
  const unescape = (t) => t.replace(/\\(.)/g, '$1');
  const sigs = new Map();
  for (const line of z['signatures.properties']().toString('latin1').split(/\r?\n/)) {
    if (!line.trim() || /^\s*[#!]/.test(line)) continue;
    const m = /^((?:\\.|[^=:\\])+)[=:](.*)$/.exec(line);
    if (!m) refuse(`has an unreadable line in signatures.properties: ${line.slice(0, 60)}`);
    sigs.set(unescape(m[1]).replace(/^\/+/, ''), unescape(m[2]).trim());
  }
  const names = Object.keys(z).filter((n) => n !== 'certificates.p7b' && n !== 'signatures.properties');
  if (sigs.size !== names.length || !names.every((n) => sigs.has(n))) refuse(`signatures.properties covers ${[...sigs.keys()].sort()}, the file holds ${names.sort()}`);
  for (const n of names) {
    if (!crypto.verify('sha256', z[n](), cert.publicKey, Buffer.from(sigs.get(n), 'base64'))) refuse(`has a signature for ${n} that does not verify against its certificate`);
  }
  const got = crypto.createHash('sha256').update(der).digest('hex');
  if (got !== SIGNER_SHA256) refuse(`is signed by the wrong certificate (${cert.subject.replace(/\n/g, ', ')}, SHA-256 ${got}), not gaskony-module (${SIGNER_SHA256})`);
}
// The version build.gradle.kts gives this checkout, so a signed file left in build/ from an earlier version cannot pass for it.
function checkVersion(file, z) {
  const want = /^version\s*=\s*"([^"]+)"/m.exec(fs.readFileSync(path.join(REPO, 'build.gradle.kts'), 'utf8'));
  if (!want) throw new Error('build.gradle.kts has no version = "X.Y.Z" line');
  const got = z['module.xml'] && /<version>\s*([^<\s]+)\s*<\/version>/.exec(z['module.xml']().toString('utf8'));
  if (!got || got[1] !== want[1]) throw new Error(`PLC_MODL ${file} is version ${got ? got[1] : '(none)'} but build.gradle.kts is ${want[1]}: build and sign this commit`);
}
// The release file to install: it must be signed by gaskony-module. Returns what modules.json needs to accept it.
// The major version a .modl requires ("8" or "2027"), from its module.xml.
function requiredMajor(file) {
  const z = zipEntries(file);
  const m = z['module.xml'] && /<requiredIgnitionVersion>\s*([0-9]+)\./.exec(z['module.xml']().toString('utf8'));
  if (!m) throw new Error(`${file} has no requiredIgnitionVersion in module.xml`);
  return m[1];
}
function modlToInstall(wrong = false) {
  const file = process.env.PLC_MODL;
  const want = is2027(IMAGE) !== wrong ? '2027' : '8';
  const checkMajor = (f) => {
    const got = requiredMajor(f);
    if (got !== want) throw new Error(`${path.basename(f)} requires Ignition ${got}.x but this run needs the file for ${want === '2027' ? '2027' : '8.3'} on ${IMAGE}${wrong ? ' (wrong-file run)' : ''}`);
    return f;
  };
  if (file === undefined) return { file: checkMajor(findModl(want === '2027')), signed: false };
  if (file === '') throw new Error('PLC_MODL is set but empty: give the absolute path of the signed .modl, or unset it to test the unsigned build');
  if (!path.isAbsolute(file) || !fs.existsSync(file)) throw new Error(`PLC_MODL must be the absolute path of an existing .modl file, got ${file}`);
  const z = zipEntries(file);
  if (!z['certificates.p7b']) throw new Error(`PLC_MODL ${file} is not signed (no certificates.p7b). Unset PLC_MODL to test the unsigned build.`);
  if (!z['signatures.properties']) throw new Error(`PLC_MODL ${file} is not signed (no signatures.properties). Unset PLC_MODL to test the unsigned build.`);
  checkMajor(file);
  checkVersion(file, z);
  checkSignature(file, z);
  const entry = { onStartup: 'enabled', certFingerprint: firstCertFingerprint(z['certificates.p7b']()) };
  const lic = z['module.xml'] && /<license>\s*([^<\s][^<]*?)\s*<\/license>/.exec(z['module.xml']().toString('utf8'));
  if (lic) { if (!z[lic[1]]) throw new Error(`module.xml names the licence ${lic[1]} but the file has no such entry`); entry.licenseAgreementHash = crc32(z[lic[1]]()); }
  return { file, signed: true, entry };
}

function findModl(for2027) {
  const dir = path.join(REPO, 'build');
  const all = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^LogixPLCEmulator-.*\.unsigned\.modl$/.test(f)) : [];
  const found = all.filter((f) => f.endsWith('-ignition2027.unsigned.modl') === for2027);
  if (found.length !== 1) {
    throw new Error(`expected one ${for2027 ? 'LogixPLCEmulator-*-ignition2027.unsigned.modl in build/ (run ./gradlew build -Ptarget2027)' : 'LogixPLCEmulator-*.unsigned.modl (not -ignition2027) in build/ (run ./gradlew build)'}, found ${found.length}`);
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

// Asks the gateway (signed in as admin, on its Modules page) what state the module is in and stops unless it is Running.
// Both versions list modules at /app/platform/system/modules.
async function reportModule(url, password) {
  const L = require('./lib');
  const s = await L.session(url, 'admin', password);
  try {
    await s.pg.goto(url + '/app/platform/system/modules', { waitUntil: 'networkidle' });
    await s.pg.getByText('Logix PLC Emulator').first().waitFor({ timeout: 30000 }).catch(() => {});
    // read as page text, the row up to the next module's name
    const text = (await s.pg.locator('body').innerText()).replace(/\s+/g, ' ');
    const i = text.indexOf('Logix PLC Emulator');
    const row = i < 0 ? '' : text.slice(i, i + 60);
    console.log(`module on ${IMAGE}, Modules page: "${row}"`);
    if (!/\bACTIVE\b|\bRunning\b/.test(row)) throw new Error(`the module is not Running on ${IMAGE}: "${row}"`);
  } finally { await s.ctx.close(); }
}

// Brings a gateway up with the module installed, runs fn({url, opcUrl, password, exec}), removes it.
// KEEP_GATEWAY=1 leaves it running afterwards (development only). { wrong: true } installs the other version's file
// and hands fn the gateway as it comes up, without asking for the module to run.
async function withGateway(fn, { wrong = false } = {}) {
  const HTTP_PORT = process.env.GATEWAY_PORT || await freePort();
  const OPC_PORT = process.env.OPCUA_PORT || await freePort();
  const url = `http://localhost:${HTTP_PORT}`;
  const password = crypto.randomBytes(15).toString('base64url'); // never written to a file or logged
  const modl = modlToInstall(wrong); // fail before a container exists if the file is wrong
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
    if (wrong) {
      // the other version's file: report whatever the gateway did with it (an unsigned file may still raise the Trust step first)
      await until(url, (s) => s.state === 'RUNNING', 'RUNNING after the wrong file was installed');
      if ((await status(url)).details === 'COMMISSIONING') { await commission(url); await until(url, (s) => s.state === 'RUNNING' && !s.details, 'RUNNING after the Trust step'); }
      // wait until the gateway has decided: its log refuses the module, or the module answers (which the caller reports as a failure)
      for (const end = Date.now() + 120000; Date.now() < end; await new Promise((r) => setTimeout(r, 1000))) {
        if (/Module "Logix PLC Emulator" requires Ignition .* is not compatible/.test(sh('docker', ['logs', NAME], { allowFail: true }))) break;
        const h = await fetch(`${url}/data/logixemulator/health`).catch(() => null);
        if (h && h.status === 200) break;
      }
      return await fn({ url, password, exec, file: modl.file });
    }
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
    await reportModule(url, password);
    if (process.env.KEEP_GATEWAY) console.log(`gateway kept: container ${NAME}, ${url}`);
    return await fn({ url, opcUrl: `opc.tcp://localhost:${OPC_PORT}`, password, exec });
  } finally {
    if (!process.env.KEEP_GATEWAY) sh('docker', ['rm', '-f', NAME], { allowFail: true });
  }
}
module.exports = { _parse: { zipEntries, crc32, firstCertFingerprint, modlToInstall, requiredMajor }, IMAGE, is2027, withGateway, commission, exec, docker, sh, until, status, REPO, NAME, HOME, MODULE_ID };

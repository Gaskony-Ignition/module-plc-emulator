// What rig.js accepts as a release file. No gateway and no Docker: PLC_MODL names the signed 8.3 .modl just built, and each
// refused case is that file with one thing changed, installed through the same modlToInstall() the release run uses.
// Needs openssl on the PATH for the throwaway key.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _parse: { zipEntries, crc32, modlToInstall } } = require('./rig');

const genuine = process.env.PLC_MODL;
let tmp;
before(() => {
  assert.ok(genuine, 'set PLC_MODL to the signed LogixPLCEmulator-<version>.modl');
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plc-signature-'));
});
after(() => { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); });

// [name, bytes] for every entry of the genuine file
const genuineEntries = () => Object.entries(zipEntries(genuine)).map(([name, read]) => [name, Buffer.from(read())]);

// a zip with every entry stored, so a case can hold anything, a repeated name included
function writeZip(file, entries) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const n = Buffer.from(name);
    const l = Buffer.alloc(30), c = Buffer.alloc(46);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt32LE(crc32(data), 14);
    l.writeUInt32LE(data.length, 18); l.writeUInt32LE(data.length, 22); l.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc32(data), 16);
    c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    local.push(l, n, data);
    central.push(c, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  fs.writeFileSync(file, Buffer.concat([...local, cd, end]));
}

function install(entries) {
  const file = path.join(tmp, 'case.modl');
  writeZip(file, entries);
  process.env.PLC_MODL = file;
  try { return modlToInstall(); } finally { process.env.PLC_MODL = genuine; }
}

test('the genuine signed file is accepted', () => {
  const got = modlToInstall();
  assert.strictEqual(got.signed, true);
  assert.match(got.entry.certFingerprint, /^[0-9a-f]{40}$/);
  // the same entries rewritten by writeZip pass too, so a refusal below is down to the one change
  assert.strictEqual(install(genuineEntries()).entry.certFingerprint, got.entry.certFingerprint);
});

test('a file correctly signed with a throwaway key is refused', () => {
  const key = path.join(tmp, 'key.pem'), cert = path.join(tmp, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=throwaway', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const content = genuineEntries().filter(([n]) => n !== 'certificates.p7b' && n !== 'signatures.properties');
  const sigs = content.map(([n, data]) => `/${n}=${crypto.sign('sha256', data, fs.readFileSync(key)).toString('base64').replace(/=/g, '\\=')}`);
  assert.throws(() => install([...content, ['certificates.p7b', fs.readFileSync(cert)], ['signatures.properties', Buffer.from(sigs.join('\n'))]]),
    /signed by the wrong certificate \(CN=throwaway/);
});

test('certificates.p7b without signatures.properties is refused', () => {
  assert.throws(() => install(genuineEntries().filter(([n]) => n !== 'signatures.properties')), /not signed \(no signatures\.properties\)/);
});

test('an entry changed after signing is refused', () => {
  const entries = genuineEntries().map(([n, d]) => [n, n.startsWith('gateway-') ? Buffer.concat([d, Buffer.from('x')]) : d]);
  assert.throws(() => install(entries), /signature for gateway-.*does not verify/);
});

test('an entry nobody signed is refused', () => {
  assert.throws(() => install([...genuineEntries(), ['extra.jar', Buffer.from('not signed')]]), /signatures\.properties covers .* the file holds .*extra\.jar/);
});

test('two entries with one name are refused', () => {
  // the copy the check would read is the genuine one, so only the duplicate test can catch the first
  assert.throws(() => install([['module.xml', Buffer.from('<other/>')], ...genuineEntries()]), /more than one entry named module\.xml/);
});

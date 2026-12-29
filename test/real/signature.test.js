// What rig.js accepts as a release file. No gateway and no Docker: PLC_MODL names the signed 8.3 .modl just built and
// PLC_MODL_2027 the signed 2027 one. Each refused case is the 8.3 file with one thing changed, installed through the same
// modlToInstall() the release run uses.
// Needs openssl on the PATH for the throwaway key.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { _parse: { zipEntries, crc32, modlToInstall } } = require('./rig');

const genuine = process.env.PLC_MODL;
const genuine2027 = process.env.PLC_MODL_2027;
let tmp;
before(() => {
  assert.ok(genuine, 'set PLC_MODL to the signed LogixPLCEmulator-<version>.modl');
  assert.ok(genuine2027, 'set PLC_MODL_2027 to the signed LogixPLCEmulator-<version>-ignition2027.modl');
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plc-signature-'));
});
after(() => { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); });

// [name, bytes] for every entry of the genuine file
const genuineEntries = () => Object.entries(zipEntries(genuine)).map(([name, read]) => [name, Buffer.from(read())]);

// A zip built byte by byte, so a case can hold what no zip library writes. Entries are [name, data, options] and are stored unless
// options say otherwise: deflated (bytes to use as the compressed data), localExtra, centralComment. `hidden` entries get a local
// record the central directory does not list; `lead` and `gap` are loose bytes before the first record and before the end record.
function zipBytes(entries, { lead = Buffer.alloc(0), gap = Buffer.alloc(0), hidden = [] } = {}) {
  const local = [lead], central = [];
  let offset = lead.length;
  const add = ([name, data, o = {}], listed) => {
    const n = Buffer.from(name), stored = o.deflated || data, method = o.deflated ? 8 : 0;
    const extra = o.localExtra || Buffer.alloc(0), comment = o.centralComment || Buffer.alloc(0);
    const l = Buffer.alloc(30), c = Buffer.alloc(46);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(method, 8); l.writeUInt32LE(crc32(data), 14);
    l.writeUInt32LE(stored.length, 18); l.writeUInt32LE(data.length, 22); l.writeUInt16LE(n.length, 26); l.writeUInt16LE(extra.length, 28);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(method, 10); c.writeUInt32LE(crc32(data), 16);
    c.writeUInt32LE(stored.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt16LE(comment.length, 32); c.writeUInt32LE(offset, 42);
    local.push(l, n, extra, stored);
    if (listed) central.push(c, n, comment);
    offset += 30 + n.length + extra.length + stored.length;
  };
  entries.forEach((x) => add(x, true));
  hidden.forEach((x) => add(x, false));
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, gap, end]);
}

function installBytes(bytes, wrong = false) {
  const file = path.join(tmp, 'case.modl');
  fs.writeFileSync(file, bytes);
  process.env.PLC_MODL = file;
  try { return modlToInstall(wrong); } finally { process.env.PLC_MODL = genuine; }
}
const install = (entries, options) => installBytes(zipBytes(entries, options));
// the genuine entries, rewritten, with `change` made to the bytes; n = number of entries, end and cd = where those records start
function patched(change) {
  const b = zipBytes(genuineEntries());
  const end = b.length - 22;
  change(b, { end, cd: b.readUInt32LE(end + 16), n: b.readUInt16LE(end + 10) });
  return b;
}

test('the genuine signed file is accepted', () => {
  const got = modlToInstall();
  assert.strictEqual(got.signed, true);
  assert.match(got.entry.certFingerprint, /^[0-9a-f]{40}$/);
  // the same entries rewritten by writeZip pass too, so a refusal below is down to the one change
  assert.strictEqual(install(genuineEntries()).entry.certFingerprint, got.entry.certFingerprint);
});

test('the genuine signed 2027 file is accepted', () => {
  process.env.PLC_MODL = genuine2027;
  // `true` asks for the other version's file than IGNITION_IMAGE's (8.3 here), which is the 2027 one
  try { assert.strictEqual(modlToInstall(true).signed, true); } finally { process.env.PLC_MODL = genuine; }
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

test('an unsigned file is refused', () => {
  const unsigned = genuineEntries().filter(([n]) => n !== 'certificates.p7b' && n !== 'signatures.properties');
  assert.throws(() => install(unsigned), /is not signed \(no certificates\.p7b\)/);
});

test('a file with a signed entry removed is refused', () => {
  assert.throws(() => install(genuineEntries().filter(([n]) => !n.startsWith('gson-'))), /signatures\.properties covers .*gson-.* the file holds/);
});

test('a signed entry replaced by one under another name is refused', () => {
  const entries = genuineEntries().map(([n, d]) => [n.startsWith('gson-') ? 'other.jar' : n, d]);
  assert.throws(() => install(entries), /signatures\.properties covers .*gson-.* the file holds .*other\.jar/);
});

test('a file of another version is refused', () => {
  const entries = genuineEntries().map(([n, d]) => [n, n === 'module.xml' ? Buffer.from(d.toString().replace(/<version>[^<]*</, '<version>0.0.1<')) : d]);
  assert.throws(() => install(entries), /is version 0\.0\.1 but build\.gradle\.kts is /);
});

test('a local zip64 field that only repeats the sizes is read, as Gradle writes it in the unsigned build', () => {
  const entries = genuineEntries();
  const [, data] = entries[0];
  const field = Buffer.alloc(20); field.writeUInt16LE(1, 0); field.writeUInt16LE(16, 2);
  field.writeBigUInt64LE(BigInt(data.length), 4); field.writeBigUInt64LE(BigInt(data.length), 12);
  entries[0].push({ localExtra: field });
  assert.strictEqual(install(entries).signed, true);
});

// What Java's two zip readers could see beyond the verified entries.
test('a name ending in "/" is refused', () => {
  assert.throws(() => install([...genuineEntries(), ['evil.jar/', Buffer.from('ride along')]]), /name ends in "\/": evil\.jar\//);
});

test('a central directory holding more entries than counted is refused', () => {
  const b = zipBytes([...genuineEntries(), ['module.xml', Buffer.from('<other/>')]]);
  const end = b.length - 22, n = b.readUInt16LE(end + 10) - 1;
  b.writeUInt16LE(n, end + 8); b.writeUInt16LE(n, end + 10);
  assert.throws(() => installBytes(b), /does not end exactly after its \d+ entries/);
});

test('entry counts that differ are refused', () => {
  assert.throws(() => installBytes(patched((b, { end, n }) => b.writeUInt16LE(n + 1, end + 8))), /split across disks or its two entry counts differ/);
});

test('bytes between the central directory and the end record are refused', () => {
  assert.throws(() => install(genuineEntries(), { gap: Buffer.from('loose') }), /central directory that does not end at the end record/);
});

test('bytes after the end record, or an archive comment, are refused', () => {
  const b = zipBytes(genuineEntries());
  assert.throws(() => installBytes(Buffer.concat([b, Buffer.from('loose')])), /does not end with a zip end record without a comment/);
  assert.throws(() => installBytes(patched((c, { end }) => c.writeUInt16LE(5, end + 20))), /does not end with a zip end record without a comment/);
  assert.throws(() => installBytes(patched((c, { end }) => c.writeUInt32LE(0, end))), /does not end with a zip end record without a comment/);
});

test('a central entry without its PK signature is refused', () => {
  assert.throws(() => installBytes(patched((b, { cd }) => b.writeUInt32LE(0, cd))), /central directory entry without its PK signature/);
});

test('bytes before the first local record are refused', () => {
  assert.throws(() => install(genuineEntries(), { lead: Buffer.from('loose') }), /bytes that no central directory entry names before /);
});

test('a local record the central directory does not list is refused', () => {
  assert.throws(() => install(genuineEntries(), { hidden: [['evil.jar', Buffer.from('ride along')]] }), /bytes between its last entry and the central directory/);
});

test('a local header with another name is refused', () => {
  assert.throws(() => installBytes(patched((b) => b.write('X', 30))), /local header naming X.* where the central directory names /);
});

test('a local header that disagrees on size is refused', () => {
  assert.throws(() => installBytes(patched((b) => b.writeUInt32LE(b.readUInt32LE(18) + 1, 18))), /local header for .* disagrees with the central directory/);
});

test('an entry ZipInputStream cannot read is refused', () => {
  // flag 8 on a stored entry
  assert.throws(() => installBytes(patched((b, { cd }) => { b.writeUInt16LE(8, 6); b.writeUInt16LE(8, cd + 8); })), /in a way ZipInputStream cannot read/);
});

test('a data descriptor that disagrees is refused', () => {
  const b = Buffer.from(fs.readFileSync(genuine)); // the built file uses descriptors; the rewritten ones do not
  const at = b.indexOf(Buffer.from([0x50, 0x4b, 0x07, 0x08]));
  assert.ok(at > 0, 'the genuine file holds a data descriptor');
  b.writeUInt32LE((b.readUInt32LE(at + 8) + 1) >>> 0, at + 8);
  assert.throws(() => installBytes(b), /data descriptor for .* disagrees/);
});

test('bytes after the end of a compressed stream are refused', () => {
  const entries = genuineEntries().map(([n, d]) => (n === 'module.xml' ? [n, d, { deflated: Buffer.concat([zlib.deflateRawSync(d), Buffer.from('ride along')]) }] : [n, d]));
  assert.throws(() => install(entries), /compressed data for module\.xml that does not fill the size/);
});

test('zip64 markers are refused', () => {
  const zip64 = /carries zip64 markers/;
  // in the end record, in a central entry, as a locator before the end record, and as an extra field
  assert.throws(() => installBytes(patched((b, { end }) => b.writeUInt32LE(0xffffffff, end + 16))), zip64);
  assert.throws(() => installBytes(patched((b, { cd }) => b.writeUInt32LE(0xffffffff, cd + 24))), zip64);
  const locator = Buffer.alloc(20); locator.writeUInt32LE(0x07064b50, 0);
  const entries = genuineEntries();
  entries[entries.length - 1].push({ centralComment: locator });
  assert.throws(() => install(entries), zip64);
  const field = Buffer.alloc(12); field.writeUInt16LE(1, 0); field.writeUInt16LE(8, 2);
  const withExtra = genuineEntries();
  withExtra[0].push({ localExtra: field });
  assert.throws(() => install(withExtra), zip64);
});

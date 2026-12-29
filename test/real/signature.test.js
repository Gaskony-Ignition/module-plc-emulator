// What rig.js accepts as a release file. No gateway and no Docker: PLC_MODL names the signed 8.3 .modl just built and
// PLC_MODL_2027 the signed 2027 one. Each refused case is the 8.3 file's entries with one thing changed: the signing cases go
// through the same modlToInstall() the release run uses, the zip cases through zipEntries() alone.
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
// options say otherwise: deflated (bytes to use as the compressed data), descriptor (sizes and CRC after the data, as Gradle
// writes them), usize (the uncompressed size to claim), crc (the CRC to claim), localExtra, centralExtra, centralComment.
// `hidden` entries get a local record the central directory does not list; `lead` and `gap` are loose bytes before the first record
// and before the end record; `reversed` lists the directory in the opposite order to the records.
function zipBytes(entries, { lead = Buffer.alloc(0), gap = Buffer.alloc(0), hidden = [], reversed = false } = {}) {
  const local = [lead], central = [];
  let offset = lead.length;
  const add = ([name, data, o = {}], listed) => {
    const n = Buffer.from(name), stored = o.deflated || data, method = o.deflated ? 8 : 0;
    const extra = o.localExtra || Buffer.alloc(0), cextra = o.centralExtra || Buffer.alloc(0), comment = o.centralComment || Buffer.alloc(0);
    const crc = o.crc ?? crc32(data), usize = o.usize ?? data.length, flags = o.descriptor ? 8 : 0;
    const l = Buffer.alloc(30), c = Buffer.alloc(46), d = Buffer.alloc(o.descriptor ? 16 : 0);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(flags, 6); l.writeUInt16LE(method, 8); l.writeUInt16LE(n.length, 26); l.writeUInt16LE(extra.length, 28);
    if (o.descriptor) { d.writeUInt32LE(0x08074b50, 0); d.writeUInt32LE(crc, 4); d.writeUInt32LE(stored.length, 8); d.writeUInt32LE(usize, 12); }
    else { l.writeUInt32LE(crc, 14); l.writeUInt32LE(stored.length, 18); l.writeUInt32LE(usize, 22); }
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(flags, 8); c.writeUInt16LE(method, 10); c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(stored.length, 20); c.writeUInt32LE(usize, 24); c.writeUInt16LE(n.length, 28); c.writeUInt16LE(cextra.length, 30); c.writeUInt16LE(comment.length, 32); c.writeUInt32LE(offset, 42);
    local.push(l, n, extra, stored, d);
    if (listed) central[reversed ? 'unshift' : 'push'](Buffer.concat([c, n, cextra, comment]));
    offset += 30 + n.length + extra.length + stored.length + d.length;
  };
  entries.forEach((x) => add(x, true));
  hidden.forEach((x) => add(x, false));
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, gap, end]);
}

function written(bytes) {
  const file = path.join(tmp, 'case.modl');
  fs.writeFileSync(file, bytes);
  return file;
}
function install(entries) {
  process.env.PLC_MODL = written(zipBytes(entries));
  try { return modlToInstall(); } finally { process.env.PLC_MODL = genuine; }
}
const read = (bytes) => zipEntries(written(bytes));

test('the genuine signed file is accepted', () => {
  const got = modlToInstall();
  assert.strictEqual(got.signed, true);
  assert.match(got.entry.certFingerprint, /^[0-9a-f]{40}$/);
  // the same entries rewritten by zipBytes pass too, so a refusal below is down to the one change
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

// The edited module.xml also fails the signature check, so only the message shows that the version check refused it.
test('a file of another version is refused', () => {
  const entries = genuineEntries().map(([n, d]) => [n, n === 'module.xml' ? Buffer.from(d.toString().replace(/<version>[^<]*</, '<version>0.0.1<')) : d]);
  assert.throws(() => install(entries), /is version 0\.0\.1 but build\.gradle\.kts is /);
});

// ---- The zip itself: what Java's two readers could see beyond, or differently from, the verified entries.
// The cases work on two small entries. In zipBytes' output the first local header is at byte 0.
const A = ['a.txt', Buffer.from('first entry, stored')];
const B = ['b.txt', Buffer.from('second entry, stored')];
const two = (first = {}, options) => zipBytes([[...A, first], B], options);
const squeezed = zlib.deflateRawSync(A[1]);
const described = { descriptor: true, deflated: squeezed };
// `change` is made to the bytes. end and cd = where the end record and the central directory start
function patched(bytes, change) {
  const end = bytes.length - 22;
  change(bytes, { end, cd: bytes.readUInt32LE(end + 16) });
  return bytes;
}
const plain = (change) => patched(two(), change);
const or = (b, at, bits) => b.writeUInt16LE(b.readUInt16LE(at) | bits, at);
const add = (b, at, by = 1) => b.writeUInt32LE(b.readUInt32LE(at) + by, at);
function zip64Field(usize, csize, length = 16) {
  const f = Buffer.alloc(4 + length);
  f.writeUInt16LE(1, 0); f.writeUInt16LE(length, 2);
  f.writeBigUInt64LE(BigInt(usize), 4); f.writeBigUInt64LE(BigInt(csize), 12);
  return f;
}
const size = A[1].length;
// the first entry written with a data descriptor, with one of the descriptor's four words changed (0 signature, 1 CRC, 2 csize, 3 usize)
const badDescriptor = (word) => patched(two(described), (b) => add(b, 30 + A[0].length + squeezed.length + 4 * word));
const locator = Buffer.alloc(20);
locator.writeUInt32LE(0x07064b50, 0);

const END = /does not end with a zip end record without a comment/;
const ZIP64 = /carries zip64 markers/;
const COUNTS = /split across disks or its two entry counts differ/;
const PK = /central directory entry without its PK signature/;
const UNREADABLE = /stores a\.txt in a way ZipInputStream cannot read/;
const LOCAL = /local header for a\.txt that disagrees with the central directory/;
const DESCRIPTOR = /data descriptor for a\.txt that disagrees/;
const FILL = /compressed data for a\.txt that does not fill the size/;

const refusals = [
  ['shorter than an end record', () => Buffer.alloc(10), END],
  ['end record signature', () => plain((b, { end }) => b.writeUInt32LE(0, end)), END],
  ['bytes after the end record', () => Buffer.concat([two(), Buffer.from('loose')]), END],
  ['an archive comment length', () => plain((b, { end }) => b.writeUInt16LE(5, end + 20)), END],
  ['zip64 entry count', () => plain((b, { end }) => { b.writeUInt16LE(0xffff, end + 8); b.writeUInt16LE(0xffff, end + 10); }), ZIP64],
  ['zip64 directory size', () => plain((b, { end }) => b.writeUInt32LE(0xffffffff, end + 12)), ZIP64],
  ['zip64 directory offset', () => plain((b, { end }) => b.writeUInt32LE(0xffffffff, end + 16)), ZIP64],
  ['zip64 locator before the end record', () => zipBytes([A, [...B, { centralComment: locator }]]), ZIP64],
  ['disk number', () => plain((b, { end }) => b.writeUInt16LE(1, end + 4)), COUNTS],
  ['directory start disk', () => plain((b, { end }) => b.writeUInt16LE(1, end + 6)), COUNTS],
  ['entry counts differ', () => plain((b, { end }) => b.writeUInt16LE(3, end + 8)), COUNTS],
  ['bytes between directory and end record', () => two({}, { gap: Buffer.from('loose') }), /central directory that does not end at the end record/],
  ['central signature', () => plain((b, { cd }) => b.writeUInt32LE(0, cd)), PK],
  ['a central record cut short', () => {
    const b = two(), end = b.length - 22;
    const out = Buffer.concat([b.subarray(0, end), Buffer.from('PK\x01\x02'), b.subarray(end)]);
    out.writeUInt16LE(3, end + 4 + 8); out.writeUInt16LE(3, end + 4 + 10); add(out, end + 4 + 12, 4);
    return out;
  }, PK],
  ['zip64 compressed size', () => plain((b, { cd }) => b.writeUInt32LE(0xffffffff, cd + 20)), ZIP64],
  ['zip64 uncompressed size', () => plain((b, { cd }) => b.writeUInt32LE(0xffffffff, cd + 24)), ZIP64],
  ['zip64 local header offset', () => plain((b, { cd }) => b.writeUInt32LE(0xffffffff, cd + 42)), ZIP64],
  ['zip64 central extra field', () => two({ centralExtra: zip64Field(size, size) }), ZIP64],
  ['a name ending in "/"', () => zipBytes([A, ['evil.jar/', B[1]]]), /name ends in "\/": evil\.jar\//],
  ['a repeated name', () => zipBytes([A, B, A]), /more than one entry named a\.txt/],
  ['more entries than counted', () => patched(zipBytes([A, B, ['c.txt', B[1]]]), (b, { end }) => { b.writeUInt16LE(2, end + 8); b.writeUInt16LE(2, end + 10); }),
    /does not end exactly after its 2 entries/],
  ['bytes before the first record', () => two({}, { lead: Buffer.from('loose') }), /no central directory entry names before a\.txt/],
  ['local header signature', () => plain((b) => b.writeUInt32LE(0, 0)), /has no local header for a\.txt/],
  ['local name', () => plain((b) => b.write('X', 30)), /local header naming X\.txt where the central directory names a\.txt/],
  ['encrypted', () => plain((b, { cd }) => { or(b, 6, 1); or(b, cd + 8, 1); }), UNREADABLE],
  ['another compression method', () => plain((b, { cd }) => { b.writeUInt16LE(12, 8); b.writeUInt16LE(12, cd + 10); }), UNREADABLE],
  ['stored with a data descriptor', () => plain((b, { cd }) => { or(b, 6, 8); or(b, cd + 8, 8); }), UNREADABLE],
  ['stored with sizes that differ', () => two({ usize: size + 1 }), UNREADABLE],
  ['local flags', () => plain((b) => or(b, 6, 0x800)), LOCAL],
  ['local method', () => plain((b) => b.writeUInt16LE(8, 8)), LOCAL],
  ['local CRC', () => plain((b) => add(b, 14)), LOCAL],
  ['local compressed size', () => plain((b) => add(b, 18)), LOCAL],
  ['local uncompressed size', () => plain((b) => add(b, 22)), LOCAL],
  ['local zip64 extra field of another length', () => two({ localExtra: zip64Field(size, size, 24) }), ZIP64],
  ['local zip64 field with another uncompressed size', () => two({ localExtra: zip64Field(size + 1, size) }), ZIP64],
  ['local zip64 field with another compressed size', () => two({ localExtra: zip64Field(size, size + 1) }), ZIP64],
  ['an empty local zip64 field at the end of the extra data', () => two({ localExtra: Buffer.from([1, 0, 0, 0]) }), ZIP64],
  ['stored content that does not match its CRC', () => two({ crc: 1 }), /content for a\.txt that does not match its CRC/],
  ['compressed content that does not match its CRC', () => two({ ...described, crc: 1 }), /content for a\.txt that does not match its CRC/],
  ['a truncated compressed stream', () => two({ deflated: squeezed.subarray(0, -2) }), /case\.modl has compressed data for a\.txt that cannot be inflated: /],
  ['local zip64 field beside a data descriptor', () => two({ ...described, localExtra: zip64Field(size, squeezed.length) }), ZIP64],
  ['a descriptor past the end of the file', () => patched(two(described), (b, { cd }) => b.writeUInt32LE(0x10000000, cd + 20)), DESCRIPTOR],
  ['descriptor signature', () => badDescriptor(0), DESCRIPTOR],
  ['descriptor CRC', () => badDescriptor(1), DESCRIPTOR],
  ['descriptor compressed size', () => badDescriptor(2), DESCRIPTOR],
  ['descriptor uncompressed size', () => badDescriptor(3), DESCRIPTOR],
  ['bytes after the end of a compressed stream', () => two({ deflated: Buffer.concat([squeezed, Buffer.from('ride along')]) }), FILL],
  ['a compressed entry with another uncompressed size', () => two({ deflated: squeezed, usize: size + 1 }), FILL],
  ['a record the directory does not list', () => two({}, { hidden: [['evil.jar', B[1]]] }), /bytes between its last entry and the central directory/],
];
for (const [what, bytes, reason] of refusals) {
  // zipEntries alone, with no entry read afterwards: everything is refused on opening
  test(`zip refused: ${what}`, () => assert.throws(() => read(bytes()), reason));
}

const accepted = [
  ['an empty zip', () => zipBytes([]), []],
  ['stored entries', () => two(), ['a.txt', 'b.txt']],
  ['a compressed entry with a data descriptor', () => two(described), ['a.txt', 'b.txt']],
  ['an extra field that is not zip64', () => two({ localExtra: Buffer.from([0xfe, 0xca, 0, 0]) }), ['a.txt', 'b.txt']],
  // Gradle writes this in the unsigned build
  ['a local zip64 field that only repeats the sizes', () => two({ localExtra: zip64Field(size, size) }), ['a.txt', 'b.txt']],
  ['a directory listed in another order than the records', () => two({}, { reversed: true }), ['a.txt', 'b.txt']],
];
for (const [what, bytes, names] of accepted) {
  test(`zip read: ${what}`, () => {
    const got = read(bytes());
    assert.deepStrictEqual(Object.keys(got), names);
    if (names.length) assert.deepStrictEqual(got['a.txt'](), A[1]);
  });
}

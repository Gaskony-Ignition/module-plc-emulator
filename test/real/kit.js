// Shared building blocks for the suites: fixtures, devices, files in the gateway's data folder, OPC UA.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const L = require('./lib');
const G = require('./gateway');
const { exec, HOME } = require('./rig');
const { withSession } = require('./opc');

const STORE = `${HOME}/data/logix-emulator`;
const API = '/data/logixemulator';
const FIX = path.join(__dirname, 'fixtures');

const fix = (f) => fs.readFileSync(path.join(FIX, f), 'utf8');
const md5text = (t) => crypto.createHash('md5').update(t).digest('hex');
// md5 of a file in the gateway's data folder ('' when it is not there).
const md5 = (rel) => exec(`md5sum ${STORE}/${rel} 2>/dev/null | cut -d' ' -f1`);
const lsStore = (rel = '') => exec(`ls ${STORE}/${rel} 2>/dev/null`).split('\n').filter(Boolean);

// A controller export with n DINT tags: enough to need a second page in the tag browser (page size 200).
const bigL5k = (n) => `CONTROLLER BigCtl (ProcessorType := "1756-L83E")\n\tTAG\n${
  Array.from({ length: n }, (_, i) => `\t\tBulk_${String(i).padStart(3, '0')} : DINT (RADIX := Decimal) := ${i};`).join('\n')
}\n\tEND_TAG\nEND_CONTROLLER\n`;

// REST helpers for the module's own routes.
const get = (s, p) => L.call(s, 'GET', API + p);
const post = (s, p, b, h) => L.call(s, 'POST', API + p, b, h);
const del = (s, p) => L.call(s, 'DELETE', API + p);
const upload = (s, dev, name, content, extra = {}) =>
  L.call(s, 'POST', `${API}/upload?device=${dev}`, content, { 'X-Filename': name, 'Content-Type': 'text/plain', ...extra });
const live = async (s, dev) => (await get(s, `/device/${dev}/tags/live`)).json.values || {};
const statusOf = async (s, dev) => (await get(s, `/device/${dev}/status`)).json;
const devices = async (s) => (await get(s, '/devices')).json.devices || [];
const deviceNamed = async (s, n) => (await devices(s)).find((d) => d.name === n);

// Device resources, through the platform's own config API (what the gateway's device form saves).
async function createDevice(admin, name, o) {
  const r = await G.plat(admin, 'POST', '/resources/com.inductiveautomation.opcua/device', [G.deviceBody(name, o)]);
  if (r.status !== 200) throw new Error(`create ${name}: ${r.status} ${r.text.slice(0, 200)}`);
  const d = await L.until(() => deviceNamed(admin, name), 30000);
  if (!d) throw new Error(`device ${name} never appeared in the module's device list`);
  return d;
}
const resource = (admin, n) => G.plat(admin, 'GET', `/resources/find/com.inductiveautomation.opcua/device/${n}`);
async function editDevice(admin, name, mutate) {
  const cur = (await resource(admin, name)).json;
  mutate(cur.config.settings);
  const r = await G.plat(admin, 'PUT', '/resources/com.inductiveautomation.opcua/device', [{
    name, collection: 'core', enabled: cur.enabled, description: cur.description || '', signature: cur.signature, config: cur.config,
  }]);
  if (r.status !== 200) throw new Error(`edit ${name}: ${r.status} ${r.text.slice(0, 200)}`);
}
async function dropDevice(admin, name) {
  const cur = await resource(admin, name);
  if (cur.status !== 200) return cur;
  return G.plat(admin, 'DELETE', `/resources/com.inductiveautomation.opcua/device/${name}/${cur.json.signature}`);
}

// OPC UA, as the gateway's admin user, through the real OPC UA server.
const opc = (C, fn) => withSession(C.opcUrl, 'admin', C.password, fn);
const node = (dev, tag) => `ns=1;s=[${dev}]${tag}`;

module.exports = { STORE, API, fix, md5, md5text, lsStore, bigL5k, get, post, del, upload, live, statusOf, devices, deviceNamed, createDevice, resource, editDevice, dropDevice, opc, node, exec };

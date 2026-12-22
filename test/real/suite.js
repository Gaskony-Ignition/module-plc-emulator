// Real-gateway suite for the Logix PLC Emulator: REST routes, config forms, a real OPC UA client and the
// background jobs against a throwaway gateway, and the module's web page in headless Chromium.
// Run through run.sh (rig gateway, module install, ssh forward for OPC UA). See docs/TESTING.md.
// Every check does the action and then looks for the result where it lands: a file in the gateway's
// data folder, the device's tag values, an OPC UA read, a row in the config API.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const L = require('./lib');
const S = require('./setup');
const { E, GW, sleep, check, pass, until, dexec, writeIn, setPhase } = L;

const FIX = path.join(__dirname, 'fixtures');
const fix = (f) => fs.readFileSync(path.join(FIX, f), 'utf8');
const STORE = '/usr/local/bin/ignition/data/logix-emulator';
const API = '/data/logixemulator';
const PYTHON = E.PYTHON || 'python3';
const ONLY = (E.ONLY || '').split(',').filter(Boolean);
const want = (p) => !ONLY.length || ONLY.includes(p);

let admin, op, anon;

// ── helpers ──────────────────────────────────────────────────────────────────
const get = (s, p) => L.call(s, 'GET', API + p);
const post = (s, p, b, h) => L.call(s, 'POST', API + p, b, h);
const upload = (s, dev, name, content, extra = {}) =>
  L.call(s, 'POST', `${API}/upload?device=${dev}`, content, { 'X-Filename': name, 'Content-Type': 'text/plain', ...extra });
const live = async (s, dev) => ((await get(s, `/device/${dev}/tags/live`)).json.values) || {};
const statusOf = async (s, dev) => (await get(s, `/device/${dev}/status`)).json;

function devBody(name, o = {}) {
  return {
    name, collection: 'core', enabled: o.enabled !== false, description: '',
    config: {
      settings: {
        simulation: { defaultPattern: o.pattern || 'SINE', updateInterval: o.simInterval || 1000, enabled: !!o.sim },
        parser: {
          maxFileSizeMB: o.max || 50, reloadInterval: o.interval || 5, hotReload: o.hot !== false,
          parserType: o.parser || 'ROCKWELL', fileContent: o.content || '', fileName: o.fname || '',
        },
        general: { enabled: o.enabled !== false },
      },
      profile: { browsePath: '', type: 'com.gaskony.logixemulator.LogixEmulator' },
    },
  };
}
async function createDevice(name, o) {
  const r = await S.plat(admin, 'POST', '/resources/com.inductiveautomation.opcua/device', [devBody(name, o)]);
  if (r.status !== 200) throw new Error(`create ${name}: ${r.status} ${r.text.slice(0, 200)}`);
  await until(async () => (await get(admin, '/devices')).json.devices?.some((d) => d.name === name), 30000, 500);
}
async function editDevice(name, mutate) {
  const cur = (await S.plat(admin, 'GET', `/resources/find/com.inductiveautomation.opcua/device/${name}`)).json;
  mutate(cur.config.settings);
  const r = await S.plat(admin, 'PUT', '/resources/com.inductiveautomation.opcua/device', [{
    name, collection: 'core', enabled: cur.enabled, description: cur.description || '', signature: cur.signature, config: cur.config,
  }]);
  if (r.status !== 200) throw new Error(`edit ${name}: ${r.status} ${r.text.slice(0, 200)}`);
}
async function deleteDevice(name) {
  await S.plat(admin, 'DELETE', `/resources/com.inductiveautomation.opcua/device/${name}`);
}
const md5 = (name) => dexec(`md5sum ${STORE}/${name} 2>/dev/null | cut -d' ' -f1`);
const md5text = (t) => require('crypto').createHash('md5').update(t).digest('hex');
const storeFiles = () => dexec(`ls ${STORE} 2>/dev/null`).split('\n').filter(Boolean);

// A real OPC UA client, as a separate process: asyncua on this machine, through the ssh forward.
function opc(...args) {
  const r = spawnSync(PYTHON, [path.join(__dirname, 'opcua.py'), E.OPCUA_URL, ...args.map(String)], {
    encoding: 'utf8', env: { ...process.env, OPCUA_PASSWORD: E.GW_PASS }, timeout: 120000,
  });
  if (r.status !== 0) throw new Error(`opcua ${args.join(' ')} failed: ${(r.stderr || '').split('\n').slice(-4).join(' | ')}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}
const node = (dev, tag) => `ns=1;s=[${dev}]${tag}`;

// ── config forms (the gateway's own pages, driven in Chromium) ────────────────────────────
async function configPhase() {
  setPhase('config');
  const pg = admin.pg;
  const rowOf = (n) => pg.locator('.ia-data-grid-row', { hasText: n });
  const gotoList = async () => {
    await pg.goto(GW + '/app/connections/devices', { waitUntil: 'load' });
    await pg.locator('button', { hasText: 'Create Device Connection' }).waitFor({ timeout: 30000 });
    await pg.waitForTimeout(800);
  };
  const resource = async (n) => (await S.plat(admin, 'GET', `/resources/find/com.inductiveautomation.opcua/device/${n}`));
  const openEdit = async (n) => {
    await gotoList();
    await rowOf(n).locator('button').last().click();
    await pg.locator('[role=menu] li', { hasText: /^Edit$/ }).click();
    await pg.locator('button', { hasText: 'Save Changes' }).waitFor({ timeout: 15000 });
  };
  const save = async () => { await pg.locator('button', { hasText: 'Save Changes' }).click(); await pg.waitForTimeout(3000); };
  const pick = async (id, option) => {
    await pg.locator(`[id="${id}"], [name="${id}"]`).first().click();
    await pg.locator('[role=option]', { hasText: new RegExp(`^${option}`) }).first().click();
  };

  await check('Create a device through Config > Connections > Devices', async () => {
    await gotoList();
    await pg.locator('button', { hasText: 'Create Device Connection' }).click();
    await pg.getByText('Logix PLC Emulator').last().click();
    await pg.getByRole('button', { name: /Next/i }).click();
    await pg.locator('input[name=name]').fill('CfgDev');
    await pg.getByRole('button', { name: /^(Create|Save|Finish)/i }).last().click();
    await until(async () => (await resource('CfgDev')).status === 200, 15000, 500);
    const r = (await resource('CfgDev')).json;
    // The module built a device from it: the module's own route lists it.
    const dev = await until(async () => (await get(admin, '/devices')).json.devices?.find((d) => d.name === 'CfgDev'), 20000, 500);
    await gotoList();
    const shown = await rowOf('CfgDev').innerText();
    return pass(r.config.profile.type === 'com.gaskony.logixemulator.LogixEmulator' && dev && /Logix PLC Emulator/.test(shown),
      `resource=${r.config && r.config.profile.type} device=${JSON.stringify(dev)} row=${shown.replace(/\n/g, ' ')}`);
  });

  await check('Edit a device: parser type, auto-reload, reload interval, Max File Size (MB)', async () => {
    await openEdit('CfgDev');
    await pick('parser-type-input', 'JSON');
    await pg.locator('input[name="hot-reload-input"]').uncheck();
    await pg.locator('input[name="config.settings.parser.reloadInterval"]').fill('7');
    await pg.locator('input[name="config.settings.parser.maxFileSizeMB"]').fill('1');
    await save();
    const p = (await resource('CfgDev')).json.config.settings.parser;
    const dev = (await get(admin, '/devices')).json.devices.find((d) => d.name === 'CfgDev');
    return pass(p.parserType === 'JSON' && p.hotReload === false && p.reloadInterval === 7 && p.maxFileSizeMB === 1 && /JSON/.test(dev.parserType),
      `parser=${JSON.stringify(p)} device=${JSON.stringify(dev)}`);
  });

  await check('Edit a device: simulation settings (enable, update interval, default pattern)', async () => {
    await openEdit('CfgDev');
    await pg.locator('input[name="enabled-input"]').nth(1).check();
    await pg.locator('input[name="config.settings.simulation.updateInterval"]').fill('500');
    await pick('default-pattern-input', 'RAMP');
    await save();
    const s = (await resource('CfgDev')).json.config.settings.simulation;
    const dev = await until(async () => { const d = (await get(admin, '/devices')).json.devices.find((x) => x.name === 'CfgDev'); return d.simulationEnabled && d; }, 15000, 500);
    return pass(s.enabled === true && s.updateInterval === 500 && s.defaultPattern === 'RAMP' && dev, `sim=${JSON.stringify(s)} device=${JSON.stringify(dev)}`);
  });

  await check('Create or edit a device with L5K/JSON/CSV file content', async () => {
    const out = [];
    // L5K on create
    await createDevice('FileDev', { parser: 'ROCKWELL', content: fix('plant-a.l5k'), fname: 'filedev.l5k' });
    const a = await until(async () => { const v = await live(admin, 'FileDev'); return v['Controller:Global/Level_PV'] ? v : null; }, 20000, 500);
    out.push(['l5k', a && a['Controller:Global/Level_PV']]);
    // JSON on edit
    await editDevice('FileDev', (st) => { st.parser.parserType = 'JSON'; st.parser.fileContent = fix('plant.json'); st.parser.fileName = 'filedev.json'; });
    const j = await until(async () => { const v = await live(admin, 'FileDev'); return v['Controller:Global/Json_Level'] !== undefined ? v : null; }, 20000, 500);
    out.push(['json', j && Object.keys(j).sort().join(',')]);
    // CSV on edit
    await editDevice('FileDev', (st) => { st.parser.parserType = 'CSV'; st.parser.fileContent = 'name,type,value,description\nCsv_Speed,DINT,100,Motor speed\nCsv_Temp,REAL,72.5,Temp\n'; st.parser.fileName = 'filedev.csv'; });
    const c = await until(async () => { const v = await live(admin, 'FileDev'); return Object.keys(v).some((k) => k.includes('Csv_Speed')) ? v : null; }, 20000, 500);
    out.push(['csv', c && Object.keys(c).sort().join(',')]);
    const ok = a && a['Controller:Global/Level_PV'] === '12.5'
      && j && Object.keys(j).every((k) => k.includes('Json_')) && Object.keys(j).length === 2
      && c && Object.keys(c).length === 2 && Object.keys(c).every((k) => k.includes('Csv_'));
    return pass(ok, JSON.stringify(out));
  });

  await check('Enable, disable or delete a device', async () => {
    const names = () => get(admin, '/devices').then((r) => r.json.devices.map((d) => d.name));
    await gotoList();
    await rowOf('CfgDev').locator('button').last().click();
    await pg.locator('[role=menu] li', { hasText: /^Disable$/ }).click();
    await pg.waitForTimeout(3000);
    const off = (await resource('CfgDev')).json.enabled;
    await gotoList();
    await rowOf('CfgDev').locator('button').last().click();
    await pg.locator('[role=menu] li', { hasText: /^Enable$/ }).click();
    await pg.waitForTimeout(3000);
    const on = (await resource('CfgDev')).json.enabled;
    await gotoList();
    await rowOf('CfgDev').locator('button').last().click();
    await pg.locator('[role=menu] li', { hasText: /^Delete$/ }).click();
    await pg.getByRole('button', { name: /^(Delete|Confirm|Yes|OK)/i }).last().click();
    await until(async () => (await resource('CfgDev')).status === 404, 15000, 500);
    const gone = await until(async () => !(await names()).includes('CfgDev'), 15000, 500);
    return pass(off === false && on === true && gone, `disabled=${off} enabled=${on} removedFromModule=${gone}`);
  });
}

module.exports = { fix, get, post, upload, live, statusOf, createDevice, editDevice, deleteDevice, md5, md5text, storeFiles, opc, node, STORE, API, configPhase };

// ── main ─────────────────────────────────────────────────────────────────────
if (require.main === module) {
  (async () => {
    admin = await L.session('admin', E.GW_PASS);
    await S.prepareGateway(admin);
    op = await L.session(S.OP_USER, E.GW_PASS);
    if (want('config')) await configPhase();
    await L.close();
    const failed = L.rows.filter((r) => r.res === 'FAIL');
    console.log(`\n${L.rows.length - failed.length}/${L.rows.length} passed`);
    process.exit(failed.length ? 1 : 0);
  })().catch((e) => { console.error(e); process.exit(1); });
}

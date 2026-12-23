// The gateway's own device pages (Connections > Devices > Connections) used to create, edit, disable and delete a
// Logix PLC Emulator device, driven in Chromium. The result is read back from the platform's config API and from
// the module's device list, never from the page.
const { check, pass, until, setPhase } = require('./lib');
const K = require('./kit');

module.exports = async function config(C) {
  setPhase('config');
  const { admin } = C;
  const pg = admin.pg;
  const NAME = 'CfgDev';
  const rowOf = (n) => pg.locator('.ia-data-grid-row', { hasText: n });
  const gotoList = async () => {
    await pg.goto(C.url + '/app/connections/devices', { waitUntil: 'load' });
    await pg.getByRole('button', { name: 'Create Device Connection' }).waitFor({ timeout: 30000 });
  };
  const rowMenu = async (n, item) => {
    await gotoList();
    const seen = [];
    const note = (r) => { if (/resources\/list/.test(r.url())) seen.push(`${new Date().toISOString().slice(11, 23)} list ${r.status()}`); };
    pg.on('response', note);
    try {
      const buttons = await rowOf(n).locator('button').count();
      await rowOf(n).locator('button').last().click();
      seen.push(`${new Date().toISOString().slice(11, 23)} clicked (${buttons} buttons in the row)`);
      await pg.locator('[role=menu] li', { hasText: new RegExp(`^${item}$`) }).click();
    } catch (e) {
      // say what the page looked like instead of only "timeout"
      throw new Error(`${String(e.message).split('\n')[0]} | row: ${(await rowOf(n).innerText().catch(() => 'gone')).replace(/\n/g, ' / ')} | menus open: ${await pg.locator('[role=menu]').count()} | ${seen.join('; ')}`);
    } finally { pg.off('response', note); }
  };
  // Disable, Enable and Delete ask "Are you sure?" in a dialog first.
  const confirm = (label) => pg.getByRole('button', { name: label, exact: true }).click();
  const openEdit = async (n) => {
    await rowMenu(n, 'Edit');
    await pg.getByRole('button', { name: 'Save Changes' }).waitFor({ timeout: 15000 });
  };
  const save = async () => {
    await pg.getByRole('button', { name: 'Save Changes' }).click();
    await pg.getByRole('button', { name: 'Create Device Connection' }).waitFor({ timeout: 15000 });
  };
  // The form opens in a drawer over the list; its two drop-downs are Parser Type and Default Simulation Pattern.
  const pick = async (which, option) => {
    await pg.locator(which === 'parser' ? '#parser-type-input' : '#default-pattern-input').click();
    await pg.locator('[role=option]', { hasText: new RegExp(`^${option}$`) }).first().click();
  };
  // leftovers of an aborted earlier run on a reused gateway
  for (const n of [NAME, 'FileDev']) { await K.dropDevice(admin, n); await until(async () => (await K.resource(admin, n)).status === 404, 15000); }
  const settings = async (n) => (await K.resource(admin, n)).json.config.settings;

  await check('Create a device on Connections > Devices > Connections: the form shows what each setting means, and the module builds the device', async () => {
    await gotoList();
    await pg.getByRole('button', { name: 'Create Device Connection' }).click();
    const driver = pg.getByRole('radio', { name: /Logix PLC Emulator/ });
    await driver.check();
    const pickerText = await pg.locator('label', { has: driver }).innerText();
    await pg.getByRole('button', { name: /Next/i }).click();
    await pg.locator('input[name=name]').fill(NAME);
    const form = await pg.locator('body').innerText();
    await pg.getByRole('button', { name: 'Create Device Connection' }).last().click();
    const res = await until(async () => { const r = await K.resource(admin, NAME); return r.status === 200 && r.json; }, 20000);
    // the device reports "Starting" until it has started (longer on 2027); read its status once it has left that state
    const dev = await until(async () => { const d = await K.deviceNamed(admin, NAME); return d && !/^Starting/.test(d.status) && d; }, 30000);
    await gotoList();
    // the grid fills the Driver column in once the driver's display name has loaded
    const shown = await until(async () => { const t = await rowOf(NAME).innerText(); return /Logix PLC Emulator/.test(t) && t; }, 15000, 500);
    return pass(res && res.config.profile.type === 'com.gaskony.logixemulator.LogixEmulator' && res.config.settings.parser.parserType === 'ROCKWELL'
      && dev && /Waiting for file upload/.test(dev.status) && /Logix PLC Emulator/.test(shown)
      && /ROCKWELL \(an L5K export from Studio 5000\), JSON or CSV/.test(form) && !/Connection Browser|Upload PLC File/.test(form)
      && /does not run any PLC logic/.test(pickerText),
    JSON.stringify({ type: res && res.config.profile.type, dev, shown: shown.replace(/\n/g, ' ') }));
  });

  await check('Edit a device: Parser Type, Auto-reload, Reload Interval and Max File Size (MB) are saved and reach the running device', async () => {
    await openEdit(NAME);
    await pick('parser', 'JSON');
    await pg.locator('input[id="hot-reload-input"]').uncheck();
    await pg.locator('input[name="config.settings.parser.reloadInterval"]').fill('7');
    await pg.locator('input[name="config.settings.parser.maxFileSizeMB"]').fill('1');
    await save();
    const p = (await settings(NAME)).parser;
    const dev = await until(async () => { const d = await K.deviceNamed(admin, NAME); return d && /JSON/.test(d.parserType) && d; }, 20000);
    // The device's own limit is applied: 1 MB refuses a 2 MB file
    const big = await K.upload(admin, NAME, 'big.json', JSON.stringify({ tags: [], pad: 'x'.repeat(1.5 * 1024 * 1024) }));
    return pass(p.parserType === 'JSON' && p.hotReload === false && p.reloadInterval === 7 && p.maxFileSizeMB === 1 && dev && big.status === 413,
      JSON.stringify({ p, dev, bigStatus: big.status }));
  });

  await check('Edit a device: Enable Simulation, Update Interval and Default Pattern are saved and switch the engine on', async () => {
    await openEdit(NAME);
    // 8.3 gives the General Enabled box and the simulation box the same id; 2027 gives it to the simulation box only. The last is the simulation box on both.
    await pg.locator('input[id="enabled-input"]').last().check();
    await pg.locator('input[name="config.settings.simulation.updateInterval"]').fill('500');
    await pick('pattern', 'RAMP');
    await save();
    const s = (await settings(NAME)).simulation;
    const dev = await until(async () => { const d = await K.deviceNamed(admin, NAME); return d && d.simulationEnabled && d; }, 20000);
    return pass(s.enabled === true && s.updateInterval === 500 && s.defaultPattern === 'RAMP' && dev, JSON.stringify({ s, dev }));
  });

  await check('A bad Update Interval is refused with a message that says what to enter', async () => {
    await openEdit(NAME);
    await pg.locator('input[name="config.settings.simulation.updateInterval"]').fill('5');
    await pg.getByRole('button', { name: 'Save Changes' }).click();
    const msg = await pg.getByText(/Simulation Update Interval must be at least 100 ms/).first().waitFor({ timeout: 10000 }).then(() => true, () => false);
    const stored = (await settings(NAME)).simulation.updateInterval;
    return pass(msg && stored === 500, `message shown=${msg} stored=${stored}`);
  });

  await check('A file given to the device through its configuration (L5K, JSON, CSV) builds that format\'s tags', async () => {
    const out = {};
    await K.createDevice(admin, 'FileDev', { parser: 'ROCKWELL', content: K.fix('plant-a.l5k'), fname: 'filedev.l5k' });
    out.l5k = await until(async () => { const v = await K.live(admin, 'FileDev'); return v['Controller:Global/Level_PV'] ? v : null; }, 20000);
    await K.editDevice(admin, 'FileDev', (st) => { st.parser.parserType = 'JSON'; st.parser.fileContent = K.fix('plant.json'); st.parser.fileName = 'filedev.json'; });
    out.json = await until(async () => { const v = await K.live(admin, 'FileDev'); return v['Controller:Global/Json_Level'] !== undefined ? v : null; }, 20000);
    await K.editDevice(admin, 'FileDev', (st) => { st.parser.parserType = 'CSV'; st.parser.fileContent = K.fix('plant.csv'); st.parser.fileName = 'filedev.csv'; });
    out.csv = await until(async () => { const v = await K.live(admin, 'FileDev'); return Object.keys(v).some((k) => k.includes('Csv_Speed')) ? v : null; }, 20000);
    const speed = await K.opc(C, (o) => o.read(K.node('FileDev', 'Csv_Speed')));
    return pass(out.l5k['Controller:Global/Level_PV'] === '12.5'
      && Object.keys(out.json).sort().join() === 'Controller:Global/Json_Count,Controller:Global/Json_Level'
      && Object.keys(out.csv).sort().join() === 'Controller:Global/Csv_Speed,Controller:Global/Csv_Temp' && speed.value === 100,
    JSON.stringify({ l5k: Object.keys(out.l5k).length, json: Object.keys(out.json), csv: out.csv, speed }));
  });

  await check('Disable, enable and delete a device on the Connections page: the module and the OPC UA server follow each step', async () => {
    await K.createDevice(admin, 'ToggleDev', { content: K.fix('plant-a.l5k'), fname: 'toggle.l5k' });
    await until(async () => (await K.statusOf(admin, 'ToggleDev')).status === 'Running', 20000);
    const served = async () => (await K.opc(C, (o) => o.read(K.node('ToggleDev', 'Level_PV')))).status;
    const before = await served();
    await rowMenu('ToggleDev', 'Disable');
    await confirm('Disable');
    const off = await until(async () => (await K.resource(admin, 'ToggleDev')).json.enabled === false, 15000);
    // a disabled device is not loaded: the module does not list it and the OPC UA server no longer serves its tags
    const gone = await until(async () => (await K.deviceNamed(admin, 'ToggleDev')) === undefined, 15000);
    const offServed = await served();
    await rowMenu('ToggleDev', 'Enable');
    await confirm('Enable');
    const on = await until(async () => (await K.resource(admin, 'ToggleDev')).json.enabled === true, 15000);
    const back = await until(async () => { const d = await K.deviceNamed(admin, 'ToggleDev'); return d && d.status === 'Running'; }, 20000);
    const onServed = await until(async () => (await served()) === 'Good', 20000);
    await rowMenu('ToggleDev', 'Delete');
    await confirm('Delete');
    const deleted = await until(async () => (await K.resource(admin, 'ToggleDev')).status === 404, 15000);
    const removed = await until(async () => (await K.deviceNamed(admin, 'ToggleDev')) === undefined, 15000);
    return pass(before === 'Good' && off && gone && offServed === 'BadNodeIdUnknown' && on && back && onServed && deleted && removed,
      JSON.stringify({ before, off, gone, offServed, on, back, onServed, deleted, removed }));
  });

  await K.dropDevice(admin, 'FileDev');
  await K.dropDevice(admin, NAME);
};

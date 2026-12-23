// Recaptures the README screenshots from a throwaway gateway: `node screenshots.js` writes docs/images/*.png.
// The devices are synthetic (fixtures/demo-plant.l5k); one is given a truncated export so the failure state shows.
const fs = require('node:fs');
const path = require('node:path');
const L = require('./lib');
const K = require('./kit');
const rig = require('./rig');

const OUT = path.join(__dirname, '..', '..', 'docs', 'images');

rig.withGateway(async (g) => {
  const admin = await L.session(g.url, 'admin', g.password);
  const demo = K.fix('demo-plant.l5k');
  await K.createDevice(admin, 'DemoWWTP', { content: demo, fname: 'DemoWWTP.L5K', sim: true, simInterval: 1000 });
  await K.createDevice(admin, 'Packaging_PLC', { content: demo.slice(0, Math.floor(demo.length * 0.4)), fname: 'Packaging.L5K', sim: false });
  await L.until(async () => (await K.statusOf(admin, 'DemoWWTP')).status === 'Running', 30000);
  await L.until(async () => /^Error/.test((await K.statusOf(admin, 'Packaging_PLC')).status), 30000);

  const ui = await L.session(g.url, 'admin', g.password, { width: 1366, height: 640 }, 2);
  const pg = ui.pg;
  const nav = pg.locator('nav.nav-sidebar');
  const view = pg.locator('#main-content');
  const shot = (name) => pg.screenshot({ path: path.join(OUT, name) });
  await pg.goto(g.url + '/app/logix-connection-browser', { waitUntil: 'load' });
  await view.getByRole('heading', { name: 'Dashboard' }).waitFor({ timeout: 30000 });
  await pg.getByText('392').first().waitFor({ timeout: 30000 });
  await pg.waitForTimeout(1000);
  await shot('connection-browser-dashboard.png');

  await nav.getByRole('button', { name: 'Tags', exact: true }).click();
  await pg.getByLabel('Device', { exact: true }).selectOption('DemoWWTP');
  await view.locator('.tbv-stats').waitFor();
  await view.locator('.tbv-folder', { hasText: 'Controller:Global' }).click();
  await view.locator('.tbv-folder', { hasText: 'PUMP_101' }).first().click();
  await K.post(admin, '/device/DemoWWTP/tag/simulate', { tagPath: 'Controller:Global/PUMP_101/FlowRate', enabled: true, pattern: 'sine' });
  await K.post(admin, '/device/DemoWWTP/tag/simulate', { tagPath: 'Controller:Global/PUMP_101/RunHours', enabled: true, pattern: 'ramp' });
  await view.getByTitle('Enable live updates').click();
  await pg.waitForTimeout(4000);
  await shot('tag-browser-live-tree.png');
  await K.post(admin, '/device/DemoWWTP/simulation/all', { enabled: false });

  await nav.getByRole('button', { name: 'Simulation', exact: true }).click();
  await pg.locator('.sim-device-card', { hasText: 'DemoWWTP' }).locator('.sim-device-header').click();
  await pg.locator('.sim-device-card', { hasText: 'DemoWWTP' }).getByRole('button', { name: 'Enable All' }).click();
  await pg.getByText(/tags simulating/).waitFor();
  await pg.waitForTimeout(1500);
  await shot('simulation-control.png');

  await pg.goto(g.url + '/app/connections/devices', { waitUntil: 'load' });
  await pg.getByRole('button', { name: 'Create Device Connection' }).waitFor();
  await pg.getByText('RUNNING').first().waitFor();
  await pg.waitForTimeout(1000);
  await shot('opc-device-connections.png');
  console.log('screenshots written to', OUT);
}).then(async () => { await L.close(); process.exit(0); }).catch((e) => { console.error(e); process.exit(1); });

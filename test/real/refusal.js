// Each gateway must refuse the other version's file, so nobody runs the wrong one without noticing.
//   node refusal.js                                                             8.3.10 gets the 2027 file
//   IGNITION_IMAGE=inductiveautomation/ignition:2027.2.0-beta4 node refusal.js  2027 gets the 8.3 file
// PLC_MODL names a signed file instead of the unsigned build (it must be the file for the OTHER version).
// Same install as the suite, then it asks the gateway what became of the module and quotes the gateway's own words.
// Exit 0 when the module is not running and the gateway says why; 1 when it runs, or the gateway gives no reason.
const path = require('node:path');
const R = require('./rig');
const L = require('./lib');

R.withGateway(async ({ url, password, file }) => {
  const s = await L.session(url, 'admin', password);
  const page = '/app/platform/system/modules';
  await s.pg.goto(url + page, { waitUntil: 'networkidle' });
  await s.pg.getByText('Logix PLC Emulator').first().waitFor({ timeout: 30000 }).catch(() => {});
  const text = (await s.pg.locator('body').innerText()).replace(/\s+/g, ' ');
  const i = text.indexOf('Logix PLC Emulator');
  const row = i < 0 ? '(not listed)' : text.slice(i, i + 60);
  const health = await s.ctx.request.get(url + '/data/logixemulator/health', { failOnStatusCode: false });
  await s.ctx.close(); await L.close();
  const logs = R.sh('docker', ['logs', R.NAME], { allowFail: true }).split('\n')
    .filter((l) => /Module "Logix PLC Emulator" requires Ignition .* is not compatible with Ignition/.test(l)).map((l) => l.trim().slice(0, 400));
  console.log(`installed ${path.basename(file)} on ${R.IMAGE}`);
  console.log(`Modules page (${page}): "${row}"`);
  console.log(`module route /data/logixemulator/health -> ${health.status()}`);
  console.log('gateway log lines refusing the module:\n' + (logs.length ? logs.slice(-4).map((l) => '  ' + l).join('\n') : '  (none)'));
  const running = health.status() === 200 || /\brunning\b|\bactive\b/i.test(row);
  const said = logs.length > 0;
  const ok = !running && said;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${R.IMAGE} ${running ? 'RUNS the wrong file' : 'does not run the wrong file'}; ${said ? 'its log refuses it for its version' : 'its log has no version refusal'}`);
  return ok ? 0 : 1;
}, { wrong: true }).then((c) => process.exit(c), (e) => { console.error(e); process.exit(1); });

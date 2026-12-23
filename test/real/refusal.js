// Each gateway must refuse the other's file, so nobody installs the wrong one silently.
//   IGNITION_IMAGE=inductiveautomation/ignition:8.3.10 node refusal.js          (installs the 2027 file)
//   IGNITION_IMAGE=inductiveautomation/ignition:2027.2.0-beta4 node refusal.js  (installs the 8.3 file)
// Same install as the suite (file in user-lib/modules, restart, trust the unsigned certificate if asked), then it
// asks the gateway what became of the module and quotes the gateway's own words. Exit 1 if the module is Running.
const path = require('node:path');
const R = require('./rig');
const L = require('./lib');
const IMAGE = process.env.IGNITION_IMAGE || 'inductiveautomation/ignition:8.3.10';

R.withGateway(async ({ url, password }) => {
  const s = await L.session(url, 'admin', password);
  const get = async (p) => { const r = await s.ctx.request.get(url + p, { failOnStatusCode: false }); return { status: r.status(), text: await r.text() }; };
  const q = await get('/data/api/v1/modules/quarantined?limit=50&offset=0');
  const h = await get('/data/api/v1/modules/healthy?limit=-1&offset=0');
  const health = await get('/data/logixemulator/health');
  const ours = (j) => { try { return (JSON.parse(j).items || []).filter((m) => /logixemulator/.test(m.id)); } catch (e) { return []; } };
  const quarantined = ours(q.text), healthy = ours(h.text);
  console.log(`quarantined list (GET /data/api/v1/modules/quarantined): ${JSON.stringify(quarantined)}`);
  console.log(`healthy list entry for the module: ${JSON.stringify(healthy.map((m) => ({ id: m.id, version: m.version, state: m.state })))}`);
  console.log(`module route /data/logixemulator/health -> ${health.status}`);
  const logs = R.sh('docker', ['logs', R.NAME], { allowFail: true }).split('\n')
    .filter((l) => /Logix PLC Emulator|logixemulator/i.test(l) && !/Migrat|Driver/.test(l)).map((l) => l.replace(/^.*?\| /, '')).slice(-8);
  console.log('gateway log lines naming the module:\n' + (logs.length ? logs.map((l) => '  ' + l.slice(0, 400)).join('\n') : '  (none)'));
  await s.ctx.close(); await L.close();
  const running = healthy.some((m) => m.state === 'ACTIVE') || health.status === 200;
  console.log(running ? `RESULT: ${IMAGE} RAN the wrong file` : `RESULT: ${IMAGE} did not run the wrong file`);
  return running ? 1 : 0;
}, { wrong: true }).then((c) => { console.log(`(installed ${path.basename(R.findModl(IMAGE, true))})`); process.exit(c); }).catch((e) => { console.error(e); process.exit(1); });

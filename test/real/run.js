// Runs every suite against a throwaway Ignition gateway with the module installed.
//   node run.js                 all phases        ONLY=rest,ui node run.js   some of them
// Needs Docker, Node 18+, `npm install` and `npx playwright install chromium` (or CHROMIUM_PATH) in this folder, and the
// module built first: `./gradlew build` in the repo root leaves build/LogixPLCEmulator-<version>.unsigned.modl.
// Development only: REUSE_GATEWAY_URL + REUSE_GATEWAY_PASSWORD run against a gateway you already started.
const PHASES = { rest: './suite-rest', opcua: './suite-opcua', config: './suite-config', ui: './suite-ui' };
const only = (process.env.ONLY || '').split(',').filter(Boolean);
// Checked before anything is loaded or started: each of these would otherwise exit 0 having tested less than it says.
const refuse = (why) => { console.error(why); process.exit(1); };
const unknown = only.filter((name) => !Object.hasOwn(PHASES, name));
if (unknown.length) refuse(`ONLY names no suite: ${unknown.join(', ')} (suites: ${Object.keys(PHASES).join(', ')})`);
if (process.env.PLC_MODL !== undefined) {
  if (process.env.REUSE_GATEWAY_URL) refuse('REUSE_GATEWAY_URL is set with PLC_MODL: the release run installs that file on its own gateway. Unset REUSE_GATEWAY_URL.');
  if (only.length) refuse('ONLY is set with PLC_MODL: the release run is every suite. Unset ONLY.');
}

const L = require('./lib');
const G = require('./gateway');
const rig = require('./rig');

async function main(g) {
  const C = { ...g };
  C.admin = await L.session(C.url, 'admin', C.password);
  await G.addUsers(C.admin);
  C.op = await L.session(C.url, G.OP_USER, C.password);
  const as = {};
  for (const u of G.ADMINS) as[u] = await L.session(C.url, u, C.password);
  C.anon = await (async () => { // a visitor who has not signed in
    const b = await require('./browser').launch();
    const ctx = await b.newContext();
    return { ctx, gw: C.url };
  })();
  C.ui = await L.session(C.url, 'admin', C.password, { width: 1366, height: 640 });
  await C.ui.ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  for (const [name, file] of Object.entries(PHASES)) {
    if (only.length && !only.includes(name)) continue;
    const own = { rest: 'plc-admin-rest', opcua: 'plc-admin-opcua', config: 'plc-admin-config', ui: 'plc-admin-ui' }[name];
    C.admin = as[own]; // this phase's own Administrator, so its writes count against its own rate limit
    C.limited = as['plc-admin-limit'];
    try { await require(file)(C); } catch (e) { L.rows.push({ phase: name, name: `${name} phase aborted`, res: 'FAIL', detail: String(e.stack || e).slice(0, 1500) }); console.log(`FAIL  [${name}] phase aborted\n      ${e.stack || e}`); }
  }
  await L.close();
  const failed = L.rows.filter((r) => r.res === 'FAIL');
  console.log(`\n${L.rows.length - failed.length}/${L.rows.length} passed${failed.length ? `, ${failed.length} FAILED` : ''}`);
  return failed.length ? 1 : 0;
}

(async () => {
  let code;
  if (process.env.REUSE_GATEWAY_URL) {
    code = await main({ url: process.env.REUSE_GATEWAY_URL, opcUrl: process.env.REUSE_OPCUA_URL || 'opc.tcp://localhost:62541', password: process.env.REUSE_GATEWAY_PASSWORD, exec: rig.exec });
  } else {
    code = await rig.withGateway(main);
  }
  process.exit(code);
})().catch((e) => { console.error(e); process.exit(1); });

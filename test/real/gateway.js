// Talking to the gateway's own platform API (config resources) and preparing it for the suite.
const crypto = require('node:crypto');
const { sleep, call, transport } = require('./lib');
const { exec, HOME } = require('./rig');

const TYPE_ID = 'com.gaskony.logixemulator.LogixEmulator';
const OP_USER = 'plc-operator';
const CORE = `${HOME}/data/config/resources/core`;

// The platform's CSRF token, from the session the web app reads it from.
async function token(s) {
  const j = await transport(async () => (await s.ctx.request.get(s.gw + '/data/app/session')).json());
  const t = j.csrfToken || (j.userPayload && j.userPayload.csrfToken);
  if (!t) throw new Error('no CSRF token in /data/app/session: ' + Object.keys(j));
  return t;
}
async function plat(s, method, path, body) {
  const tok = await token(s);
  const r = await transport(() => s.ctx.request.fetch(s.gw + '/data/api/v1' + path, {
    method, failOnStatusCode: false, timeout: 60000,
    headers: { 'X-CSRF-Token': tok, 'Content-Type': 'application/json' },
    data: body === undefined ? undefined : JSON.stringify(body),
  }));
  const text = await r.text();
  let json = {};
  try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
  return { status: r.status(), json, text };
}

// A device resource body as the gateway's device form saves it.
function deviceBody(name, o = {}) {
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
      profile: { browsePath: '', type: TYPE_ID },
    },
  };
}

// Extra gateway users, written into the user source and picked up with a config scan. Each suite signs in as its
// own Administrator because the module rate-limits mutating routes per user (600 an hour), and one user could not
// run the whole suite inside that. plc-operator holds only an Operator role, to prove the Administrator gate.
const ADMINS = ['plc-admin-rest', 'plc-admin-opcua', 'plc-admin-config', 'plc-admin-ui', 'plc-admin-limit'];
async function addUsers(s) {
  const f = `${CORE}/ignition/user-source/default/users.json`;
  const users = JSON.parse(exec(`cat ${f}`));
  const admin = users.users.find((u) => u.username === 'admin');
  const role = { uuid: crypto.randomUUID(), rolename: 'Operator', createdDate: admin.createdDate, lastModifiedDate: admin.createdDate };
  if (!users.users.some((u) => u.username === OP_USER)) {
    users.roles.push(role);
    const op = JSON.parse(JSON.stringify(admin)); // same password hash as admin
    op.username = OP_USER; op.uuid = crypto.randomUUID(); op.roles = [role.uuid];
    users.users.push(op);
  }
  for (const name of ADMINS) {
    if (users.users.some((u) => u.username === name)) continue;
    const c = JSON.parse(JSON.stringify(admin));
    c.username = name; c.uuid = crypto.randomUUID();
    users.users.push(c);
  }
  exec(`cat > ${f}`, { input: JSON.stringify(users, null, 2) + '\n' });
  const r = await plat(s, 'POST', '/scan/config');
  if (r.status >= 400) throw new Error('config scan failed: ' + r.status + ' ' + r.text.slice(0, 200));
  await sleep(6000);
}

module.exports = { plat, deviceBody, addUsers, TYPE_ID, OP_USER, ADMINS };

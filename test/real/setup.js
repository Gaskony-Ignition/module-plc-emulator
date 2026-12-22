// Gateway set-up the suite needs before it starts: a second (non-Administrator) gateway user and an
// OPC UA server a client can reach. Config files are written into the gateway's data folder and
// registered with a config scan, the same as the Platform Overview "Scan File System" button.
const crypto = require('crypto');
const { E, GW, sleep, call, dexec, writeIn, until } = require('./lib');

const CFG = '/usr/local/bin/ignition/data/config/resources/core';
const OP_USER = 'plc-operator';

// The platform's own CSRF token, from the session the web app reads it from.
async function platformToken(s) {
  const r = await s.ctx.request.get(GW + '/data/app/session');
  const j = await r.json();
  const tok = j.csrfToken || (j.userPayload && j.userPayload.csrfToken);
  if (!tok) throw new Error('no CSRF token in /data/app/session: ' + Object.keys(j));
  return tok;
}

async function plat(s, method, path, body) {
  const tok = await platformToken(s);
  const r = await s.ctx.request.fetch(GW + '/data/api/v1' + path, {
    method, failOnStatusCode: false, timeout: 60000,
    headers: { 'X-CSRF-Token': tok, 'Content-Type': 'application/json' },
    data: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json = {};
  try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
  return { status: r.status(), json, text };
}

async function configScan(s) {
  const r = await plat(s, 'POST', '/scan/config');
  if (r.status >= 400) throw new Error('config scan failed: ' + r.status + ' ' + r.text.slice(0, 200));
  await sleep(6000);
}

async function prepareGateway(admin) {
  // Second user: a copy of admin (same password) holding only an Operator role.
  const f = `${CFG}/ignition/user-source/default/users.json`;
  const users = JSON.parse(dexec(`cat ${f}`));
  if (!users.users.some((u) => u.username === OP_USER)) {
    const copy = JSON.parse(JSON.stringify(users.users.find((u) => u.username === 'admin')));
    const role = { uuid: crypto.randomUUID(), rolename: 'Operator', createdDate: copy.createdDate, lastModifiedDate: copy.createdDate };
    users.roles.push(role);
    copy.username = OP_USER;
    copy.uuid = crypto.randomUUID();
    copy.roles = [role.uuid];
    users.users.push(copy);
    writeIn(f, JSON.stringify(users, null, 2) + '\n');
  }
  // OPC UA: the server answers on loopback only, wants encryption and signs users in against its own
  // user source. A client on the test machine reaches it through an ssh forward to the container, so bind
  // all addresses, allow an unsecured channel and sign users in against the gateway's default user source.
  const sc = `${CFG}/com.inductiveautomation.opcua/server-config/config.json`;
  const cfg = JSON.parse(dexec(`cat ${sc}`));
  cfg.endpoint.bindAddresses = ['0.0.0.0'];
  cfg.endpoint.securityPolicies = ['None', 'Basic256Sha256'];
  cfg.endpoint.messageSecurityModes = ['None', 'SignAndEncrypt'];
  cfg.authentication.authenticationProfile = 'default';
  writeIn(sc, JSON.stringify(cfg, null, 2) + '\n');
  await configScan(admin);
}

module.exports = { prepareGateway, plat, platformToken, configScan, OP_USER };

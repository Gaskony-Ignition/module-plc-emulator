// Shared helpers for the real-gateway suite: gateway sign-in, REST calls, check/until.
const { chromium } = require('/Home-Claude/ignition-claude-toolkit/plugins/ignition/skills/verify-view/tool/node_modules/playwright');
const { spawnSync } = require('child_process');

const E = process.env;
const GW = E.GW_URL;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
async function launch() {
  if (!browser) browser = await chromium.launch();
  return browser;
}

// A signed-in browser context for one gateway user. A fresh gateway greets its first visitor with a
// Quick Start dialog that blocks the Log In button.
async function session(user, password, viewport) {
  const b = await launch();
  const ctx = await b.newContext({ viewport: viewport || { width: 1366, height: 800 } });
  const pg = await ctx.newPage();
  await pg.goto(GW + '/web/home', { waitUntil: 'load', timeout: 90000 });
  await pg.waitForTimeout(2000);
  const no = pg.locator('text=No thanks');
  if (await no.count()) { await no.click(); await pg.waitForTimeout(800); }
  await pg.locator('text=Log In').first().click();
  const u = pg.locator('input').first(); await u.waitFor({ timeout: 30000 }); await u.fill(user); await u.press('Enter');
  const p = pg.locator('input[type="password"]').first(); await p.waitFor({ timeout: 30000 }); await p.fill(password); await p.press('Enter');
  await pg.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
  await pg.waitForTimeout(3000);
  // Signed in when the page shows the user's name instead of Log In.
  if (await pg.locator('text=Log In').count()) throw new Error(`sign-in as ${user} failed`);
  return { ctx, pg, user };
}

// A module-route call as a signed-in session. Mutating module routes want X-Requested-With.
async function call(s, method, url, body, headers = {}) {
  const opts = { method, headers: { 'X-Requested-With': 'XMLHttpRequest', ...headers }, timeout: 60000, failOnStatusCode: false };
  if (body !== undefined) {
    opts.data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    if (typeof body !== 'string' && !Buffer.isBuffer(body)) opts.headers['Content-Type'] = 'application/json';
  }
  const r = await s.ctx.request.fetch(GW + url, opts);
  const text = await r.text();
  let json = {};
  try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
  return { status: r.status(), json, text };
}

// ── results ──────────────────────────────────────────────────────────────────
const rows = [];
let phase = '';
const setPhase = (p) => { phase = p; };
async function check(name, fn) {
  let res, detail = '';
  try {
    const out = await fn();
    res = out === true || (out && out.pass) ? 'PASS' : 'FAIL';
    detail = out && out.detail ? out.detail : (out === true ? '' : JSON.stringify(out).slice(0, 300));
  } catch (e) { res = 'FAIL'; detail = 'error: ' + String(e.message).slice(0, 1500); }
  rows.push({ phase, name, res, detail });
  console.log(`${res}  [${phase}] ${name}${res === 'FAIL' ? '  - ' + detail : ''}`);
}
const pass = (cond, detail) => ({ pass: !!cond, detail });
async function until(fn, ms = 30000, step = 1000) {
  const end = Date.now() + ms; let v;
  while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(step); }
  return v;
}

// Commands inside the gateway container, through the rig tool.
function dexec(cmd, opts = {}) {
  const q = `'${cmd.replace(/'/g, `'\\''`)}'`;
  const remote = `docker exec -i ${opts.root ? '-u 0 ' : ''}${E.CONTAINER} sh -c ${q}`;
  const r = spawnSync(E.RIG_TOOL, ['sh', '--rig', E.RIG_RIG, remote], { encoding: 'utf8', input: opts.input || '' });
  if (r.status !== 0 && !opts.soft) throw new Error(`dexec failed: ${cmd}\n${r.stderr}`);
  return (r.stdout || '').trim();
}
// Write text to a path inside the container (as the gateway user).
const writeIn = (path, text) => dexec(`cat > ${path}`, { input: text });

module.exports = { E, GW, sleep, launch, session, call, check, pass, until, dexec, writeIn, rows, setPhase, close: async () => { if (browser) await browser.close(); } };

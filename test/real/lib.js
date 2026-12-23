// Helpers shared by the suites: sign in, call the gateway, record results.
const { launch } = require('./browser');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let browser;
async function getBrowser() { if (!browser) browser = await launch(); return browser; }

// A signed-in browser context for one gateway user. A fresh gateway greets its first visitor with a
// Quick Start dialog that blocks the Log In button.
async function session(gw, user, password, viewport, deviceScaleFactor = 1) {
  const b = await getBrowser();
  const ctx = await b.newContext({ viewport: viewport || { width: 1366, height: 640 }, deviceScaleFactor });
  const pg = await ctx.newPage();
  await pg.goto(gw + '/web/home', { waitUntil: 'load', timeout: 90000 });
  const no = pg.getByText('No thanks');
  // a fresh gateway shows this dialog once; later sessions do not
  if (await no.waitFor({ timeout: 4000 }).then(() => true, (e) => { if (e.name !== 'TimeoutError') throw e; return false; })) await no.click();
  await pg.getByText('Log In').first().click();
  // 8.3 shows one username box, then one password box. 2027 sends the visitor to its identity provider page, which has
  // the same two steps but also carries hidden verification and new-password boxes, so ask for the visible named boxes.
  const u = pg.locator('input[name="username"], input[type="text"]').first(); await u.waitFor({ state: 'visible', timeout: 30000 }); await u.fill(user); await u.press('Enter');
  const p = pg.locator('input[name="password"], input[type="password"]').first(); await p.waitFor({ state: 'visible', timeout: 30000 }); await p.fill(password); await p.press('Enter');
  // signed in when the session endpoint answers 200 (8.3 stays on /web, 2027 lands on /app)
  const ok = await until(async () => (await ctx.request.get(gw + '/data/app/session', { failOnStatusCode: false })).status() === 200, 30000, 500);
  if (!ok) throw new Error(`sign-in as ${user} did not produce a session`);
  await pg.waitForLoadState('networkidle', { timeout: 30000 });
  return { ctx, pg, user, gw };
}

// Transport only: a connection the gateway reset before any answer is opened again (up to 3 times). An HTTP answer,
// whatever its status, is never retried, and no assertion is.
async function transport(fn) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      if (i >= 3 || !/ECONNRESET|socket hang up/.test(String(e.message))) throw e;
      await sleep(300);
    }
  }
}

// An HTTP call as a signed-in session. Mutating module routes want X-Requested-With.
async function call(s, method, url, body, headers = {}) {
  const opts = { method, headers: { 'X-Requested-With': 'XMLHttpRequest', ...headers }, timeout: 60000, failOnStatusCode: false };
  if (body !== undefined) {
    const raw = typeof body === 'string' || Buffer.isBuffer(body);
    opts.data = raw ? body : JSON.stringify(body);
    if (!raw) opts.headers['Content-Type'] = 'application/json';
  }
  const r = await transport(() => s.ctx.request.fetch(s.gw + url, opts));
  const text = await r.text();
  let json = {};
  try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
  return { status: r.status(), json, text, headers: r.headers() };
}

// Polls fn until it returns something truthy: for results that land asynchronously (a reload, a tick).
// It is not a retry of a failed assertion; the caller still asserts on what it gets back.
async function until(fn, ms = 30000, step = 500) {
  const end = Date.now() + ms; let v;
  while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(step); }
  return v;
}

const rows = [];
let phase = '';
const setPhase = (p) => { phase = p; };
// A check passes only when fn returns true or {pass:true}. A thrown error is a failure.
async function check(name, fn) {
  let res, detail = '';
  try {
    const out = await fn();
    const ok = out === true || (out && out.pass === true);
    res = ok ? 'PASS' : 'FAIL';
    detail = out && out.detail ? out.detail : (ok ? '' : String(JSON.stringify(out)).slice(0, 400));
  } catch (e) { res = 'FAIL'; detail = 'error: ' + String(e.message).slice(0, 1500); }
  rows.push({ phase, name, res, detail });
  console.log(`${res}  [${phase}] ${name}${res === 'FAIL' ? '\n      ' + detail : ''}`);
}
const pass = (cond, detail) => ({ pass: !!cond, detail });

module.exports = { transport, sleep, session, call, until, check, pass, rows, setPhase, close: async () => { if (browser) await browser.close(); } };

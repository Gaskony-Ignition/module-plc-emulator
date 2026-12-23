// The module's REST routes, called on the real gateway as real gateway users. Each check does the action
// and then looks where the result lands: the file in the gateway's data folder, the device's tag tree, and
// the value a real OPC UA client reads from the gateway's own OPC UA server.
const { check, pass, until, setPhase, sleep } = require('./lib');
const K = require('./kit');
const G = require('./gateway');

const A = K.fix('plant-a.l5k');
const B = K.fix('plant-b.l5k');
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.001;
const fs = require('node:fs');
// the version this build says it is, read from the build file rather than guessed
const BUILD_VERSION = /^version = "([^"]+)"/m.exec(fs.readFileSync(require('node:path').join(__dirname, '..', '..', 'build.gradle.kts'), 'utf8'))[1];

module.exports = async function rest(C) {
  setPhase('rest');
  const { admin, op, anon } = C;
  const DEV = 'RestDev';
  K.exec(`rm -rf ${K.STORE}/versions/${DEV} ${K.STORE}/${DEV}.*`); // leftovers of an earlier run on a reused gateway
  await K.createDevice(admin, DEV, { sim: true });
  const read = (tag) => K.opc(C, (o) => o.read(K.node(DEV, tag)));

  await check('Health, auth status and auth check answer without signing in; stats need a session', async () => {
    const h = await K.get(anon, '/health');
    const st = await K.get(anon, '/auth/status');
    const ac = await K.get(anon, '/auth/check');
    const stats = await K.get(anon, '/system/stats');
    const statsA = await K.get(admin, '/system/stats');
    return pass(h.status === 200 && h.json.status === 'ok'
      && st.status === 200 && st.json.authenticated === false && st.json.loginUrl === '/web/login'
      && ac.status === 401 && ac.json.authenticated === false
      && stats.status === 401
      && statsA.status === 200 && statsA.json.success === true && typeof statsA.json.cpuUsage === 'number'
      && statsA.json.deviceCount >= 1 && statsA.json.moduleVersion === BUILD_VERSION,
    JSON.stringify({ h: h.json, st: st.json, ac: ac.status, anonStats: stats.status, stats: statsA.json }));
  });

  await check('Signed in, auth status and auth check report the session', async () => {
    const st = await K.get(admin, '/auth/status');
    const ac = await K.get(admin, '/auth/check');
    return pass(st.json.authenticated === true && ac.status === 200 && ac.json.authenticated === true, JSON.stringify([st.json, ac.json]));
  });

  await check('A new device without a file waits for one and lists in /devices and /device/:name/status', async () => {
    const d = await K.deviceNamed(admin, DEV);
    const s = await K.statusOf(admin, DEV);
    return pass(d && /Waiting for file upload/.test(d.status) && d.enabled === true && d.simulationEnabled === true
      && s.success && s.hasFile === false && s.deviceName === DEV && s.parserType === d.parserType, JSON.stringify([d, s]));
  });

  await check('Upload an L5K to a device: file lands on disk, tags build, OPC UA serves the values', async () => {
    const r = await K.upload(admin, DEV, 'plant-a.l5k', A);
    const onDisk = K.md5(`${DEV}.plant-a.l5k`);
    const s = await K.statusOf(admin, DEV);
    const level = await until(async () => { const v = await read('Level_PV'); return v.status === 'Good' && v; }, 20000);
    return pass(r.status === 200 && r.json.success && r.json.parseSummary.controllerTagCount === 8
      && onDisk === K.md5text(A) && s.hasFile && s.status === 'Running' && level && near(level.value, 12.5),
    JSON.stringify({ status: r.status, body: r.json, onDisk, expected: K.md5text(A), s, level }));
  });

  await check('Upload refuses what it cannot use, says why, and leaves the device on its last good file', async () => {
    const before = K.md5(`${DEV}.plant-a.l5k`);
    const bad = await K.upload(admin, DEV, 'bad.l5k', 'this is not an export');
    const x = await K.upload(admin, DEV, 'plant.l5x', '<RSLogix5000Content/>');
    const none = await K.upload(admin, 'NoSuchDevice', 'plant-a.l5k', A);
    const empty = await K.upload(admin, DEV, 'empty.l5k', '');
    const nocsrf = await K.upload(admin, DEV, 'plant-b.l5k', B, { 'X-Requested-With': '' });
    return pass(bad.status === 400 && /does not appear to be a valid/.test(bad.json.error)
      && x.status === 400 && /L5X .* not a supported format.*L5K/.test(x.json.error)
      && none.status === 404 && /Device not found/.test(none.json.error) && /Create the device first/.test(none.json.hint)
      && empty.status === 400 && /empty/.test(empty.json.error)
      && nocsrf.status === 403 && /CSRF/.test(nocsrf.json.error)
      && K.md5(`${DEV}.plant-a.l5k`) === before && !K.lsStore().some((f) => /bad|plant\.l5x|plant-b/.test(f) && f.startsWith(DEV)),
    JSON.stringify([bad.json, x.json, none.json, empty.json, nocsrf.json]));
  });

  await check('An upload with a path in X-Filename is refused with 400 naming the rule, not a 500, and nothing is stored', async () => {
    const before = K.lsStore().length;
    const rs = [];
    for (const n of ['../x.l5k', 'a/b.l5k', 'a\\b.l5k']) rs.push(await K.upload(admin, DEV, n, A));
    return pass(rs.every((r) => r.status === 400 && /Invalid file name: it must not be empty, contain '\.\.'/.test(r.json.error)) && K.lsStore().length === before, JSON.stringify(rs.map((r) => [r.status, r.json.error])));
  });

  await check('The upload size cap counts bytes: a chunked body of 3-byte characters just over 1 MB is refused although it is under 1 MB of characters', async () => {
    await K.createDevice(admin, 'ByteDev', { max: 1 });
    const cookies = (await admin.ctx.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
    const body = '€'.repeat(400000); // 400,000 characters, 1,200,000 bytes
    const status = await new Promise((resolve, reject) => {
      const u = new URL(C.url);
      const req = require('node:http').request({ host: u.hostname, port: u.port, path: `${K.API}/upload?device=ByteDev`, method: 'POST',
        headers: { cookie: cookies, 'X-Requested-With': 'XMLHttpRequest', 'X-Filename': 'big.csv', 'Content-Type': 'text/plain', 'Transfer-Encoding': 'chunked' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', reject);
      for (let i = 0; i < body.length; i += 50000) req.write(body.slice(i, i + 50000));
      req.end();
    });
    await K.dropDevice(admin, 'ByteDev');
    return pass(status === 413, `status ${status}`);
  });

  await check('Upload honours the device Max File Size (MB)', async () => {
    await K.createDevice(admin, 'TinyDev', { max: 1 });
    const r = await K.upload(admin, 'TinyDev', 'big.l5k', K.bigL5k(40000));
    await K.dropDevice(admin, 'TinyDev');
    return pass(r.status === 413 && /limit of 1 MB/.test(r.json.error) && /Max File Size/.test(r.json.error), r.text.slice(0, 300));
  });

  await check('Operator role: every read route answers, every mutating route is refused with 403 and changes nothing', async () => {
    const before = K.md5(`${DEV}.plant-a.l5k`);
    const reads = [`/devices`, `/device/${DEV}/status`, `/device/${DEV}/tags?limit=2`, `/device/${DEV}/tags/live`, `/device/${DEV}/tags/simulated`, `/device/${DEV}/versions`, '/system/stats'];
    const readCodes = [];
    for (const p of reads) readCodes.push((await K.get(op, p)).status);
    const muts = [
      K.upload(op, DEV, 'plant-b.l5k', B),
      K.del(op, `/device/${DEV}/delete`),
      K.post(op, `/device/${DEV}/versions/revert`, { filename: 'x' }),
      K.post(op, `/device/${DEV}/tag/write`, { tagPath: 'Controller:Global/Setpoint', value: '1', dataType: 'REAL' }),
      K.post(op, `/device/${DEV}/tag/simulate`, { tagPath: 'Controller:Global/Sim_Ramp', enabled: true }),
      K.post(op, `/device/${DEV}/simulation/scope`, { scope: 'Programs', enabled: true }),
      K.post(op, `/device/${DEV}/simulation/all`, { enabled: true }),
    ];
    const mutCodes = (await Promise.all(muts)).map((r) => r.status);
    const sp = await read('Setpoint');
    return pass(readCodes.every((c) => c === 200) && mutCodes.every((c) => c === 403)
      && K.md5(`${DEV}.plant-a.l5k`) === before && near(sp.value, 50), JSON.stringify({ readCodes, mutCodes, sp }));
  });

  await check('Tag tree, children and flat search return the device\'s tags', async () => {
    const root = await K.get(admin, `/device/${DEV}/tags?limit=50&depth=1`);
    const kids = await K.get(admin, `/device/${DEV}/tags/children?path=${encodeURIComponent('Programs/MainProgram')}&offset=0&limit=10`);
    const flat = await K.get(admin, `/device/${DEV}/tags?flat=true&limit=50&search=level`);
    const names = (r) => (r.json.tags || []).map((t) => t.name).sort().join(',');
    return pass(root.json.totalTags === 10 && names(root) === 'Controller:Global,Programs'
      && names(kids) === 'LocalCount,LocalFlag' && names(flat) === 'Level_PV'
      && (await K.get(admin, `/device/${DEV}/tags/children`)).status === 400,
    JSON.stringify([names(root), names(kids), names(flat), root.json.totalTags]));
  });

  await check('Live values are the server\'s current values, not the file\'s: a value changed over OPC UA shows in /tags/live, and every live value equals an OPC UA read', async () => {
    // change values on the OPC UA server first, so a route that returned the parsed file would disagree
    await K.opc(C, async (o) => { await o.write(K.node(DEV, 'Batch_Count'), 7777, 'Int32'); await o.write(K.node(DEV, 'Pump_Run'), true, 'Boolean'); await o.write(K.node(DEV, 'Program:MainProgram.LocalCount'), 4242, 'Int32'); });
    const v = await K.live(admin, DEV);
    const reads = await K.opc(C, async (o) => {
      const out = {};
      for (const k of Object.keys(v)) {
        const id = k.startsWith('Programs/') ? k.replace(/^Programs\/([^/]+)\//, 'Program:$1.') : k.replace('Controller:Global/', '');
        out[k] = (await o.read(K.node(DEV, id))).value;
      }
      return out;
    });
    // the route sends text ("50.0"), the client a number (50): compare as numbers where it is one
    const same = (k) => (typeof reads[k] === 'number' ? Number(v[k]) === reads[k] : String(reads[k]) === v[k]);
    const differ = Object.keys(v).filter((k) => !same(k));
    const written = { bc: v['Controller:Global/Batch_Count'], pr: v['Controller:Global/Pump_Run'], lc: v['Programs/MainProgram/LocalCount'] };
    await K.opc(C, async (o) => { await o.write(K.node(DEV, 'Batch_Count'), 7, 'Int32'); await o.write(K.node(DEV, 'Pump_Run'), false, 'Boolean'); await o.write(K.node(DEV, 'Program:MainProgram.LocalCount'), 100, 'Int32'); });
    return pass(Object.keys(v).length === 10 && differ.length === 0 && written.bc === '7777' && written.pr === 'true' && written.lc === '4242', JSON.stringify({ written, differ }));
  });

  await check('The Live view\'s polling budget outlasts a day open: 400 reads of /tags/live in a row are all answered (the old limit was 300 an hour)', async () => {
    const codes = [];
    for (let i = 0; i < 400; i++) codes.push((await K.get(admin, `/device/${DEV}/tags/live`)).status);
    const bad = codes.filter((c) => c !== 200);
    return pass(bad.length === 0, JSON.stringify({ n: codes.length, bad: [...new Set(bad)] }));
  });

  await check('Write a tag over REST: the OPC UA server returns the new value with its type kept', async () => {
    const w1 = await K.post(admin, `/device/${DEV}/tag/write`, { tagPath: 'Controller:Global/Setpoint', value: '61.5', dataType: 'REAL' });
    const w2 = await K.post(admin, `/device/${DEV}/tag/write`, { tagPath: 'Controller:Global/Batch_Count', value: '12', dataType: 'DINT' });
    const w3 = await K.post(admin, `/device/${DEV}/tag/write`, { tagPath: 'Controller:Global/Pump_Run', value: 'true', dataType: 'BOOL' });
    const [sp, bc, pr] = await K.opc(C, async (o) => [await o.read(K.node(DEV, 'Setpoint')), await o.read(K.node(DEV, 'Batch_Count')), await o.read(K.node(DEV, 'Pump_Run'))]);
    return pass([w1, w2, w3].every((w) => w.status === 200 && w.json.success)
      && near(sp.value, 61.5) && sp.type === 'Float' && bc.value === 12 && bc.type === 'Int32' && pr.value === true && pr.type === 'Boolean',
    JSON.stringify({ sp, bc, pr }));
  });

  await check('Write refuses a read-only tag (403) and text that is not a number (400), and the value is untouched', async () => {
    const ro = await K.post(admin, `/device/${DEV}/tag/write`, { tagPath: 'Controller:Global/RO_Count', value: '9', dataType: 'DINT' });
    const bad = await K.post(admin, `/device/${DEV}/tag/write`, { tagPath: 'Controller:Global/Setpoint', value: 'abc', dataType: 'REAL' });
    const missing = await K.post(admin, `/device/${DEV}/tag/write`, { tagPath: 'Controller:Global/Nope', value: '1', dataType: 'DINT' });
    const [roV, sp] = await K.opc(C, async (o) => [await o.read(K.node(DEV, 'RO_Count')), await o.read(K.node(DEV, 'Setpoint'))]);
    return pass(ro.status === 403 && /read-only/.test(ro.json.error)
      && bad.status === 400 && /'abc' is not a valid REAL value\. Enter a number/.test(bad.json.error)
      && missing.status === 404 && roV.value === 5 && near(sp.value, 61.5) && sp.type === 'Float',
    JSON.stringify([ro.json, bad.json, missing.json, roV, sp]));
  });

  await check('A REST write ignores the caller\'s dataType and is checked against the node: text, a lying type, NaN and Infinity are refused (400) and the node keeps its value and type', async () => {
    const w = (tagPath, body) => K.post(admin, `/device/${DEV}/tag/write`, { tagPath: `Controller:Global/${tagPath}`, ...body });
    const noType = await w('Batch_Count', { value: 'abc' });
    const lying = await w('Batch_Count', { value: 'abc', dataType: 'STRING' });
    const wrongKind = await w('Batch_Count', { value: '5.5', dataType: 'REAL' });
    const nan = await w('Setpoint', { value: 'NaN', dataType: 'REAL' });
    const inf = await w('Setpoint', { value: 'Infinity' });
    const flag = await w('Pump_Run', { value: 'abc' });
    const ok = await w('Batch_Count', { value: '9', dataType: 'STRING' }); // the node is a DINT: the claimed type is ignored, 9 fits
    const [bc, sp, pr] = await K.opc(C, async (o) => [await o.read(K.node(DEV, 'Batch_Count')), await o.read(K.node(DEV, 'Setpoint')), await o.read(K.node(DEV, 'Pump_Run'))]);
    await w('Batch_Count', { value: '7' });
    return pass([noType, lying, wrongKind, nan, inf, flag].every((r) => r.status === 400 && r.json.success === false)
      && /'abc' is not a valid DINT value\. Enter a whole number from -2147483648 to 2147483647\./.test(noType.json.error) && /NaN and infinity are refused/.test(nan.json.error) && /refused/.test(inf.json.error)
      && /true, false, 1 or 0/.test(flag.json.error) && ok.status === 200 && bc.value === 9 && bc.type === 'Int32' && sp.type === 'Float' && pr.type === 'Boolean' && pr.value === true, // true: set by the write check above, unchanged by the refused text
    JSON.stringify({ statuses: [noType, lying, wrongKind, nan, inf, flag, ok].map((r) => r.status), bc, sp, pr }));
  });

  await check('Simulate one tag: /tags/simulated lists it and its OPC UA value moves; toggling again stops it', async () => {
    const on = await K.post(admin, `/device/${DEV}/tag/simulate`, { tagPath: 'Controller:Global/Sim_Ramp', enabled: true, pattern: 'ramp' });
    const listed = (await K.get(admin, `/device/${DEV}/tags/simulated`)).json;
    const seen = await K.opc(C, (o) => o.monitor(K.node(DEV, 'Sim_Ramp'), 4000));
    const off = await K.post(admin, `/device/${DEV}/tag/simulate`, { tagPath: 'Controller:Global/Sim_Ramp', enabled: false });
    await sleep(1500);
    const a = (await read('Sim_Ramp')).value; await sleep(2500); const b = (await read('Sim_Ramp')).value;
    const after = (await K.get(admin, `/device/${DEV}/tags/simulated`)).json;
    return pass(on.json.success && listed.count === 1 && listed.simulatedTags[0].path === 'Controller:Global/Sim_Ramp' && listed.simulatedTags[0].pattern === 'ramp'
      && new Set(seen).size >= 3 && off.json.success && a === b && after.count === 0,
    JSON.stringify({ listed, changes: seen, a, b, after }));
  });

  await check('Simulate by scope: Programs starts the program tags only, a second call stops them', async () => {
    const on = await K.post(admin, `/device/${DEV}/simulation/scope`, { scope: 'Programs', enabled: true });
    const l1 = (await K.get(admin, `/device/${DEV}/tags/simulated`)).json.simulatedTags.map((t) => t.path).sort();
    const off = await K.post(admin, `/device/${DEV}/simulation/scope`, { scope: 'Programs', enabled: false });
    const l2 = (await K.get(admin, `/device/${DEV}/tags/simulated`)).json;
    const g = await K.post(admin, `/device/${DEV}/simulation/scope`, { scope: 'Controller:Global', enabled: true });
    const l3 = (await K.get(admin, `/device/${DEV}/tags/simulated`)).json.simulatedTags.map((t) => t.path);
    await K.post(admin, `/device/${DEV}/simulation/scope`, { scope: 'Controller:Global', enabled: false });
    return pass(on.json.success && JSON.stringify(l1) === JSON.stringify(['Programs/MainProgram/LocalCount', 'Programs/MainProgram/LocalFlag'])
      && off.json.success && l2.count === 0
      && g.json.success && g.json.skippedReadOnly === 1 && l3.length === 7 && l3.every((p) => p.startsWith('Controller:Global/')) && !l3.includes('Controller:Global/RO_Count'),
    JSON.stringify({ l1, l2: l2.count, g: g.json, l3 }));
  });

  await check('Simulate all: every writable tag is simulated, the read-only tag keeps its value, disabling clears the list', async () => {
    const on = await K.post(admin, `/device/${DEV}/simulation/all`, { enabled: true });
    const l1 = (await K.get(admin, `/device/${DEV}/tags/simulated`)).json;
    await sleep(3500);
    const ro = await read('RO_Count');
    const off = await K.post(admin, `/device/${DEV}/simulation/all`, { enabled: false });
    const l2 = (await K.get(admin, `/device/${DEV}/tags/simulated`)).json;
    return pass(on.json.success && l1.count === 9 && !l1.simulatedTags.some((t) => t.path.endsWith('RO_Count')) && ro.value === 5 && off.json.success && l2.count === 0,
    JSON.stringify({ on: on.json, count: l1.count, ro, off: off.json, l2: l2.count }));
  });

  await check('Simulation routes refuse a device whose simulation setting is off, with the setting to change', async () => {
    await K.createDevice(admin, 'NoSimDev', { content: A, fname: 'nosim.l5k', sim: false });
    const r = await K.post(admin, '/device/NoSimDev/simulation/all', { enabled: true });
    const t = await K.post(admin, '/device/NoSimDev/tag/simulate', { tagPath: 'Controller:Global/Sim_Ramp', enabled: true });
    await K.dropDevice(admin, 'NoSimDev');
    return pass(r.status === 409 && /Enable Simulation/.test(r.json.error) && t.status === 409, JSON.stringify([r.json, t.json]));
  });

  await check('List and revert file versions: the older upload is restored to disk and its tags come back', async () => {
    const up = await K.upload(admin, DEV, 'plant-a.l5k', B); // same file name as before: a second version of it
    const vs = (await K.get(admin, `/device/${DEV}/versions`)).json;
    // each upload also leaves a snapshot of itself; the one to go back to is the snapshot of the first upload (A)
    const old = (vs.versions || []).find((v) => !v.current && v.size === Buffer.byteLength(A));
    const cur = (vs.versions || []).find((v) => v.current);
    const tagsB = await until(async () => { const v = await K.live(admin, DEV); return v['Controller:Global/Reloaded_Tag'] !== undefined && v; }, 20000);
    const rev = old && await K.post(admin, `/device/${DEV}/versions/revert`, { filename: old.filename });
    const tagsA = await until(async () => { const v = await K.live(admin, DEV); return v['Controller:Global/Mode'] !== undefined && v; }, 20000);
    const bad = await K.post(admin, `/device/${DEV}/versions/revert`, { filename: 'nothing_20200101_000000.l5k' });
    return pass(up.status === 200 && vs.maxVersions === 5 && vs.count === 3 && old && cur && tagsB
      && rev && rev.json.success && tagsA && K.md5(`${DEV}.plant-a.l5k`) === K.md5text(A) && bad.status === 404 && /Unknown version/.test(bad.json.error),
    JSON.stringify({ vs, rev: rev && rev.json, onDisk: K.md5(`${DEV}.plant-a.l5k`), wantA: K.md5text(A), bad: bad.json }));
  });

  await check('Delete a device file: it leaves the disk, the device waits for a file, its tags leave the OPC UA server (browse and read), and a new upload brings them back', async () => {
    const browse = async () => (await K.opc(C, (o) => o.browseAll('ns=1;s=Devices'))).filter((n) => n.id.startsWith(`ns=1;s=[${DEV}]`));
    const before = (await browse()).length;
    const histBefore = K.lsStore(`versions/${DEV}`).length;
    const r = await K.del(admin, `/device/${DEV}/delete`);
    const s = await K.statusOf(admin, DEV);
    const tags = (await K.get(admin, `/device/${DEV}/tags?limit=5&depth=1`)).json;
    const gone = await K.opc(C, (o) => o.read(K.node(DEV, 'Level_PV')));
    const afterNodes = await browse();
    const again = await K.del(admin, `/device/${DEV}/delete`);
    const fileGone = K.md5(`${DEV}.plant-a.l5k`) === '';
    // history: the list is empty but the snapshots are still on disk
    const vlist = (await K.get(admin, `/device/${DEV}/versions`)).json;
    const histAfter = K.lsStore(`versions/${DEV}`).length;
    const up = await K.upload(admin, DEV, 'plant-a.l5k', A);
    const back = await until(async () => { const n = await browse(); return n.length > 1 && n; }, 20000);
    return pass(before > 10 && r.status === 200 && r.json.success && fileGone && s.hasFile === false && /Waiting for file upload/.test(s.status)
      && tags.totalTags === 0 && gone.status === 'BadNodeIdUnknown' && afterNodes.length <= 1 && again.status === 404
      && vlist.count === 0 && histBefore > 0 && histAfter === histBefore
      && up.status === 200 && back && back.some((n) => n.id === `ns=1;s=[${DEV}]Level_PV`) && back.length === before,
    JSON.stringify({ before, afterNodes: afterNodes.length, vlist: vlist.count, histBefore, histAfter, back: back && back.length }));
  });

  await check('Upload history is kept per file name: a new name starts its own list and the old name\'s snapshots stay on disk', async () => {
    const names = (r) => (r.json.versions || []).map((v) => v.filename);
    await K.upload(admin, DEV, 'one.l5k', A);
    await sleep(1100); // snapshots are named to the second (known issue)
    await K.upload(admin, DEV, 'one.l5k', A + '\n');
    const one = names(await K.get(admin, `/device/${DEV}/versions`));
    await K.upload(admin, DEV, 'two.l5k', B);
    const two = names(await K.get(admin, `/device/${DEV}/versions`));
    const disk = K.lsStore(`versions/${DEV}`);
    return pass(one.length >= 3 && one.every((n) => n.startsWith(`${DEV}.one`)) && two.length === 2 && two.every((n) => n.startsWith(`${DEV}.two`))
      && disk.some((f) => f.startsWith(`${DEV}.one_`)), JSON.stringify({ one, two, disk }));
  });

  await check('Every read route shares one per-user read budget: after 36,000 reads the next call to each of /system/stats, /devices, /status, /tags, /tags/children, /tags/simulated, /tags/live and /versions is 429 with Retry-After and a body naming the limit', async () => {
    const one = () => K.get(C.limited, '/system/stats');
    let n = 0;
    while (n < 36000) {
      const batch = await Promise.all(Array.from({ length: Math.min(100, 36000 - n) }, one));
      if (batch.some((r) => r.status !== 200)) return pass(false, `refused early at about call ${n}`);
      n += batch.length;
    }
    const routes = ['/system/stats', '/devices', `/device/${DEV}/status`, `/device/${DEV}/tags?limit=1`, `/device/${DEV}/tags/children?path=Programs`, `/device/${DEV}/tags/simulated`, `/device/${DEV}/tags/live`, `/device/${DEV}/versions`];
    const rs = [];
    for (const r of routes) rs.push([r, await K.get(C.limited, r)]);
    const other = await K.get(admin, '/system/stats');
    return pass(rs.every(([, r]) => r.status === 429 && Number(r.headers['retry-after']) > 0 && /Rate limit exceeded: the user limit of 36000 requests an hour/.test(r.json.error)) && other.status === 200,
      JSON.stringify(rs.map(([p, r]) => [p, r.status, r.json.error])));
  });

  await check('Mutating routes are rate limited per user: the 601st write inside the hour is refused with 429', async () => {
    // plc-admin-limit is used for nothing else, so its hourly budget of 600 writes starts full
    const codes = [];
    for (let i = 0; i < 601; i++) codes.push((await K.post(C.limited, `/device/${DEV}/simulation/all`, { enabled: false })).status);
    const next = await K.post(C.limited, `/device/${DEV}/simulation/all`, { enabled: false });
    const other = await K.post(admin, `/device/${DEV}/simulation/all`, { enabled: false }); // another user is not affected (409: this device has no file now, which is not what is being tested)
    return pass(codes.slice(0, 600).every((c) => c !== 429) && codes[600] === 429 && next.status === 429 && /Rate limit exceeded/.test(next.json.error) && other.status !== 429,
      JSON.stringify({ first600: [...new Set(codes.slice(0, 600))], firstRefused: codes[600], next: next.json, other: other.status }));
  });

  await K.dropDevice(admin, DEV);
};

// The module's own page (Connections > Logix PLC Emulator > Devices) in headless Chromium, 1366x640, clicking
// what a person clicks. Results are read where they land: the file on the gateway's disk, the REST status, the
// value a real OPC UA client reads. A toast or a label on the page is only ever the thing under test, never the proof.
const { check, pass, until, setPhase, sleep } = require('./lib');
const L = require('./lib');
const K = require('./kit');

const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.001;

module.exports = async function ui(C) {
  setPhase('ui');
  const { admin, ui: U } = C;
  const pg = U.pg;
  const A = K.fix('plant-a.l5k');
  const B = K.fix('plant-b.l5k');
  const nav = pg.locator('nav.nav-sidebar');
  const view = pg.locator('#main-content');
  const goto = (name) => nav.getByRole('button', { name, exact: true }).click();
  const rowOf = (name) => pg.locator('.tbv-row', { has: pg.locator('.tbv-name-text', { hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) });
  const read = (dev, tag) => K.opc(C, (o) => o.read(K.node(dev, tag)));

  K.exec(`rm -rf ${K.STORE}/versions/UiDev ${K.STORE}/UiDev.*`); // leftovers of an earlier run on a reused gateway
  await K.createDevice(admin, 'UiDev', { content: A, fname: 'ui.l5k', sim: true, simInterval: 500 });
  await until(async () => (await K.statusOf(admin, 'UiDev')).status === 'Running', 30000);
  await K.createDevice(admin, 'UiEmpty', { sim: false });
  await pg.goto(C.url + '/app/logix-connection-browser', { waitUntil: 'load' });
  await view.getByRole('heading', { name: 'Dashboard' }).waitFor({ timeout: 30000 });

  // ── navigation and dashboard ───────────────────────────────────────────────────────────────────────────
  await check('Sidebar: each of the four views opens and is marked as the current page', async () => {
    const seen = [];
    for (const [label, heading] of [['Devices', 'Device Manager'], ['Tags', 'Tag Browser'], ['Simulation', 'Simulation Control'], ['Dashboard', 'Dashboard']]) {
      await goto(label);
      await view.getByRole('heading', { name: new RegExp(`^${heading}`) }).waitFor({ timeout: 10000 });
      seen.push(await nav.getByRole('button', { name: label, exact: true }).getAttribute('aria-current'));
    }
    const buttons = await nav.getByRole('button').allInnerTexts();
    return pass(seen.every((s) => s === 'page') && !buttons.some((b) => /Diagnostics|Dedicated/.test(b)), JSON.stringify({ seen, buttons }));
  });

  await check('Sidebar: collapse and expand', async () => {
    const width = async () => (await nav.boundingBox()).width;
    await nav.getByRole('button', { name: 'Collapse sidebar' }).click();
    const collapsed = /collapsed/.test(await nav.getAttribute('class'));
    const w1 = await until(async () => (await width()) < 80 && (await width()), 5000, 100); // the width animates
    await nav.getByRole('button', { name: 'Expand sidebar' }).click();
    const expanded = /expanded/.test(await nav.getAttribute('class'));
    const w2 = await until(async () => (await width()) > 150 && (await width()), 5000, 100);
    // the keyboard shortcut does the same
    await pg.keyboard.press('Control+b');
    const byKey = await until(async () => /collapsed/.test(await nav.getAttribute('class')), 3000, 100);
    await pg.keyboard.press('Control+b');
    const byKeyBack = await until(async () => /expanded/.test(await nav.getAttribute('class')), 3000, 100);
    return pass(collapsed && expanded && w1 && w2 && byKey && byKeyBack, JSON.stringify({ collapsed, expanded, w1, w2, byKey, byKeyBack }));
  });

  await check('Skip link moves keyboard focus to the main content', async () => {
    await pg.getByRole('link', { name: 'Skip to main content' }).focus();
    await pg.keyboard.press('Enter');
    const focused = await pg.evaluate(() => document.activeElement && document.activeElement.id);
    return pass(focused === 'main-content', `focused element id: ${focused}`);
  });

  await check('Status bar shows the gateway\'s device and simulating counts', async () => {
    const rest = await K.devices(admin);
    const sims = rest.filter((d) => d.simulating).length;
    const bar = pg.locator('.global-status-bar');
    const ok = await until(async () => { const t = await bar.innerText(); return t.includes(`${rest.length} device`) && t.includes(`${sims} simulating`); }, 20000);
    return pass(ok, await bar.innerText());
  });

  await check('When the gateway says the session is gone, the page shows a login prompt that links to the gateway login', async () => {
    // a real second sign-in whose session is then ended: the page's own next health check (every 15 s) gets the gateway's 401
    const gone = await L.session(C.url, 'admin', C.password, { width: 1366, height: 640 });
    const p2 = gone.pg;
    await p2.goto(C.url + '/app/logix-connection-browser', { waitUntil: 'load' });
    await p2.locator('#main-content').getByRole('heading', { name: 'Dashboard' }).waitFor({ timeout: 30000 });
    await gone.ctx.clearCookies();
    const heading = await p2.getByRole('heading', { name: 'Authentication Required' }).waitFor({ timeout: 40000 }).then(() => true, () => false);
    const href = heading && await p2.getByRole('link', { name: 'Log In to Gateway' }).getAttribute('href');
    await p2.close();
    return pass(heading && href === '/web/login', JSON.stringify({ heading, href }));
  });

  await check('Dashboard: the counts match the gateway, and the quick actions open Devices and Tags', async () => {
    await goto('Dashboard');
    const rest = await K.devices(admin);
    const sims = rest.filter((d) => d.simulating).length;
    const healthy = rest.filter((d) => d.status === 'Running').length;
    let tags = 0;
    for (const d of rest) tags += (await K.get(admin, `/device/${d.name}/tags?limit=1&depth=1`)).json.totalTags || 0;
    const card = (label) => view.locator('.dashboard-stat-card', { hasText: new RegExp(`^${label}`, 'i') }).locator('.dashboard-stat-card-value');
    await until(async () => (await card('Devices').innerText()) === String(rest.length), 20000);
    await until(async () => (await card('Total Tags').innerText()) !== '0', 20000);
    const shown = { devices: await card('Devices').innerText(), tags: await card('Total Tags').innerText(), sim: await card('Simulating').innerText(), healthy: await card('Healthy').innerText() };
    await view.getByRole('button', { name: /View Devices/ }).click();
    const d = await view.getByRole('heading', { name: /^Device Manager/ }).isVisible();
    await goto('Dashboard');
    await view.getByRole('button', { name: /Browse Tags/ }).click();
    const t = await view.getByRole('heading', { name: /^Tag Browser/ }).isVisible();
    return pass(shown.devices === String(rest.length) && shown.sim === String(sims) && shown.tags === String(tags) && shown.healthy === String(healthy) && tags >= 10 && d && t, JSON.stringify({ shown, rest: rest.length, sims, tags, healthy }));
  });

  await check('Dashboard: when the gateway cannot be reached it says so, and Retry loads the numbers once it can', async () => {
    await goto('Devices');
    await pg.route('**/data/logixemulator/**', (r) => r.abort());
    await goto('Dashboard');
    const msg = await view.getByText(/Could not load the dashboard\. Could not reach the gateway/).waitFor({ timeout: 15000 }).then(() => true, () => false);
    await pg.unroute('**/data/logixemulator/**');
    await view.getByRole('button', { name: 'Retry' }).click();
    const back = await view.getByText(/Could not load the dashboard/).waitFor({ state: 'detached', timeout: 15000 }).then(() => true, () => false);
    return pass(msg && back, JSON.stringify({ msg, back }));
  });

  // ── Devices ────────────────────────────────────────────────────────────────────────────────────────────
  const dmSelect = () => pg.locator('#dm-device-select');
  const pickDevice = async (n) => {
    await goto('Devices');
    await dmSelect().selectOption(n);
    // the panel still shows the previous device until this one's status has loaded: wait for its name, and for the loading text to go
    await view.locator('.dm-device-info').filter({ hasText: new RegExp(`Device\\s*${n}\\s*Status`) }).waitFor();
    await view.getByText('Loading device info').waitFor({ state: 'detached' });
    await view.getByText('Current File').waitFor();
  };

  await check('Devices: refresh and select a device show its status, parser, simulation and file', async () => {
    await goto('Devices');
    await pg.getByTitle('Refresh').click();
    await dmSelect().selectOption('UiDev');
    await view.getByText('Current File').waitFor();
    const text = await view.locator('.dm-device-info').innerText();
    const statusColour = await view.locator('.dm-file-row', { hasText: /^Status/ }).locator('.dm-file-status').evaluate((e) => getComputedStyle(e).color);
    return pass(/UiDev/.test(text) && /Running/.test(text) && /Rockwell L5K/.test(text) && /Enabled/.test(text) && /ui\.l5k/.test(text) && statusColour !== 'rgb(255, 165, 0)', text.replace(/\n/g, ' | ') + ' colour=' + statusColour);
  });

  await check('Devices: the upload panel hides and shows', async () => {
    await pickDevice('UiDev');
    const zone = pg.locator('.dm-upload-zone');
    const before = await zone.isVisible();
    await view.getByRole('button', { name: 'Hide Upload' }).click();
    const hidden = !(await zone.isVisible());
    await view.getByRole('button', { name: 'Show Upload' }).click();
    return pass(before && hidden && (await zone.isVisible()), JSON.stringify({ before, hidden }));
  });

  await check('Devices: choose a file and Clear drops it; uploading nothing was sent', async () => {
    await pickDevice('UiDev');
    const before = K.md5('UiDev.plant-b.l5k');
    await pg.locator('input[type=file]').setInputFiles({ name: 'plant-b.l5k', mimeType: 'text/plain', buffer: Buffer.from(B) });
    const chosen = await view.locator('.dm-upload-filename').innerText();
    await view.getByRole('button', { name: 'Clear' }).click();
    const cleared = !(await view.locator('.dm-upload-filename').isVisible());
    const after = K.md5('UiDev.plant-b.l5k');
    const status = await K.statusOf(admin, 'UiDev');
    return pass(/plant-b\.l5k/.test(chosen) && cleared && before === '' && after === before && status.fileName === 'ui.l5k', JSON.stringify({ chosen, before, after, file: status.fileName }));
  });

  await check('Devices: dropping a file on the upload box chooses it, the same as the file picker', async () => {
    await pickDevice('UiDev');
    await pg.locator('.dm-upload-zone').evaluate((zone, text) => {
      const dt = new DataTransfer();
      dt.items.add(new File([text], 'dropped.l5k', { type: 'text/plain' }));
      zone.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, B);
    const chosen = await view.locator('.dm-upload-filename').innerText({ timeout: 10000 });
    await view.getByRole('button', { name: 'Clear' }).click();
    return pass(/dropped\.l5k/.test(chosen) && K.md5('UiDev.dropped.l5k') === '', chosen);
  });

  await check('Devices: Upload applies the chosen file — it is on disk, the device runs it, OPC UA serves the new tags', async () => {
    await pickDevice('UiDev');
    await pg.locator('input[type=file]').setInputFiles({ name: 'plant-b.l5k', mimeType: 'text/plain', buffer: Buffer.from(B) });
    await view.getByRole('button', { name: 'Upload', exact: true }).click();
    await view.getByText('Uploaded and applied to UiDev').waitFor({ timeout: 20000 });
    const onDisk = K.md5('UiDev.plant-b.l5k');
    const current = await view.locator('.dm-device-info').innerText();
    const tag = await until(async () => { const r = await read('UiDev', 'Reloaded_Tag'); return r.status === 'Good' && r; }, 20000);
    return pass(onDisk === K.md5text(B) && tag && tag.value === 42 && /Current File\s*UiDev\.plant-b\.l5k/.test(current), JSON.stringify({ onDisk, want: K.md5text(B), tag, current }));
  });

  await check('Devices: an upload the gateway refuses shows the gateway\'s reason and leaves the device alone', async () => {
    await pickDevice('UiDev');
    const before = K.md5('UiDev.plant-b.l5k');
    await pg.locator('input[type=file]').setInputFiles({ name: 'broken.l5k', mimeType: 'text/plain', buffer: Buffer.from('not an export') });
    await view.getByRole('button', { name: 'Upload', exact: true }).click();
    const err = await view.locator('.dm-upload-error').innerText({ timeout: 15000 });
    await view.getByRole('button', { name: 'Clear' }).click();
    return pass(/does not appear to be a valid RSLogix 5000 L5K export/.test(err) && K.md5('UiDev.plant-b.l5k') === before && K.md5('UiDev.broken.l5k') === '', err);
  });

  await check('Devices: File Versions lists the uploads and Revert (cancel, then confirm) restores the earlier file on disk', async () => {
    await pickDevice('UiDev');
    // a second upload under the same name makes a newer file with an older one behind it
    const B2 = B + '\n(* second *)\n';
    await sleep(1100); // snapshots are named to the second (known issue): keep the two uploads in different seconds
    await K.upload(admin, 'UiDev', 'plant-b.l5k', B2);
    await view.getByTitle('Refresh').click(); // Refresh re-reads the versions too
    const listed = (await K.get(admin, '/device/UiDev/versions')).json.versions;
    // The panel shows the previous list until the re-read lands, so wait for the new row before reading the count.
    await until(async () => (await view.locator('.dm-versions-row').count()) === listed.length, 10000, 200);
    const rows = await view.locator('.dm-versions-row').count();
    // the count is of the kept versions, not of the file in use listed above them
    const count = (await view.locator('.dm-versions-count').textContent()).trim();
    const wantCount = `${listed.filter((v) => !v.current).length} / 5 kept`;
    // the list is newest first (the file in use, then snapshots), so the last row is the snapshot of the first upload (B)
    const older = view.locator('.dm-versions-row').last().getByRole('button', { name: 'Revert' });
    await older.click();
    await pg.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    await pg.getByRole('dialog').waitFor({ state: 'detached', timeout: 20000 });
    // a faulty Cancel could close the dialog and revert behind it, so watch the file for a while before trusting it
    const cancelReverted = await until(async () => K.md5('UiDev.plant-b.l5k') === K.md5text(B), 4000, 200);
    const afterCancel = cancelReverted ? 'reverted after Cancel' : K.md5('UiDev.plant-b.l5k');
    await older.click();
    await pg.getByRole('dialog').getByRole('button', { name: 'Revert', exact: true }).click();
    await pg.getByRole('dialog').waitFor({ state: 'detached', timeout: 20000 });
    const reverted = await until(async () => K.md5('UiDev.plant-b.l5k') === K.md5text(B), 15000);
    return pass(rows === 3 && count === wantCount && afterCancel === K.md5text(B2) && reverted,
      JSON.stringify({ rows, count, wantCount, listedBeforeRevert: listed, afterCancel, reverted }));
  });

  await check('Devices: Delete PLC File asks first, Cancel keeps it, Delete File removes the file and the tags and says the device stays', async () => {
    await pickDevice('UiDev');
    await view.getByRole('button', { name: 'Delete PLC File' }).click();
    const dlg = pg.getByRole('dialog');
    const text = await dlg.innerText();
    await pg.keyboard.press('Escape'); // Escape closes the dialog without deleting
    const escaped = await dlg.waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false);
    await view.getByRole('button', { name: 'Delete PLC File' }).click();
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    const kept = K.md5('UiDev.plant-b.l5k') !== '';
    await view.getByRole('button', { name: 'Delete PLC File' }).click();
    await dlg.getByRole('button', { name: 'Delete File' }).click();
    await view.getByText(/The PLC file for UiDev was deleted\. The device is still configured/).waitFor({ timeout: 15000 });
    const s = await K.statusOf(admin, 'UiDev');
    const gone = await read('UiDev', 'Reloaded_Tag');
    return pass(/Delete the PLC file UiDev\.plant-b\.l5k from device UiDev/.test(text) && /device stays configured/.test(text) && escaped && kept
      && K.md5('UiDev.plant-b.l5k') === '' && s.hasFile === false && gone.status === 'BadNodeIdUnknown' && (await K.deviceNamed(admin, 'UiDev')) !== undefined,
    JSON.stringify({ text, kept, s: s.status, gone: gone.status }));
  });

  await check('Devices: a device with no file has nothing to delete, and the empty-device list explains how to add one', async () => {
    await pickDevice('UiEmpty');
    await view.getByText('No file loaded').waitFor({ timeout: 10000 });
    const disabled = await view.getByRole('button', { name: 'Delete PLC File' }).isDisabled();
    const info = await view.locator('.dm-device-info').innerText();
    return pass(disabled && /No file loaded/.test(info), info.replace(/\n/g, ' | '));
  });

  // ── Tags ───────────────────────────────────────────────────────────────────────────────────────────────
  await K.upload(admin, 'UiDev', 'plant-a.l5k', A);
  await K.createDevice(admin, 'BigDev', { content: K.bigL5k(450), fname: 'big.l5k' });
  await until(async () => (await K.statusOf(admin, 'BigDev')).status === 'Running', 30000);
  const tbvDevice = pg.getByLabel('Device', { exact: true });
  const pickTagDevice = async (n) => { await goto('Tags'); await tbvDevice.selectOption(n); await view.locator('.tbv-stats').waitFor({ timeout: 15000 }); };

  await check('Tags: select a device, the tree shows its folders and the counts; expanding a folder lists its tags', async () => {
    await pickTagDevice('UiDev');
    const stats = await view.locator('.tbv-stats').innerText();
    await view.locator('.tbv-folder', { hasText: 'Controller:Global' }).click();
    await rowOf('Level_PV').waitFor();
    const names = await view.locator('.tbv-tree-body .tbv-name-text').allInnerTexts();
    return pass(/Tags:\s*10/.test(stats) && ['Level_PV', 'Setpoint', 'RO_Count'].every((n) => names.includes(n)), JSON.stringify({ stats, names }));
  });

  await check('Tags: Load more pages a folder of 450 tags, 200 at a time', async () => {
    await pickTagDevice('BigDev');
    await view.locator('.tbv-folder', { hasText: 'Controller:Global' }).click();
    await view.getByText(/Load more \(200 \/ 450\)/).waitFor();
    await view.getByText(/Load more \(200 \/ 450\)/).click();
    await view.getByText(/Load more \(400 \/ 450\)/).waitFor();
    await view.getByText(/Load more \(400 \/ 450\)/).click();
    await rowOf('Bulk_449').waitFor();
    const n = await view.locator('.tbv-tree-body .tbv-name-text').filter({ hasText: /^Bulk_/ }).count();
    return pass(n === 450, `Bulk_ rows shown: ${n}`);
  });

  await check('Tags: flat view lists every tag with its path, and Search narrows it', async () => {
    await pickTagDevice('UiDev');
    // Tree view first: folders; then Flat: leaf tags with their full paths
    const treeFolders = await view.locator('.tbv-folder').count();
    await view.getByTitle('Flat view').click();
    await rowOf('Level_PV').waitFor();
    await view.getByTitle('Tree view').click();
    const treeBack = await view.locator('.tbv-folder', { hasText: 'Controller:Global' }).waitFor({ timeout: 5000 }).then(() => true, () => false);
    await view.getByTitle('Flat view').click();
    await rowOf('Level_PV').waitFor();
    const all = await until(async () => { const n = await view.locator('.tbv-tree-body .tbv-name-text').count(); return n === 10 && n; }, 10000, 200);
    await pg.getByLabel('Search tags').fill('count');
    await rowOf('Batch_Count').waitFor();
    await until(async () => (await view.locator('.tbv-tree-body .tbv-name-text').count()) < all, 10000);
    const hits = (await view.locator('.tbv-tree-body .tbv-name-text').allInnerTexts()).sort();
    const none = await (async () => { await pg.getByLabel('Search tags').fill('zzzz-no-such'); return view.getByText('No tags match your search').waitFor({ timeout: 10000 }).then(() => true, () => false); })();
    await pg.getByLabel('Search tags').fill('');
    return pass(treeFolders === 2 && treeBack && all === 10 && hits.every((h) => /count/i.test(h)) && hits.length === 3 && none, JSON.stringify({ all, hits, none }));
  });

  await check('Tags: Live shows the value a real client reads, and keeps following a simulated tag; switching it off stops the updates', async () => {
    await pickTagDevice('UiDev');
    await view.getByTitle('Flat view').click();
    await rowOf('Sim_Ramp').waitFor();
    await rowOf('Level_PV').locator('.tbv-value').waitFor();
    await K.post(admin, '/device/UiDev/tag/simulate', { tagPath: 'Controller:Global/Sim_Ramp', enabled: true, pattern: 'ramp' });
    // a value that differs from the export, set on the OPC UA server: what the row shows must be what a client reads
    await K.opc(C, (o) => o.write(K.node('UiDev', 'Level_PV'), 33.25, 'Float'));
    await view.getByTitle('Enable live updates').click();
    await view.getByText('LIVE', { exact: true }).waitFor();
    const want = (await read('UiDev', 'Level_PV')).value.toFixed(2);
    const lvl = await until(async () => (await rowOf('Level_PV').locator('.tbv-value').innerText()) === want, 10000);
    const v1 = Number(await rowOf('Sim_Ramp').locator('.tbv-value').innerText());
    const moved = await until(async () => Number(await rowOf('Sim_Ramp').locator('.tbv-value').innerText()) !== v1, 10000);
    await view.getByTitle('Disable live updates').click();
    await sleep(1500);
    const s1 = await rowOf('Sim_Ramp').locator('.tbv-value').innerText(); await sleep(2500);
    const s2 = await rowOf('Sim_Ramp').locator('.tbv-value').innerText();
    await K.post(admin, '/device/UiDev/tag/simulate', { tagPath: 'Controller:Global/Sim_Ramp', enabled: false });
    await K.opc(C, (o) => o.write(K.node('UiDev', 'Level_PV'), 12.5, 'Float'));
    return pass(lvl && want === '33.25' && moved && s1 === s2, JSON.stringify({ want, lvl, v1, moved, s1, s2 }));
  });

  await check('Tags: Write opens a dialog; Cancel changes nothing, Write sets the value a real client then reads', async () => {
    await pickTagDevice('UiDev');
    await view.getByTitle('Flat view').click();
    await rowOf('Setpoint').getByTitle('Write value').click();
    const dlg = pg.getByRole('dialog');
    await dlg.locator('#tbv-write-value').fill('77.25');
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    const unchanged = near((await read('UiDev', 'Setpoint')).value, 50);
    await rowOf('Setpoint').getByTitle('Write value').click();
    await dlg.locator('#tbv-write-value').fill('77.25');
    await dlg.getByRole('button', { name: 'Write', exact: true }).click();
    await dlg.waitFor({ state: 'detached', timeout: 10000 });
    const after = await read('UiDev', 'Setpoint');
    return pass(unchanged && near(after.value, 77.25) && after.type === 'Float', JSON.stringify({ unchanged, after }));
  });

  await check('Tags: a write the gateway refuses stays open and says why (read-only tag, text for a number)', async () => {
    await pickTagDevice('UiDev');
    await view.getByTitle('Flat view').click();
    const dlg = pg.getByRole('dialog');
    await rowOf('RO_Count').getByTitle('Write value').click();
    await dlg.locator('#tbv-write-value').fill('9');
    await dlg.getByRole('button', { name: 'Write', exact: true }).click();
    const ro = await dlg.getByRole('alert').innerText({ timeout: 10000 });
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    await rowOf('Setpoint').getByTitle('Write value').click();
    await dlg.locator('#tbv-write-value').fill('abc');
    await dlg.getByRole('button', { name: 'Write', exact: true }).click();
    const bad = await dlg.getByRole('alert').innerText({ timeout: 10000 });
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    const [roV, sp] = [await read('UiDev', 'RO_Count'), await read('UiDev', 'Setpoint')];
    return pass(/The value was not written\. Tag .* is read-only/.test(ro) && /'abc' is not a valid REAL value\. Enter a number/.test(bad) && roV.value === 5 && sp.type === 'Float' && near(sp.value, 77.25),
      JSON.stringify({ ro, bad, roV, sp }));
  });

  await check('Tags: the lightning button starts and stops simulation of one tag, and the tag moves on the OPC UA server', async () => {
    await pickTagDevice('UiDev');
    await view.getByTitle('Flat view').click();
    await rowOf('Sim_Ramp').getByTitle('Simulate tag').click();
    await rowOf('Sim_Ramp').locator('.tbv-sim-badge').waitFor();
    const listed = (await K.get(admin, '/device/UiDev/tags/simulated')).json.simulatedTags.map((t) => t.path);
    const seen = await K.opc(C, (o) => o.monitor(K.node('UiDev', 'Sim_Ramp'), 3500));
    await rowOf('Sim_Ramp').getByTitle('Stop simulation').click();
    await until(async () => (await rowOf('Sim_Ramp').locator('.tbv-sim-badge').count()) === 0, 10000);
    const after = (await K.get(admin, '/device/UiDev/tags/simulated')).json.count;
    return pass(listed.length === 1 && listed[0] === 'Controller:Global/Sim_Ramp' && new Set(seen).size >= 3 && after === 0, JSON.stringify({ listed, seen: seen.slice(0, 6), after }));
  });

  await check('Tags: a STRING is one row with a Write button; writing text from the page sets the String, .LEN and .DATA[] a real client reads', async () => {
    try {
    await K.createDevice(admin, 'StrDev', { content: K.fix('types.l5k'), fname: 'str.l5k' });
    await until(async () => (await K.statusOf(admin, 'StrDev')).status === 'Running', 30000);
    await goto('Dashboard');
    await pickTagDevice('StrDev');
    await view.getByTitle('Flat view').click();
    await pg.getByLabel('Search tags').fill('T_STR');
    await rowOf('T_STR').waitFor();
    const type = await rowOf('T_STR').locator('.tbv-type').innerText();
    await until(async () => (await view.locator('.tbv-tree-body .tbv-name-text').count()) === 1, 10000, 200); // the search is debounced
    const rows = await view.locator('.tbv-tree-body .tbv-name-text').allInnerTexts();
    await rowOf('T_STR').getByTitle('Write value').click();
    const dlg = pg.getByRole('dialog');
    await dlg.locator('#tbv-write-value').fill('hi there');
    await dlg.getByRole('button', { name: 'Write', exact: true }).click();
    await dlg.waitFor({ state: 'detached', timeout: 10000 });
    const r = await K.opc(C, async (o) => ({ s: await o.read(K.node('StrDev', 'T_STR')), len: await o.read(K.node('StrDev', 'T_STR.LEN')), d0: await o.read(K.node('StrDev', 'T_STR.DATA[0]')) }));
    return pass(type === 'STRING' && rows.length === 1 && r.s.value === 'hi there' && r.len.value === 8 && r.d0.value === 104, JSON.stringify({ type, rows, r }));
    } finally { // a failure here must not leave the search box filled for the next check
      await pg.getByLabel('Search tags').fill('');
      await K.dropDevice(admin, 'StrDev');
    }
  });

  await check('Tags: arrays of structures and of STRINGs expand on the page; writing an element (a UDT member, a STRING as text, a STRING inside a UDT) lands on the node a real client reads', async () => {
    await K.createDevice(admin, 'ArrDev', { content: K.fix('types.l5k'), fname: 'arr.l5k' });
    await until(async () => (await K.statusOf(admin, 'ArrDev')).status === 'Running', 30000);
    await goto('Dashboard');
    await pickTagDevice('ArrDev');
    await view.getByTitle('Tree view').click();
    const folder = (name) => view.locator('.tbv-folder', { has: pg.locator('.tbv-name-text', { hasText: new RegExp(`^${name.replace(/[[\]]/g, '\\$&')}$`) }) });
    const dlg = pg.getByRole('dialog');
    const writeIn = async (name, text) => { await rowOf(name).getByTitle('Write value').click(); await dlg.locator('#tbv-write-value').fill(text); await dlg.getByRole('button', { name: 'Write', exact: true }).click(); await dlg.waitFor({ state: 'detached', timeout: 10000 }); };
    await folder('Controller:Global').click();
    const typePumps = await folder('Pumps').locator('.tbv-type').innerText();
    await folder('Pumps').click();
    await folder('Pumps[1]').waitFor();
    await folder('Pumps[1]').click();
    await rowOf('Speed').first().waitFor();
    // the row's own Write button is 24 px square and must show its pencil; the dialog's wider Write button is a different rule
    const pencil = await rowOf('Speed').getByTitle('Write value').evaluate((b) => { const s = b.querySelector('svg'); const r = s ? s.getBoundingClientRect() : { width: 0, height: 0 }; const br = b.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), btnW: Math.round(br.width), inside: !!s && r.left >= br.left - 1 && r.right <= br.right + 1 }; });
    // a write must not close the folders the user opened: count the open rows either side of the first write
    const openRows = () => view.locator('.tbv-row, .tbv-folder').count();
    const rowsBefore = await openRows();
    const isLive = (r) => /\/tags\/live/.test(r.url()) && r.request().method() === 'GET';
    const liveAfterWrite = pg.waitForResponse(isLive, { timeout: 15000 });
    await writeIn('Speed', '77');
    await liveAfterWrite; // the page's own read of the current values is the last thing it does after a write
    await pg.waitForLoadState('networkidle'); // ...and a reload of the tree (the fault this guards against) would be a request after it
    const rowsAfter = await openRows();
    if (rowsAfter !== rowsBefore) return pass(false, JSON.stringify({ rowsBefore, rowsAfter, note: 'the write closed folders the person had opened' }));
    await folder('Msgs').click();
    await rowOf('Msgs[0]').waitFor();
    const typeMsg = await rowOf('Msgs[0]').locator('.tbv-type').innerText();
    await writeIn('Msgs[0]', 'page text');
    await folder('Rack').click();
    await folder('Labels').click();
    await rowOf('Labels[1]').waitFor();
    await writeIn('Labels[1]', 'inner');
    // an array of structures that is a member of a structure, and a STRING array member
    await folder('Holder').click();
    await folder('Subs').click();
    await folder('Subs[1]').click();
    await writeIn('Count', '12');
    await folder('Names').click();
    await writeIn('Names[1]', 'nm');
    // arrays of values inside a structure: no node holds the whole array, so their rows show a dash, never a made-up false / 0
    await folder('Grid').click();
    await rowOf('Flags').waitFor();
    // the page's own live poll writes values into the cells; it must not put a value on an array row
    await view.getByTitle('Enable live updates').click();
    await pg.waitForResponse(isLive, { timeout: 15000 });
    await pg.waitForResponse(isLive, { timeout: 15000 }); // one more, so the first one has been applied to the cells
    await view.getByTitle('Disable live updates').click();
    const gridCells = { flags: await rowOf('Flags').locator('.tbv-value').innerText(), mat: await rowOf('Mat').locator('.tbv-value').innerText(), flagsType: await rowOf('Flags').locator('.tbv-type').innerText(), matType: await rowOf('Mat').locator('.tbv-type').innerText() };
    const inner = await K.opc(C, async (o) => ({ count: await o.read(K.node('ArrDev', 'Holder.Subs[1].Count')), name: await o.read(K.node('ArrDev', 'Holder.Names[1]')) }));
    const r = await K.opc(C, async (o) => ({ speed: await o.read(K.node('ArrDev', 'Pumps[1].Speed')), msg: await o.read(K.node('ArrDev', 'Msgs[0]')), len: await o.read(K.node('ArrDev', 'Msgs[0].LEN')), lab: await o.read(K.node('ArrDev', 'Rack.Labels[1]')) }));
    return pass(typePumps === 'PumpType[3]' && typeMsg === 'STRING' && r.speed.value === 77 && r.msg.value === 'page text' && r.len.value === 9 && r.lab.value === 'inner' && inner.count.value === 12 && inner.name.value === 'nm'
      && rowsBefore > 5 && rowsAfter === rowsBefore && pencil.w >= 8 && pencil.h >= 8 && pencil.inside && pencil.btnW === 24
      && gridCells.flags === '—' && gridCells.mat === '—' && gridCells.flagsType === 'BOOL[32]' && gridCells.matType === 'DINT[2,3]',
      JSON.stringify({ rowsBefore, rowsAfter, pencil, gridCells, typePumps, typeMsg, r: { speed: r.speed.value, msg: r.msg.value, len: r.len.value, lab: r.lab.value } }));
  });

  await check('Tags: Copy path puts the tag path on the clipboard', async () => {
    await pickTagDevice('UiDev');
    await view.getByTitle('Flat view').click();
    await rowOf('Batch_Count').getByTitle('Copy path').click();
    await pg.getByText('Path copied').waitFor();
    const clip = await pg.evaluate(() => navigator.clipboard.readText());
    return pass(clip === 'Controller:Global/Batch_Count', clip);
  });

  await check('Tags: Refresh picks up a change made outside the page', async () => {
    await pickTagDevice('UiDev');
    await view.getByTitle('Flat view').click();
    await rowOf('Batch_Count').waitFor();
    await K.post(admin, '/device/UiDev/tag/write', { tagPath: 'Controller:Global/Batch_Count', value: '321', dataType: 'DINT' });
    await view.getByTitle('Refresh').click();
    const ok = await until(async () => (await rowOf('Batch_Count').locator('.tbv-value').innerText()) === '321', 10000);
    return pass(ok, 'Batch_Count shown after refresh');
  });

  // ── Simulation ─────────────────────────────────────────────────────────────────────────────────────────
  const card = (n) => pg.locator('.sim-device-card', { hasText: n });
  const simList = async () => (await K.get(admin, '/device/UiDev/tags/simulated')).json;
  // leave the page first so the device card starts collapsed, whatever an earlier check did to it
  const openSimDevice = async (n) => { await goto('Dashboard'); await goto('Simulation'); await card(n).locator('.sim-device-header').click(); };

  await check('Simulation: devices list with their state, a device without simulation says how to switch it on, refresh works', async () => {
    await goto('Simulation');
    await pg.getByTitle('Refresh devices').click();
    await card('UiDev').waitFor();
    await card('UiEmpty').locator('.sim-device-header').click();
    const note = await card('UiEmpty').locator('.sim-device-notice').innerText();
    return pass(/Simulation is switched off for this device\. Open Connections .* Enable Simulation/s.test(note), note);
  });

  await check('Simulation: Enable All and Disable All start and stop every writable tag, and the values move', async () => {
    await openSimDevice('UiDev');
    await card('UiDev').getByRole('button', { name: 'Enable All' }).click();
    await card('UiDev').getByText(/9 tags simulating/).waitFor({ timeout: 10000 });
    const seen = await K.opc(C, (o) => o.monitor(K.node('UiDev', 'Sim_Sine'), 3500));
    await card('UiDev').getByRole('button', { name: 'Disable All' }).click();
    await card('UiDev').getByText(/0 tags simulating/).waitFor({ timeout: 10000 });
    return pass((await simList()).count === 0 && new Set(seen).size >= 3, JSON.stringify({ seen: seen.slice(0, 6) }));
  });

  await check('Simulation: Start Programs / Start Global and their Stop buttons act on the right scope', async () => {
    await openSimDevice('UiDev');
    await card('UiDev').getByRole('button', { name: 'Start Programs' }).click();
    await card('UiDev').getByText(/2 tags simulating/).waitFor({ timeout: 10000 });
    const p = (await simList()).simulatedTags.map((t) => t.path).sort();
    await card('UiDev').getByRole('button', { name: 'Stop Programs' }).click();
    await card('UiDev').getByText(/0 tags simulating/).waitFor({ timeout: 10000 });
    await card('UiDev').getByRole('button', { name: 'Start Global' }).click();
    await card('UiDev').getByText(/7 tags simulating/).waitFor({ timeout: 10000 });
    const g = (await simList()).simulatedTags.map((t) => t.path);
    await card('UiDev').getByRole('button', { name: 'Stop Global' }).click();
    await card('UiDev').getByText(/0 tags simulating/).waitFor({ timeout: 10000 });
    return pass(JSON.stringify(p) === JSON.stringify(['Programs/MainProgram/LocalCount', 'Programs/MainProgram/LocalFlag'])
      && g.length === 7 && g.every((x) => x.startsWith('Controller:Global/')) && (await simList()).count === 0, JSON.stringify({ p, g }));
  });

  await check('Simulation: the stop button beside a simulated tag stops just that tag', async () => {
    await K.post(admin, '/device/UiDev/simulation/scope', { scope: 'Programs', enabled: true });
    await openSimDevice('UiDev');
    await card('UiDev').getByText('LocalCount').waitFor();
    await card('UiDev').locator('.sim-tag-item', { hasText: 'LocalCount' }).getByTitle('Stop simulation for this tag').click();
    await until(async () => (await simList()).count === 1, 10000);
    const left = (await simList()).simulatedTags.map((t) => t.path);
    await K.post(admin, '/device/UiDev/simulation/all', { enabled: false });
    return pass(JSON.stringify(left) === JSON.stringify(['Programs/MainProgram/LocalFlag']), JSON.stringify(left));
  });

  await check('Simulation: when the gateway refuses or cannot be reached the page says what happened and keeps its place', async () => {
    await openSimDevice('UiDev');
    await card('UiDev').getByRole('button', { name: 'Enable All' }).waitFor();
    // the gateway answers 409 for a device whose simulation setting was switched off after the page loaded
    await K.editDevice(admin, 'UiDev', (st) => { st.simulation.enabled = false; });
    await until(async () => (await K.deviceNamed(admin, 'UiDev')).simulationEnabled === false, 20000);
    await card('UiDev').getByRole('button', { name: 'Enable All' }).click();
    const refused = await card('UiDev').getByRole('alert').innerText({ timeout: 10000 });
    const stillThere = await card('UiDev').getByRole('button', { name: 'Enable All' }).isVisible();
    await K.editDevice(admin, 'UiDev', (st) => { st.simulation.enabled = true; });
    await until(async () => (await K.deviceNamed(admin, 'UiDev')).simulationEnabled === true, 20000);
    await pg.route('**/data/logixemulator/devices', (r) => r.abort());
    await pg.getByTitle('Refresh devices').click();
    const down = await pg.getByText(/Could not load the device list\. Could not reach the gateway/).waitFor({ timeout: 15000 }).then(() => true, () => false);
    await pg.unroute('**/data/logixemulator/devices');
    await pg.getByRole('button', { name: 'Retry' }).click();
    const back = await card('UiDev').waitFor({ timeout: 15000 }).then(() => true, () => false);
    return pass(/Enable Simulation/.test(refused) && stillThere && down && back, JSON.stringify({ refused, stillThere, down, back }));
  });

  // ── nothing scrolls at 1366x640 ─────────────────────────────────────────────────────────────────────
  // Whole-page scroll, and any scroll bar inside the module's page or one of its dialogs.
  const scrollProblems = () => pg.evaluate(() => {
    const out = [];
    const se = document.scrollingElement;
    if (se.scrollHeight > window.innerHeight + 1) out.push(`page scrolls (${se.scrollHeight} > ${window.innerHeight})`);
    if (se.scrollWidth > window.innerWidth + 1) out.push(`page scrolls sideways (${se.scrollWidth} > ${window.innerWidth})`);
    // The gateway's own content area is an ancestor of the module page. If the page is taller than the space it is given, that
    // ancestor scrolls and the heading, device picker and column headings go with it, so every ancestor up to the root is checked.
    const wrap = document.querySelector('.app-wrapper');
    if (wrap) {
      for (let a = wrap.parentElement; a; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (/(auto|scroll)/.test(cs.overflowY) && a.scrollHeight > a.clientHeight + 1) out.push(`ancestor ${a.tagName.toLowerCase()}.${String(a.className).split(' ')[0]} scrolls (${a.scrollHeight} > ${a.clientHeight}): the page header scrolls away`);
      }
      const r = wrap.getBoundingClientRect();
      if (r.top < -1 || r.bottom > window.innerHeight + 1) out.push(`module page spans ${Math.round(r.top)}..${Math.round(r.bottom)} in a ${window.innerHeight}px window`);
    }
    // On the Tags page the heading, device picker, search, view toggle and column headings must stay in view whatever the list holds.
    if (document.querySelector('.tbv-view')) {
      for (const sel of ['.tbv-view h2', '.tbv-select', '.tbv-search', '.tbv-view-toggle', '.tbv-th-actions']) {
        const e = document.querySelector(sel);
        const b = e && e.getBoundingClientRect();
        if (!b || b.top < 0 || b.bottom > window.innerHeight) out.push(`${sel} is ${b ? `at ${Math.round(b.top)}..${Math.round(b.bottom)}` : 'missing'}, outside the ${window.innerHeight}px window`);
      }
    }
    const roots = [...document.querySelectorAll('.app-wrapper, [role=dialog]')];
    // Each view has at most one scroller, named here, and no scroller sits inside another. Anything else that scrolls is a stray.
    const NAMED = ['view-body', 'tbv-tree-body'];
    const scrollers = [];
    for (const r of roots) for (const el of [r, ...r.querySelectorAll('*')]) {
      const cs = getComputedStyle(el);
      const y = /(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 1;
      const x = /(auto|scroll)/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 1;
      const name = String(el.className).split(' ')[0];
      if (x) out.push(`${el.tagName.toLowerCase()}.${name} scrolls sideways (${el.scrollWidth} in ${el.clientWidth})`);
      if (!y) continue;
      if (!r.matches('.app-wrapper') || !NAMED.includes(name)) out.push(`${el.tagName.toLowerCase()}.${name} scrolls vertically (${el.scrollHeight} in ${el.clientHeight}) and is not a named scroller`);
      else if (!scrollers.includes(el)) scrollers.push(el);
    }
    if (scrollers.length > 1) out.push(`${scrollers.length} scrollers in one view: ${scrollers.map((e) => e.className.split(' ')[0]).join(', ')}`);
    for (const a of scrollers) for (const b of scrollers) if (a !== b && a.contains(b)) out.push(`scroller ${b.className.split(' ')[0]} is inside scroller ${a.className.split(' ')[0]}`);
    // Where a view scrolls, its heading is outside the scroller: flush at the view's padding and fully visible with the content at the bottom.
    for (const v of document.querySelectorAll('.app-wrapper .dm-view, .app-wrapper .simulation-view')) {
      const body = v.querySelector(':scope > .view-body');
      const head = v.querySelector(':scope > .page-header');
      if (!body || !head) { out.push(`${v.className.split(' ')[0]} has no heading outside its .view-body`); continue; }
      body.scrollTop = body.scrollHeight;
      const hr = head.getBoundingClientRect(); const vr = v.getBoundingClientRect(); const br = body.getBoundingClientRect();
      if (Math.abs(hr.top - (vr.top + 24)) > 1 || hr.bottom > br.top + 1 || hr.top < 0) out.push(`${v.className.split(' ')[0]} heading is not flush and fully visible (top ${Math.round(hr.top - vr.top)} in the view, 24 expected)`);
      body.scrollTop = 0;
    }
    // Content cut off by overflow hidden or clip has no scroll bar, so every such element is compared with its content.
    // Allowed: one-line text that is meant to end in an ellipsis, and the collapsed sidebar's zero-width labels.
    for (const el of [...document.querySelectorAll('.app-wrapper *, [role=dialog] *')]) {
      const cs = getComputedStyle(el);
      const clipY = /^(hidden|clip)$/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 1;
      const clipX = /^(hidden|clip)$/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 1;
      if (!clipY && !clipX) continue;
      if (cs.textOverflow === 'ellipsis') continue;
      if (el.closest('.nav-sidebar.collapsed')) continue;
      if (el.clientWidth === 0 || el.clientHeight === 0) continue; // collapsed or animating to nothing
      out.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} cuts content off (${el.scrollHeight}x${el.scrollWidth} in ${el.clientHeight}x${el.clientWidth})`);
    }
    return out;
  });

  await check('No page scroll and no stray scroll bars at 1366x640 on any page or dialog', async () => {
    const found = {};
    // each view has one named scroller at most (the tag list, or the part of Devices / Simulation under the heading)
    const look = async (where) => { found[where] = await scrollProblems(); };
    await goto('Dashboard'); await view.getByRole('heading', { name: 'Dashboard' }).waitFor(); await look('Dashboard');
    await pickDevice('UiDev'); await look('Devices');
    await view.getByRole('button', { name: 'Delete PLC File' }).click(); await pg.getByRole('dialog').waitFor(); await look('Devices: delete dialog');
    await pg.keyboard.press('Escape');
    const rev = view.locator('.dm-versions-row').last().getByRole('button', { name: 'Revert' });
    await rev.click(); await pg.getByRole('dialog').waitFor(); await look('Devices: revert dialog'); await pg.keyboard.press('Escape'); // fails if there is no Revert button
    await pickTagDevice('UiDev'); await view.locator('.tbv-folder', { hasText: 'Controller:Global' }).click(); await rowOf('Level_PV').waitFor(); await look('Tags (tree, expanded)');
    await view.getByTitle('Flat view').click(); await rowOf('Level_PV').waitFor(); await look('Tags (flat)');
    await rowOf('Setpoint').getByTitle('Write value').click(); await pg.getByRole('dialog').waitFor(); await look('Tags: write dialog');
    await pg.keyboard.press('Escape');
    await pickTagDevice('BigDev'); await view.getByTitle('Tree view').click(); await view.locator('.tbv-folder', { hasText: 'Controller:Global' }).click(); await rowOf('Bulk_000').waitFor(); await look('Tags (big device, tree, expanded)');
    await view.getByTitle('Flat view').click(); await rowOf('Bulk_000').waitFor(); await look('Tags (big device, flat)');
    // a hundred structure elements (PumpType[100]) expanded: the list scrolls inside its panel, nothing else is cut off or scrolls
    await pickTagDevice('ArrDev'); await view.getByTitle('Tree view').click();
    await view.locator('.tbv-folder', { hasText: 'Controller:Global' }).first().click();
    await view.locator('.tbv-folder', { has: pg.locator('.tbv-name-text', { hasText: /^Pumps100$/ }) }).click();
    await view.locator('.tbv-folder', { has: pg.locator('.tbv-name-text', { hasText: /^Pumps100\[99\]$/ }) }).waitFor(); await look('Tags (big device, PumpType[100] expanded)');
    await openSimDevice('UiDev'); await card('UiDev').getByRole('button', { name: 'Enable All' }).waitFor(); await look('Simulation (device open)');
    await card('UiDev').getByRole('button', { name: 'Start Programs' }).click(); await card('UiDev').getByText(/2 tags simulating/).waitFor(); await look('Simulation (two tags listed)');
    // with every tag simulating the list is long on purpose: it is the one bounded, scrolling list, and nothing else scrolls
    await card('UiDev').getByRole('button', { name: 'Enable All' }).click(); await card('UiDev').getByText(/9 tags simulating/).waitFor();
    const longList = await scrollProblems();
    const longScrolls = await pg.evaluate(() => { const b = document.querySelector('.simulation-view > .view-body'); return !!b && b.scrollHeight > b.clientHeight + 1; }); // the long list really is the one scroller
    await K.post(admin, '/device/UiDev/simulation/all', { enabled: false });
    const bad = Object.entries(found).filter(([, v]) => v.length);
    const onlyList = longList.length === 0 && longScrolls;
    return pass(bad.length === 0 && onlyList, JSON.stringify({ bad: Object.fromEntries(bad), longList, longScrolls }));
  });

  await K.dropDevice(admin, 'ArrDev');
  await K.dropDevice(admin, 'UiDev');
  await K.dropDevice(admin, 'UiEmpty');
  await K.dropDevice(admin, 'BigDev');
};

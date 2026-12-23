// End to end: a device built from an L5K export exposes its tags through the gateway's own OPC UA server, and
// values can be read, written, subscribed to and reloaded there. The client is a real OPC UA client (node-opcua).
const { check, pass, until, setPhase, sleep } = require('./lib');
const K = require('./kit');
const G = require('./gateway');

const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.001;

module.exports = async function opcua(C) {
  setPhase('opcua');
  const { admin } = C;

  // ── a real export: UDTs, hidden BOOL host members, arrays, a program scope ─────────────────────────────
  const DEMO = 'DemoDev';
  await K.createDevice(admin, DEMO, { content: K.fix('demo-plant.l5k'), fname: 'demo-plant.l5k' });
  await until(async () => (await K.statusOf(admin, DEMO)).status === 'Running', 30000);

  await check('Browse: a device made from an L5K export shows its UDT instances, members, arrays and program tags', async () => {
    const all = await K.opc(C, (o) => o.browseAll('ns=1;s=Devices'));
    const ids = new Set(all.filter((n) => n.id.startsWith(`ns=1;s=[${DEMO}]`)).map((n) => n.id.slice(`ns=1;s=[${DEMO}]`.length)));
    const want = [
      'PUMP_101', 'PUMP_101.RunHours', 'PUMP_101.FlowRate', 'PUMP_101.RunTimer', 'PUMP_101.RunTimer.PRE', 'PUMP_101.RunTimer.DN',
      'PUMP_101.Running', 'PUMP_101.Fault', 'PUMP_101.RemoteAuto', 'PUMP_115.Running',
      'VALVE_220.Closed', 'TANK_301.Level', 'TANK_308.HighAlarm', 'FLOW_TOTALISER_402', 'ANALOG_INPUTS[0]', 'ANALOG_INPUTS[15]',
      'Program:Dosing.DOSING_PUMP_101.RunHours', 'Program:Dosing.DOSING_PUMP_101.Running',
    ];
    const missing = want.filter((w) => !ids.has(w));
    const notWanted = ['PUMP_101.ZZZZZZZZZZPumpType4', 'ANALOG_INPUTS[16]'].filter((w) => ids.has(w));
    return pass(missing.length === 0 && notWanted.length === 0, JSON.stringify({ missing, notWanted, total: ids.size }));
  });

  await check('The Tag Browser\'s tags and the live values match the OPC UA server node for node (an array is one row but one node per element)', async () => {
    const all = await K.opc(C, (o) => o.browseAll('ns=1;s=Devices'));
    const vars = all.filter((n) => n.id.startsWith(`ns=1;s=[${DEMO}]`) && n.cls === 2).length;
    const liveKeys = Object.keys(await K.live(admin, DEMO));
    const flat = [];
    for (let off = 0; off < 400; off += 200) flat.push(...(await K.get(admin, `/device/${DEMO}/tags?flat=true&limit=200&offset=${off}`)).json.tags.map((t) => t.path));
    const missing = flat.filter((p) => !liveKeys.includes(p) && !liveKeys.some((k) => k.startsWith(p + '[')));
    return pass(vars === liveKeys.length && flat.length === 392 && missing.length === 0, JSON.stringify({ vars, live: liveKeys.length, rows: flat.length, missing }));
  });

  await check('Read: values and OPC UA data types follow the Logix types (REAL, DINT, BOOL)', async () => {
    const r = await K.opc(C, async (o) => ({
      real: await o.read(K.node(DEMO, 'TANK_301.Level')), dint: await o.read(K.node(DEMO, 'TANK_301.AlarmWord')),
      bool: await o.read(K.node(DEMO, 'PUMP_101.Running')), arr: await o.read(K.node(DEMO, 'ANALOG_INPUTS[3]')),
    }));
    return pass(r.real.type === 'Float' && r.real.value === 0 && r.dint.type === 'Int32' && r.bool.type === 'Boolean' && r.bool.value === false
      && r.arr.type === 'Float' && [r.real, r.dint, r.bool, r.arr].every((x) => x.status === 'Good' && x.access === 3), JSON.stringify(r));
  });

  await check('Write from an OPC UA client: the value sticks, shows in REST live values, and a bad type is refused', async () => {
    const w = await K.opc(C, async (o) => ({
      ok: await o.write(K.node(DEMO, 'TANK_301.LevelSetpoint'), 42.5, 'Float'),
      b: await o.write(K.node(DEMO, 'PUMP_101.Running'), true, 'Boolean'),
      back: await o.read(K.node(DEMO, 'TANK_301.LevelSetpoint')),
      wrong: await o.write(K.node(DEMO, 'TANK_301.AlarmWord'), 'text', 'String'),
      dint: await o.read(K.node(DEMO, 'TANK_301.AlarmWord')),
    }));
    const liveV = await K.live(admin, DEMO);
    return pass(w.ok === 'Good' && w.b === 'Good' && near(w.back.value, 42.5) && w.wrong !== 'Good' && w.dint.value === 0 && w.dint.type === 'Int32'
      && near(liveV['Controller:Global/TANK_301/LevelSetpoint'], 42.5) && liveV['Controller:Global/PUMP_101/Running'] === 'true',
    JSON.stringify({ w, liveSetpoint: liveV['Controller:Global/TANK_301/LevelSetpoint'] }));
  });

  await check('An OPC UA client write of the wrong type, NaN or Infinity is refused with Bad_TypeMismatch and the node keeps its value and type', async () => {
    const r = await K.opc(C, async (o) => ({
      text: await o.write(K.node(DEMO, 'TANK_301.AlarmWord'), 'text', 'String'),
      float: await o.write(K.node(DEMO, 'TANK_301.AlarmWord'), 1.5, 'Float'),
      nan: await o.write(K.node(DEMO, 'TANK_301.LevelSetpoint'), NaN, 'Float'),
      inf: await o.write(K.node(DEMO, 'TANK_301.LevelSetpoint'), Infinity, 'Float'),
      good: await o.write(K.node(DEMO, 'TANK_301.AlarmWord'), 12, 'Int32'),
      alarm: await o.read(K.node(DEMO, 'TANK_301.AlarmWord')), level: await o.read(K.node(DEMO, 'TANK_301.LevelSetpoint')),
    }));
    return pass(r.text === 'BadTypeMismatch' && r.float === 'BadTypeMismatch' && r.nan === 'BadTypeMismatch' && r.inf === 'BadTypeMismatch' && r.good === 'Good'
      && r.alarm.value === 12 && r.alarm.type === 'Int32' && r.level.type === 'Float' && Number.isFinite(r.level.value), JSON.stringify(r));
  });

  // ── every atomic type: the value served has the type the node declares ───────────────────────────────
  const TYP = 'TypesDev';
  await K.createDevice(admin, TYP, { content: K.fix('types.l5k'), fname: 'types.l5k', sim: true, simInterval: 500 });
  await until(async () => (await K.statusOf(admin, TYP)).status === 'Running', 30000);

  await check('Read: for every atomic type the value is served as the type the node declares, and writing back the type that was read is accepted', async () => {
    const names = ['T_BOOL', 'T_SINT', 'T_INT', 'T_DINT', 'T_LINT', 'T_USINT', 'T_UINT', 'T_UDINT', 'T_ULINT', 'T_REAL', 'T_SINT_NODEFAULT', 'T_SINT_BIG', 'T_STR.DATA[0]', 'T_STR.LEN', 'Arr_DINT[0]', 'Arr_REAL[0]'];
    const out = await K.opc(C, async (o) => {
      const rows = [];
      for (const n of names) {
        const r = await o.read(K.node(TYP, n));
        const back = r.type === 'String' || r.type === 'Null' ? 'n/a' : await o.write(K.node(TYP, n), r.value, r.type);
        rows.push({ n, r, back });
      }
      return rows;
    });
    const DT = { Boolean: 1, SByte: 2, Byte: 3, Int16: 4, UInt16: 5, Int32: 6, UInt32: 7, Int64: 8, UInt64: 9, Float: 10, Double: 11, String: 12 };
    const bad = out.filter(({ r, back }) => r.status !== 'Good' || DT[r.type] !== r.typeId || (back !== 'n/a' && back !== 'Good')).map(({ n, r, back }) => ({ n, type: r.type, typeId: r.typeId, back }));
    const v = Object.fromEntries(out.map(({ n, r }) => [n, r.value]));
    return pass(bad.length === 0 && out.find((x) => x.n === 'T_SINT').r.type === 'SByte' && v.T_BOOL === true && v.T_SINT === 5 && v.T_INT === 6 && v.T_DINT === 7 && v.T_REAL === 1.5 && v.T_SINT_NODEFAULT === 0 && v.T_SINT_BIG === 0, // 200 does not fit a SINT: refused, the tag takes its default
      JSON.stringify({ bad, v }));
  });

  await check('Simulation of a SINT and an INT: each moves in its own range and keeps moving after a write', async () => {
    for (const t of ['Sim_SINT', 'Sim_INT']) await K.post(admin, `/device/${TYP}/tag/simulate`, { tagPath: `Controller:Global/${t}`, enabled: true, pattern: 'ramp' });
    const [sint, int] = await K.opc(C, async (o) => [await o.monitor(K.node(TYP, 'Sim_SINT'), 4000), await o.monitor(K.node(TYP, 'Sim_INT'), 6000)]);
    await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/Sim_SINT', value: '5' });
    await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/Sim_INT', value: '5' });
    const [sint2, int2, t] = await K.opc(C, async (o) => [await o.monitor(K.node(TYP, 'Sim_SINT'), 3000), await o.monitor(K.node(TYP, 'Sim_INT'), 3000), await o.read(K.node(TYP, 'Sim_SINT'))]);
    await K.post(admin, `/device/${TYP}/simulation/all`, { enabled: false });
    return pass(new Set(sint).size >= 3 && sint.every((x) => x >= -128 && x <= 127) && Math.max(...int) > 127 && new Set(sint2).size >= 2 && new Set(int2).size >= 2 && t.type === 'SByte',
      JSON.stringify({ sint: sint.slice(0, 6), intMax: Math.max(...int), sint2: sint2.slice(0, 6), int2: int2.slice(0, 4), type: t.type }));
  });

  await check('STRING: a write through the module updates .LEN and .DATA[], text that does not fit is refused', async () => {
    const w = await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/T_STR', value: 'hello' });
    const r = await K.opc(C, async (o) => ({ len: await o.read(K.node(TYP, 'T_STR.LEN')), d: await Promise.all([0, 1, 4, 5].map((i) => o.read(K.node(TYP, `T_STR.DATA[${i}]`)))), s: await o.read(K.node(TYP, 'T_STR')) }));
    const long = await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/T_STR', value: 'x'.repeat(200) });
    const wide = await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/T_STR', value: 'price €5' });
    const kept = (await K.opc(C, (o) => o.read(K.node(TYP, 'T_STR')))).value;
    return pass(w.status === 200 && r.len.value === 5 && r.d.map((x) => x.value).join() === '104,101,111,0' && r.s.value === 'hello' && long.status === 400 && /holds at most 82/.test(long.json.error) && wide.status === 400 && /U\+20AC/.test(wide.json.error) && kept === 'hello',
      JSON.stringify({ w: w.status, len: r.len.value, d: r.d.map((x) => x.value), s: r.s.value, long: long.json }));
  });

  await check('An array is one row typed TYPE[n] in the tag tree; writing the row says to write an element, and an element write works', async () => {
    const flat = (await K.get(admin, `/device/${TYP}/tags?flat=true&limit=100&search=Arr_`)).json.tags;
    const types = Object.fromEntries(flat.map((t) => [t.name, t.data_type]));
    const msgRows = (await K.get(admin, `/device/${TYP}/tags?flat=true&limit=100&search=Msgs`)).json.tags.map((t) => `${t.path}:${t.data_type}`).sort();
    const msgFolder = (await K.get(admin, `/device/${TYP}/tags/children?path=${encodeURIComponent('Controller:Global')}&offset=0&limit=100`)).json.tags.find((t) => t.name === 'Msgs');
    const kids = async (p) => (await K.get(admin, `/device/${TYP}/tags/children?path=${encodeURIComponent(p)}&offset=0&limit=100`)).json.tags;
    const pumpsFolder = (await kids('Controller:Global')).find((t) => t.name === 'Pumps');
    const pumpElems = (await kids('Controller:Global/Pumps')).map((t) => `${t.name}:${t.data_type}`);
    const pumpMembers = (await kids('Controller:Global/Pumps[1]')).map((t) => `${t.path}:${t.data_type}`).sort();
    const pw = await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/Pumps[1]/Speed', value: '55' });
    const pRow = await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/Pumps', value: '1' });
    const pLive = (await K.live(admin, TYP))['Controller:Global/Pumps[1]/Speed'];
    const pOpc = (await K.opc(C, (o) => o.read(K.node(TYP, 'Pumps[1].Speed')))).value;
    const range = [];
    for (const p of ['Arr_BOOL[32]', 'Arr_2D[2,0]', 'Arr_2D[1]', 'Arr_DINT[4]']) range.push(await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: `Controller:Global/${p}`, value: '1' }));
    const m1 = await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/Msgs[1]', value: 'abc' });
    const ms = await K.opc(C, async (o) => ({ s0: await o.read(K.node(TYP, 'Msgs[0]')), s1: await o.read(K.node(TYP, 'Msgs[1]')), len1: await o.read(K.node(TYP, 'Msgs[1].LEN')), d1: await o.read(K.node(TYP, 'Msgs[1].DATA[0]')) }));
    const row = await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/Arr_DINT', value: '1' });
    const rowBool = await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/Arr_BOOL', value: 'true' });
    const row2d = await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/Arr_2D', value: '1' });
    const logixBit = await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/Arr_BOOL[3]', value: 'true' }); // the Logix address of bit 3
    const packedBit = await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/Arr_BOOL[0].4', value: 'true' });
    const rowCube = await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/Cube', value: '1' }); // refusal names an example with one index per dimension
    const cubeEl = await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/Cube[1,0,1]', value: '5' });
    const cubeBad = await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/Cube[0,0]', value: '5' });
    const cubeRead = await K.opc(C, (o) => o.read(K.node(TYP, 'Cube[1,0,1]')));
    const el2d = await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/Arr_2D[1,2]', value: '8' });
    const bits = await K.opc(C, async (o) => [await o.read(K.node(TYP, 'Arr_BOOL[0].3')), await o.read(K.node(TYP, 'Arr_BOOL[0].4')), await o.read(K.node(TYP, 'Arr_2D[1,2]'))]);
    const el = await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/Arr_DINT[2]', value: '9' });
    const v = (await K.opc(C, (o) => o.read(K.node(TYP, 'Arr_DINT[2]')))).value;
    return pass(types.Arr_BOOL === 'BOOL[32]' && types.Arr_DINT === 'DINT[4]' && types.Arr_REAL === 'REAL[3]' && types.Arr_2D === 'DINT[2,3]' && JSON.stringify(msgRows) === JSON.stringify(['Controller:Global/Msgs[0]:STRING', 'Controller:Global/Msgs[1]:STRING']) && msgFolder && msgFolder.data_type === 'STRING[2]'
      && pumpsFolder && pumpsFolder.data_type === 'PumpType[3]' && JSON.stringify(pumpElems) === JSON.stringify(['Pumps[0]:PumpType', 'Pumps[1]:PumpType', 'Pumps[2]:PumpType'])
      && JSON.stringify(pumpMembers) === JSON.stringify(['Controller:Global/Pumps[1]/Flow:REAL', 'Controller:Global/Pumps[1]/Speed:DINT'])
      && pw.status === 200 && pLive === '55' && pOpc === 55 && pRow.status === 400 && /Pumps\[0\]\/<member>/.test(pRow.json.error) && /Open its folder in the Tag Browser/.test(pRow.json.error) && !/has no row for an element/.test(pRow.json.error) && /PumpType\[3\]/.test(pRow.json.error)
      && range.every((r) => r.status === 400) && /Index out of range.*Arr_BOOL\[0\.\.31\]/.test(range[0].json.error) && /Arr_2D\[0\.\.1,0\.\.2\]/.test(range[1].json.error)
      && /needs 2 index/.test(range[2].json.error) && /Arr_DINT\[0\.\.3\]/.test(range[3].json.error)
      && m1.status === 200 && ms.s1.value === 'abc' && ms.s0.value === '' && ms.len1.value === 3 && ms.d1.value === 97
      && rowBool.status === 400 && /\[0\]\.0/.test(rowBool.json.error) && row2d.status === 400 && /\[0,0\]/.test(row2d.json.error) && /Quick Client \(OPC > Quick Client\)/.test(row2d.json.error)
      && rowCube.status === 400 && /\[0,0,0\]/.test(rowCube.json.error) && !/Cube\[0,0\]'/.test(rowCube.json.error) && cubeEl.status === 200 && cubeRead.value === 5 && cubeBad.status === 400 && /needs 3 index/.test(cubeBad.json.error)
      && logixBit.status === 200 && packedBit.status === 200 && el2d.status === 200 && bits[0].value === true && bits[1].value === true && bits[2].value === 8 && row.status === 400 && /is an array \(DINT\[4\]\).*Write one element, for example 'Controller:Global\/Arr_DINT\[0\]'/.test(row.json.error) && el.status === 200 && v === 9,
      JSON.stringify({ rowCube: rowCube.json, cubeEl: cubeEl.status, cubeRead: cubeRead.value, cubeBad: cubeBad.json, pumpsFolder, pumpElems, pumpMembers, pw: pw.status, pRow: pRow.json, pLive, pOpc, range: range.map((r) => r.json.error), msgRows, msgFolder, m1: m1.status, ms, types, row: row.json, rowBool: rowBool.json, row2d: row2d.json, logixBit, packedBit, el2d, bits, el: el.status, v }));
  });

  await check('An array of STRINGs inside a UDT: the tree expands it, every element row is a real node, a text write lands on it and its .LEN/.DATA', async () => {
    const kids = async (p) => (await K.get(admin, `/device/${TYP}/tags/children?path=${encodeURIComponent(p)}&offset=0&limit=100`)).json.tags;
    const rack = (await kids('Controller:Global/Rack')).map((t) => `${t.name}:${t.data_type}`).sort();
    const labels = (await kids('Controller:Global/Rack/Labels')).map((t) => `${t.path}:${t.data_type}`);
    const w = await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/Rack/Labels[1]', value: 'ok' });
    const r = await K.opc(C, async (o) => ({ s: await o.read(K.node(TYP, 'Rack.Labels[1]')), len: await o.read(K.node(TYP, 'Rack.Labels[1].LEN')), d0: await o.read(K.node(TYP, 'Rack.Labels[1].DATA[0]')) }));
    const whole = await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/Rack/Labels', value: 'x' });
    return pass(JSON.stringify(rack) === JSON.stringify(['Id:DINT', 'Labels:STRING[2]']) && JSON.stringify(labels) === JSON.stringify(['Controller:Global/Rack/Labels[0]:STRING', 'Controller:Global/Rack/Labels[1]:STRING'])
      && w.status === 200 && r.s.value === 'ok' && r.len.value === 2 && r.d0.value === 111 && whole.status === 400, JSON.stringify({ rack, labels, w: w.status, r, whole: whole.json }));
  });

  await check('Every row the tree lists under a UDT with member arrays is a real node: a write through each leaf lands and reads back over OPC UA; elements list in numeric order; a bad inner index says out of range', async () => {
    const kids = async (p) => (await K.get(admin, `/device/${TYP}/tags/children?path=${encodeURIComponent(p)}&offset=0&limit=500`)).json.tags;
    const leaves = [];
    const crawl = async (p) => { for (const t of await kids(p)) { if (t.isFolder) await crawl(t.path); else leaves.push(t); } };
    await crawl('Controller:Global/Holder');
    const failed = [];
    const read = [];
    for (const t of leaves) {
      const value = t.data_type === 'DINT' ? '5' : t.data_type === 'REAL' ? '1.5' : 'ab';
      const w = await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: t.path, value });
      if (w.status !== 200) failed.push([t.path, w.status, w.json.error]);
      const id = t.path.replace('Controller:Global/', '').replace(/\//g, '.');
      read.push([id, (await K.opc(C, (o) => o.read(K.node(TYP, id)))).value, value]);
    }
    const wrongValue = read.filter(([, got, want]) => String(got) !== (want === '1.5' ? '1.5' : want));
    const order = (await kids('Controller:Global/ManyS')).map((t) => t.name);
    const wantOrder = Array.from({ length: 12 }, (_, i) => `ManyS[${i}]`);
    const deep = await K.post(admin, `/device/${TYP}/tag/write`, { tagPath: 'Controller:Global/Holder/Subs[2]/Count', value: '1' });
    return pass(leaves.length === 7 && failed.length === 0 && wrongValue.length === 0 && JSON.stringify(order) === JSON.stringify(wantOrder)
      && deep.status === 400 && /Index out of range.*Holder\/Subs.*Subs\[0\.\.1\]/.test(deep.json.error),
    JSON.stringify({ leaves: leaves.map((l) => l.path), failed, wrongValue, order, deep: deep.json }));
  });

  await K.dropDevice(admin, TYP);

  // ── read-only access, simulation ticks and subscriptions ───────────────────────────────────────────────
  const SIM = 'OpcSim';
  await K.createDevice(admin, SIM, { content: K.fix('plant-a.l5k'), fname: 'opcsim.l5k', sim: true, simInterval: 500 });
  await until(async () => (await K.statusOf(admin, SIM)).status === 'Running', 30000);

  await check('A read-only tag (ExternalAccess := Read Only) is not writable for an OPC UA client', async () => {
    const r = await K.opc(C, async (o) => ({
      before: await o.read(K.node(SIM, 'RO_Count')), wr: await o.write(K.node(SIM, 'RO_Count'), 77, 'Int32'), after: await o.read(K.node(SIM, 'RO_Count')),
    }));
    return pass(r.before.access === 1 && r.wr !== 'Good' && r.after.value === 5, JSON.stringify(r));
  });

  await check('Subscribe: a client is pushed the values of a simulated tag as it ramps, and SINE stays inside its range', async () => {
    await K.post(admin, `/device/${SIM}/tag/simulate`, { tagPath: 'Controller:Global/Sim_Ramp', enabled: true, pattern: 'ramp' });
    await K.post(admin, `/device/${SIM}/tag/simulate`, { tagPath: 'Controller:Global/Sim_Sine', enabled: true, pattern: 'sine' });
    const [ramp, sine] = await K.opc(C, async (o) => [await o.monitor(K.node(SIM, 'Sim_Ramp'), 5000), await o.monitor(K.node(SIM, 'Sim_Sine'), 3000)]);
    return pass(new Set(ramp).size >= 4 && new Set(sine).size >= 3 && sine.every((v) => Number.isFinite(v)),
      JSON.stringify({ ramp: ramp.slice(0, 8), sine: sine.slice(0, 8) }));
  });

  await check('A value written through the module to a simulated tag becomes the baseline the simulation continues from', async () => {
    await K.post(admin, `/device/${SIM}/tag/simulate`, { tagPath: 'Controller:Global/Sim_Ramp', enabled: true, pattern: 'ramp' });
    const w = await K.post(admin, `/device/${SIM}/tag/write`, { tagPath: 'Controller:Global/Sim_Ramp', value: '500000', dataType: 'DINT' });
    await sleep(1500);
    const v = (await K.opc(C, (o) => o.read(K.node(SIM, 'Sim_Ramp')))).value;
    return pass(w.status === 200 && v >= 500000 && v < 500100, `value after writing 500000: ${v}`);
  });

  await check('A write from an OPC UA client to a simulated tag is overwritten at the next tick (only a write through the module re-bases it)', async () => {
    await K.post(admin, `/device/${SIM}/tag/simulate`, { tagPath: 'Controller:Global/Sim_Ramp', enabled: true, pattern: 'ramp' });
    await K.post(admin, `/device/${SIM}/tag/write`, { tagPath: 'Controller:Global/Sim_Ramp', value: '10', dataType: 'DINT' });
    const wrote = await K.opc(C, (o) => o.write(K.node(SIM, 'Sim_Ramp'), 900000, 'Int32'));
    await sleep(2000);
    const v = (await K.opc(C, (o) => o.read(K.node(SIM, 'Sim_Ramp')))).value;
    await K.post(admin, `/device/${SIM}/tag/simulate`, { tagPath: 'Controller:Global/Sim_Ramp', enabled: false });
    return pass(wrote === 'Good' && v < 900000, `wrote 900000 over OPC UA, read ${v} two seconds later`);
  });

  // ── hot reload ─────────────────────────────────────────────────────────────────────────────────────────
  await check('Hot reload: changing the device file on disk adds and removes tags on the OPC UA server without a restart', async () => {
    const hasTag = (o, t) => o.read(K.node(SIM, t)).then((r) => r.status === 'Good');
    const before = await K.opc(C, async (o) => [await hasTag(o, 'Mode'), await hasTag(o, 'Reloaded_Tag')]);
    K.exec(`cat > ${K.STORE}/opcsim.l5k`, { input: K.fix('plant-b.l5k') });
    const after = await until(async () => {
      const r = await K.opc(C, async (o) => [await hasTag(o, 'Mode'), await hasTag(o, 'Reloaded_Tag')]);
      return r[1] && !r[0] && r;
    }, 60000, 3000);
    const rl = await K.opc(C, (o) => o.read(K.node(SIM, 'Reloaded_Tag')));
    const flag = await K.opc(C, (o) => o.read(K.node(SIM, 'Flag_On'))); // a BOOL := 1 arriving by hot reload is TRUE
    const status = await K.statusOf(admin, SIM);
    return pass(before[0] && !before[1] && after && rl.value === 42 && flag.value === true && flag.type === 'Boolean' && status.status === 'Running', JSON.stringify({ before, after, rl, status: status.status }));
  });

  await check('Hot reload, incremental: an existing BOOL changed in the file 1 to 0 and then 0 to 1 follows, without a structural change', async () => {
    const withFlag = (v) => K.fix('plant-b.l5k').replace('Flag_On : BOOL (RADIX := Decimal) := 1;', `Flag_On : BOOL (RADIX := Decimal) := ${v};`);
    const flagNow = async () => (await K.opc(C, (o) => o.read(K.node(SIM, 'Flag_On')))).value;
    K.exec(`cat > ${K.STORE}/opcsim.l5k`, { input: withFlag(0) });
    const off = await until(async () => (await flagNow()) === false, 60000, 3000);
    K.exec(`cat > ${K.STORE}/opcsim.l5k`, { input: withFlag(1) });
    const on = await until(async () => (await flagNow()) === true, 60000, 3000);
    return pass(off && on, JSON.stringify({ off, on }));
  });

  await check('Hot reload: a structure with a STRING array member arriving by hot reload has its elements as String nodes with .LEN and .DATA', async () => {
    K.exec(`cat > ${K.STORE}/opcsim.l5k`, { input: K.fix('hot-strings.l5k') });
    const got = await until(async () => {
      const r = await K.opc(C, async (o) => ({ el: await o.read(K.node(SIM, 'Lab.Names[1]')), len: await o.read(K.node(SIM, 'Lab.Names[1].LEN')) }));
      return r.el.status === 'Good' && r;
    }, 60000, 3000);
    const w = await K.post(admin, `/device/${SIM}/tag/write`, { tagPath: 'Controller:Global/Lab/Names[1]', value: 'hot' });
    const back = await K.opc(C, async (o) => ({ el: await o.read(K.node(SIM, 'Lab.Names[1]')), len: await o.read(K.node(SIM, 'Lab.Names[1].LEN')) }));
    return pass(got && got.el.type === 'String' && got.el.value === '' && got.len.value === 0 && w.status === 200 && back.el.value === 'hot' && back.len.value === 3, JSON.stringify({ got, w: w.json, back }));
  });

  await K.dropDevice(admin, SIM);
  await K.dropDevice(admin, DEMO);
};

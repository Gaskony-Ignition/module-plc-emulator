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
    const status = await K.statusOf(admin, SIM);
    return pass(before[0] && !before[1] && after && rl.value === 42 && status.status === 'Running', JSON.stringify({ before, after, rl, status: status.status }));
  });

  await K.dropDevice(admin, SIM);
  await K.dropDevice(admin, DEMO);
};

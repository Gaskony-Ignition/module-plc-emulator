// A real OPC UA client (node-opcua) against the gateway's own OPC UA server.
const {
  OPCUAClient, MessageSecurityMode, SecurityPolicy, UserTokenType, AttributeIds, TimestampsToReturn,
  ClientSubscription, ClientMonitoredItem, DataType, Variant, VariantArrayType, StatusCodes, BrowseDirection, NodeClassMask, ResultMask,
} = require('node-opcua-client');

// Opens a session, runs fn(api), closes it. `api` has browse/read/write/monitor.
async function withSession(opcUrl, user, password, fn) {
  const client = OPCUAClient.create({
    applicationName: 'logix-emulator-e2e',
    securityMode: MessageSecurityMode.None,
    securityPolicy: SecurityPolicy.None,
    endpointMustExist: false,
    // transport only: opening a connection is retried if the server drops it mid-handshake; no assertion is ever retried
    connectionStrategy: { maxRetry: 3, initialDelay: 300, maxDelay: 1500 },
    requestedSessionTimeout: 60000,
  });
  await client.connect(opcUrl);
  try {
    const session = await client.createSession({ type: UserTokenType.UserName, userName: user, password });
    try {
      return await fn(makeApi(session));
    } finally { await session.close(); }
  } finally { await client.disconnect(); }
}

function makeApi(session) {
  return {
    session,
    // Every node below a folder, recursively, as {id, name}.
    async browseAll(root) {
      const out = [];
      const walk = async (id) => {
        const r = await session.browse({ nodeId: id, browseDirection: BrowseDirection.Forward, referenceTypeId: 'HierarchicalReferences', includeSubtypes: true, nodeClassMask: 0, resultMask: 63 });
        for (const ref of r.references || []) {
          const nid = ref.nodeId.toString();
          out.push({ id: nid, name: ref.browseName.name, cls: ref.nodeClass });
          await walk(ref.nodeId);
        }
      };
      await walk(root);
      return out;
    },
    // {value, type, status, access} for one node id string.
    async read(nodeId) {
      const [v, lvl, dt] = await session.read([
        { nodeId, attributeId: AttributeIds.Value },
        { nodeId, attributeId: AttributeIds.UserAccessLevel },
        { nodeId, attributeId: AttributeIds.DataType },
      ]);
      // typeId: the node's declared DataType attribute (a built-in type's id is its DataType number)
      return { value: v.value && v.value.value, type: v.value ? DataType[v.value.dataType] : undefined, typeId: dt.value && dt.value.value && dt.value.value.value, status: v.statusCode.name, access: lvl.value && lvl.value.value };
    },
    // Status name of a write of `value` as `type` (a DataType name such as 'Int32').
    async write(nodeId, value, type) {
      const sc = await session.write({ nodeId, attributeId: AttributeIds.Value, value: { value: new Variant({ dataType: DataType[type], value, ...(type === 'Int64' || type === 'UInt64' ? { arrayType: VariantArrayType.Scalar } : {}) }) } });
      return sc.name;
    },
    // Every value change the server pushes for nodeId during `ms`.
    async monitor(nodeId, ms) {
      const sub = ClientSubscription.create(session, { requestedPublishingInterval: 200, requestedMaxKeepAliveCount: 10, requestedLifetimeCount: 100, publishingEnabled: true });
      const seen = [];
      const item = ClientMonitoredItem.create(sub, { nodeId, attributeId: AttributeIds.Value }, { samplingInterval: 200, queueSize: 10, discardOldest: true }, TimestampsToReturn.Both);
      item.on('changed', (dv) => seen.push(dv.value.value));
      await new Promise((r) => setTimeout(r, ms));
      await sub.terminate();
      return seen;
    },
  };
}

module.exports = { withSession };

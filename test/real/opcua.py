"""A real OPC UA client (asyncua) against the gateway's OPC UA server, for the real-gateway suite.

  opcua.py <url> browse <device>          children of Devices/<device>, recursively, as [{id, name}]
  opcua.py <url> read <nodeid>            value, variant type and access level
  opcua.py <url> write <nodeid> <json> <variant-type>   write status, or the error code
  opcua.py <url> subscribe <nodeid> <seconds>           every value change the server pushed
Prints one JSON object. The password comes from OPCUA_PASSWORD, never argv.
"""
import asyncio, json, os, sys, time
from asyncua import Client, ua


class Handler:
    def __init__(self):
        self.changes = []

    def datachange_notification(self, node, val, data):
        self.changes.append({"t": time.time(), "value": val})


async def walk(node, out):
    for ch in await node.get_children():
        bn = await ch.read_browse_name()
        out.append({"id": ch.nodeid.to_string(), "name": bn.Name})
        await walk(ch, out)


def nid(s):
    return ua.NodeId.from_string(s)


async def main():
    url, cmd, args = sys.argv[1], sys.argv[2], sys.argv[3:]
    c = Client(url, timeout=30)
    c.set_user(os.environ.get("OPCUA_USER", "admin"))
    c.set_password(os.environ["OPCUA_PASSWORD"])
    async with c:
        if cmd == "browse":
            out = []
            await walk(c.get_node(nid("ns=1;s=Devices")), out)
            prefix = f"ns=1;s=[{args[0]}]"
            print(json.dumps([n for n in out if n["id"].startswith(prefix)]))
        elif cmd == "read":
            n = c.get_node(nid(args[0]))
            dv = await n.read_data_value()
            lvl = await n.read_attribute(ua.AttributeIds.AccessLevel)
            print(json.dumps({"value": dv.Value.Value, "type": dv.Value.VariantType.name,
                              "status": ua.StatusCode(dv.StatusCode.value).name, "access": lvl.Value.Value}))
        elif cmd == "write":
            n = c.get_node(nid(args[0]))
            val = ua.DataValue(ua.Variant(json.loads(args[1]), getattr(ua.VariantType, args[2])))
            try:
                await n.write_attribute(ua.AttributeIds.Value, val)
                print(json.dumps({"ok": True}))
            except ua.UaStatusCodeError as e:
                print(json.dumps({"ok": False, "code": e.code, "name": ua.StatusCode(e.code).name}))
        elif cmd == "subscribe":
            h = Handler()
            sub = await c.create_subscription(200, h)
            await sub.subscribe_data_change(c.get_node(nid(args[0])))
            await asyncio.sleep(float(args[1]))
            print(json.dumps(h.changes))
        else:
            raise SystemExit("unknown command " + cmd)


asyncio.run(main())

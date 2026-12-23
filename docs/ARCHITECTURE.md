# Architecture

One Ignition gateway-scope module (built as one file for 8.3 and one for the 2027 beta), `com.inductiveautomation.opcua.drivers.logixemulator`, that
registers a device driver with the OPC UA module and serves a small web page and REST routes.
It has no Designer or client scope.

```
 L5K / JSON / CSV text ──► parser/ ──► parsed-tag model (JSON) ──► AddressSpaceBuilder ──► OPC UA nodes
   (upload or file on disk)   L5KParser                              (address/ policy       in the gateway's own
                              JsonPLCParser                           names every node)      OPC UA server
                              CsvParser                                                          ▲
                                                                       OpcUaSimulationEngine ────┘ (writes values on a timer)
```

## Pieces

| Where (under `gateway/src/main/java/com/inductiveautomation/logixemulator/gateway/`) | What it does |
| --- | --- |
| `SimulatorModuleHook` | Module entry. Registers the device type, mounts the REST routes under `/data/logixemulator`, adds the *Logix PLC Emulator → Devices* menu entry that loads the web page, and keeps the registry of running devices. |
| `device/LogixEmulatorDevice`, `LogixEmulatorConfig`, `LogixEmulatorExtensionPoint` | The device driver. The config record is what the gateway's device form shows (parser type, reload, max size, simulation). A device loads its file on start, builds its tags, runs hot reload and the simulation engine. |
| `parser/` | `ParserFactory` picks `L5KParser`, `JsonPLCParser` or `CsvParser` by extension and content. `RockwellBuiltInTypes` defines the structure types an export refers to but does not declare (TIMER, COUNTER, PID and so on). |
| `address/` | `RockwellLogixPolicy` turns a tag, member path, array index or bit into the OPC UA node id Ignition's Logix driver would use. The rules are in [ADDRESSING.md](ADDRESSING.md). |
| `device/AddressSpaceBuilder`, `IncrementalAddressSpaceUpdater`, `AddressSpaceLifecycle` | Create, diff and remove the device's nodes. A reload changes only what differs; when the structure changed it rebuilds. |
| `device/HotReloadCoordinator` | Watches the device's file and reloads it when it changes. |
| `OpcUaSimulationEngine`, `device/Simulation*`, `device/TagSimulationFacade` | Writes new values to simulated tags on a timer: static, ramp, sine, random, toggle. |
| `device/TagWriteDispatcher` | A write from the REST route: refuses read-only tags, then sets the node's value and re-bases the simulation of that tag. |
| `FileVersionManager`, `web/DeviceFileManager` | Where uploads are stored (`data/logix-emulator/<device>.<file>`), and the last five uploads of a file name. |
| `validation/FileValidator` | Size and format checks on an upload (L5X gets its own explanatory refusal). |
| `web/` | `FileUploadRoutes` and `Routes` mount the routes; `controller/` has `DeviceController`, `TagController`, `SimulationController`, `VersionController`, `SystemController`; `GatewayAuthHelper` checks the session, the Administrator role and the CSRF header; `RateLimiter` limits per user. |

`web-ui/` is a React 18 page built by webpack into the module (`LogixConnectionBrowser.js`) and loaded
by the gateway with SystemJS. It has four views (Dashboard, Devices, Tags, Simulation) and talks only to
the REST routes.

## How an upload becomes tags

1. `POST /upload?device=X` is checked (role, CSRF header, rate limit, size, format).
2. The text is written to `data/logix-emulator/X.<name>`.
3. The device parses it. A parse failure leaves an *Error: ...* status and the route answers `422`;
   otherwise the old nodes are removed, the new ones built and the simulation engine restarted.
4. A snapshot of the upload is kept (last five per file name).

## Tests

| Layer | Where | Runs with |
| --- | --- | --- |
| Java unit and fidelity tests | `gateway/src/test` | `./gradlew test` |
| Web UI unit tests | `web-ui/src/**/*.test.ts(x)` | `cd web-ui && npm test` |
| Real gateway: REST, config pages, the module's page, OPC UA | `test/real` | `cd test/real && npm test` |

The L5X reader in `gateway/src/test/.../parser/L5XParser.java` is test-only: it turns the L5X files in
`src/test/resources/corpus` into the same parsed-tag model so the address-space tests have real-world input.

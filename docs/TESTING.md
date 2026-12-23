# Testing

Two kinds of test, and only one of them counts as coverage of an action.

| Kind | Where | Runs | Counts as coverage |
| --- | --- | --- | --- |
| **Real-gateway suite** | `test/real` | a throwaway Ignition 8.3.10 gateway in Docker, a headless Chromium at 1366x640 and a real OPC UA client | **Yes** |
| Unit tests | `gateway/src/test` (JUnit 5, Mockito, AssertJ), `web-ui/src/**/*.test.ts(x)` (Vitest, jsdom) | one JVM, or jsdom, with the gateway, servlet, OPC UA server and `fetch` faked | No: they guard logic, they do not show an action works |

## Run the real-gateway suite

You need Docker, Node 18+, Java 17 and Gradle (the wrapper is included) to build the module once (`./gradlew build` in the repo
root leaves `build/LogixPLCEmulator-<version>.unsigned.modl`; or a signed file named in `PLC_MODL`), and Chromium for Playwright (`npx playwright install chromium`).

```bash
cd test/real
npm install
npx playwright install chromium     # once; or set CHROMIUM_PATH to a Chromium you already have
npm test                            # about 10 minutes
```

`npm test` pulls `inductiveautomation/ignition:8.3.10` if needed, starts a gateway, installs the module,
clicks through the commissioning page's *Trust Unsigned Module* step, signs in with a random admin
password it never writes anywhere, runs the four phases and removes the container. The exit code is 1
if any check failed. `ONLY=rest,opcua npm test` runs some phases (`rest`, `opcua`, `config`, `ui`);
`KEEP_GATEWAY=1` leaves the gateway up afterwards and prints its container name and URL.
The ports are random free ones unless `GATEWAY_PORT` and `OPCUA_PORT` are set. Each run names its own container; set `GATEWAY_CONTAINER` to
choose the name. For development only, `REUSE_GATEWAY_URL`, `REUSE_GATEWAY_PASSWORD` and `GATEWAY_CONTAINER` (the container the gateway runs in, which the harness reads and writes files in), and `REUSE_OPCUA_URL`, run the phases against a
gateway you already started with the module installed and the OPC UA server opened as `rig.js` does.

### Release run: test a signed `.modl`

```bash
PLC_MODL=/absolute/path/LogixPLCEmulator-<version>.modl npm test
```

With `PLC_MODL` set, `rig.js` installs that file instead of `build/*.unsigned.modl`. The file **must be signed** (it holds
`certificates.p7b`); an unsigned one is refused, so unset `PLC_MODL` to test the unsigned build. The gateway starts **without**
`-Dignition.allowunsignedmodules=true`. A signed module on 8.3.10 never shows the commissioning page's Trust step, so the rig records the
acceptance the way the gateway does: it puts the file in `data/var/ignition/modl/` and adds to `data/modules.json`, under the module id,
`{"filename": …, "onStartup": "enabled", "certFingerprint": <SHA-1 of the first certificate in certificates.p7b>}`, plus
`licenseAgreementHash` (CRC32 of the licence file) when `module.xml` names a `<license>`. It then waits for the gateway to be RUNNING,
checks that no unsigned flag was passed, and checks the module answers `/data/logixemulator/health`.
`openssl` must be on the PATH (only for a PKCS7 chain or a bare DER certificate; `certificates.p7b` in a real signed build is concatenated PEM `CERTIFICATE` blocks, which are read without it).

**Not proven:** there is no signing key here (and the brief for this repository says not to add one), so the signed route has never
run against a real signed file. What was checked: the certificate and licence parsing, against a PEM bundle of certificates, a PEM PKCS7 chain, a DER PKCS7 chain and a bare DER certificate
made with `openssl` (the fingerprint matched `openssl x509 -fingerprint -sha1`; the CRC32 matched its test vector), and the refusal of an unsigned file.
Whether the gateway accepts the `modules.json` entry is for the first release run to show.

Run it as an ordinary user who can use Docker (a member of the `docker` group). The harness writes nothing to the host from a
container: there are no bind mounts, and files are read out of the container with `docker exec … cat`, not `docker cp`, so no file
is created owned by root or by the gateway's user. `npm install` and Playwright's browser download are the only other writers, and they
run as the caller. Checked by running the whole suite as a non-root user and listing every root-owned file that appeared (no file came from the harness).
That run used the unsigned build: the harness has the same host-side behaviour on both routes.

The suite creates five extra Administrator users and one Operator user on the throwaway gateway: the
module rate-limits per user and the suite signs each phase in as its own, and the Operator proves the role gate.

| File | Phase | What it drives |
| --- | --- | --- |
| `suite-rest.js` | `rest` | The module's REST routes, as Administrator, Operator and anonymous callers |
| `suite-opcua.js` | `opcua` | A device built from a real L5K export, through the gateway's own OPC UA server with a real client |
| `suite-config.js` | `config` | The gateway's *Connections → Devices → Connections* pages in Chromium |
| `suite-ui.js` | `ui` | The module's own page in Chromium |
| `rig.js`, `gateway.js`, `kit.js`, `opc.js`, `lib.js`, `browser.js`, `run.js` | | The harness |
| `fixtures/` | | `plant-a.l5k`, `plant-b.l5k` (two versions of one small export), `demo-plant.l5k` (a synthetic plant: UDTs, arrays, programs, 392 tags), `plant.json`, `plant.csv` |

Every check does the action and then reads the result where it lands: a file on the gateway's disk,
the tag tree, the value a real OPC UA client reads, the platform's config API. A message on the page is
only the thing being tested, never the proof. Checks never retry a failed assertion; the only polling is
waiting for something that happens in the background (a reload, a simulation tick).

## Action inventory

Everything a person or a caller can do. *Test* is the file in `test/real` that holds the check, then the title of the check.

| Action | Surface | Test | Suite |
| ------ | ------- | ---- | ----- |
| Upload a PLC file to a device (`POST /upload?device=`) | REST | `test/real/suite-rest.js` Upload an L5K to a device…; Upload refuses what it cannot use…; Upload honours the device Max File Size (MB) | real |
| List devices (`GET /devices`) and device status (`GET /device/:name/status`) | REST | `test/real/suite-rest.js` A new device without a file waits for one and lists in /devices and /device/:name/status | real |
| Delete a device file (`DELETE /device/:name/delete`), then upload again | REST | `test/real/suite-rest.js` Delete a device file: it leaves the disk… (browses the device before and after, checks the history stays on disk) | real |
| Upload history per file name | REST | `test/real/suite-rest.js` Upload history is kept per file name… | real |
| List file versions (`GET /device/:name/versions`) and revert (`POST …/versions/revert`) | REST | `test/real/suite-rest.js` List and revert file versions… | real |
| Tag tree, children and flat search (`GET /device/:name/tags`, `…/tags/children`) | REST | `test/real/suite-rest.js` Tag tree, children and flat search return the device's tags | real |
| Live tag values (`GET /device/:name/tags/live`), and its rate budget (a Live view polls every second) | REST | `test/real/suite-rest.js` Live values are the server's current values…; The Live view's polling budget outlasts a day open… | real |
| List simulated tags (`GET /device/:name/tags/simulated`) and toggle one tag (`POST …/tag/simulate`) | REST | `test/real/suite-rest.js` Simulate one tag… | real |
| Bulk simulation by scope (`POST …/simulation/scope`) | REST | `test/real/suite-rest.js` Simulate by scope… | real |
| Bulk simulation, all tags (`POST …/simulation/all`) | REST | `test/real/suite-rest.js` Simulate all…; Simulation routes refuse a device whose simulation setting is off… | real |
| Write a tag value (`POST …/tag/write`) | REST | `test/real/suite-rest.js` Write a tag over REST…; Write refuses a read-only tag (403) and text that is not a number (400)… | real |
| System stats (`GET /system/stats`) | REST | `test/real/suite-rest.js` Health, auth status and auth check answer without signing in; stats need a session | real |
| Health, auth status, auth check (public) | REST | `test/real/suite-rest.js` Health, auth status and auth check answer…; Signed in, auth status and auth check report the session | real |
| Role gate: Operator may read, may not change | REST | `test/real/suite-rest.js` Operator role… | real |
| Rate limit on changes (429) | REST | `test/real/suite-rest.js` Mutating routes are rate limited per user… | real |
| Create a device (Connections → Devices → Connections → Create Device Connection) | Gateway page | `test/real/suite-config.js` Create a device on Connections > Devices > Connections… | real |
| Edit a device: parser type, auto-reload, reload interval, Max File Size (MB) | Gateway page | `test/real/suite-config.js` Edit a device: Parser Type, Auto-reload… | real |
| Edit a device: simulation settings (enable, update interval, default pattern) | Gateway page | `test/real/suite-config.js` Edit a device: Enable Simulation… ; A bad Update Interval is refused… | real |
| Give a device file content through its configuration (L5K, JSON, CSV) | Platform config API | `test/real/suite-config.js` A file given to the device through its configuration… | real |
| Disable, enable, delete a device | Gateway page | `test/real/suite-config.js` Disable, enable and delete a device on the Connections page… | real |
| Browse a device's tree from an OPC UA client | OPC UA | `test/real/suite-opcua.js` Browse: a device made from an L5K export…; The Tag Browser's tags and the live values match the OPC UA server node for node | real |
| Read an emulated tag | OPC UA | `test/real/suite-opcua.js` Read: values and OPC UA data types follow the Logix types | real |
| Write an emulated tag (writable, read-only) | OPC UA | `test/real/suite-opcua.js` Write from an OPC UA client…; A read-only tag … is not writable for an OPC UA client | real |
| Subscribe and receive simulated values | OPC UA | `test/real/suite-opcua.js` Subscribe: a client is pushed the values of a simulated tag… | real |
| Write to a simulated tag from an OPC UA client | OPC UA | `test/real/suite-opcua.js` A write from an OPC UA client to a simulated tag is overwritten at the next tick… | real |
| Simulation engine updates values each tick; a module write re-bases a simulated tag | Background job | `test/real/suite-opcua.js` Subscribe…; A value written through the module to a simulated tag becomes the baseline… | real |
| Hot reload when the file changes on disk | Background job | `test/real/suite-opcua.js` Hot reload: changing the device file on disk…; Hot reload, incremental…; Hot reload: a structure with a STRING array member… (a new structure is built by the full rebuild; the value-only diff of those elements is `IncrementalAddressSpaceUpdaterTest`, JUnit) | real |
| Open Dashboard, Devices, Tags, Simulation from the sidebar | Module page | `test/real/suite-ui.js` Sidebar: each of the four views opens… | real |
| Collapse and expand the sidebar (button and Ctrl+B) | Module page | `test/real/suite-ui.js` Sidebar: collapse and expand | real |
| Skip link | Module page | `test/real/suite-ui.js` Skip link moves keyboard focus to the main content | real |
| Status bar counts | Module page | `test/real/suite-ui.js` Status bar shows the gateway's device and simulating counts | real |
| Session ended: login prompt and link | Module page | `test/real/suite-ui.js` When the gateway says the session is gone… | real |
| Dashboard: counts, View Devices, Browse Tags | Module page | `test/real/suite-ui.js` Dashboard: the counts match the gateway… | real |
| Dashboard: error message and Retry | Module page | `test/real/suite-ui.js` Dashboard: when the gateway cannot be reached… (requests are aborted in the browser) | real |
| Devices: refresh, select a device | Module page | `test/real/suite-ui.js` Devices: refresh and select a device… | real |
| Devices: hide and show the upload panel | Module page | `test/real/suite-ui.js` Devices: the upload panel hides and shows | real |
| Devices: choose a file, Clear | Module page | `test/real/suite-ui.js` Devices: choose a file and Clear drops it… | real |
| Devices: drop a file on the upload box | Module page | `test/real/suite-ui.js` Devices: dropping a file on the upload box… | real |
| Devices: Upload | Module page | `test/real/suite-ui.js` Devices: Upload applies the chosen file… | real |
| Devices: an upload the gateway refuses | Module page | `test/real/suite-ui.js` Devices: an upload the gateway refuses… | real |
| Devices: Revert to a version (cancel, confirm) | Module page | `test/real/suite-ui.js` Devices: File Versions lists the uploads and Revert… | real |
| Devices: Delete PLC File (Escape, cancel, confirm) | Module page | `test/real/suite-ui.js` Devices: Delete PLC File asks first…; Devices: a device with no file has nothing to delete… | real |
| Tags: select a device, tree view, expand a folder, Tree/Flat toggle | Module page | `test/real/suite-ui.js` Tags: select a device, the tree shows…; Tags: flat view lists every tag… (Tree and Flat) | real |
| Tags: Load more | Module page | `test/real/suite-ui.js` Tags: Load more pages a folder of 450 tags… | real |
| Tags: flat view and Search | Module page | `test/real/suite-ui.js` Tags: flat view lists every tag… | real |
| Tags: Live on and off | Module page | `test/real/suite-ui.js` Tags: Live shows the value a real client reads… | real |
| Tags: Write (open, cancel, confirm) | Module page | `test/real/suite-ui.js` Tags: Write opens a dialog… | real |
| Tags: a write the gateway refuses | Module page | `test/real/suite-ui.js` Tags: a write the gateway refuses stays open… | real |
| Tags: simulate one tag (lightning button) | Module page | `test/real/suite-ui.js` Tags: the lightning button starts and stops simulation… | real |
| Tags: Copy path | Module page | `test/real/suite-ui.js` Tags: Copy path puts the tag path on the clipboard | real |
| Tags: Refresh | Module page | `test/real/suite-ui.js` Tags: Refresh picks up a change made outside the page | real |
| Simulation: device list, refresh, switched-off notice | Module page | `test/real/suite-ui.js` Simulation: devices list with their state… | real |
| Simulation: Enable All, Disable All | Module page | `test/real/suite-ui.js` Simulation: Enable All and Disable All… | real |
| Simulation: Start/Stop Global, Start/Stop Programs | Module page | `test/real/suite-ui.js` Simulation: Start Programs / Start Global… | real |
| Simulation: stop one tag | Module page | `test/real/suite-ui.js` Simulation: the stop button beside a simulated tag… | real |
| Every page and dialog at 1366x640: scrolling and layout (see below the table) | Module page | `test/real/suite-ui.js` No page scroll and no stray scroll bars at 1366x640… | real |
| Simulation: gateway refusal, unreachable gateway, Retry | Module page | `test/real/suite-ui.js` Simulation: when the gateway refuses or cannot be reached… (the unreachable part aborts requests in the browser) | real |

*Suite* is `real`, the one real-gateway run (see *Suites*); the file named in *Test* is the phase that holds the check.

Layout and scrolling at 1366x640: the gateway's own content area never scrolls and no page scrolls sideways. Dashboard fits. Tags: the tag list is the one scroller, with the heading, picker, search, view toggle and column headings fixed above it. Devices and Simulation: the part under the heading is the one scroller (`.view-body`) and the heading sits flush above it, fully visible; Devices' file-version history grows by a row per kept upload, so it cannot always fit. At most one scroller per page and none inside another; dialogs have none.

## Suites

| Suite | Command |
| ----- | ------- |
| real | `bash -O extglob -c 'f=(build/LogixPLCEmulator-!(*.unsigned).modl); [ ${#f[@]} -eq 1 ] && [ -f "${f[0]}" ] || { echo "need exactly one signed .modl in build/" >&2; exit 1; }; cd test/real && npm ci && PLC_MODL="$OLDPWD/${f[0]}" npm test'` |

`real` is the whole real-gateway run: the four phases (`rest`, `opcua`, `config`, `ui`) start one gateway between them and are not separate
suites. The command is the release run (see *Release run* above): from the repository root, on a clean tree, with the signed `.modl` in `build/`.
It stops with exit 1 if `build/` holds no signed file or more than one, and `npm test` exits 0 only if every check passed. Everyday runs
without a signed file use `cd test/real && npm test` (the unsigned build).

## Limits of what the suite can drive

| Action | Why it is not driven |
| ------ | -------------------- |
| Install the signed `.modl` | There is no signing key here and no key is kept in the repository, so the signed route of `PLC_MODL` (see *Release run*) has never been run against a real signed file. By default the suite installs the unsigned build the way the commissioning page allows. |
| Anything in the Designer or on another gateway version | The suite runs one gateway version (8.3.10) and the module has no Designer scope. |
| The "Unable to connect… Retrying" banner when the gateway is down for several health checks | The page backs off 10 s, 20 s, 30 s between checks; the check would add a minute for a banner. |
| Other browsers | Headless Chromium only. |


## Break checks

A check that cannot fail is worth nothing, so each new or changed check was run against a deliberately
broken module and seen to fail, then the break was reverted. The breaks, and the checks that caught
them, are listed in the message of the commit that records the full run (search the log for "break-check").

## Unit tests

```bash
./gradlew test                          # Java: gateway/src/test
./gradlew :gateway:fidelityTest         # the @Tag("fidelity") subset (address and tree fidelity against a real-world export corpus)
cd web-ui && npm test                   # React views in jsdom
```

Reports: `gateway/build/reports/tests/test/index.html`; JaCoCo in `gateway/build/reports/jacoco/`.
`gateway/src/test/resources/corpus` holds the exports the fidelity tests use (see its `ATTRIBUTION.md`);
`gateway/src/test/.../parser/L5XParser.java` reads the L5X ones and exists only for these tests.

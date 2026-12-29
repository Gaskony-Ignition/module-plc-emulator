# Logix PLC Emulator

An Ignition 8.3 module (with a separate file for the Ignition 2027 beta) that reads a Rockwell Logix program export (an **L5K file**
from Studio 5000) and serves its **tag structure over OPC UA**, with
Logix-style addresses and **simulated values**.

> **Not an Inductive Automation product, and not supported by Inductive Automation.** Independent work, largely built with AI tools and tested on two gateway versions (8.3.10 and 2027.2.0-beta4). Fork and review it before it goes near production. [NOTICE.md](NOTICE.md) says more.

> **This module is finished.** The owner has narrowed it to what is described
> here and frozen it: it gets security fixes and fixes for broken workflows, not new
> features. [docs/PROJECT_CHARTER.md](docs/PROJECT_CHARTER.md) lists what will
> never be built.

## Why this exists

Ignition developers and integrators often need realistic tags before, or without, the PLC: building a project ahead of commissioning, demonstrating, or testing a binding or script. This module serves the exact tags of a PLC you cannot connect to, from its L5K export, so you can build and test against the real tag tree and check it still works when the device is swapped for the real one. It does not reproduce the PLC's behaviour; if you need that, use a PLC.

## What it looks like

The screenshots are of a synthetic demo plant (`test/real/fixtures/demo-plant.l5k`: generic pumps, valves and tanks, 392 tags) on an 8.3.10 gateway, recaptured by `test/real/screenshots.js`. `Packaging_PLC` was given a truncated export, so it shows an error and has no tags.

![Dashboard](docs/images/connection-browser-dashboard.png)
![Tag Browser](docs/images/tag-browser-live-tree.png)
![Simulation](docs/images/simulation-control.png)
![The device under Connections → Devices → Connections](docs/images/opc-device-connections.png)

## What it does

- Parses an **L5K** export (or a JSON or CSV tag list) and builds the tags it describes:
  controller and program tags, UDTs, AOIs, arrays, and the common built-in types
  (TIMER, COUNTER, PID and so on).
- Serves them from the gateway's own OPC UA server under a device connection, with
  node ids that match Ignition's native Allen-Bradley Logix driver, so a binding
  written against the emulator binds to the real PLC later ([docs/ADDRESSING.md](docs/ADDRESSING.md)).
- Gives each tag a value: the initial value in the export for single tags, then
  whatever you write, or a **simulated** pattern (ramp, sine, random, toggle or static).
- Reloads the tags when the file changes on disk or when you upload a new one.

## How to use it

1. **Install.** Platform → System → Modules → *Install or Upgrade Module*, and pick the `.modl` for your
   gateway: `LogixPLCEmulator-<version>.modl` is for Ignition 8.3, `LogixPLCEmulator-<version>-ignition2027.modl`
   for Ignition 2027 (same code). Each release from 11.2.1 carries both files; to build the 2027 file yourself, run `./gradlew build -Ptarget2027`. Ignition 2027 is a beta (pre-release) from Inductive Automation: the 2027 file is tested on 2027.2.0-beta4 only and may need rebuilding for the final 2027 release. A gateway refuses the other version's file: the module
   shows *Faulted* and the log says it "requires Ignition … and is not compatible".
   (An unsigned build also needs the gateway started with `-Dignition.allowunsignedmodules=true`
   and its certificate trusted on the commissioning page.)
2. **Create a device.** Connections → Devices → Connections → *Create Device Connection* →
   **Logix PLC Emulator**. Give it a name and a **Parser Type** (ROCKWELL for an L5K export,
   JSON or CSV), and save. The device shows *Ready - Waiting for file upload*.
3. **Upload the file.** Connections → **Logix PLC Emulator → Devices** (the module's own page).
   Choose the device, drop or choose the L5K file and press *Upload*. The device goes to
   *Running* and its tags appear on the **Tags** page and on the OPC UA server.
4. **Use the tags.** Browse `[<DeviceName>]` in the gateway's Quick Client (Connections → OPC → Quick Client; look under *Devices*),
   or bind to it from a Designer tag or script. To make values move, tick **Enable Simulation**
   in the device settings, then use the module's **Simulation** page.

Writing to the module needs the gateway **Administrator** role; looking needs any signed-in user.

### The module's page

Connections → Logix PLC Emulator → Devices (also `/app/logix-connection-browser`).

- **Dashboard**: device count, total tags, how many devices are simulating or running.
- **Devices**: upload a file to a device, see its status and current file, delete the file, and revert to one of the last five uploads.
- **Tags**: tree or flat view of a device's tags, search, live values, write a value, start or stop simulation of one tag, copy a tag's path.
- **Simulation**: start or stop simulation for every tag, for the controller tags or for the program tags, or one tag at a time.

## What it does not do

- **It does not run PLC logic.** No ladder, structured text or function blocks are
  executed. Nothing in the program changes a tag; only you (a write) and the
  simulation do.
- It is not a controller on the network: no EtherNet/IP or CIP. Ignition reaches it
  through OPC UA only.
- Initial values come from the export for single tags only. Array elements and
  the members of structures (UDTs, AOIs, TIMERs and so on) start at 0, false or empty.
- Only **L5K** is read for Rockwell programs. A `.l5x` upload is refused with a
  message asking for an L5K export.

## Formats

| Format | Notes |
| --- | --- |
| Rockwell **L5K** | The Rockwell format. Text it cannot parse is refused with an error; it never substitutes demo tags. |
| JSON | `{"controller": "...", "tags": [{"name", "type", "scope"}]}`. See `test/real/fixtures/plant.json`. |
| CSV | One tag per line: `name,type,initialValue,description`. A first line starting `name`, `tag` or `tagname` is taken as a header and skipped; without one, every line is a tag. See `test/real/fixtures/plant.csv`. |

## REST routes

The page uses these, and they can be called by anything signed in to the gateway:
[docs/API_REFERENCE.md](docs/API_REFERENCE.md).

## Building and testing

```bash
./gradlew clean build          # unit tests + the 8.3 .modl in build/ (unsigned unless you add signing, see docs/SIGNING.md); needs Node.js and npm
./gradlew build -Ptarget2027   # the 2027 .modl (LogixPLCEmulator-<version>-ignition2027.modl)
cd test/real && npm install && npx playwright install chromium && npm test
```

The last line starts a throwaway Ignition 8.3 gateway in Docker (a 2027 one with
`IGNITION_IMAGE=inductiveautomation/ignition:2027.2.0-beta4`), installs that version's file and drives
it: REST, the gateway's configuration pages, the module's page in a browser, and a real OPC UA client.
It needs only Docker and Node. [docs/TESTING.md](docs/TESTING.md) lists every action and its test.

## Documentation

[Quick start](docs/QUICK_START.md) · [REST routes](docs/API_REFERENCE.md) · [Addressing](docs/ADDRESSING.md) ·
[L5K grammar](docs/L5K-GRAMMAR.md) · [Architecture](docs/ARCHITECTURE.md) · [Known issues](docs/KNOWN_ISSUES.md) ·
[Testing](docs/TESTING.md) · [Ignition 2027](docs/IGNITION-2027.md) · [Building](docs/BUILD.md) · [Signing](docs/SIGNING.md) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md)

## Licence

Apache License 2.0, see [LICENSE](LICENSE). Requires Ignition 8.3, or the Ignition 2027 beta with the 2027 file; built with Java 17.

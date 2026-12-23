# Quick start

From nothing to a tag you can read over OPC UA, in about five minutes. You need an
Ignition 8.3 gateway (or a 2027 beta gateway with the `-ignition2027` file, tested on 2027.2.0-beta4 only), the module's `.modl`, and an L5K export from Studio 5000
(`File → Save As… → .L5K`). To try it without one, use `test/real/fixtures/demo-plant.l5k`.

## 1. Install the module

Platform → System → Modules → *Install or Upgrade Module* → choose the `.modl`.
An unsigned build needs the gateway started with `-Dignition.allowunsignedmodules=true`, and its
certificate trusted on the commissioning page ([BUILD.md](BUILD.md)).

## 2. Create a device

Connections → Devices → Connections → **Create Device Connection** → **Logix PLC Emulator** → Next.

| Setting | What to put |
| --- | --- |
| Name | Any name, letters, digits, `-` and `_` (this becomes `[Name]` on the OPC UA server) |
| Parser Type | `ROCKWELL` for an L5K export; `JSON` or `CSV` for a plain tag list |
| Auto-reload on File Change, Reload Interval | Leave on: the device reloads if the file changes on disk |
| Max File Size (MB) | The largest upload this device accepts (1 to 500) |
| Enable Simulation, Update Interval, Default Simulation Pattern | Tick *Enable Simulation* if you want values to move (you can change it later) |

Save. The device shows *Ready - Waiting for file upload*. The file is not part of this form.

## 3. Upload the file

Connections → **Logix PLC Emulator → Devices** (the module's page). Choose the device, drop the
L5K file on the upload box (or click it to choose), press **Upload**. The page says
*Uploaded and applied to <device>*, and the device's status becomes *Running*. If the file is
refused, the page says why and the device keeps what it had.

## 4. Look at the tags

- **Tags** page: pick the device, expand `Controller:Global` (controller tags) and `Programs`
  (program tags). Turn **Live** on to watch values.
- The gateway's Quick Client (Connections → OPC → Quick Client): browse to `[<Device>]`.
  A controller tag `Level_PV` is `[<Device>]Level_PV`; a program tag is
  `[<Device>]Program:MainProgram.LocalCount`.
- In the Designer's OPC Browser, choose the *Ignition OPC UA Server*, open *Devices* and browse to the
  device to drag its tags into the tag tree.

## 5. Make values move, or set them

- **Simulation** page → open the device → **Enable All**, or start one scope, or use the lightning
  button beside a tag on the **Tags** page. This needs *Enable Simulation* on the device.
- **Tags** page → pencil button beside a tag → type a value → **Write**.

## If it does not work

| You see | Do this |
| --- | --- |
| *Ready - Waiting for file upload* | Nothing was uploaded yet: step 3 |
| *Error: ...* | The file was saved but could not be built. Look at Diagnostics → Logs on the gateway for `logixemulator` entries |
| Upload says the file is not a valid L5K export | Export again from Studio 5000 as `.L5K`, not `.L5X` and not a PDF or ACD |
| Simulation page says simulation is switched off | Edit the device and tick *Enable Simulation* |
| The module's page asks you to log in | Sign in to the gateway; changing things needs the Administrator role |

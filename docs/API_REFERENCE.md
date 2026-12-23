# REST routes

Every route is under `/data/logixemulator` on the gateway, for example
`http://gateway:8088/data/logixemulator/devices`. The module's page uses exactly these.
Each one is exercised by `test/real/suite-rest.js` against a real gateway ([TESTING.md](TESTING.md)).

## Who may call what

| Route kind | Needs |
| --- | --- |
| `/health`, `/auth/status`, `/auth/check` | nothing |
| every other `GET` | a signed-in gateway session |
| every route that changes something (`POST`, `DELETE`) | the **Administrator** role, and the header `X-Requested-With: XMLHttpRequest` |

A caller without the role gets `403`. One without a session gets `401`. The module has no API
keys: calls ride on the gateway's own login session (the browser's cookie).

Calls are rate limited per user per hour (a user's budget is shared by every tab and person signed in as that user), and
also per client address. Per user: 100 uploads, 600 of everything else that changes state (delete, revert, write, simulate),
and 36,000 reads of the signed-in routes (`/system/stats`, `/devices` and the `/device/:name/...` reads); a Live view polls
once a second, about 3,600 an hour. Per address the budgets are 1,000, 6,000 and 100,000. The public routes are not limited.
Over a limit every route answers `429` with `Retry-After` and a body like
`{"error": "Rate limit exceeded: the user limit of 36000 requests an hour for this kind of call was reached. Try again in N seconds."}`

Errors are JSON: `{"success": false, "error": "<what went wrong>"}`, sometimes with a `hint`.

## Public

| Route | Answer |
| --- | --- |
| `GET /health` | `{"status": "ok", "service": "logix-file-upload"}` |
| `GET /auth/status` | `{"authenticated": true\|false, "loginUrl": "/web/login"}` |
| `GET /auth/check` | `200 {"authenticated": true}`, or `401 {"authenticated": false}` |

## Reading (any signed-in user)

| Route | Answer |
| --- | --- |
| `GET /system/stats` | `{success, cpuUsage, ramUsage, ramTotal, moduleVersion, deviceCount}` |
| `GET /devices` | `{success, count, devices: [{name, status, enabled, fileName, parserType, simulationEnabled, simulating}]}`. `fileName` is the file the device is running, or `""`. |
| `GET /device/:name/status` | `{success, deviceName, status, enabled, fileName, hasFile, fileSize, lastModified, parserType, simulationEnabled, simulating}` |
| `GET /device/:name/tags` | One level of the tag tree, or with `flat=true` every tag. Query: `path`, `depth`, `offset`, `limit` (at most 500, default 100), `flat`, `search` (with `flat`: keep tags whose path contains the text, any case). Answer: `{success, tags: [...], count, offset, limit, hasMore, total, totalTags, folders, udtInstances}`. Each tag has `path`, `name`, `data_type`, and for a leaf `value` (as exported). |
| `GET /device/:name/tags/children` | Children of one folder. Query: `path` (required, `400` without it), `offset`, `limit`. |
| `GET /device/:name/tags/live` | `{success, values: {"<tag path>": "<current value>"}, timestamp}`: what the OPC UA server holds now. |
| `GET /device/:name/tags/simulated` | `{success, simulationEngineAvailable, count, simulatedTags: [{path, pattern}]}` using the same tag paths as the tree. |
| `GET /device/:name/versions` | `{success, count, maxVersions: 5, versions: [{filename, size, timestamp, current}]}`: the file in use and snapshots of the last five uploads of that file name. |

Tag paths look like `Controller:Global/Level_PV` for a controller tag,
`Programs/MainProgram/LocalCount` for a program tag, and use `/` between a UDT instance and
its members. The OPC UA node ids are different (`[Device]Level_PV`,
`[Device]Program:MainProgram.LocalCount`): see [ADDRESSING.md](ADDRESSING.md).

An unknown device answers `404 {"error": "Device not found: <name>"}`.

## Changing (Administrator)

| Route | Body | Does |
| --- | --- | --- |
| `POST /upload?device=NAME` | the file's text; headers `X-Filename: plant.l5k`, `Content-Type: text/plain` | Validates the file, stores it as `data/logix-emulator/<device>.<name>`, parses it and rebuilds the device's tags. `200 {success, filename, size, device, status, parseSummary, warning?}`. |
| `DELETE /device/:name/delete` | none | Deletes the device's file and removes its tags. The device stays configured and waits for a file. |
| `POST /device/:name/versions/revert` | `{"filename": "<a name from /versions>"}` | Puts that snapshot back as the device's file and reloads it. |
| `POST /device/:name/tag/write` | `{"tagPath", "value", "dataType"}` | Writes one tag's value. `dataType` is the tag's Logix type (`REAL`, `DINT`, `BOOL`, …). |
| `POST /device/:name/tag/simulate` | `{"tagPath", "enabled"?, "pattern"?}` | Starts or stops simulation of one tag. Without `enabled` it toggles. `pattern` is `static`, `sine`, `ramp`, `random` or `toggle`; without it the device's default pattern is used. |
| `POST /device/:name/simulation/scope` | `{"scope", "enabled"}` | Starts or stops simulation for `Controller:Global`, `Programs` or `Programs/<ProgramName>`. Read-only tags are skipped and counted in `skippedReadOnly`. |
| `POST /device/:name/simulation/all` | `{"enabled"}` | Starts or stops simulation for every writable tag. Read-only tags are skipped and counted in `skippedReadOnly`. |

### Errors worth knowing

| Status | When |
| --- | --- |
| `400` | Not a valid L5K export, an empty upload, text that is not a number for a numeric tag (`'abc' is not a valid REAL value. Enter a number...`), a missing field |
| `400` | A `.l5x` upload: `L5X ... is not a supported format. Export your program as an L5K file ...` |
| `403` | Not an Administrator; missing `X-Requested-With`; writing or simulating a tag marked read-only |
| `404` | Unknown device, tag, or version |
| `409` | The simulation routes on a device whose *Enable Simulation* setting is off |
| `413` | A file over the device's *Max File Size (MB)* |
| `422` | `/upload` saved the file but the device could not build tags from it; the body carries the device's status |
| `429` | Rate limit |

Simulation routes also need the device's *Enable Simulation* setting
(Connections → Devices → Connections → the device → Simulation) switched on.

# Known issues and limits

The module is frozen (see [PROJECT_CHARTER.md](PROJECT_CHARTER.md)), so these will not be
fixed unless they break a workflow in the charter's definition of done. Items marked
*checked* were reproduced on an 8.3.10 gateway by the suite in `test/real` or by hand while
writing 11.2.0; the rest are design records carried over from earlier versions.

## What the emulator does not do

- **No PLC logic runs.** Tags change only when someone writes them or the simulation
  engine changes them. (*By design.*)
- **Initial values are read for single tags only.** A single (non-array, non-structure)
  tag takes its `:=` value from the L5K. Array elements and the members of structures (UDT,
  AOI, TIMER, COUNTER and so on) start at 0, false or empty, whatever the export holds.
  Tags can still be written. (*Checked.* See `ADDRESSING.md` §3.10a.)
- **Motion and coordinate types are incomplete.** `AXIS_CIP_DRIVE`, `AXIS_VIRTUAL`,
  `AXIS_SERVO_DRIVE`, `MOTION_GROUP` and `COORDINATE_SYSTEM` carry only the most commonly
  bound members, not the hundreds a real controller has. A binding to any other member does
  not resolve on the emulator. No public export containing these types was available to
  build a full member list from.
- **`Tag.b` (a single bit of an integer, for example `Status.5`) is not served.** Named bit
  members of predefined types are.
- **L5K alias tags** (`name OF target`) get a best-guess type: BOOL for a `.bit` target,
  otherwise REAL or SINT from the tag's `RADIX`, otherwise DINT.

## Behaviour to know about

- **STRING tags:** the initial text in the export is not served (a STRING starts empty with `.LEN` 0). A write through the module
  (the Tag Browser or REST) updates the String value, `.LEN` and `.DATA[]`, and refuses text longer than the STRING's `.DATA`
  array (82 characters for a plain STRING). A write from an OPC UA client to the String node changes only that node; write
  `.LEN` and `.DATA[n]` too if a binding reads them. (*Checked.*)
- **Arrays** show as one row typed `TYPE[n]` in the Tag Browser. Write an element by its own path (`Tag[2]`); writing the row is
  refused and says so. An OPC UA client writes elements the same way. (*Checked.*)
- **NaN and infinity are refused on writes to REAL and LREAL tags,** over REST and from an OPC UA client. That is a choice made for
  the emulator, not a claim about a real controller. (*Checked.*)

- **A write from an OPC UA client to a simulated tag is overwritten at the next simulation
  tick.** A write made through the module (the Tag Browser's *Write*, or the REST route)
  becomes the new starting point for the pattern instead. Stop simulating a tag before
  writing to it from a client. (*Checked.*)
- **Upload history is per file name.** Uploading `a.l5k` and later `b.l5k` to one device
  starts a new history for `b.l5k`; the page lists only the versions of the current file name.
  The last five uploads of that name are kept. (*Checked.*)
- **Deleting a device's file removes the file and the tags, not its history on disk.** The
  File Versions list is empty afterwards, and the old copies stay in
  `data/logix-emulator/versions/<device>/` until someone deletes them. (*Checked.*)
- **The Tag Browser shows an array as one row;** the OPC UA server has a node per element.
  (*Checked.*)
- **A hot reload updates only what changed when it can,** and rebuilds the whole tag tree when the structure changed (a tag added or removed), so a client subscribed to the device can see a short gap in updates then.
- **A disabled device is not loaded at all.** Its tags leave the OPC UA server and it does not
  appear on the module's pages until it is enabled again. (*Checked.*)
- **Version snapshots are named to the second,** so two uploads within one second keep only
  one of them.
- **Overlapping uploads or reverts to one device are not serialised,** so do not issue them
  at the same time.

## Limits of the test suite

The suite in `test/real` was run on Ignition 8.3.10 with headless Chromium only. Not covered:
signed-module installation, other gateway versions, other browsers, and the Designer.
[TESTING.md](TESTING.md) lists every action and what covers it.

## If something goes wrong

1. Look at the device's **Status** on the module's Devices page: *Running*, *Ready - Waiting
   for file upload*, *Reloading* or *Error: ...*.
2. Look at **Diagnostics → Logs** on the gateway and filter for `logixemulator`.
3. An upload that fails says why in the page. An `.l5k` that is not a Studio 5000 export, a
   `.l5x`, and a file over the device's *Max File Size (MB)* are refused before anything changes.

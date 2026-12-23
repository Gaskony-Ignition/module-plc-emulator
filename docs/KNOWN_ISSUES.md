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

- **STRING tags:** the initial text in the export is not served (a STRING starts empty with `.LEN` 0). A STRING is one row in the Tag Browser. A write through the module
  (the Tag Browser or REST) updates the String value, `.LEN` and `.DATA[]`, and refuses text longer than the STRING's `.DATA`
  array (82 characters for a plain STRING) or containing a character above U+00FF. A write from an OPC UA client to the String node changes only that node; write
  `.LEN` and `.DATA[n]` too if a binding reads them. (*Checked.*)
- **Arrays of structures and of STRINGs** (`Pump : PumpType[10]`, `Msgs : STRING[2]`) list as a folder typed `PumpType[10]` that
  expands to its elements (`Pump[0]`, `Pump[1]`, ...), each showing its real members; a STRING element is one STRING row. Every
  Write button is on a real node. (*Checked.*)
- **Arrays of single values** (`DINT[4]`, `BOOL[32]`, `DINT[2,3]`) show as one row typed `TYPE[n]` (or `TYPE[r,c]`); the Tag Browser
  has no row for an element. Write an element from the gateway's Quick Client (Connections → OPC → Quick Client) or by POSTing its
  path to the REST write route: `Tag[2]`, `Tag[1,2]`, and for a BOOL array `Tag[0].3` (word 0, bit 3). `Tag[3]` (the Logix address of
  bit 3) is also accepted by the REST route only; an OPC UA client sees the bit as `Tag[0].3`. Writing the row, or an element past
  the end or with the wrong number of indices, is refused and says what is valid. (*Checked.*)
- **Writing `.LEN` or `.DATA[n]` of a STRING changes only that node;** the String value is not rebuilt from them. Write the
  String (through the module) and the other two follow. (*Checked.*)
- **An OPC UA client's refused write relies on Milo's behaviour:** the module throws the `UaException` that makes the answer
  `Bad_TypeMismatch` from inside a lambda that cannot declare it, and Milo's write path catches it by type. The real-gateway
  check "An OPC UA client write of the wrong type..." fails if a Milo upgrade changes that. (*Checked.*)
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
- **A hot reload updates only what changed when it can,** and rebuilds the whole tag tree when the structure changed (a tag added or removed), so a client subscribed to the device can see a short gap in updates then.
- **A disabled device is not loaded at all.** Its tags leave the OPC UA server and it does not
  appear on the module's pages until it is enabled again. (*Checked.*)
- **Version snapshots are named to the second,** so two uploads within one second keep only
  one of them.
- **Overlapping uploads or reverts to one device are not serialised,** so do not issue them
  at the same time.

- **The page layout depends on the gateway's shell.** `App.scss` sizes the `div` the gateway puts around the module page
  (`div:has(> .app-wrapper)`) so the page takes exactly the content area. That is correct for the 8.3.10 shell, where that `div`
  sits in a flex column. A gateway version that lays the shell out differently could make the gateway's own content area
  scroll again, taking the page heading with it. 8.3.10 and 2027.2.0-beta4 have been checked.

## Limits of the test suite

The suite in `test/real` runs on Ignition 8.3.10 (8.3 file) and 2027.2.0-beta4 (2027 file), unsigned or signed, with
headless Chromium only. Not covered: other gateway versions (including the final 2027 release), other browsers, and the Designer.
[TESTING.md](TESTING.md) lists every action and what covers it.

## If something goes wrong

1. Look at the device's **Status** on the module's Devices page: *Running*, *Ready - Waiting
   for file upload*, *Reloading* or *Error: ...*.
2. Look at **Diagnostics → Logs** on the gateway and filter for `logixemulator`.
3. An upload that fails says why in the page. An `.l5k` that is not a Studio 5000 export, a
   `.l5x`, and a file over the device's *Max File Size (MB)* are refused before anything changes.

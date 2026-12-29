# Ignition 2027 (beta)

What is known about the Logix PLC Emulator on Inductive Automation's Ignition 2027 beta. Ignition 2027 is a pre-release; the
only image used is `inductiveautomation/ignition:2027.2.0-beta4`. This page gathers existing records; it is not a new test
run. The final 2027 release may need a rebuild.

## Two files

The same code and jars build one file per Ignition version. The 2027 file differs in its name and in `module.xml`'s
`requiredIgnitionVersion`; a gateway refuses the other version's file (the module shows *Faulted* and the log says it
"requires Ignition … and is not compatible").

| File | Build | Requires | For |
| --- | --- | --- | --- |
| `LogixPLCEmulator-<version>.modl` | `./gradlew clean build` | 8.3.0 | Ignition 8.3 |
| `LogixPLCEmulator-<version>-ignition2027.modl` | `./gradlew build -Ptarget2027` (after the 8.3 build, without `clean`) | 2027.2.0 | Ignition 2027 |

Without a signing key each build makes the `.unsigned.modl` form of the name ([BUILD.md](BUILD.md)). Releases from 11.2.1
carry both files. The real-gateway suite picks the file that matches `IGNITION_IMAGE` and stops before starting a container
if the file requires the other version ([TESTING.md](TESTING.md#run-the-real-gateway-suite)).

## What was run on 2027.2.0-beta4

All runs below passed. `real2027` is the whole real-gateway suite on the signed 2027 file
([TESTING.md](TESTING.md#suites)). Apart from the `a80cf67` wrong-file check, which its commit message records, the results,
counts and SHA-256 prefixes come from test records kept outside this repository and cannot be checked from it.

| Code | What ran | Result | 2027 file | Recorded in |
| --- | --- | --- | --- | --- |
| `2a22986` (23/12/2026) | `real2027`, and `npm test` | 81/81 each | signed with a throwaway key; unsigned | development test record, 23/12/2026 |
| `a80cf67` (23/12/2026) | `npm test`, twice (independent review) | 81/81 each | unsigned | review test record, 23/12/2026 |
| `a80cf67` `refusal.js` (23/12/2026) | wrong-file check: 2027 refuses the 8.3 file, 8.3.10 refuses the 2027 file | pass | unsigned; signed with a throwaway key | commit message of `a80cf67` |
| `7672a99` (23/12/2026) | `npm test` and the wrong-file check | 81/81; pass | unsigned | development test record, 23/12/2026 |
| `dfbf4f6` (11.2.1, 24/12/2026) | `real2027` | pass; count not recorded | signed | release test record, 24/12/2026 |
| `5633d76` (11.2.2 candidate, 29/12/2026) | `real2027`, on a cloud machine | 81/81 | signed, SHA-256 `e64347ff…` | release test record, 29/12/2026 |
| `04e1017` (released as 11.2.2, 29/12/2026) | `real2027`, on a cloud machine | 81/81 | signed, SHA-256 `bd5bb918…` | release test record, 29/12/2026 |

`2a22986`, `a80cf67` and `7672a99` are development commits, not on `main`; that work reached `main` squashed as `dfbf4f6`.

## What 2027 needed

No change to product behaviour: `dfbf4f6` adds the build property, changes the test harness and the docs, and bumps the
version strings to 11.2.1. The harness changes for differences in the 2027 gateway:

- Sign-in goes through the identity provider page, which has hidden input boxes (`test/real/lib.js`).
- A new device reports *Starting* for longer, and on the device form only the simulation *Enabled* box has the id that
  both *Enabled* boxes share on 8.3 (`test/real/suite-config.js`).

`SimulatorModuleHook` still overrides `getRecordMigrationStrategies`. Commit `99b77ad` (a development commit, not on `main`)
removed it, saying its type is gone in 2027; the module loaded and passed on beta4 with the override in place. Check this first
if a later 2027 build does not load the module.

## Not run, or not recorded

- The wrong-file check (`npm run refusal`) on 11.2.1 or 11.2.2: the latest record is `7672a99`.
- A wrong-file check of a file signed with the release key.
- Installing a signed file through the 2027 gateway's own pages (quarantine and certificate trust). The suite records the
  certificate in `modules.json` before the gateway starts ([TESTING.md](TESTING.md#release-run-test-a-signed-modl)).
- The Designer (the module has no Designer scope) and browsers other than headless Chromium.
- ARM or Windows gateways: no record.
- Any 2027 build other than 2027.2.0-beta4.

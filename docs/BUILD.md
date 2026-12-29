# Building

## Needs

Java 17 (a Java 21 toolchain is also used for Checkstyle, and Gradle downloads it if missing),
Node 18 or later for the web UI, and the Ignition SDK repositories reachable
(`nexus.inductiveautomation.com`). The Gradle wrapper is included.

## Build

```bash
./gradlew clean build
```

This compiles, runs Checkstyle, SpotBugs (a finding fails the build), the Java tests (JUnit) and the
web UI tests (Vitest), and writes the module to `build/`:

| File | When |
| --- | --- |
| `LogixPLCEmulator-<version>.unsigned.modl` | always |
| `LogixPLCEmulator-<version>.modl` | only when a signing keystore is configured ([SIGNING.md](SIGNING.md)) |

That is the file for Ignition 8.3 (`requiredIgnitionVersion` 8.3.0). `./gradlew build -Ptarget2027` writes the file for
Ignition 2027 from the same code and jars, `LogixPLCEmulator-<version>-ignition2027.unsigned.modl` (and `….modl` when signed),
whose `module.xml` requires 2027.2.0. `clean` empties `build/`, removing the other version's file: to have both there, build the
8.3 file first (`./gradlew clean build`), then the 2027 one without `clean`. Each gateway refuses the other version's file. Each release from 11.2.1 carries both files; build the
2027 file this way. Ignition 2027 is a beta (pre-release) from Inductive Automation: the 2027 file is tested on 2027.2.0-beta4 only and may need rebuilding for the final 2027 release.

`./gradlew build` does not run the real-gateway suite; run it separately from `test/real`
([TESTING.md](TESTING.md)). The dependency scan is `./gradlew dependencyCheckAnalyze`.

The version lives in `build.gradle.kts` (`version = "X.Y.Z"`). `./gradlew syncVersion` copies it into the
five source files that embed it (`web-ui/package.json`, `web-ui/package-lock.json`, the footer in
`web-ui/src/App.tsx`, the stats route in `SystemController.java` and the Vitest mock
`web-ui/src/test/gatewayMock.ts`); it runs before the module is assembled.
The docs carry no version number.

## Installing an unsigned build

Ignition refuses an unsigned module unless the gateway runs with
`-Dignition.allowunsignedmodules=true`. After a restart the commissioning page lists the module as
*Unsigned*; choose **Trust**, confirm, then **Finish Setup** and **Start Gateway**.
The test rig in `test/real/rig.js` does exactly this against a throwaway Docker gateway.

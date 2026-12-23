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

`./gradlew build` does not run the real-gateway suite; run it separately from `test/real`
([TESTING.md](TESTING.md)). The dependency scan is `./gradlew dependencyCheckAnalyze`.

The version lives in `build.gradle.kts` (`version = "X.Y.Z"`). `./gradlew syncVersion` copies it into the
four source files that embed it (`web-ui/package.json`, `web-ui/package-lock.json`, the footer in
`web-ui/src/App.tsx` and the stats route in `SystemController.java`); it runs before the module is assembled.
The docs carry no version number.

## Installing an unsigned build

Ignition refuses an unsigned module unless the gateway runs with
`-Dignition.allowunsignedmodules=true`. After a restart the commissioning page lists the module as
*Unsigned*; choose **Trust**, confirm, then **Finish Setup** and **Start Gateway**.
The test rig in `test/real/rig.js` does exactly this against a throwaway Docker gateway.

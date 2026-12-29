# CLAUDE.md - Logix PLC Emulator Module

This file contains module-specific instructions. Shared standards are in `../CLAUDE.md` and `../.claude/skills/` (the workspace `modules/` folder).

## Project Overview

**Name**: Logix PLC Emulator
**Module ID**: `com.inductiveautomation.opcua.drivers.logixemulator`
**Version**: See `build.gradle.kts` (single source of truth)
**Status**: Frozen since 11.2.0 (owner decision 23/12/2026, see `docs/PROJECT_CHARTER.md` §5): security and broken-workflow fixes only
**Language**: Java 17
**Framework**: Ignition SDK 8.3.0, OPC-UA Device Driver APIs
**Purpose**: Serves the tag structure of a Rockwell Logix L5K export (or a JSON/CSV tag list) over OPC UA with Logix-style addresses and simulated values. It runs no PLC logic.

## Project Location

```
modules/ignition-module-plc-emulator/
```

## Essential Reading Order

1. **`docs/PROJECT_CHARTER.md`** - Purpose, definition of done, won't-do list — drives all release decisions
2. **This file** - Overall context and architecture
3. **`../.claude/skills/`** - Shared skills across all modules
4. **README.md** - User-facing documentation

(This module has no skills of its own — shared skills live under
`../.claude/skills/`.)

## Build Commands

```bash
./gradlew clean build          # Build module
./gradlew test                 # Run tests only
./gradlew build -Ptarget2027   # The Ignition 2027 beta file (needs 2027.2.0)
./gradlew syncVersion          # Sync version to all files
./gradlew dependencyCheckAnalyze  # OWASP dependency scan
```

**Output**: `build/LogixPLCEmulator-{version}.modl`; with `-Ptarget2027`, `build/LogixPLCEmulator-{version}-ignition2027.modl`

## Architecture

### Module Structure

```
ignition-module-plc-emulator/
├── build.gradle.kts                 # Root build (io.ia.sdk.modl v0.5.0)
├── settings.gradle.kts              # Multi-module settings
├── gateway/                         # Main implementation (G scope)
│   └── src/main/java/com/inductiveautomation/logixemulator/gateway/
│       ├── SimulatorModuleHook.java           # Module entry point
│       ├── OpcUaSimulationEngine.java         # RAMP/SINE/RANDOM/TOGGLE
│       ├── FileVersionManager.java            # Uploaded-file versions
│       ├── address/                            # Logix address policy
│       ├── device/                             # OPC-UA device driver
│       │   ├── LogixEmulatorDevice.java       # Device lifecycle
│       │   ├── LogixEmulatorConfig.java       # Config record
│       │   └── LogixEmulatorExtensionPoint.java
│       ├── parser/                             # File format parsers
│       │   ├── ParserFactory.java             # Auto-detect format
│       │   ├── L5KParser.java                 # Rockwell L5K
│       │   ├── JsonPLCParser.java             # JSON tags
│       │   └── CsvParser.java                 # CSV variables
│       ├── validation/                         # Upload validation
│       └── web/                                # Gateway WebUI + REST
│           ├── controller/                    # REST controllers
│           └── FileUploadRoutes.java, Routes.java  # HTTP route registration
├── test/real/                       # Real-gateway suite: Docker Ignition + Playwright + OPC UA client (`npm test`)
└── web-ui/                          # React/TypeScript Gateway UI
    ├── package.json
    ├── webpack.config.js
    └── src/
```

### Key Components

- **SimulatorModuleHook** - Module lifecycle, device registration, web route mounting
- **ParserFactory** - Picks L5K, JSON or CSV by extension and content (`.l5x` is refused by `FileValidator`)
- **L5KParser** - Full UDT expansion, AOI support, built-in Rockwell types
- **OpcUaSimulationEngine** - RAMP, SINE, RANDOM, TOGGLE, STATIC patterns
- **FileVersionManager** - Keeps the last 5 uploads per file name

### Design Patterns

- **Controller pattern**: DeviceController, TagController, SimulationController, SystemController
- **FileUploadRoutes** is a thin router delegating to controllers
- **Three rate limiters** (per-user/hour; see `RateLimiter` + `FileUploadRoutes`): file upload
  (100/hr), live-value and version reads (36,000/hr), writes (600/hr)
- **Hot-reload**: Tag updates without device restart

## Module Dependencies

- Depends on `com.inductiveautomation.opcua` module (OPC-UA device driver APIs)
- Web UI uses React UMD bundle served via Gateway SystemJS

## Build Quality Tools

- **Checkstyle** 14.4.0 (runs on a Java 21 toolchain; compilation stays on 17) with `config/checkstyle/checkstyle.xml`
- **SpotBugs** Gradle plugin 6.5.13 (effort=MAX, confidence=MEDIUM, ignoreFailures=false — a finding fails the build)
- **JaCoCo** 0.8.16 (XML + HTML reports)
- **OWASP Dependency Check** 13.0.0 (failBuildOnCVSS=7.0)

## Version Management

- Version defined in `build.gradle.kts` (`version = "X.Y.Z"`)
- `syncVersion` task propagates to 5 source files (web-ui package.json and lock, App.tsx footer, SystemController stats, the Vitest gateway mock); docs carry no version
- `syncVersion` runs automatically before `assembleModlStructure`

## Common Mistakes to Avoid

- Always use parameterised SLF4J logging `{}` (no string concatenation)
- Properties files must be in exact package structure for i18n
- Resource bundles must be registered with BundleUtil or names show as "?...?"
- Never commit gradle.properties (contains signing credentials)
- The L5K parser is statement-oriented (`docs/L5K-GRAMMAR.md`); no XML is parsed in the shipped module (an L5X reader exists in `src/test` only)

## Security

- No XML is parsed in the shipped module
- File upload validates content type and size
- Path traversal protection on all file operations
- Rate limiting on upload and read endpoints
- Every mutating route requires the `Administrator` role (`GatewayAuthHelper.requireAdminRole`); read routes need any signed-in user; `/health`, `/auth/status`, `/auth/check` are public

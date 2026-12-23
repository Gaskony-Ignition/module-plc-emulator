# Contributing to PLC Emulator Module

Thank you for your interest in contributing! Please see the shared contributing guide for all standards and processes:

**[Shared Contributing Guide](/modules/CONTRIBUTING.md)**

## Module-Specific Notes

- OPC-UA device driver emulating Rockwell Logix PLC tag structures
- Parses L5K/JSON/CSV files with full UDT/AOI expansion (L5X is refused)
- Test with `./gradlew test`
- Frontend: `cd web-ui && npm test`
- Real gateway (Docker and Node only): `cd test/real && npm install && npm test`, see `docs/TESTING.md`

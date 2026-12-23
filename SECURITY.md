# Security

## Reporting a problem

Open a private security advisory on the repository's GitHub page, or an issue that does not
include exploit details. The module is frozen ([docs/PROJECT_CHARTER.md](docs/PROJECT_CHARTER.md)):
security fixes are the one kind of change that will still be made.

## What the module enforces

- **Who can do what.** Every route except `/health`, `/auth/status` and `/auth/check` needs a signed-in
  gateway user. Every route that changes something needs the Administrator role and the
  `X-Requested-With: XMLHttpRequest` header. Tested in `test/real/suite-rest.js` with an
  Administrator, an Operator and an anonymous caller.
- **Uploads.** A file is checked for size (the device's *Max File Size (MB)*, 1 to 500) and for being
  an L5K, JSON or CSV file before it is stored. File names are sanitised and stored only inside
  `data/logix-emulator/`; deleting is limited to that folder.
- **Rate limits** per user and per address, per hour (see [docs/API_REFERENCE.md](docs/API_REFERENCE.md)).
- **No XML is parsed.** The module reads L5K, JSON and CSV text only; L5X is refused.
- **Read-only tags** marked `ExternalAccess := Read Only` in the export cannot be written or simulated.

The OPC UA server and its logins belong to Ignition; the module adds nodes to it and nothing else.

## Signing credentials

Never commit a keystore, a certificate's private key or `gradle.properties`.
[docs/SIGNING.md](docs/SIGNING.md) says how signing is configured.

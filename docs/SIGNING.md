# Signing

A module built without a keystore is **unsigned**: `./gradlew build` skips signing when
`ignition.signing.keystoreFile` is not set or the file does not exist. That is the normal state
for development, for CI and for the test rig, which installs the unsigned `.modl` ([BUILD.md](BUILD.md)).

To produce a signed `.modl`:

1. Copy `gradle.properties.template` to `gradle.properties` (it is git-ignored) and fill in
   `ignition.signing.keystoreFile`, `keystorePassword`, `certAlias`, `certPassword` and `certFile`.
   Do not put a real password in any file that is committed.
2. Run `./gradlew clean build`. A signed `LogixPLCEmulator-<version>.modl` appears beside the
   unsigned one.

The repository contains **no keystore, certificate or password**. Whoever releases the module owns
the signing key and keeps it, and its password, in their own secret store.
Never commit `gradle.properties`, a keystore or a certificate's private key.

If a credential is ever committed, treat it as exposed: revoke the certificate, create a new one,
and remove the file from history.

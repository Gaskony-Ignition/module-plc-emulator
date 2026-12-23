plugins {
    base
    id("io.ia.sdk.modl") version "0.5.0"
    id("com.github.spotbugs") version "6.5.13" apply false
    id("org.owasp.dependencycheck") version "13.0.0" apply false
}

// ── OWASP Dependency Check ──────────────────────────────────────────────────
apply(plugin = "org.owasp.dependencycheck")
configure<org.owasp.dependencycheck.gradle.extension.DependencyCheckExtension> {
    failBuildOnCVSS = 7.0f
    formats = listOf("HTML", "JSON")
    analyzers.assemblyEnabled = false
}

version = "11.2.0"
group = "com.gaskony"

allprojects {
    version = rootProject.version
    group = "com.gaskony"
}

ignitionModule {
    fileName.set("LogixPLCEmulator-${project.version}")
    name.set("Logix PLC Emulator")
    id.set("com.inductiveautomation.opcua.drivers.logixemulator")
    moduleVersion.set(project.version.toString())
    moduleDescription.set("Serves the tag structure of a Rockwell Logix L5K export (or a JSON or CSV tag list) over OPC UA with Logix-style addresses and simulated values. It does not run any PLC logic.")
    requiredIgnitionVersion.set("8.3.0")
    freeModule.set(true)

    projectScopes.putAll(mapOf(
        ":gateway" to "G"
    ))

    hooks.putAll(mapOf(
        "com.inductiveautomation.logixemulator.gateway.SimulatorModuleHook" to "G"
    ))

    // Declare dependency on OPC-UA module for device driver APIs (Ignition 8.3+ format)
    moduleDependencySpecs {
        register("com.inductiveautomation.opcua") {
            scope = "G"
            required = true
        }
    }

    // Module signing configuration
    // Auto-skips signing when the keystore file does not exist (e.g. in CI without secrets).
    // To sign locally, set ignition.signing.keystoreFile in gradle.properties.
    val keystoreFilePath = (findProperty("ignition.signing.keystoreFile") as? String) ?: ""
    skipModlSigning.set(keystoreFilePath.isBlank() || !file(keystoreFilePath).exists())
}

// ── Static analysis ──────────────────────────────────────────────────────────
subprojects {
    plugins.withType<JavaPlugin> {
        apply(plugin = "checkstyle")
        apply(plugin = "com.github.spotbugs")

        configure<CheckstyleExtension> {
            toolVersion = "14.4.0"
            configFile = rootProject.file("config/checkstyle/checkstyle.xml")
            isIgnoreFailures = false
            // The config reports at "warning" severity, which never fails a build
            // on its own; zero tolerated warnings makes isIgnoreFailures bite.
            maxWarnings = 0
        }

        // Checkstyle 11+ runs only on Java 21+. Only the Checkstyle worker uses this
        // toolchain; compilation and the shipped bytecode stay on the Java 17 toolchain.
        val checkstyleLauncher = the<JavaToolchainService>().launcherFor {
            languageVersion.set(JavaLanguageVersion.of(21))
        }
        tasks.withType<Checkstyle>().configureEach {
            javaLauncher.set(checkstyleLauncher)
        }

        configure<com.github.spotbugs.snom.SpotBugsExtension> {
            ignoreFailures.set(false)
            effort.set(com.github.spotbugs.snom.Effort.MAX)
            reportLevel.set(com.github.spotbugs.snom.Confidence.MEDIUM)
            excludeFilter.set(rootProject.file("config/spotbugs/exclude.xml"))
        }

        // Disable SpotBugs on test code — enforce only on production sources
        tasks.matching { it.name == "spotbugsTest" }.configureEach {
            enabled = false
        }
    }
}

// ── One .modl for Ignition 8.3 and 2027 ───────────────────────────────────────
// The platform refuses a module whose requiredIgnitionVersion is a different major, so an 8.3.0 build
// cannot load on 2027. The modl plugin only accepts numeric versions, so the generated module.xml is
// rewritten to `dev` (the value that passes the gate on both) after the plugin writes it.
// Override with -PrequiredIgnitionVersion=8.3.0 to build the old, 8.3-only gate.
tasks.named("writeModuleXml") {
    doLast {
        val req = (findProperty("requiredIgnitionVersion") as? String) ?: "dev"
        if (req != "8.3.0") {
            val xml = layout.buildDirectory.dir("moduleContent").get().asFile.resolve("module.xml")
            val text = xml.readText()
            val patched = text.replace(
                Regex("<requiredIgnitionVersion>[^<]*</requiredIgnitionVersion>"),
                "<requiredIgnitionVersion>$req</requiredIgnitionVersion>")
            check(patched != text || req == "8.3.0") { "module.xml has no requiredIgnitionVersion to patch" }
            xml.writeText(patched)
        }
    }
}

// ── Version sync ──────────────────────────────────────────────────────────────
tasks.register("syncVersion") {
    group = "versioning"
    description = "Syncs project.version to the source files that embed it (web UI package files, the stats route and the page footer)"
    // Captured at configuration time: reading Task.project inside doLast is
    // deprecated in Gradle 9 and fails in Gradle 10.
    val ver = project.version.toString()
    doLast {
        fun sync(f: File, pattern: Regex, replacement: String) {
            if (!f.exists()) return
            val text = f.readText()
            val updated = text.replace(pattern, replacement)
            if (updated != text) { f.writeText(updated); logger.lifecycle("  synced ${f.name} → $ver") }
        }
        sync(file("web-ui/package.json"),
            Regex(""""version":\s*"[^"]+""""), """"version": "$ver"""")
        // package-lock.json: only the two self-version fields (root + "" package entry),
        // NOT dependency versions — anchored on the module's own package name.
        sync(file("web-ui/package-lock.json"),
            Regex("""("name": "logix_emulator_webui",\s*"version": ")[^"]+"""), "\$1$ver")
        sync(file("gateway/src/main/java/com/inductiveautomation/logixemulator/gateway/web/controller/SystemController.java"),
            Regex("""\.put\("moduleVersion",\s*"[^"]+"\)"""), """.put("moduleVersion", "$ver")""")
        sync(file("web-ui/src/App.tsx"),
            Regex("""const MODULE_VERSION = "[^"]+""""), """const MODULE_VERSION = "$ver"""")
        // Docs carry no version number (the changelog and the module itself are the record), so there is nothing to sync there.
        logger.lifecycle("syncVersion: all files set to $ver")
    }
}

tasks.named("assembleModlStructure") {
    dependsOn("syncVersion")
}

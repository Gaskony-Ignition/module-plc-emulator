plugins {
    java
}

java {
    toolchain {
        languageVersion.set(JavaLanguageVersion.of(17))
    }
}

// Output path for generated resources (using layout.buildDirectory for Gradle 9.0 compatibility)
val projectOutput = "${layout.buildDirectory.get().asFile}/generated-resources/"
extra.set("projectOutput", projectOutput)

/**
 * Check if npm/node is available on the system.
 */
fun isNpmAvailable(): Boolean {
    return try {
        // on Windows npm is npm.cmd, which ProcessBuilder only finds through cmd
        val command = if (System.getProperty("os.name").lowercase().contains("windows")) {
            listOf("cmd", "/c", "npm", "--version")
        } else {
            listOf("npm", "--version")
        }
        val process = ProcessBuilder(command).start()
        process.waitFor() == 0
    } catch (e: Exception) {
        false
    }
}

/**
 * Task: Install npm dependencies.
 * Only runs if node_modules doesn't exist.
 */
val npmInstall = tasks.register<Exec>("npmInstall") {
    group = "build"
    description = "Install npm dependencies"

    workingDir = project.projectDir
    commandLine = if (System.getProperty("os.name").lowercase().contains("windows")) {
        listOf("cmd", "/c", "npm", "install")
    } else {
        listOf("npm", "install")
    }

    inputs.files(
        fileTree(project.projectDir).matching {
            include("**/package.json", "**/package-lock.json")
        }
    )
    outputs.dirs(file("node_modules"))

    // npm's presence is checked in doFirst, not here: skipping on it would hide the error
    onlyIf {
        !file("${project.projectDir}/node_modules").exists()
    }

    doFirst {
        if (!isNpmAvailable()) {
            throw GradleException("npm is not available. Please install Node.js and npm to build the web UI.")
        }
        logger.lifecycle("Installing npm dependencies...")
    }
}

/**
 * Task: Build React component with webpack.
 */
val webpack = tasks.register<Exec>("webpack") {
    group = "Ignition Module"
    description = "Build React component with webpack"

    workingDir = project.projectDir
    commandLine = if (System.getProperty("os.name").lowercase().contains("windows")) {
        listOf("cmd", "/c", "npm", "run", "build")
    } else {
        listOf("npm", "run", "build")
    }

    dependsOn(npmInstall)

    inputs.files(project.fileTree(project.projectDir).matching {
        exclude("**/node_modules/**", "**/dist/**", "**/build/**")
    }.toList())
    outputs.files(fileTree(projectOutput))

    // never skipped quietly: a build without npm would otherwise produce a module with no web UI
    doFirst {
        if (!isNpmAvailable()) {
            throw GradleException("npm is not available, so the web UI cannot be built and the module would ship without it. Install Node.js and npm.")
        }
    }
}

/**
 * Task: run the web UI's Vitest suite as part of `check`, so `./gradlew build` covers it.
 */
val vitest = tasks.register<Exec>("vitest") {
    group = "verification"
    description = "Run the web UI unit tests (npm test)"
    workingDir = project.projectDir
    commandLine = if (System.getProperty("os.name").lowercase().contains("windows")) {
        listOf("cmd", "/c", "npm", "test")
    } else {
        listOf("npm", "test")
    }
    dependsOn(npmInstall)
    // never skipped quietly: a build without npm would otherwise report success without having run the UI tests
    doFirst {
        if (!isNpmAvailable()) {
            throw GradleException("npm is not available, so the web UI tests (Vitest) cannot run. Install Node.js and npm.")
        }
    }
}

tasks.named("check") {
    dependsOn(vitest)
}

tasks {
    processResources {
        dependsOn(webpack, npmInstall)
    }

    clean {
        delete(file("build"))
    }
}

val deepClean = tasks.register("deepClean") {
    doLast {
        delete(file(".gradle"))
        delete(file("node_modules"))
    }

    dependsOn(project.tasks.named("clean"))
}

// Make gateway processResources wait for webpack
project(":gateway")?.tasks?.named("processResources")?.configure {
    dependsOn(webpack)
}

sourceSets {
    main {
        output.dir(projectOutput, "builtBy" to listOf(webpack))
    }
}

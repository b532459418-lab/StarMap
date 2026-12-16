pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.PREFER_PROJECT)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "starmap-android"

include(":app")

// Compose `core-bridge` as an included build rather than a subproject so it retains its
// standalone `settings.gradle.kts` + `kotlin("jvm") version "2.0.21"` for Linux JVM CI
// (`android-mob1-core.yml`) without conflicting with the root Android Kotlin plugin classpath.
includeBuild("core-bridge") {
    dependencySubstitution {
        substitute(module("app.starmap.mobile:core-bridge")).using(project(":"))
    }
}

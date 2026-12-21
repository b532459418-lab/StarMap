// Android Jetpack Compose application module template for StarMap v1.5 (MOB1).
//
// NOTE: `mobile/android/core-bridge/` is intentionally kept as an independent JVM Gradle root so
// Linux CI (`ubuntu-latest`) can verify the real `libstarmap_bridge.so` JNA bridge + Format v5
// SQLite WAL persistence without installing the Android SDK.
//
// To assemble an Android APK locally with the Android SDK + NDK installed, wire `:app` and
// `:core-bridge` together in an Android root `settings.gradle.kts` and place cross-compiled
// `libstarmap_bridge.so` binaries under `app/src/main/jniLibs/{arm64-v8a,x86_64}/`.

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "app.starmap.android"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.starmap.android.community"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.5.0-mob1"

        ndk {
            abiFilters += listOf("arm64-v8a", "x86_64")
        }
    }

    buildFeatures {
        compose = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    packaging {
        jniLibs {
            useLegacyPackaging = false
        }
    }

    sourceSets["main"].assets.srcDirs("../../../interop/map-host")
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")

    implementation("app.starmap.mobile:core-bridge") {
        // Android uses the JNA AAR below (which bundles libjnidispatch.so for arm64-v8a / x86_64);
        // exclude the desktop JVM JNA JAR from core-bridge to prevent duplicate com.sun.jna classes.
        exclude(group = "net.java.dev.jna", module = "jna")
    }

    // JNA Android AAR supplies libjnidispatch.so for arm64-v8a / x86_64.
    implementation("net.java.dev.jna:jna:5.15.0@aar")

    // Install the editor baseline profile on API 35 as well as older Android releases.
    implementation("androidx.profileinstaller:profileinstaller:1.4.0")

    // Jetpack Compose Material 3
    val composeBom = platform("androidx.compose:compose-bom:2024.10.01")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.9.3")

    // WorkManager for idempotent background attachment metadata / thumbnail preparation
    implementation("androidx.work:work-runtime-ktx:2.9.1")
}

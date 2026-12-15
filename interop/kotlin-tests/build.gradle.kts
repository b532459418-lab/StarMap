plugins {
    kotlin("jvm") version "2.0.21"
}

repositories {
    mavenCentral()
}

dependencies {
    implementation("net.java.dev.jna:jna:5.15.0")
    testImplementation(kotlin("test"))
}

tasks.test {
    useJUnitPlatform()
    System.getProperty("jna.library.path")?.let {
        systemProperty("jna.library.path", it)
    }
}

import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// Everything that isn't the camera or the screens: crossing maths, the motion check, clock sync,
// the disk queue, the ledger client and the uploader loop. Plain Kotlin, tested on any computer.
plugins {
  id("org.jetbrains.kotlin.jvm")
  id("org.jetbrains.kotlin.plugin.serialization")
}

java {
  sourceCompatibility = JavaVersion.VERSION_17
  targetCompatibility = JavaVersion.VERSION_17
}

kotlin { compilerOptions { jvmTarget.set(JvmTarget.JVM_17) } }

dependencies {
  api("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2")
  api("org.jetbrains.kotlinx:kotlinx-serialization-json:1.9.0")
  testImplementation(kotlin("test"))
}

tasks.test { useJUnitPlatform() }

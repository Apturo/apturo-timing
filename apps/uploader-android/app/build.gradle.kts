import java.io.ByteArrayOutputStream
import java.net.URI
import java.security.MessageDigest
import java.util.Properties
import java.util.zip.GZIPInputStream

plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
  id("org.jetbrains.kotlin.plugin.compose")
  id("org.jetbrains.kotlin.plugin.serialization")
}

/*
 * The upload key for Google Play. Its details are in keystore.properties beside this project, which
 * git ignores: storeFile, storePassword, keyAlias and keyPassword. Without that file (CI, or anyone
 * else's computer) a release still builds, unsigned.
 */
val uploadKey = rootProject.file("keystore.properties").takeIf { it.exists() }?.let { file ->
  Properties().apply { file.inputStream().use { load(it) } }
}

android {
  namespace = "app.apturo.uploader"
  compileSdk = 36

  defaultConfig {
    applicationId = "app.apturo.uploader"
    // Android 8.0 (2017) and later.
    minSdk = 26
    targetSdk = 36
    // Google Play takes each versionCode once: add one here for every upload.
    versionCode = (findProperty("versionCode") as String?)?.toInt() ?: 3
    versionName = "1.2"
  }

  signingConfigs {
    uploadKey?.let { key ->
      create("upload") {
        storeFile = file(key.getProperty("storeFile"))
        storePassword = key.getProperty("storePassword")
        keyAlias = key.getProperty("keyAlias")
        keyPassword = key.getProperty("keyPassword")
      }
    }
  }

  buildTypes {
    // Its own name and id, so a test build sits beside the Google Play app instead of replacing it.
    debug {
      applicationIdSuffix = ".debug"
      versionNameSuffix = "-debug"
    }
    release {
      signingConfig = signingConfigs.findByName("upload")
      isMinifyEnabled = true
      isShrinkResources = true
      proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
    }
  }

  buildFeatures {
    compose = true
    buildConfig = true
  }

  // The pose model is memory-mapped straight out of the APK, so it mustn't be compressed.
  androidResources { noCompress += "tflite" }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }

  kotlinOptions { jvmTarget = "17" }
}

dependencies {
  implementation(project(":core"))

  val composeBom = platform("androidx.compose:compose-bom:2025.10.01")
  implementation(composeBom)
  implementation("androidx.compose.ui:ui")
  implementation("androidx.compose.foundation:foundation")
  implementation("androidx.compose.material3:material3")
  implementation("androidx.compose.material:material-icons-extended:1.7.8")
  implementation("androidx.activity:activity-compose:1.11.0")
  implementation("androidx.lifecycle:lifecycle-runtime-compose:2.9.4")
  implementation("androidx.core:core-ktx:1.17.0")

  // 1.5.2 or later: earlier ones crash on Android 17 phones whose camera has a newer HDR profile.
  implementation("androidx.camera:camera-core:1.6.2")
  implementation("androidx.camera:camera-camera2:1.6.2")
  implementation("androidx.camera:camera-lifecycle:1.6.2")
  implementation("androidx.camera:camera-view:1.6.2")

  // The on-device runtime for the pose model (formerly TensorFlow Lite). It sends nothing anywhere.
  implementation("com.google.ai.edge.litert:litert:1.4.2")
}

/*
 * The head finder's model: MoveNet MultiPose Lightning (Apache 2.0, Google), up to six people a
 * frame with their nose, eyes, ears and shoulders. 9.6 MB, so it's downloaded when the app is built
 * rather than kept in the repo, and checked against its SHA-256.
 */
val poseModel = layout.projectDirectory.file("src/main/assets/movenet_multipose.tflite")
val poseModelUrl = "https://www.kaggle.com/api/v1/models/google/movenet/tfLite/multipose-lightning-tflite-float16/1/download"
val poseModelSha256 = "d4489f89e6bd6777a8b9a1a16189832131f84ff90d82fae729e670b84d7948dd"

fun sha256(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

/** The first regular file in a .tar.gz, as bytes. */
fun firstFileInTarGz(bytes: ByteArray): ByteArray {
  GZIPInputStream(bytes.inputStream()).use { input ->
    val header = ByteArray(512)
    while (true) {
      if (input.readNBytes(header, 0, 512) < 512 || header.all { it == 0.toByte() }) error("no file in the archive")
      val size = String(header, 124, 12).trim { it <= ' ' || it == '\u0000' }.toLong(8)
      val type = header[156].toInt().toChar()
      val body = input.readNBytes(size.toInt())
      input.skipNBytes((512 - size % 512) % 512)
      if (type == '0' || type == '\u0000') return body
    }
  }
}

val fetchPoseModel by tasks.registering {
  description = "Downloads the pose model the head finder uses (MoveNet MultiPose Lightning)."
  val target = poseModel.asFile
  outputs.file(target)
  outputs.upToDateWhen { target.exists() && sha256(target.readBytes()) == poseModelSha256 }
  doLast {
    val archive = URI(poseModelUrl).toURL().openStream().use { s -> ByteArrayOutputStream().also { s.copyTo(it) }.toByteArray() }
    val model = firstFileInTarGz(archive)
    val got = sha256(model)
    check(got == poseModelSha256) { "The downloaded pose model isn't the expected one (SHA-256 $got)" }
    target.parentFile.mkdirs()
    target.writeBytes(model)
  }
}

tasks.named("preBuild") { dependsOn(fetchPoseModel) }

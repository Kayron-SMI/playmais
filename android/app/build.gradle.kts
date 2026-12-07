import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

fun prop(name: String, default: String): String =
    (project.findProperty(name) as String?)?.takeIf { it.isNotBlank() } ?: default

val serverUrl = prop("playplus.serverUrl", "").trimEnd('/')
val allowCleartext = prop("playplus.allowCleartext", "true").toBoolean()

// Assinatura: keystore.properties (local) ou variáveis de ambiente (CI).
// Atualizações automáticas só funcionam se TODAS as versões forem assinadas com a MESMA chave.
val keystoreProps = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
val ksFile = keystoreProps.getProperty("storeFile") ?: System.getenv("PLAYPLUS_KEYSTORE_FILE")
val ksPassword = keystoreProps.getProperty("storePassword") ?: System.getenv("PLAYPLUS_KEYSTORE_PASSWORD")
val ksAlias = keystoreProps.getProperty("keyAlias") ?: System.getenv("PLAYPLUS_KEY_ALIAS")
val ksKeyPassword = keystoreProps.getProperty("keyPassword") ?: System.getenv("PLAYPLUS_KEY_PASSWORD")
val hasSigning = !ksFile.isNullOrBlank() && rootProject.file(ksFile).exists() && !ksPassword.isNullOrBlank()

android {
    namespace = "com.playplus.player"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.playplus.player"
        minSdk = 21
        targetSdk = 34
        versionCode = prop("playplus.versionCode", "1").toInt()
        versionName = prop("playplus.versionName", "1.0.0")
        buildConfigField("String", "DEFAULT_SERVER_URL", "\"$serverUrl\"")
        manifestPlaceholders["networkSecurityConfig"] =
            if (allowCleartext) "@xml/network_security_config_cleartext" else "@xml/network_security_config"
    }

    signingConfigs {
        if (hasSigning) {
            create("release") {
                storeFile = rootProject.file(ksFile!!)
                storePassword = ksPassword
                keyAlias = ksAlias
                keyPassword = ksKeyPassword ?: ksPassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = if (hasSigning) signingConfigs.getByName("release") else signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        buildConfig = true
    }
    lint {
        abortOnError = false
        checkReleaseBuilds = false
    }
    packaging {
        resources.excludes += setOf("META-INF/*.kotlin_module", "META-INF/AL2.0", "META-INF/LGPL2.1")
    }
}

dependencies {
    implementation("androidx.media3:media3-exoplayer:1.5.1")
    implementation("androidx.media3:media3-ui:1.5.1")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
}

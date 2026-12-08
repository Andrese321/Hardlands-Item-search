import javax.inject.Inject

plugins {
    id("com.android.application")
    kotlin("android")
}

// La interfaz es la misma página web del buscador (index.html, js/, css/…),
// copiada dentro de la app (assets/web); solo la lectura del mundo es nativa.
abstract class CopyWebTask : DefaultTask() {
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val web: ConfigurableFileCollection

    @get:OutputDirectory
    abstract val outputDir: DirectoryProperty

    @get:Inject
    abstract val fs: FileSystemOperations

    @TaskAction
    fun copy() {
        fs.sync {
            from(web)
            into(outputDir.dir("web"))
        }
    }
}

val copyWeb = tasks.register<CopyWebTask>("copyWeb") {
    web.from(
        fileTree(rootDir.parentFile) {
            include("index.html", "chunks.html", "css/**", "js/**", "icons/**", "data/names_es.json", "data/item_icons.json", "data/block_colors.json", "vendor/fflate.js", "vendor/fflate.LICENSE")
        },
    )
}

android {
    namespace = "hardlands.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "hardlands.itemsearch"
        minSdk = 26
        targetSdk = 35
        versionCode = (System.getenv("APP_VERSION_CODE") ?: "1").toInt()
        versionName = System.getenv("APP_VERSION_NAME") ?: "dev"
    }

    signingConfigs {
        // Firma fija (ver android/README.md) para que cada versión nueva se
        // instale encima de la anterior sin perder el mundo guardado.
        create("fixed") {
            storeFile = file("hardlands.keystore")
            storePassword = "android"
            keyAlias = "hardlands"
            keyPassword = "android"
        }
    }

    buildTypes {
        getByName("release") {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("fixed")
        }
        getByName("debug") {
            signingConfig = signingConfigs.getByName("fixed")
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
        checkReleaseBuilds = false
        abortOnError = false
    }
}

androidComponents {
    onVariants { variant ->
        variant.sources.assets?.addGeneratedSourceDirectory(copyWeb, CopyWebTask::outputDir)
    }
}

dependencies {
    implementation("hardlands:engine")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
}

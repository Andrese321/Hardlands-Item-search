// Motor del buscador (Kotlin puro, sin Android): lee el mundo y crea el índice.
// Se prueba en el ordenador con `gradle test` y la app Android lo usa tal cual.
plugins {
    kotlin("jvm") version "2.0.21"
    application
}

group = "hardlands"
version = "1.0"

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    testImplementation(kotlin("test"))
}

application {
    // Uso: gradle run --args="mundo.zip salida.bin [--entidades] [--zona x,z,r,dim]"
    mainClass.set("hardlands.engine.CliKt")
}

tasks.test {
    useJUnitPlatform()
}

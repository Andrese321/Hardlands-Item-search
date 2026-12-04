// App Android del buscador de objetos. El motor (Kotlin puro) está en engine/
// y se puede compilar y probar solo, sin Android: cd engine && gradle test
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "HardlandsApp"
includeBuild("engine")
include(":app")

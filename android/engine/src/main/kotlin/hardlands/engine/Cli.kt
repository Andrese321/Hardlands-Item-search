package hardlands.engine

import java.io.File

/**
 * Para probar el motor en el ordenador:
 *   mundo.zip|carpeta salida.bin [--entidades] [--zona x,z,r,dim] [--mundo prefijo]
 */
fun main(args: Array<String>) {
    if (args.getOrNull(0) == "--paquete") {
        // --paquete recursos.zip data/item_icons.json salida.bin
        val wanted = TexturePack.pathsFromIconMap(File(args[2]).readText())
        val zip = File(args[1])
        val files = if (zip.isDirectory) folderFiles(zip) else ZipArchive.open(zip).files()
        val t0 = System.nanoTime()
        val r = File(args[3]).outputStream().buffered().use { TexturePack.extract(files, wanted, zip.name, it, { System.err.println(it) }) }
        System.err.println("${r.found}/${r.wanted} imágenes, raíz «${r.root}», ${(System.nanoTime() - t0) / 1_000_000} ms")
        return
    }
    if (args.size < 2) {
        System.err.println("uso: mundo.zip|carpeta salida.bin [--entidades] [--zona x,z,r,dim] [--mundo prefijo]")
        System.exit(2)
    }
    val input = File(args[0])
    val out = File(args[1])
    var entities = false
    var area: Area? = null
    var prefix: String? = null
    var i = 2
    while (i < args.size) {
        when (args[i]) {
            "--entidades" -> entities = true
            "--zona" -> {
                val v = args[++i].split(',').map { it.trim().toInt() }
                area = Area(v[0], v[1], v[2], v.getOrElse(3) { 0 })
            }
            "--mundo" -> prefix = args[++i]
        }
        i++
    }
    Perf.reset()
    val head = ByteArray(512)
    val headN = if (input.isFile) input.inputStream().use { it.readNBytes(head, 0, 512) } else 0
    val tarKind = TarArchive.kindOf(head, headN)
    val files = when {
        input.isDirectory -> folderFiles(input)
        tarKind != null -> {
            // .tar.gz: se descomprime el mundo en una carpeta temporal
            val tmp = kotlin.io.path.createTempDirectory("mundo").toFile()
            tmp.deleteOnExit()
            val t0 = System.nanoTime()
            val (n, bytes) = input.inputStream().use { TarArchive.extract(it, tarKind == "gz", tmp) }
            System.err.println("descomprimidos $n archivos (${bytes / 1048576} MB) en ${(System.nanoTime() - t0) / 1_000_000} ms")
            folderFiles(tmp)
        }
        else -> ZipArchive.open(input).files()
    }
    val worlds = findWorlds(files.map { it.path })
    if (worlds.isEmpty()) throw EngineException("No se encontró ningún mundo.")
    val world = prefix ?: worlds[0]
    var last = 0L
    val index = scanWorld(files, world, area, entities, object : ScanListener {
        override fun progress(p: Double, detail: String?) {
            val t = System.currentTimeMillis()
            if (t - last > 2000) {
                last = t
                System.err.println(String.format("%5.1f %% %s", p * 100, detail ?: ""))
            }
        }
        override fun status(text: String) = System.err.println(text)
    })
    index.timing = Perf.text()
    out.outputStream().use { index.write(it) }
    System.err.println("${index.items.size} montones, ${index.places.size} sitios · ${index.timing}")
}

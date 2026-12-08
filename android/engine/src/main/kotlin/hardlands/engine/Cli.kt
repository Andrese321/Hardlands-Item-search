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
    if (args.getOrNull(0) == "--chunks") {
        chunksCli(args)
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

/**
 * --chunks mundo.zip|carpeta [--borrar dim x1 z1 x2 z2 salida.zip [--mcworld]] [--satelite dim res salida.bin [--corte y]]
 * Analiza los chunks (y los filtros), y opcionalmente crea el mundo con esos chunks borrados o la vista satélite.
 */
private fun chunksCli(args: Array<String>) {
    val input = File(args[1])
    val zip = if (input.isFile) ZipArchive.open(input) else null
    val files = zip?.files() ?: folderFiles(input)
    val prefix = findWorlds(files.map { it.path }).firstOrNull() ?: throw EngineException("No se encontró ningún mundo.")
    val listener = object : ScanListener {
        override fun progress(p: Double, detail: String?) {}
        override fun status(text: String) = System.err.println(text)
    }
    val t0 = System.nanoTime()
    val a = try {
        analyzeChunks(files, prefix, listener)
    } catch (e: EngineException) {
        System.err.println("análisis: ${e.message}")
        null
    }
    if (a == null) {
        val k = args.indexOf("--satelite")
        if (k > 0) {
            val r = renderDimension(files, prefix, args[k + 1].toInt(), args.getOrNull(k + 5)?.toInt(), args[k + 2].toInt(), blockColors(), {}, { false })!!
            File(args[k + 3]).outputStream().buffered().use { writeTiles(r, it) }
            println("satélite: ${r.chunks} chunks")
        }
        return
    }
    System.err.println("análisis en ${(System.nanoTime() - t0) / 1_000_000} ms")
    val packed = a.packed()
    for ((d, arr) in packed.toSortedMap()) {
        var holders = 0L
        var items = 0L
        var ground = 0L
        var groundItems = 0L
        var i = 0
        while (i < arr.size) {
            holders += arr[i + 2]; items += arr[i + 3]; ground += arr[i + 4]; groundItems += arr[i + 5]
            i += ChunkAnalysis.STRIDE
        }
        println("dim $d: ${arr.size / ChunkAnalysis.STRIDE} chunks · contenedores $holders con $items objetos · suelo $ground montones, $groundItems objetos")
    }
    println("jugadores: " + a.players.joinToString { "${it.id}@${it.dim}:${it.x},${it.z}" })
    println("maxSeq ${a.maxSeq} · log ${a.newLogName()}")
    var i = 2
    var mcworld = false
    while (i < args.size) {
        if (args[i] == "--mcworld") mcworld = true
        i++
    }
    i = 2
    while (i < args.size) {
        when (args[i]) {
            "--borrar" -> {
                val d = args[i + 1].toInt()
                val v = (2..5).map { args[i + it].toInt() }
                val zone = intArrayOf(Math.floorDiv(minOf(v[0], v[2]), 16), Math.floorDiv(minOf(v[1], v[3]), 16), Math.floorDiv(maxOf(v[0], v[2]), 16), Math.floorDiv(maxOf(v[1], v[3]), 16))
                val rows = a.select(d, listOf(zone), emptySet(), true)
                val det = a.details(rows)
                println("detalle: ${det.chunks} chunks · suelo ${det.groundStacks}/${det.groundItems} · jugadores ${det.holders}/${det.playerItems}")
                println("  suelo: " + det.ground.take(5).joinToString { "${it.first} ×${it.second} (${it.third})" })
                println("  jugadores: " + det.player.take(5).joinToString { "${it.first} ×${it.second}" })
                val log = File.createTempFile("borrado", ".log")
                val (keys, actors) = a.writeDeletionLog(rows, log).let { it[0] to it[1] }
                println("borrar ${rows.size} chunks: $keys claves, $actors entidades")
                File(args[i + 6]).outputStream().use { out ->
                    writeEditedWorld(zip, files, prefix, log, a.newLogName(), mcworld, out, {})
                }
                log.delete()
                i += 7
            }
            "--satelite" -> {
                val d = args[i + 1].toInt()
                val res = args[i + 2].toInt()
                val out = File(args[i + 3])
                var slice: Int? = null
                if (args.getOrNull(i + 4) == "--corte") slice = args[i + 5].toInt()
                val colors = blockColors()
                val t1 = System.nanoTime()
                val r = renderDimension(files, prefix, d, slice, res, colors, {}, { false })!!
                out.outputStream().buffered().use { writeTiles(r, it) }
                println("satélite: ${r.chunks} chunks, ${r.tiles.size} teselas en ${(System.nanoTime() - t1) / 1_000_000} ms")
                i += if (slice != null) 6 else 4
            }
            else -> i++
        }
    }
}

private fun blockColors(): Map<String, String> {
    val colors = HashMap<String, String>()
    File("../../data/block_colors.json").takeIf { it.exists() }?.readText()?.let { t ->
        Regex("\"([^\"]+)\"\\s*:\\s*\"([0-9a-fA-F]{6})\"").findAll(t).forEach { colors[it.groupValues[1]] = it.groupValues[2] }
    }
    return colors
}

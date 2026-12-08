package hardlands.engine

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class ChunkTest {
    private val fixture = File("../../tests/fixtures/test_world.mcworld")
    private val quiet = object : ScanListener {
        override fun progress(p: Double, detail: String?) {}
        override fun status(text: String) {}
    }

    private fun analyze(f: File): Pair<ChunkAnalysis, ZipArchive> {
        val zip = ZipArchive.open(f)
        val files = zip.files()
        return analyzeChunks(files, findWorlds(files.map { it.path })[0], quiet) to zip
    }

    private fun count(a: ChunkAnalysis, dim: Int) = (a.packed()[dim]?.size ?: 0) / ChunkAnalysis.STRIDE

    @Test
    fun claves() {
        for (k in listOf(intArrayOf(0, -1, 0, 44, 256), intArrayOf(-7, 12, 1, 47, 252), intArrayOf(123456, -98765, 2, 49, 256))) {
            assertEquals(k.toList(), parseChunkKey(chunkKey(k[0], k[1], k[2], k[3], k[4]))!!.toList())
        }
    }

    // mismos números que js/chunks.js (tests/chunks.test.js) y los filtros
    @Test
    fun analisisYFiltros() {
        val (a, _) = analyze(fixture)
        assertEquals(1600, count(a, 0))
        assertEquals(9, count(a, 1))
        assertEquals(2, a.players.size)
        assertEquals("000009.log", a.newLogName())
        val all = a.select(0, listOf(intArrayOf(-7, -7, 6, 6)), emptySet(), true)
        assertEquals(196, all.size)
        val d = a.details(all)
        assertEquals(1, d.groundStacks) // un tótem tirado en el suelo
        assertEquals("minecraft:totem_of_undying", d.ground[0].first)
        assertTrue(d.holders >= 2) // cofre y barril (el cofre de botín sin abrir no cuenta)
        assertEquals("minecraft:netherite_ingot", d.player[0].first)
        // pintados: el chunk 0,-1 (cofre, barril y vagoneta con cofre; el aldeano no cuenta)
        val one = a.select(0, emptyList(), setOf(chunkId(0, 0, -1)), true)
        assertEquals(1, one.size)
        assertEquals(3L, a.details(one).holders)
    }

    @Test
    fun borrarYSatelite() {
        val (a, zip) = analyze(fixture)
        val files = zip.files()
        val rows = a.select(0, listOf(intArrayOf(-7, -7, 6, 6)), emptySet(), true)
        val log = File.createTempFile("borrado", ".log")
        val out = File.createTempFile("mundo", ".mcworld")
        try {
            val (keys, actors) = a.writeDeletionLog(rows, log).let { it[0] to it[1] }
            assertEquals(234, keys)
            assertEquals(1, actors)
            out.outputStream().use { writeEditedWorld(zip, files, "", log, a.newLogName(), true, it, {}) }
            val (b, z2) = analyze(out)
            assertEquals(1600 - 196, count(b, 0))
            assertEquals(9, count(b, 1))
            assertEquals(0L, b.details(b.select(0, emptyList(), emptySet(), false)).holders)
            assertTrue(z2.entries.any { it.name == "level.dat" } && z2.entries.any { it.name == "db/000009.log" })
            // el resto del mundo, intacto: mismo contenido en las tablas
            for (e in zip.entries) {
                val e2 = z2.entries.first { it.name == e.name }
                assertTrue(zip.read(e).contentEquals(z2.read(e2)), e.name)
            }
        } finally {
            log.delete()
            out.delete()
        }
        val sat = renderDimension(files, "", 0, null, 16, emptyMap(), {}, { false })!!
        assertEquals(1600, sat.chunks)
        assertEquals(16, sat.tiles.size)
        assertEquals(null, renderDimension(files, "", 0, null, 16, emptyMap(), {}, { true }))
    }
}

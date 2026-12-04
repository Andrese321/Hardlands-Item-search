package hardlands.engine

import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class WorldTest {
    private val fixture = File("../../tests/fixtures/test_world.mcworld")

    private fun scan(entities: Boolean, area: Area? = null): WorldIndex {
        val files = ZipArchive.open(fixture).files()
        val worlds = findWorlds(files.map { it.path })
        assertEquals(1, worlds.size)
        return scanWorld(files, worlds[0], area, entities, object : ScanListener {
            override fun progress(p: Double, detail: String?) {}
            override fun status(text: String) {}
        })
    }

    // .tar.gz de hosting (con nombres de más de 100 caracteres y un archivo que no es del mundo)
    @Test
    fun tarGz() {
        val dir = kotlin.io.path.createTempDirectory("mundo").toFile()
        try {
            val head = ByteArray(512)
            val src = File("../../tests/fixtures/test_world.tar.gz")
            val n = src.inputStream().use { it.readNBytes(head, 0, 512) }
            assertEquals("gz", TarArchive.kindOf(head, n))
            val (count, _) = src.inputStream().use { TarArchive.extract(it, true, dir) }
            assertTrue(count > 3)
            assertTrue(dir.walkTopDown().none { it.name == "server.properties" })
            val files = folderFiles(dir)
            val worlds = findWorlds(files.map { it.path })
            assertEquals(1, worlds.size)
            val idx = scanWorld(files, worlds[0], null, false, object : ScanListener {
                override fun progress(p: Double, detail: String?) {}
                override fun status(text: String) {}
            })
            assertEquals(18, idx.items.size)
            assertEquals(10, idx.places.size)
        } finally {
            dir.deleteRecursively()
        }
    }

    // Mismos números que da js/world.js con este mundo (ver tests/world.test.js).
    @Test
    fun sinEntidades() {
        val idx = scan(false)
        assertEquals(18, idx.items.size)
        assertEquals(10, idx.places.size)
        assertTrue(idx.warnings.isEmpty())
    }

    @Test
    fun conEntidades() {
        val idx = scan(true)
        assertEquals(21, idx.items.size)
        assertEquals(13, idx.places.size)
    }

    @Test
    fun indiceBinario() {
        val out = ByteArrayOutputStream()
        scan(true).write(out)
        val b = out.toByteArray()
        assertEquals("HLIX", String(b, 0, 4, Charsets.US_ASCII))
        val headLen = i32le(b, 8)
        val head = String(b, 12, headLen, Charsets.UTF_8)
        assertTrue(head.contains("\"nItems\":21"), head)
    }

    @Test
    fun zonaPequena() {
        val all = scan(true)
        val some = scan(true, Area(0, 0, 1, 0))
        assertTrue(some.items.size <= all.items.size)
    }
}

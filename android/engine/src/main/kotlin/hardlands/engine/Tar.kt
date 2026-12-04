package hardlands.engine

import java.io.BufferedInputStream
import java.io.File
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.util.zip.GZIPInputStream

/** Cuenta los bytes leídos (para el progreso al descomprimir). */
class CountingStream(input: InputStream) : FilterInputStream(input) {
    @Volatile var count = 0L
        private set

    override fun read(): Int {
        val b = super.read()
        if (b >= 0) count++
        return b
    }

    override fun read(b: ByteArray, off: Int, len: Int): Int {
        val n = super.read(b, off, len)
        if (n > 0) count += n
        return n
    }

    override fun skip(n: Long): Long {
        val s = super.skip(n)
        if (s > 0) count += s
        return s
    }
}

/**
 * Copias de seguridad en .tar.gz (o .tar), como las que dan muchos hostings.
 * Un .tar.gz solo se puede leer de principio a fin, y la base de datos del
 * mundo hay que leerla a saltos: por eso se descomprimen sus archivos en una
 * carpeta (y después se lee la carpeta como un mundo normal).
 */
object TarArchive {
    /** ¿Empieza como gzip o como tar? (se mira el contenido, no el nombre). */
    fun kindOf(head: ByteArray, n: Int): String? = when {
        n >= 2 && (head[0].toInt() and 0xff) == 0x1f && (head[1].toInt() and 0xff) == 0x8b -> "gz"
        n >= 262 && String(head, 257, 5, Charsets.US_ASCII) == "ustar" -> "tar"
        else -> null
    }

    /** Solo lo que hace falta del mundo: la base de datos y level.dat / levelname.txt. */
    fun isWorldFile(path: String): Boolean {
        val name = path.substringAfterLast('/')
        return path.startsWith("db/") || path.contains("/db/") || name == "level.dat" || name == "levelname.txt"
    }

    /**
     * Descomprime en `dest` los archivos de `input` (tar o tar.gz) que cumplen `want`.
     * shouldStop() permite cancelar; devuelve cuántos archivos y bytes se escribieron.
     */
    fun extract(
        input: InputStream,
        gz: Boolean,
        dest: File,
        want: (String) -> Boolean = ::isWorldFile,
        shouldStop: () -> Boolean = { false },
    ): Pair<Int, Long> {
        val base = dest.canonicalFile
        val raw = if (gz) GZIPInputStream(input, 1 shl 16) else input
        val s = BufferedInputStream(raw, 1 shl 16)
        val header = ByteArray(512)
        val buf = ByteArray(1 shl 16)
        var longName: String? = null
        var paxPath: String? = null
        var files = 0
        var bytes = 0L
        while (true) {
            if (shouldStop()) throw ScanStopped()
            if (!readFully(s, header, 512)) break
            if (header.all { it.toInt() == 0 }) break // fin del tar
            if (!checksumOk(header)) throw EngineException("El .tar está dañado (cabecera no válida).")
            val size = sizeOf(header)
            val type = header[156].toInt().toChar()
            var name = cstr(header, 0, 100)
            val prefix = if (String(header, 257, 5, Charsets.US_ASCII) == "ustar") cstr(header, 345, 155) else ""
            if (prefix.isNotEmpty()) name = "$prefix/$name"
            when (type) {
                'L' -> { // GNU: nombre largo en el siguiente bloque
                    longName = String(readData(s, size), Charsets.UTF_8).trimEnd('\u0000')
                    continue
                }
                'x' -> { // pax: atributos del siguiente archivo
                    paxPath = paxValue(readData(s, size), "path")
                    continue
                }
                'g' -> {
                    skip(s, padded(size))
                    continue
                }
            }
            name = (paxPath ?: longName ?: name).replace('\\', '/').removePrefix("./")
            longName = null
            paxPath = null
            val isFile = type == '0' || type == '\u0000' || type == '7'
            if (!isFile || !want(name)) {
                skip(s, padded(size))
                continue
            }
            val out = File(base, name).canonicalFile
            if (!out.path.startsWith(base.path + File.separator)) { // rutas con «..»: fuera
                skip(s, padded(size))
                continue
            }
            out.parentFile?.mkdirs()
            try {
                out.outputStream().use { o ->
                    var left = size
                    while (left > 0) {
                        if (shouldStop()) throw ScanStopped()
                        val n = s.read(buf, 0, minOf(buf.size.toLong(), left).toInt())
                        if (n < 0) throw EngineException("El .tar.gz está cortado (termina antes de tiempo).")
                        o.write(buf, 0, n)
                        left -= n
                    }
                }
            } catch (e: IOException) {
                if (e.message?.contains("ENOSPC") == true || e.message?.contains("No space", true) == true) {
                    throw EngineException("No hay espacio libre suficiente en el móvil para descomprimir el .tar.gz.")
                }
                throw e
            }
            skip(s, padded(size) - size)
            files++
            bytes += size
        }
        return files to bytes
    }

    private fun padded(size: Long) = (size + 511) / 512 * 512

    private fun readFully(s: InputStream, b: ByteArray, n: Int): Boolean {
        var got = 0
        while (got < n) {
            val r = s.read(b, got, n - got)
            if (r < 0) {
                if (got == 0) return false
                throw EngineException("El .tar.gz está cortado (termina antes de tiempo).")
            }
            got += r
        }
        return true
    }

    private fun readData(s: InputStream, size: Long): ByteArray {
        if (size > 16 shl 20) throw EngineException("El .tar tiene una cabecera demasiado grande.")
        val b = ByteArray(size.toInt())
        readFully(s, b, b.size)
        skip(s, padded(size) - size)
        return b
    }

    private fun skip(s: InputStream, n: Long) {
        var left = n
        while (left > 0) {
            val k = s.skip(left)
            if (k <= 0) {
                if (s.read() < 0) throw EngineException("El .tar.gz está cortado (termina antes de tiempo).")
                left--
            } else {
                left -= k
            }
        }
    }

    private fun cstr(b: ByteArray, off: Int, len: Int): String {
        var end = off
        while (end < off + len && b[end].toInt() != 0) end++
        return String(b, off, end - off, Charsets.UTF_8)
    }

    private fun sizeOf(h: ByteArray): Long {
        if ((h[124].toInt() and 0x80) != 0) { // base 256 (archivos de más de 8 GB)
            var v = 0L
            for (i in 125 until 136) v = (v shl 8) or (h[i].toLong() and 0xff)
            return v
        }
        val s = cstr(h, 124, 12).trim()
        return if (s.isEmpty()) 0 else s.toLong(8)
    }

    private fun checksumOk(h: ByteArray): Boolean {
        val stored = cstr(h, 148, 8).trim()
        if (stored.isEmpty()) return false
        var sum = 0L
        for (i in 0 until 512) sum += if (i in 148 until 156) 32 else (h[i].toInt() and 0xff)
        return stored.toLongOrNull(8) == sum
    }

    private fun paxValue(data: ByteArray, key: String): String? {
        val text = String(data, Charsets.UTF_8)
        for (line in text.split('\n')) {
            val sp = line.indexOf(' ')
            if (sp < 0) continue
            val kv = line.substring(sp + 1)
            val eq = kv.indexOf('=')
            if (eq > 0 && kv.substring(0, eq) == key) return kv.substring(eq + 1)
        }
        return null
    }
}

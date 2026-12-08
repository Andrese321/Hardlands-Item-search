package hardlands.engine

import java.io.File
import java.io.InputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.util.zip.Inflater

/** Un fichero del mundo (dentro de un .zip o de una carpeta). */
interface SourceFile {
    /** Ruta relativa con "/" (p. ej. "MiMundo/db/000005.ldb"). */
    val path: String
    val size: Long
    fun readAll(): ByteArray
    fun openStream(): InputStream
}

/** Lectura en cualquier posición de un fichero grande. */
interface RandomAccess {
    val size: Long
    fun readFully(pos: Long, dst: ByteArray, off: Int, len: Int)
}

class ChannelAccess(private val ch: FileChannel) : RandomAccess {
    override val size: Long = ch.size()
    override fun readFully(pos: Long, dst: ByteArray, off: Int, len: Int) {
        val t0 = System.nanoTime()
        val buf = ByteBuffer.wrap(dst, off, len)
        var p = pos
        while (buf.hasRemaining()) {
            val n = ch.read(buf, p)
            if (n < 0) throw EngineException("El archivo se acabó antes de tiempo (¿está incompleto?).")
            p += n
        }
        Perf.add(Perf.READ, System.nanoTime() - t0, len.toLong())
    }
}

/** Trozo [start, end) de un fichero como flujo de bytes. */
private class RangeStream(
    private val ra: RandomAccess,
    private var pos: Long,
    private val end: Long,
    private val extraZero: Boolean,
) : InputStream() {
    private var zeroSent = !extraZero
    override fun read(): Int {
        val one = ByteArray(1)
        return if (read(one, 0, 1) <= 0) -1 else one[0].toInt() and 0xff
    }

    override fun read(b: ByteArray, off: Int, len: Int): Int {
        if (len == 0) return 0
        if (pos >= end) {
            // Inflater sin cabecera a veces pide un byte de más al final.
            if (!zeroSent) {
                zeroSent = true
                b[off] = 0
                return 1
            }
            return -1
        }
        val n = minOf(len.toLong(), end - pos).toInt()
        ra.readFully(pos, b, off, n)
        pos += n
        return n
    }
}

/** Descomprime "deflate" sin cabecera según se lee (para los .log grandes). */
private class InflateStream(private val src: InputStream) : InputStream() {
    private val inf = Inflater(true)
    private val inBuf = ByteArray(1 shl 20)
    private var finished = false

    override fun read(): Int {
        val one = ByteArray(1)
        return if (read(one, 0, 1) <= 0) -1 else one[0].toInt() and 0xff
    }

    override fun read(b: ByteArray, off: Int, len: Int): Int {
        if (finished) return -1
        while (true) {
            val t0 = System.nanoTime()
            val n = inf.inflate(b, off, len)
            Perf.add(Perf.ZIP, System.nanoTime() - t0, 0)
            if (n > 0) return n
            if (inf.finished() || inf.needsDictionary()) {
                finished = true
                inf.end()
                return -1
            }
            if (inf.needsInput()) {
                val r = src.read(inBuf, 0, inBuf.size)
                if (r < 0) {
                    finished = true
                    inf.end()
                    return -1
                }
                inf.setInput(inBuf, 0, r)
            }
        }
    }

    override fun close() {
        if (!finished) inf.end()
        finished = true
    }
}

internal fun inflateRaw(src: ByteArray, off: Int, len: Int, outSize: Int): ByteArray {
    val t0 = System.nanoTime()
    val inf = Inflater(true)
    try {
        inf.setInput(src, off, len)
        val out = ByteArray(outSize)
        var n = 0
        var padded = false
        while (n < outSize) {
            val r = inf.inflate(out, n, outSize - n)
            if (r > 0) {
                n += r
                continue
            }
            if (inf.finished() || inf.needsDictionary()) break
            if (!inf.needsInput() || padded) break
            // byte de relleno que a veces necesita el modo sin cabecera
            padded = true
            inf.setInput(ByteArray(1))
        }
        if (n != outSize) throw EngineException("datos comprimidos incompletos")
        return out
    } finally {
        inf.end()
        Perf.add(Perf.ZIP, System.nanoTime() - t0, 0)
    }
}

/** Lector de ZIP (también .mcworld): lee cada fichero cuando hace falta. */
class ZipArchive(private val ra: RandomAccess) {
    class Entry(
        val name: String,
        val method: Int,
        val compSize: Long,
        val size: Long,
        val localOffset: Long,
        val nameLen: Int,
        val extraLen: Int,
        val crc: Long = 0,
        val time: Int = 0,
        val date: Int = 0,
    )

    val entries: List<Entry>

    init {
        val size = ra.size
        val tailLen = minOf(size, 65557L + 20).toInt()
        val tail = ByteArray(tailLen)
        ra.readFully(size - tailLen, tail, 0, tailLen)
        var eocd = -1
        for (i in tail.size - 22 downTo 0) {
            if (i32le(tail, i) == 0x06054b50) {
                eocd = i
                break
            }
        }
        if (eocd < 0) throw EngineException("El archivo no es un ZIP/.mcworld válido.")
        var count = u16le(tail, eocd + 10).toLong()
        var cdSize = u32le(tail, eocd + 12)
        var cdOffset = u32le(tail, eocd + 16)
        if (count == 0xffffL || cdSize == 0xffffffffL || cdOffset == 0xffffffffL) {
            val loc = eocd - 20
            if (loc >= 0 && i32le(tail, loc) == 0x07064b50) {
                val z64Offset = u64le(tail, loc + 8)
                val z = ByteArray(56)
                ra.readFully(z64Offset, z, 0, 56)
                if (i32le(z, 0) != 0x06064b50) throw EngineException("ZIP64 no válido.")
                count = u64le(z, 32)
                cdSize = u64le(z, 40)
                cdOffset = u64le(z, 48)
            }
        }
        if (cdSize > Int.MAX_VALUE) throw EngineException("Índice del ZIP demasiado grande.")
        val cd = ByteArray(cdSize.toInt())
        ra.readFully(cdOffset, cd, 0, cd.size)
        val list = ArrayList<Entry>()
        var p = 0
        var i = 0L
        while (i < count && p + 46 <= cd.size) {
            if (i32le(cd, p) != 0x02014b50) break
            val method = u16le(cd, p + 10)
            val time = u16le(cd, p + 12)
            val date = u16le(cd, p + 14)
            val crc = u32le(cd, p + 16)
            var compSize = u32le(cd, p + 20)
            var uncompSize = u32le(cd, p + 24)
            val nameLen = u16le(cd, p + 28)
            val extraLen = u16le(cd, p + 30)
            val commentLen = u16le(cd, p + 32)
            var localOffset = u32le(cd, p + 42)
            val name = String(cd, p + 46, nameLen, Charsets.UTF_8).replace('\\', '/')
            var e = p + 46 + nameLen
            val eEnd = e + extraLen
            while (e + 4 <= eEnd) {
                val id = u16le(cd, e)
                val len = u16le(cd, e + 2)
                if (id == 0x0001) {
                    var q = e + 4
                    if (uncompSize == 0xffffffffL) { uncompSize = u64le(cd, q); q += 8 }
                    if (compSize == 0xffffffffL) { compSize = u64le(cd, q); q += 8 }
                    if (localOffset == 0xffffffffL) { localOffset = u64le(cd, q); q += 8 }
                }
                e += 4 + len
            }
            if (!name.endsWith("/")) list.add(Entry(name, method, compSize, uncompSize, localOffset, nameLen, extraLen, crc, time, date))
            p += 46 + nameLen + extraLen + commentLen
            i++
        }
        entries = list
    }

    /** Copia los datos tal cual (comprimidos o no) de una entrada: para rehacer un ZIP sin descomprimir. */
    fun copyRaw(e: Entry, out: java.io.OutputStream, onBytes: (Int) -> Unit = {}) {
        var pos = dataStart(e)
        var left = e.compSize
        val buf = ByteArray(1 shl 16)
        while (left > 0) {
            val n = minOf(buf.size.toLong(), left).toInt()
            ra.readFully(pos, buf, 0, n)
            out.write(buf, 0, n)
            pos += n
            left -= n
            onBytes(n)
        }
    }

    private fun dataStart(e: Entry): Long {
        val h = ByteArray(30)
        ra.readFully(e.localOffset, h, 0, 30)
        if (i32le(h, 0) != 0x04034b50) throw EngineException("Cabecera de ${e.name} no válida en el ZIP.")
        return e.localOffset + 30 + u16le(h, 26) + u16le(h, 28)
    }

    fun read(e: Entry): ByteArray {
        if (e.size > Int.MAX_VALUE - 64 || e.compSize > Int.MAX_VALUE - 64) throw EngineException("${e.name} es demasiado grande para leerlo de una vez.")
        // Cabecera local y datos en una sola lectura (normalmente la cabecera
        // local tiene el mismo nombre y campo extra que el índice central).
        val guess = 30 + e.nameLen + e.extraLen
        val want = minOf((guess + e.compSize + 64), ra.size - e.localOffset).toInt()
        val buf = ByteArray(want)
        ra.readFully(e.localOffset, buf, 0, want)
        if (i32le(buf, 0) != 0x04034b50) throw EngineException("Cabecera de ${e.name} no válida en el ZIP.")
        val start = 30 + u16le(buf, 26) + u16le(buf, 28)
        val comp: ByteArray
        val off: Int
        if (start + e.compSize <= want) {
            comp = buf
            off = start
        } else {
            comp = ByteArray(e.compSize.toInt())
            ra.readFully(e.localOffset + start, comp, 0, comp.size)
            off = 0
        }
        return when (e.method) {
            0 -> if (off == 0 && comp.size.toLong() == e.size) comp else comp.copyOfRange(off, off + e.size.toInt())
            8 -> inflateRaw(comp, off, e.compSize.toInt(), e.size.toInt())
            else -> throw EngineException("Compresión ZIP no admitida (${e.method}) en ${e.name}.")
        }
    }

    fun stream(e: Entry): InputStream {
        val start = dataStart(e)
        return when (e.method) {
            0 -> RangeStream(ra, start, start + e.size, false)
            8 -> InflateStream(RangeStream(ra, start, start + e.compSize, true))
            else -> throw EngineException("Compresión ZIP no admitida (${e.method}) en ${e.name}.")
        }
    }

    fun files(): List<SourceFile> = entries.map { e ->
        object : SourceFile {
            override val path = e.name
            override val size = e.size
            override fun readAll() = read(e)
            override fun openStream() = stream(e)
        }
    }

    companion object {
        fun open(file: File): ZipArchive = ZipArchive(ChannelAccess(RandomAccessFile(file, "r").channel))
    }
}

/** Ficheros de una carpeta del ordenador (para pruebas). */
fun folderFiles(root: File): List<SourceFile> {
    val base = root.absoluteFile
    return base.walkTopDown().filter { it.isFile }.map { f ->
        val rel = f.relativeTo(base).invariantSeparatorsPath
        object : SourceFile {
            override val path = rel
            override val size = f.length()
            override fun readAll(): ByteArray {
                val t0 = System.nanoTime()
                val b = f.readBytes()
                Perf.add(Perf.READ, System.nanoTime() - t0, b.size.toLong())
                return b
            }
            override fun openStream(): InputStream = f.inputStream()
        }
    }.toList()
}

/** Carpetas de mundo (las que tienen db/) dentro de una lista de rutas. */
fun findWorlds(paths: List<String>): List<String> {
    val re = Regex("^(.*/)?db/[^/]+$")
    val out = LinkedHashSet<String>()
    for (p in paths) {
        val m = re.find(p) ?: continue
        out.add(m.groupValues[1])
    }
    return out.toList()
}

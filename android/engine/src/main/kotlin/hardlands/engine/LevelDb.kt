package hardlands.engine

import java.io.InputStream

// Lector (solo lectura) de la variante de LevelDB de Minecraft Bedrock: igual
// que LevelDB pero con bloques comprimidos con zlib (tipo 2 con cabecera,
// tipo 4 sin cabecera); también snappy (1) y sin comprimir (0).
// Es la misma lógica que js/leveldb.js (modo latestOnly).

// ---------- CRC32C ----------

private val CRC_TABLE = IntArray(256).also { t ->
    for (i in 0 until 256) {
        var c = i
        for (k in 0 until 8) c = if (c and 1 != 0) (0x82f63b78.toInt() xor (c ushr 1)) else c ushr 1
        t[i] = c
    }
}

// java.util.zip.CRC32C (Java 9+, Android 14+) usa instrucciones del procesador: mucho más rápido.
private val fastCrc: ThreadLocal<java.util.zip.Checksum?> = ThreadLocal.withInitial {
    try {
        Class.forName("java.util.zip.CRC32C").getDeclaredConstructor().newInstance() as java.util.zip.Checksum
    } catch (_: Throwable) {
        null
    }
}

internal fun crc32c(b: ByteArray, start: Int, end: Int): Int {
    val fast = fastCrc.get()
    if (fast != null) {
        fast.reset()
        fast.update(b, start, end - start)
        return fast.value.toInt()
    }
    var c = -1
    for (i in start until end) c = CRC_TABLE[(c xor b[i].toInt()) and 0xff] xor (c ushr 8)
    return c.inv()
}

internal fun maskCrc(crc: Int): Int = ((crc ushr 15) or (crc shl 17)) + 0xa282ead8.toInt()

private fun unmaskCrc(masked: Int): Int {
    val rot = masked - 0xa282ead8.toInt()
    return (rot ushr 17) or (rot shl 15)
}

// ---------- descompresión ----------

private fun snappyDecompress(src: ByteArray, off: Int, len: Int): ByteArray {
    val end = off + len
    val v = readVarint(src, off, end, Varint())
    val out = ByteArray(v.value.toInt())
    var pos = v.pos
    var op = 0
    while (pos < end) {
        val tag = src[pos++].toInt() and 0xff
        val kind = tag and 3
        if (kind == 0) {
            var l = tag ushr 2
            if (l >= 60) {
                val nb = l - 59
                l = 0
                for (i in 0 until nb) l = l or ((src[pos++].toInt() and 0xff) shl (8 * i))
            }
            l += 1
            System.arraycopy(src, pos, out, op, l)
            pos += l
            op += l
        } else {
            val l: Int
            val o: Int
            when (kind) {
                1 -> {
                    l = ((tag ushr 2) and 7) + 4
                    o = ((tag ushr 5) shl 8) or (src[pos++].toInt() and 0xff)
                }
                2 -> {
                    l = (tag ushr 2) + 1
                    o = u16le(src, pos)
                    pos += 2
                }
                else -> {
                    l = (tag ushr 2) + 1
                    o = i32le(src, pos)
                    pos += 4
                }
            }
            if (o <= 0 || o > op) throw EngineException("snappy: desplazamiento no válido")
            for (i in 0 until l) {
                out[op] = out[op - o]
                op++
            }
        }
    }
    return out
}

private fun inflateUnknownSize(src: ByteArray, off: Int, len: Int, nowrap: Boolean): ByteArray {
    val t0 = System.nanoTime()
    val inf = java.util.zip.Inflater(nowrap)
    try {
        inf.setInput(src, off, len)
        var out = ByteArray(maxOf(len * 4, 4096))
        var n = 0
        var padded = false
        while (true) {
            if (n == out.size) out = out.copyOf(out.size * 2)
            val r = inf.inflate(out, n, out.size - n)
            if (r > 0) {
                n += r
                continue
            }
            if (inf.finished()) break
            if (inf.needsDictionary()) throw EngineException("zlib: diccionario no admitido")
            if (inf.needsInput()) {
                if (!nowrap || padded) throw EngineException("zlib: datos incompletos")
                padded = true
                inf.setInput(ByteArray(1))
            }
        }
        return if (n == out.size) out else out.copyOf(n)
    } catch (e: java.util.zip.DataFormatException) {
        throw EngineException("zlib: ${e.message}")
    } finally {
        inf.end()
        Perf.add(Perf.INFLATE, System.nanoTime() - t0, 0)
    }
}

private fun decompressBlock(file: ByteArray, off: Int, size: Int, type: Int): ByteArray = when (type) {
    0 -> file.copyOfRange(off, off + size)
    1 -> snappyDecompress(file, off, size)
    2 -> inflateUnknownSize(file, off, size, false)
    4 -> inflateUnknownSize(file, off, size, true)
    else -> throw EngineException("LevelDB: compresión desconocida $type")
}

// ---------- formato de registro (.log y MANIFEST) ----------

private const val LOG_BLOCK = 32768

/** Registros partidos entre bloques de 32 KB se juntan en `parts`. */
private class LogState {
    var parts: ArrayList<ByteArray>? = null
}

/** Llama a onRecord(bytes, off, len) por cada registro de bytes[0, len). */
private fun logRecords(bytes: ByteArray, len: Int, state: LogState, onRecord: (ByteArray, Int, Int) -> Unit) {
    var pos = 0
    while (pos + 7 <= len) {
        val left = LOG_BLOCK - (pos % LOG_BLOCK)
        if (left < 7) {
            pos += left
            continue
        }
        val rlen = u16le(bytes, pos + 4)
        val type = bytes[pos + 6].toInt() and 0xff
        val start = pos + 7
        val end = start + rlen
        if (type == 0 || end > len || rlen > left - 7) {
            state.parts = null
            pos += left
            continue
        }
        val expected = unmaskCrc(i32le(bytes, pos))
        val ok = crc32c(bytes, pos + 6, end) == expected
        pos = end
        if (!ok) {
            state.parts = null
            continue
        }
        when (type) {
            1 -> {
                state.parts = null
                onRecord(bytes, start, rlen)
            }
            2 -> state.parts = arrayListOf(bytes.copyOfRange(start, end))
            3 -> state.parts?.add(bytes.copyOfRange(start, end))
            4 -> {
                val parts = state.parts
                if (parts != null) {
                    parts.add(bytes.copyOfRange(start, end))
                    val total = parts.sumOf { it.size }
                    val all = ByteArray(total)
                    var o = 0
                    for (p in parts) {
                        System.arraycopy(p, 0, all, o, p.size)
                        o += p.size
                    }
                    onRecord(all, 0, total)
                }
                state.parts = null
            }
            else -> state.parts = null
        }
    }
}

/** Registros de un fichero .log leído por partes (no se carga entero). */
internal fun forEachLogRecord(stream: InputStream, onRecord: (ByteArray, Int, Int) -> Unit, onBytes: (Int) -> Unit) {
    val chunk = LOG_BLOCK * 32 // 1 MB
    val buf = ByteArray(chunk * 2)
    var len = 0
    val state = LogState()
    stream.use { s ->
        while (true) {
            val n = s.read(buf, len, buf.size - len)
            if (n < 0) break
            len += n
            onBytes(n)
            if (len >= chunk) {
                val whole = len - (len % LOG_BLOCK)
                logRecords(buf, whole, state, onRecord)
                System.arraycopy(buf, whole, buf, 0, len - whole)
                len -= whole
            }
        }
    }
    logRecords(buf, len, state, onRecord)
}

/** Recorre un WriteBatch: cb(key, seq, valueOff, valueLen) con valueLen = -1 si es un borrado (el valor está en `data`). */
internal fun readWriteBatch(data: ByteArray, off: Int, len: Int, cb: (ByteArray, Long, Int, Int) -> Unit) {
    if (len < 12) return
    val end = off + len
    val seq = u64le(data, off)
    val count = u32le(data, off + 8)
    var pos = off + 12
    val v = Varint()
    var i = 0L
    while (i < count && pos < end) {
        val tag = data[pos++].toInt() and 0xff
        readVarint(data, pos, end, v)
        val kl = v.value.toInt()
        if (v.pos + kl > end) throw EngineException("LevelDB: dato truncado")
        val key = data.copyOfRange(v.pos, v.pos + kl)
        pos = v.pos + kl
        if (tag == 1) {
            readVarint(data, pos, end, v)
            val vl = v.value.toInt()
            if (v.pos + vl > end) throw EngineException("LevelDB: dato truncado")
            cb(key, seq + i, v.pos, vl)
            pos = v.pos + vl
        } else if (tag == 0) {
            cb(key, seq + i, 0, -1)
        } else {
            throw EngineException("LevelDB: WriteBatch no válido")
        }
        i++
    }
}

// ---------- MANIFEST ----------

class Manifest(
    val levels: Map<Long, Int>,
    val smallest: Map<Long, ByteArray>,
    val largest: Map<Long, ByteArray>,
    val logNumber: Long,
    val prevLogNumber: Long,
    /** Siguiente número de fichero libre y última secuencia (para añadir un .log de cambios). */
    val nextFile: Long = 0,
    val lastSequence: Long = 0,
)

fun parseManifest(bytes: ByteArray): Manifest {
    val live = LinkedHashMap<Long, Int>()
    val first = HashMap<Long, ByteArray>()
    val last = HashMap<Long, ByteArray>()
    var logNumber = 0L
    var prevLogNumber = 0L
    var nextFile = 0L
    var lastSequence = 0L
    val v = Varint()
    logRecords(bytes, bytes.size, LogState()) { rec, off, len ->
        val end = off + len
        var pos = off
        fun varint(): Long {
            readVarint(rec, pos, end, v)
            pos = v.pos
            return v.value
        }
        fun lenPrefixed(): ByteArray {
            val l = varint().toInt()
            if (pos + l > end) throw EngineException("LevelDB: dato truncado")
            val out = rec.copyOfRange(pos, pos + l)
            pos += l
            return out
        }
        while (pos < end) {
            when (val tag = varint().toInt()) {
                1 -> lenPrefixed()
                2 -> logNumber = varint()
                3 -> nextFile = varint()
                4 -> lastSequence = varint()
                5 -> {
                    varint()
                    lenPrefixed()
                }
                6 -> {
                    varint()
                    val num = varint()
                    live.remove(num)
                    first.remove(num)
                    last.remove(num)
                }
                7 -> {
                    val level = varint().toInt()
                    val num = varint()
                    varint()
                    val smallest = lenPrefixed()
                    val largest = lenPrefixed()
                    live[num] = level
                    if (smallest.size >= 8) first[num] = smallest.copyOf(smallest.size - 8)
                    if (largest.size >= 8) last[num] = largest.copyOf(largest.size - 8)
                }
                9 -> prevLogNumber = varint()
                else -> throw EngineException("MANIFEST: etiqueta desconocida $tag")
            }
        }
    }
    return Manifest(live, first, last, logNumber, prevLogNumber, nextFile, lastSequence)
}

// ---------- tablas .ldb / .sst ----------

private val MAGIC = byteArrayOf(0x57, 0xfb.toByte(), 0x80.toByte(), 0x8b.toByte(), 0x24, 0x75, 0x47, 0xdb.toByte())

/** filtro(lo, hi): ¿puede haber algo que interese entre lo y hi? lo = null en el primer bloque. */
typealias BlockFilter = (ByteArray?, ByteArray) -> Boolean

/** Recorre una tabla en orden: key (sin secuencia), seq y valor (o null si es un borrado). */
internal class TableCursor(private var file: ByteArray, private val filter: BlockFilter?) {
    private val v = Varint()
    private var index: ByteArray
    private var indexPos = 0
    private var indexLimit = 0
    private var indexPrev = ByteArray(0)
    private var lo: ByteArray? = null

    private var block: ByteArray? = null
    private var pos = 0
    private var limit = 0
    private var prev = ByteArray(0)

    var key: ByteArray = ByteArray(0)
    var seq = 0L
    var deleted = false
    var value: ByteArray = ByteArray(0)
    var valueOff = 0
    var valueLen = 0

    init {
        if (file.size < 48) throw EngineException("LevelDB: tabla demasiado pequeña")
        val f = file.size - 48
        for (i in 0 until 8) if (file[f + 40 + i] != MAGIC[i]) throw EngineException("LevelDB: firma de tabla no válida")
        readVarint(file, f, file.size, v) // metaindex
        readVarint(file, v.pos, file.size, v)
        readVarint(file, v.pos, file.size, v)
        val io = v.value
        readVarint(file, v.pos, file.size, v)
        val isz = v.value
        index = readBlock(io, isz)
        startBlock(index).let { indexLimit = it }
    }

    private fun readBlock(offset: Long, size: Long): ByteArray {
        if (offset + size + 5 > file.size) throw EngineException("LevelDB: bloque fuera de rango")
        val o = offset.toInt()
        val s = size.toInt()
        return decompressBlock(file, o, s, file[o + s].toInt() and 0xff)
    }

    /** Límite de las entradas de un bloque (antes de los puntos de reinicio). */
    private fun startBlock(b: ByteArray): Int {
        if (b.size < 4) return 0
        val restarts = u32le(b, b.size - 4)
        val lim = b.size - 4 - 4 * restarts
        if (lim < 0) throw EngineException("LevelDB: bloque no válido")
        return lim.toInt()
    }

    // entrada siguiente de un bloque: devuelve [clave completa], deja el valor en vOff/vLen
    private var eOff = 0
    private var eLen = 0
    private var eNext = 0
    private fun entry(b: ByteArray, p0: Int, lim: Int, prevKey: ByteArray): ByteArray {
        readVarint(b, p0, lim, v)
        val shared = v.value.toInt()
        readVarint(b, v.pos, lim, v)
        val nonShared = v.value.toInt()
        readVarint(b, v.pos, lim, v)
        val valueLen = v.value.toInt()
        var p = v.pos
        if (shared > prevKey.size || p + nonShared + valueLen > lim) throw EngineException("LevelDB: entrada de bloque no válida")
        val k = ByteArray(shared + nonShared)
        System.arraycopy(prevKey, 0, k, 0, shared)
        System.arraycopy(b, p, k, shared, nonShared)
        p += nonShared
        eOff = p
        eLen = valueLen
        eNext = p + valueLen
        return k
    }

    /** Pasa a la siguiente entrada. false = se acabó la tabla. */
    fun next(): Boolean {
        while (true) {
            val b = block
            if (b != null && pos < limit) {
                val ikey = entry(b, pos, limit, prev)
                pos = eNext
                prev = ikey
                if (ikey.size < 8) continue
                val n = ikey.size - 8
                val type = ikey[n].toInt() and 0xff
                var s = 0L
                for (i in 6 downTo 0) s = (s shl 8) or (ikey[n + 1 + i].toLong() and 0xff)
                key = ikey.copyOf(n)
                seq = s
                deleted = type != 1
                value = b
                valueOff = eOff
                valueLen = eLen
                return true
            }
            block = null
            val ready = prepared
            val nb = if (ready != null) ready.removeFirstOrNull() else nextBlock()
            if (nb == null) return false
            block = nb
            pos = 0
            limit = startBlock(nb)
            prev = ByteArray(0)
        }
    }

    private var prepared: ArrayDeque<ByteArray>? = null

    /**
     * Descomprime ya todos los bloques que interesan (lo hace un hilo de
     * trabajo, para que varias tablas se descompriman a la vez).
     */
    fun prepare(): TableCursor {
        val list = ArrayDeque<ByteArray>()
        while (true) list.addLast(nextBlock() ?: break)
        prepared = list
        file = ByteArray(0) // ya no hace falta: solo quedan los bloques descomprimidos
        index = ByteArray(0)
        return this
    }

    /** Siguiente bloque de datos que interesa, descomprimido; null = no quedan. */
    private fun nextBlock(): ByteArray? {
        while (true) {
            if (indexPos >= indexLimit) return null
            val sep = entry(index, indexPos, indexLimit, indexPrev)
            indexPos = eNext
            indexPrev = sep
            val hOff = eOff
            val hLen = eLen
            // El separador es ≥ que todas las claves del bloque y < que las del siguiente.
            val hi = if (sep.size >= 8) sep.copyOf(sep.size - 8) else null
            val skip = filter != null && hi != null && !filter.invoke(lo, hi)
            lo = hi
            if (skip) continue
            readVarint(index, hOff, hOff + hLen, v)
            val bo = v.value
            readVarint(index, v.pos, hOff + hLen, v)
            return readBlock(bo, v.value)
        }
    }
}

// ---------- recorrido de la base de datos ----------

class DbFile(val name: String, val size: Long, val source: SourceFile)

private val FILE_NUM = Regex("^(\\d+)\\.(ldb|sst|log)$")

private fun fileNumber(name: String): Long = FILE_NUM.find(name)?.groupValues?.get(1)?.toLongOrNull() ?: -1

private fun sizeLabel(n: Long): String =
    if (n >= 1048576) String.format(java.util.Locale.ROOT, "%.1f MB", n / 1048576.0) else "${(n + 1023) / 1024} KB"

class ScanStopped : Exception("cancelado")

/**
 * Entrega la versión actual de cada clave que acepte `wantKey`, una sola vez:
 * primero las que están en los .log (lo más nuevo) y luego las tablas mezcladas
 * en orden de clave, como hace LevelDB. Igual que scanLevelDbNewestFirst con
 * latestOnly en js/leveldb.js.
 *
 * onEntry(key, value, off, len): value = null si la clave está borrada.
 */
class LevelDbScanner(
    private val files: List<DbFile>,
    private val wantKey: (ByteArray) -> Boolean,
    private val blockFilter: BlockFilter?,
    private val onEntry: (ByteArray, ByteArray?, Int, Int) -> Unit,
    private val onProgress: (Double, String) -> Unit,
    private val onWarning: (String) -> Unit,
    private val shouldStop: () -> Boolean,
) {
    private class Table(val f: DbFile, val num: Long, val level: Int, val smallest: ByteArray?)

    private var done = 0L
    private var total = 1L

    /** Tras run(): la secuencia más alta vista (MANIFEST y .log), el MANIFEST y el número de fichero más alto. */
    var maxSeq = 0L
        private set
    var manifest: Manifest? = null
        private set
    var maxFileNumber = 0L
        private set

    fun run() {
        val byName = files.associateBy { it.name }
        var manifest: Manifest? = null
        val current = byName["CURRENT"]
        try {
            if (current != null) {
                val name = String(current.source.readAll(), Charsets.UTF_8).trim()
                val mf = byName[name]
                if (mf != null) manifest = parseManifest(mf.source.readAll())
                else onWarning("Falta el fichero $name de la base de datos.")
            } else {
                onWarning("Falta el fichero CURRENT de la base de datos.")
            }
        } catch (e: Exception) {
            manifest = null
            onWarning("No se pudo leer el MANIFEST (${e.message}).")
        }
        this.manifest = manifest
        maxSeq = manifest?.lastSequence ?: 0L
        val tables = ArrayList<Table>()
        val logs = ArrayList<DbFile>()
        for (f in files) {
            val m = Regex("^MANIFEST-(\\d+)$").find(f.name)?.groupValues?.get(1)?.toLongOrNull()
            if (m != null && m > maxFileNumber) maxFileNumber = m
        }
        for (f in files) {
            val num = fileNumber(f.name)
            if (num < 0) continue
            if (num > maxFileNumber) maxFileNumber = num
            if (f.name.endsWith(".log")) {
                if (manifest == null || num >= manifest.logNumber || (manifest.prevLogNumber != 0L && num == manifest.prevLogNumber)) logs.add(f)
            } else if (manifest == null || manifest.levels.containsKey(num)) {
                tables.add(Table(f, num, manifest?.levels?.get(num) ?: 0, manifest?.smallest?.get(num)))
            }
        }
        if (manifest != null) {
            val present = tables.map { it.num }.toHashSet()
            val missing = manifest.levels.keys.count { it !in present }
            if (missing > 0) onWarning("Faltan $missing ficheros .ldb: el mundo está incompleto.")
        }
        if (tables.isEmpty() && logs.isEmpty()) throw EngineException("La carpeta db/ no contiene datos de LevelDB.")
        tables.sortWith(compareBy<Table> { it.level }.thenComparator { a, b ->
            if (a.level == 0) b.num.compareTo(a.num) else a.num.compareTo(b.num)
        })
        val useless = { t: Table ->
            if (blockFilter == null || manifest == null) {
                false
            } else {
                val lo = manifest.smallest[t.num]
                val hi = manifest.largest[t.num]
                lo != null && hi != null && !blockFilter.invoke(lo, hi)
            }
        }
        total = maxOf(1L, logs.sumOf { it.size } + tables.sumOf { it.f.size })

        // .log: dos pasadas. La primera apunta la secuencia más nueva de cada
        // clave; la segunda entrega solo esa versión, sin guardar copias.
        val newest = KeyTable()
        val logBytes = logs.sumOf { it.size }
        var logDone = 0L
        for (pass in 1..2) {
            for (f in logs) {
                if (shouldStop()) throw ScanStopped()
                val detail = "registro ${f.name} (${sizeLabel(f.size)}), pasada $pass de 2"
                val t0 = Perf.now()
                val inner0 = Perf.time(Perf.READ) + Perf.time(Perf.ZIP) + Perf.time(Perf.ITEMS)
                var lastReport = 0L
                try {
                    forEachLogRecord(f.source.openStream(), { rec, off, len ->
                        try {
                            readWriteBatch(rec, off, len) { key, seq, vOff, vLen ->
                                if (seq > maxSeq) maxSeq = seq
                                if (!wantKey(key)) return@readWriteBatch
                                if (pass == 1) {
                                    val prev = newest.get(key)
                                    if (prev == null || prev <= seq) newest.set(key, seq)
                                    return@readWriteBatch
                                }
                                if (newest.get(key) != seq) return@readWriteBatch
                                newest.set(key, -1) // ya entregada
                                if (vLen < 0) onEntry(key, null, 0, 0) else onEntry(key, rec, vOff, vLen)
                            }
                        } catch (e: ScanStopped) {
                            throw e
                        } catch (e: Exception) {
                            // registro dañado: se ignora (LevelDB también lo descarta)
                        }
                    }) { n ->
                        logDone += n
                        if (logDone - lastReport > 4 shl 20) {
                            lastReport = logDone
                            if (shouldStop()) throw ScanStopped()
                            onProgress(logDone / 2.0 / total, detail)
                        }
                    }
                } catch (e: ScanStopped) {
                    throw e
                } catch (e: Exception) {
                    if (pass == 2) onWarning("No se pudo leer ${f.name}: ${e.message}")
                }
                val inner = Perf.time(Perf.READ) + Perf.time(Perf.ZIP) + Perf.time(Perf.ITEMS) - inner0
                Perf.add(Perf.LOGS, maxOf(0L, Perf.now() - t0 - inner), f.size)
            }
        }
        done += logBytes
        onProgress(done.toDouble() / total, "")

        val l0 = tables.count { it.level == 0 }
        if (manifest != null && tables.all { manifest.smallest.containsKey(it.num) } && l0 <= 64) {
            mergeTables(tables, newest, useless)
        } else {
            perTable(tables, newest, useless)
        }
    }

    /** Sin MANIFEST: tabla a tabla (de la más nueva a la más vieja), recordando las claves vistas. */
    // ---- tablas leídas y descomprimidas por adelantado en varios hilos ----

    private var pool: java.util.concurrent.ExecutorService? = null

    private fun load(t: Table): java.util.concurrent.Future<TableCursor> {
        val p = pool ?: java.util.concurrent.Executors.newFixedThreadPool(Perf.threads) { r ->
            Thread(r, "hl-tablas").apply { isDaemon = true }
        }.also { pool = it }
        return p.submit(java.util.concurrent.Callable { TableCursor(t.f.source.readAll(), blockFilter).prepare() })
    }

    private fun stopPool() {
        pool?.shutdownNow()
        pool = null
    }

    /** Espera una tabla preparada; los errores salen como su causa original. */
    private fun await(f: java.util.concurrent.Future<TableCursor>): TableCursor {
        val t0 = Perf.now()
        try {
            return f.get()
        } catch (e: java.util.concurrent.ExecutionException) {
            val c = e.cause ?: e
            if (c is OutOfMemoryError) throw c
            throw if (c is Exception) c else EngineException(c.toString())
        } finally {
            Perf.add(Perf.WAIT, Perf.now() - t0, 0)
        }
    }

    /** Cola de tablas de un nivel (o de toda la lista), preparándose por adelantado. */
    private inner class Ahead(val list: List<Table>, val useless: (Table) -> Boolean) {
        private var submitted = 0
        private val queue = ArrayDeque<Pair<Table, java.util.concurrent.Future<TableCursor>?>>()
        private var pending = 0
        val isEmpty get() = queue.isEmpty() && submitted >= list.size

        fun topUp(force: Boolean) {
            while (submitted < list.size && (pending < Perf.threads && outstanding < Perf.threads + 2 || (force && pending == 0))) {
                val t = list[submitted++]
                if (useless(t)) {
                    queue.addLast(t to null)
                    continue
                }
                queue.addLast(t to load(t))
                pending++
                outstanding++
            }
        }

        /** Siguiente tabla: (tabla, cursor preparado o null si no interesa). */
        fun take(): Pair<Table, java.util.concurrent.Future<TableCursor>?>? {
            if (queue.isEmpty()) topUp(true)
            val e = queue.removeFirstOrNull() ?: return null
            if (e.second != null) {
                pending--
                outstanding--
            }
            topUp(false)
            return e
        }

        fun cancel() {
            for ((_, f) in queue) f?.cancel(true)
            queue.clear()
        }
    }

    private var outstanding = 0

    /** Sin MANIFEST: tabla a tabla (de la más nueva a la más vieja), recordando las claves vistas. */
    private fun perTable(tables: List<Table>, seen: KeyTable, useless: (Table) -> Boolean) {
        var failed = 0
        val ahead = Ahead(tables, useless)
        try {
            var i = 0
            while (true) {
                if (shouldStop()) throw ScanStopped()
                val (t, fut) = ahead.take() ?: break
                i++
                if (fut == null) {
                    done += t.f.size
                    continue
                }
                onProgress(done.toDouble() / total, "tabla $i de ${tables.size}: ${t.f.name} (${sizeLabel(t.f.size)}, nivel ${t.level})")
                try {
                    val c = await(fut)
                    val t0 = Perf.now()
                    val inner0 = Perf.time(Perf.ITEMS)
                    while (c.next()) {
                        if (!wantKey(c.key) || !seen.add(c.key)) continue
                        if (c.deleted) onEntry(c.key, null, 0, 0) else onEntry(c.key, c.value, c.valueOff, c.valueLen)
                    }
                    Perf.add(Perf.TABLES, maxOf(0L, Perf.now() - t0 - (Perf.time(Perf.ITEMS) - inner0)), t.f.size)
                } catch (e: ScanStopped) {
                    throw e
                } catch (e: Exception) {
                    failed++
                    onWarning("No se pudo leer ${t.f.name}: ${e.message}")
                }
                done += t.f.size
            }
        } finally {
            ahead.cancel()
            stopPool()
        }
        if (tables.isNotEmpty() && failed == tables.size) throw EngineException("No se pudo leer ninguna tabla de la base de datos.")
    }

    private inner class Cursor(list: List<Table>, useless: (Table) -> Boolean) {
        val ahead = Ahead(list, useless)
        var it: TableCursor? = null
        var key: ByteArray? = null
    }

    /**
     * Las tablas mezcladas en orden de clave: un cursor por tabla de nivel 0 y
     * uno por cada nivel superior (sus tablas no se solapan). De cada clave
     * vale la versión con la secuencia más alta, salvo si ya llegó de los .log.
     * Las próximas tablas de cada nivel se leen y descomprimen a la vez en otros hilos.
     */
    private fun mergeTables(tables: List<Table>, logKeys: KeyTable, useless: (Table) -> Boolean) {
        val groups = LinkedHashMap<String, ArrayList<Table>>()
        for (t in tables) groups.getOrPut(if (t.level == 0) "L0-${t.num}" else "L${t.level}") { ArrayList() }.add(t)
        val cursors = groups.values.map { list ->
            Cursor(list.sortedWith { a, b -> compareBytes(a.smallest!!, b.smallest!!).let { if (it != 0) it else a.num.compareTo(b.num) } }, useless)
        }
        var opened = 0
        var failed = 0
        var stepNs = 0L

        fun step(c: Cursor) {
            val t0 = Perf.now()
            val it = c.it!!
            try {
                while (true) {
                    if (!it.next()) {
                        c.it = null
                        c.key = null
                        break
                    }
                    if (!wantKey(it.key)) continue
                    c.key = it.key
                    break
                }
            } catch (e: Exception) {
                failed++
                onWarning("No se pudo leer una tabla de la base de datos: ${e.message}")
                c.it = null
                c.key = null
            }
            stepNs += Perf.now() - t0
        }

        fun fill(c: Cursor) {
            while (c.key == null) {
                if (shouldStop()) throw ScanStopped()
                val (t, fut) = c.ahead.take() ?: break
                opened++
                if (fut == null) {
                    done += t.f.size
                    continue
                }
                onProgress(done.toDouble() / total, "tabla $opened de ${tables.size}: ${t.f.name} (${sizeLabel(t.f.size)}, nivel ${t.level})")
                try {
                    c.it = await(fut)
                    Perf.add(Perf.TABLES, 0, t.f.size)
                    step(c)
                } catch (e: ScanStopped) {
                    throw e
                } catch (e: Exception) {
                    failed++
                    c.it = null
                    onWarning("No se pudo leer ${t.f.name}: ${e.message}")
                }
                done += t.f.size
            }
        }

        try {
            for (c in cursors) c.ahead.topUp(false)
            for (c in cursors) fill(c)
            var live = cursors.filter { it.key != null }
            while (live.isNotEmpty()) {
                // clave más pequeña; entre iguales, la secuencia más alta
                var best = live[0]
                for (i in 1 until live.size) {
                    val c = live[i]
                    val d = compareBytes(c.key!!, best.key!!)
                    if (d < 0 || (d == 0 && c.it!!.seq > best.it!!.seq)) best = c
                }
                val key = best.key!!
                if (logKeys.get(key) == null) {
                    val it = best.it!!
                    if (it.deleted) onEntry(key, null, 0, 0) else onEntry(key, it.value, it.valueOff, it.valueLen)
                }
                // las demás versiones de esta clave son antiguas
                var refill = false
                for (c in live) {
                    while (c.key != null && compareBytes(c.key!!, key) == 0) step(c)
                    if (c.key == null) refill = true
                }
                if (refill) {
                    for (c in live) if (c.key == null) fill(c)
                    live = live.filter { it.key != null }
                }
            }
        } finally {
            for (c in cursors) c.ahead.cancel()
            stopPool()
        }
        Perf.add(Perf.TABLES, stepNs, 0)
        if (tables.isNotEmpty() && failed >= tables.size) throw EngineException("No se pudo leer ninguna tabla de la base de datos.")
        onProgress(done.toDouble() / total, "")
    }
}

package hardlands.engine

import java.io.File
import java.io.OutputStream

// Borrar chunks (la misma lógica que js/chunks.js) y, solo en la app, los datos
// de los filtros de chunks «pesados»:
//  · morado: objetos tirados en el suelo (entidades minecraft:item);
//  · rojo: objetos puestos por jugadores (en contenedores, marcos, soportes de
//    armadura, vagonetas y barcos con cofre, animales con cofre o montura…);
//  · azul: solo terreno (ni lo uno ni lo otro).
// El borrado no reescribe la base de datos: se añade un .log de LevelDB con
// órdenes de borrado de todas las claves de esos chunks.

private const val T_SUBCHUNK = 47
private const val T_BLOCK_ENTITY = 49
private const val T_ENTITY = 50
private const val T_LEGACY_VERSION = 118
private const val NO_INDEX = 256
private val ACTOR_PREFIX = ascii("actorprefix")
private val DIGP_PREFIX = ascii("digp")

/** Bloques con objetos que genera el propio mundo (no los pone un jugador). */
private val NATURAL_BLOCK_ENTITIES = setOf("Vault", "TrialSpawner", "MobSpawner", "BrushableBlock")

/** Entidades cuyos objetos los pone un jugador (los monstruos que cogen cosas del suelo no cuentan). */
private val HOLDER_ENTITIES = setOf(
    "minecraft:armor_stand", "minecraft:chest_minecart", "minecraft:hopper_minecart", "minecraft:chest_boat",
    "minecraft:donkey", "minecraft:mule", "minecraft:llama", "minecraft:horse", "minecraft:camel", "minecraft:allay",
    "minecraft:pig",
)

private fun isTag(t: Int) = t in 43..65 || t == T_LEGACY_VERSION
private fun tagBit(t: Int) = if (t == T_LEGACY_VERSION) 23 else t - 43
private fun bitTag(b: Int) = if (b == 23) T_LEGACY_VERSION else b + 43
private const val REAL_MASK = (1 shl 0) or (1 shl 1) or (1 shl 2) or (1 shl 3) or (1 shl 4) or (1 shl 5) or (1 shl 23) // 43-48 y 118

/** Interpreta una clave de chunk: [x, z, dim, tag, index] o null (index = NO_INDEX si no tiene). */
internal fun parseChunkKey(k: ByteArray): IntArray? {
    val len = k.size
    var dim = 0
    val tagPos: Int
    if (len == 9 || len == 10) {
        tagPos = 8
    } else if (len == 13 || len == 14) {
        dim = i32le(k, 8)
        if (dim != 1 && dim != 2) return null
        tagPos = 12
    } else {
        return null
    }
    val tag = k[tagPos].toInt() and 0xff
    if (!isTag(tag)) return null
    val hasIndex = len == tagPos + 2
    if (hasIndex != (tag == T_SUBCHUNK)) return null
    return intArrayOf(i32le(k, 0), i32le(k, 4), dim, tag, if (hasIndex) k[tagPos + 1].toInt() and 0xff else NO_INDEX)
}

private fun putI32(b: ByteArray, p: Int, v: Int) {
    b[p] = v.toByte()
    b[p + 1] = (v shr 8).toByte()
    b[p + 2] = (v shr 16).toByte()
    b[p + 3] = (v shr 24).toByte()
}

internal fun chunkKey(x: Int, z: Int, dim: Int, tag: Int, index: Int = NO_INDEX): ByteArray {
    val k = ByteArray((if (dim != 0) 13 else 9) + if (index == NO_INDEX) 0 else 1)
    putI32(k, 0, x)
    putI32(k, 4, z)
    if (dim != 0) putI32(k, 8, dim)
    val p = if (dim != 0) 12 else 8
    k[p] = tag.toByte()
    if (index != NO_INDEX) k[p + 1] = index.toByte()
    return k
}

private fun digpKey(x: Int, z: Int, dim: Int): ByteArray {
    val k = ByteArray(if (dim != 0) 16 else 12)
    System.arraycopy(DIGP_PREFIX, 0, k, 0, 4)
    putI32(k, 4, x)
    putI32(k, 8, z)
    if (dim != 0) putI32(k, 12, dim)
    return k
}

/** Identificador de un chunk en 64 bits (nunca 0). */
internal fun chunkId(dim: Int, x: Int, z: Int): Long =
    ((dim + 1).toLong() shl 56) or ((x.toLong() and 0xFFFFFFFL) shl 28) or (z.toLong() and 0xFFFFFFFL)

/** Tabla long → int con direccionamiento abierto (la clave 0 no se usa). */
internal class LongIntMap(initial: Int = 1 shl 12) {
    private var keys = LongArray(initial)
    private var vals = IntArray(initial)
    var size = 0
        private set

    private fun slot(k: Long): Int {
        val mask = keys.size - 1
        var h = k * -0x61c8864680b583ebL
        var i = (h xor (h ushr 29)).toInt() and mask
        while (keys[i] != 0L && keys[i] != k) i = (i + 1) and mask
        return i
    }

    fun get(k: Long): Int {
        val i = slot(k)
        return if (keys[i] == k) vals[i] else -1
    }

    fun put(k: Long, v: Int) {
        val i = slot(k)
        if (keys[i] == 0L) {
            keys[i] = k
            size++
            vals[i] = v
            if (size * 2 > keys.size) grow()
        } else {
            vals[i] = v
        }
    }

    private fun grow() {
        val ok = keys
        val ov = vals
        keys = LongArray(ok.size * 2)
        vals = IntArray(ok.size * 2)
        size = 0
        for (j in ok.indices) if (ok[j] != 0L) put(ok[j], ov[j])
    }
}

internal class SmallIntList(cap: Int = 8) {
    var a = IntArray(cap)
    var n = 0
    fun add(v: Int) {
        if (n == a.size) a = a.copyOf(a.size * 2)
        a[n++] = v
    }
}

class ChunkPlayer(val id: String, val dim: Int, val x: Int, val z: Int)

/** Lo que hay en unos chunks (para el detalle de los filtros). */
class ChunkDetails(
    val chunks: Int,
    val groundChunks: Int,
    val groundStacks: Long,
    val groundItems: Long,
    val playerChunks: Int,
    val holders: Long,
    val playerItems: Long,
    /** [nombre, objetos, montones] de lo tirado en el suelo, de más a menos. */
    val ground: List<Triple<String, Long, Long>>,
    /** [nombre, objetos] de lo puesto por jugadores, de más a menos. */
    val player: List<Pair<String, Long>>,
)

/** Objetos de una entidad moderna (actorprefix), hasta saber en qué chunk está (digp). */
private class ActorItems(val ground: Boolean, val items: SmallIntList)

class ChunkAnalysis internal constructor(val worldName: String) {
    // filas de la tabla de chunks (arrays paralelos)
    private val ids = LongIntMap()
    var rows = 0
        private set
    private var x = IntArray(1024)
    private var z = IntArray(1024)
    private var dim = ByteArray(1024)
    private var tags = IntArray(1024) // bit por etiqueta (43-65 y 118)
    private var subLo = LongArray(1024) // subchunks con índice -64…-1
    private var subHi = LongArray(1024) // subchunks con índice 0…63
    private var holders = IntArray(1024) // contenedores/entidades con objetos de jugadores
    private var playerItems = IntArray(1024)
    private var groundStacks = IntArray(1024) // entidades «objeto tirado»
    private var groundItems = IntArray(1024)
    private val oddTokens = HashMap<Int, SmallIntList>() // fila → (etiqueta << 8 | índice) raros
    internal val digp = HashMap<Int, ByteArray>() // fila → ids de las entidades del chunk
    private val groundList = HashMap<Int, SmallIntList>() // fila → (nombre, cantidad)…
    private val playerList = HashMap<Int, SmallIntList>()
    private val names = HashMap<String, Int>()
    private val nameList = ArrayList<String>()
    val players = ArrayList<ChunkPlayer>()
    var maxSeq = 0L
        internal set
    var maxFileNumber = 0L
        internal set
    var nextFile = 0L
        internal set
    val warnings = ArrayList<String>()

    internal fun nameId(s: String): Int = names.getOrPut(s) {
        nameList.add(s)
        nameList.size - 1
    }

    internal fun row(d: Int, cx: Int, cz: Int): Int {
        val id = chunkId(d, cx, cz)
        val r = ids.get(id)
        if (r >= 0) return r
        if (rows == x.size) {
            val n = rows * 2
            x = x.copyOf(n)
            z = z.copyOf(n)
            dim = dim.copyOf(n)
            tags = tags.copyOf(n)
            subLo = subLo.copyOf(n)
            subHi = subHi.copyOf(n)
            holders = holders.copyOf(n)
            playerItems = playerItems.copyOf(n)
            groundStacks = groundStacks.copyOf(n)
            groundItems = groundItems.copyOf(n)
        }
        x[rows] = cx
        z[rows] = cz
        dim[rows] = d.toByte()
        ids.put(id, rows)
        return rows++
    }

    internal fun addToken(r: Int, tag: Int, index: Int) {
        if (index == NO_INDEX) {
            tags[r] = tags[r] or (1 shl tagBit(tag))
            return
        }
        val signed = index.toByte().toInt()
        if (tag == T_SUBCHUNK && signed in 0..63) {
            subHi[r] = subHi[r] or (1L shl signed)
        } else if (tag == T_SUBCHUNK && signed in -64..-1) {
            subLo[r] = subLo[r] or (1L shl (signed + 64))
        } else {
            val l = oddTokens.getOrPut(r) { SmallIntList(4) }
            val t = (tag shl 8) or index
            for (i in 0 until l.n) if (l.a[i] == t) return
            l.add(t)
        }
    }

    fun isReal(r: Int) = (tags[r] and REAL_MASK) != 0 || subLo[r] != 0L || subHi[r] != 0L

    internal fun addPlayerItems(r: Int, list: SmallIntList) {
        if (list.n == 0) return
        holders[r]++
        val dst = playerList.getOrPut(r) { SmallIntList(8) }
        var i = 0
        while (i < list.n) {
            dst.add(list.a[i])
            dst.add(list.a[i + 1])
            playerItems[r] += list.a[i + 1]
            i += 2
        }
    }

    internal fun addGround(r: Int, nameId: Int, count: Int) {
        groundStacks[r]++
        groundItems[r] += count
        val dst = groundList.getOrPut(r) { SmallIntList(8) }
        dst.add(nameId)
        dst.add(count)
    }

    /** Por dimensión: [x, z, contenedores, objetos de jugadores, montones en el suelo, objetos en el suelo]… */
    fun packed(): Map<Int, IntArray> {
        val count = HashMap<Int, Int>()
        for (r in 0 until rows) if (isReal(r)) count.merge(dim[r].toInt(), 1, Int::plus)
        val out = HashMap<Int, IntArray>()
        for ((d, n) in count) out[d] = IntArray(n * STRIDE)
        val pos = HashMap<Int, Int>()
        for (r in 0 until rows) {
            if (!isReal(r)) continue
            val d = dim[r].toInt()
            val a = out[d]!!
            var p = pos[d] ?: 0
            a[p++] = x[r]
            a[p++] = z[r]
            a[p++] = holders[r]
            a[p++] = playerItems[r]
            a[p++] = groundStacks[r]
            a[p++] = groundItems[r]
            pos[d] = p
        }
        return out
    }

    /**
     * Chunks elegidos (filas). zones = [cx1, cz1, cx2, cz2]…; painted = chunkId(dim, x, z) de los pintados.
     * inside = true: los marcados; false: todos los demás (de esa dimensión).
     */
    fun select(d: Int, zones: List<IntArray>, painted: Set<Long>, inside: Boolean): IntArray {
        val out = SmallIntList(1024)
        for (r in 0 until rows) {
            if (dim[r].toInt() != d || !isReal(r)) continue
            val marked = inZones(x[r], z[r], zones) || chunkId(d, x[r], z[r]) in painted
            if (marked == inside) out.add(r)
        }
        return out.a.copyOf(out.n)
    }

    fun details(rowsIn: IntArray, limit: Int = 300): ChunkDetails {
        val ground = HashMap<Int, LongArray>() // nombre → [objetos, montones]
        val player = HashMap<Int, Long>()
        var gc = 0
        var gs = 0L
        var gi = 0L
        var pc = 0
        var h = 0L
        var pi = 0L
        for (r in rowsIn) {
            if (groundStacks[r] > 0) gc++
            if (holders[r] > 0) pc++
            gs += groundStacks[r]
            gi += groundItems[r]
            h += holders[r]
            pi += playerItems[r]
            groundList[r]?.let { l ->
                var i = 0
                while (i < l.n) {
                    val v = ground.getOrPut(l.a[i]) { LongArray(2) }
                    v[0] += l.a[i + 1]
                    v[1]++
                    i += 2
                }
            }
            playerList[r]?.let { l ->
                var i = 0
                while (i < l.n) {
                    player.merge(l.a[i], l.a[i + 1].toLong(), Long::plus)
                    i += 2
                }
            }
        }
        return ChunkDetails(
            rowsIn.size, gc, gs, gi, pc, h, pi,
            ground.entries.sortedByDescending { it.value[0] }.take(limit).map { Triple(nameList[it.key], it.value[0], it.value[1]) },
            player.entries.sortedByDescending { it.value }.take(limit).map { nameList[it.key] to it.value },
        )
    }

    /** Todas las claves que hay que borrar para eliminar esos chunks. */
    fun forEachDeletionKey(rowsIn: IntArray, cb: (ByteArray) -> Unit): Int {
        var actors = 0
        for (r in rowsIn) {
            val cx = x[r]
            val cz = z[r]
            val d = dim[r].toInt()
            val t = tags[r]
            for (b in 0 until 24) if (t and (1 shl b) != 0) cb(chunkKey(cx, cz, d, bitTag(b)))
            for (i in 0 until 64) {
                if (subLo[r] and (1L shl i) != 0L) cb(chunkKey(cx, cz, d, T_SUBCHUNK, (i - 64) and 0xff))
                if (subHi[r] and (1L shl i) != 0L) cb(chunkKey(cx, cz, d, T_SUBCHUNK, i))
            }
            oddTokens[r]?.let { l -> for (i in 0 until l.n) cb(chunkKey(cx, cz, d, l.a[i] shr 8, l.a[i] and 0xff)) }
            val dg = digp[r] ?: continue
            cb(digpKey(cx, cz, d))
            var p = 0
            while (p + 8 <= dg.size) {
                val k = ByteArray(19)
                System.arraycopy(ACTOR_PREFIX, 0, k, 0, 11)
                System.arraycopy(dg, p, k, 11, 8)
                cb(k)
                actors++
                p += 8
            }
        }
        return actors
    }

    /** Nombre del .log nuevo: un número mayor que cualquier fichero existente. */
    fun newLogName(): String = maxOf(maxFileNumber + 1, nextFile).toString().padStart(6, '0') + ".log"

    /**
     * Escribe en `file` el .log con los borrados de esos chunks y lo comprueba.
     * Devuelve [claves, entidades].
     */
    fun writeDeletionLog(rowsIn: IntArray, file: File): IntArray {
        var keys = 0
        var actors: Int
        file.outputStream().buffered(1 shl 16).use { out ->
            val log = LogWriter(out)
            val batch = BatchWriter(maxSeq + 1) { log.addRecord(it) }
            actors = forEachDeletionKey(rowsIn) {
                batch.delete(it)
                keys++
            }
            batch.flush()
        }
        if (keys == 0) throw EngineException("No hay chunks que borrar con esa selección.")
        // comprobación: el .log se lee y tiene exactamente esos borrados
        var found = 0L
        forEachLogRecord(file.inputStream(), { rec, off, len -> found += u32le(rec, off + 8) }) {}
        if (found != keys.toLong()) throw EngineException("Comprobación fallida del registro de borrado.")
        return intArrayOf(keys, actors)
    }

    companion object {
        const val STRIDE = 6

        fun inZones(cx: Int, cz: Int, zones: List<IntArray>): Boolean {
            for (zn in zones) {
                if (cx >= minOf(zn[0], zn[2]) && cx <= maxOf(zn[0], zn[2]) && cz >= minOf(zn[1], zn[3]) && cz <= maxOf(zn[1], zn[3])) return true
            }
            return false
        }
    }
}

// ---------------------------------------------------------------- .log de LevelDB

private const val LOG_BLOCK_SIZE = 32768

/** Escribe registros en el formato .log de LevelDB (bloques de 32 KiB con CRC32C). */
internal class LogWriter(private val out: OutputStream) {
    private var blockPos = 0

    fun addRecord(data: ByteArray, len: Int = data.size) {
        var pos = 0
        var first = true
        do {
            val left = LOG_BLOCK_SIZE - blockPos
            if (left < 7) {
                out.write(ByteArray(left))
                blockPos = 0
                continue
            }
            val n = minOf(left - 7, len - pos)
            val last = pos + n == len
            val type = if (first && last) 1 else if (first) 2 else if (last) 4 else 3
            val head = ByteArray(7 + n)
            head[4] = (n and 0xff).toByte()
            head[5] = (n shr 8).toByte()
            head[6] = type.toByte()
            System.arraycopy(data, pos, head, 7, n)
            putI32(head, 0, maskCrc(crc32c(head, 6, 7 + n)))
            out.write(head)
            blockPos += 7 + n
            if (blockPos == LOG_BLOCK_SIZE) blockPos = 0
            pos += n
            first = false
        } while (pos < len)
    }
}

/** Agrupa borrados en WriteBatch de LevelDB (como buildChangeLog en js/edit.js). */
internal class BatchWriter(private var seq: Long, private val emit: (ByteArray) -> Unit) {
    private val buf = java.io.ByteArrayOutputStream(1 shl 16)
    private var count = 0

    fun delete(key: ByteArray) {
        buf.write(0)
        var v = key.size
        while (v >= 0x80) {
            buf.write((v and 0x7f) or 0x80)
            v = v ushr 7
        }
        buf.write(v)
        buf.write(key)
        count++
        if (count >= 20000 || buf.size() >= 4 shl 20) flush()
    }

    fun flush() {
        if (count == 0) return
        val head = ByteArray(12)
        for (i in 0 until 8) head[i] = (seq ushr (8 * i)).toByte()
        putI32(head, 8, count)
        val body = buf.toByteArray()
        val all = ByteArray(12 + body.size)
        System.arraycopy(head, 0, all, 0, 12)
        System.arraycopy(body, 0, all, 12, body.size)
        emit(all)
        seq += count
        count = 0
        buf.reset()
    }
}

// ---------------------------------------------------------------- análisis

/**
 * Lee el mundo: qué chunks existen (y sus claves), dónde están los jugadores, y
 * para los filtros cuántos objetos hay tirados y puestos por jugadores en cada chunk.
 */
fun analyzeChunks(
    files: List<SourceFile>,
    prefix: String,
    listener: ScanListener,
    shouldStop: () -> Boolean = { false },
): ChunkAnalysis {
    val dbPrefix = prefix + "db/"
    val dbFiles = files
        .filter { it.path.startsWith(dbPrefix) && !it.path.substring(dbPrefix.length).contains('/') }
        .map { DbFile(it.path.substring(dbPrefix.length), it.size, it) }
    if (dbFiles.isEmpty()) throw EngineException("No se encontró la carpeta db/ del mundo.")
    if (dbFiles.none { it.name == "CURRENT" }) throw EngineException("No se encontró el MANIFEST de la base de datos (CURRENT).")
    var worldName = ""
    files.find { it.path == prefix + "levelname.txt" }?.let {
        try {
            worldName = String(it.readAll(), Charsets.UTF_8).trim()
        } catch (_: Exception) {
        }
    }
    if (worldName.isEmpty()) worldName = prefix.removeSuffix("/").split('/').last().ifEmpty { "Mundo" }

    val a = ChunkAnalysis(worldName)
    val actors = HashMap<Long, ActorItems>()
    val playerKeys = HashMap<String, Any?>()
    var errors = 0

    /** Objetos de una entidad: tirados en el suelo, de un jugador o ninguno (null). */
    fun entityItems(nbt: Any?): ActorItems? {
        val type = get(nbt, "identifier") as? String ?: return null
        if (type == "minecraft:item") {
            val it = get(nbt, "Item") as? Map<*, *> ?: return null
            val name = it["Name"] as? String ?: return null
            val count = num(it["Count"])?.toInt() ?: 1
            val l = SmallIntList(2)
            l.add(a.nameId(name))
            l.add(maxOf(count, 1))
            return ActorItems(true, l)
        }
        if (type !in HOLDER_ENTITIES) return null
        val l = SmallIntList(8)
        collectItems(nbt, { info, _, _, _ ->
            l.add(a.nameId(info.id))
            l.add(info.count)
            0
        })
        return if (l.n > 0) ActorItems(false, l) else null
    }

    fun addEntity(r: Int, e: ActorItems) {
        if (e.ground) a.addGround(r, e.items.a[0], e.items.a[1]) else a.addPlayerItems(r, e.items)
    }

    var keys = 0L
    fun handle(kb: ByteArray, value: ByteArray, off: Int, len: Int) {
        val ck = parseChunkKey(kb)
        if (ck != null) {
            val r = a.row(ck[2], ck[0], ck[1])
            a.addToken(r, ck[3], ck[4])
            if (ck[3] == T_BLOCK_ENTITY) {
                for (be in readNbtList(value, off, len)) {
                    if (be !is Map<*, *>) continue
                    val id = be["id"] as? String ?: ""
                    if (id in NATURAL_BLOCK_ENTITIES) continue
                    val l = SmallIntList(8)
                    collectItems(be, { info, _, _, _ ->
                        l.add(a.nameId(info.id))
                        l.add(info.count)
                        0
                    })
                    a.addPlayerItems(r, l)
                }
            } else if (ck[3] == T_ENTITY) {
                for (ent in readNbtList(value, off, len)) entityItems(ent)?.let { addEntity(r, it) }
            }
            return
        }
        if (startsWith(kb, DIGP_PREFIX) && (kb.size == 12 || kb.size == 16)) {
            val d = if (kb.size == 16) i32le(kb, 12) else 0
            val r = a.row(d, i32le(kb, 4), i32le(kb, 8))
            a.digp[r] = value.copyOfRange(off, off + len)
            return
        }
        if (startsWith(kb, ACTOR_PREFIX) && kb.size == 19) {
            val e = entityItems(readNbt(value, off, len)) ?: return
            actors[u64le(kb, 11)] = e
            return
        }
        val c0 = kb[0].toInt()
        if ((c0 == 0x7e || c0 == 0x70) && kb.size < 80) {
            val s = latin1(kb)
            if (s == "~local_player" || s.startsWith("player_server_")) playerKeys[s] = readNbt(value, off, len)
        }
    }

    listener.status("Leyendo los chunks del mundo…")
    val scanner = LevelDbScanner(
        dbFiles,
        { true },
        null,
        onEntry = { key, value, off, len ->
            keys++
            if (value != null) {
                try {
                    handle(key, value, off, len)
                } catch (e: Exception) {
                    errors++
                    if (errors <= 5) a.warnings.add("Dato dañado en una clave: ${e.message}")
                }
            }
        },
        onProgress = { p, detail -> listener.progress(p * 0.98, "$detail · $keys claves · ${a.rows} chunks") },
        onWarning = { a.warnings.add(it) },
        shouldStop = shouldStop,
    )
    scanner.run()
    if (scanner.manifest == null) throw EngineException("No se pudo leer el MANIFEST de la base de datos: no es seguro modificar este mundo.")
    a.maxSeq = scanner.maxSeq
    a.maxFileNumber = scanner.maxFileNumber
    a.nextFile = scanner.manifest?.nextFile ?: 0L

    // entidades modernas: su chunk es el de la lista digp que las nombra
    if (actors.isNotEmpty()) {
        for ((r, dg) in a.digp) {
            var p = 0
            while (p + 8 <= dg.size) {
                actors.remove(u64le(dg, p))?.let { addEntity(r, it) }
                p += 8
            }
        }
    }

    for ((id, nbt) in playerKeys) {
        val pos = floorPos(get(nbt, "Pos")) ?: continue
        val d = num(get(nbt, "DimensionId"))?.toInt() ?: 0
        a.players.add(ChunkPlayer(id, d, pos[0].toInt(), pos[2].toInt()))
    }
    if (errors > 5) a.warnings.add("$errors entradas dañadas en total se han ignorado.")
    listener.progress(1.0, null)
    return a
}

// ---------------------------------------------------------------- mundo modificado

/** Hora en formato MS-DOS para el ZIP. */
private fun dosTime(): IntArray {
    val c = java.util.Calendar.getInstance()
    val time = (c.get(java.util.Calendar.HOUR_OF_DAY) shl 11) or (c.get(java.util.Calendar.MINUTE) shl 5) or (c.get(java.util.Calendar.SECOND) / 2)
    val date = ((c.get(java.util.Calendar.YEAR) - 1980) shl 9) or ((c.get(java.util.Calendar.MONTH) + 1) shl 5) or c.get(java.util.Calendar.DAY_OF_MONTH)
    return intArrayOf(time, date)
}

/** Escritor de ZIP en un flujo (sin volver atrás), con ZIP64 cuando hace falta. */
internal class ZipWriter(out: OutputStream) {
    private class Central(val name: ByteArray, val method: Int, val time: Int, val date: Int, val crc: Long, val comp: Long, val size: Long, val offset: Long)

    private val out = java.io.BufferedOutputStream(out, 1 shl 17)
    private var offset = 0L
    private val central = ArrayList<Central>()

    private fun le(v: Long, n: Int) {
        for (i in 0 until n) out.write((v ushr (8 * i)).toInt() and 0xff)
        offset += n
    }

    /** Escribe una entrada: la cabecera y luego los datos que da `write` (exactamente `comp` bytes). */
    fun entry(name: String, method: Int, time: Int, date: Int, crc: Long, comp: Long, size: Long, write: (OutputStream) -> Unit) {
        val nb = name.toByteArray(Charsets.UTF_8)
        val big = size >= 0xffffffffL || comp >= 0xffffffffL
        val start = offset
        le(0x04034b50, 4)
        le(if (big || start >= 0xffffffffL) 45 else 20, 2)
        le(0x0800, 2)
        le(method.toLong(), 2)
        le(time.toLong(), 2)
        le(date.toLong(), 2)
        le(crc, 4)
        le(if (big) 0xffffffffL else comp, 4)
        le(if (big) 0xffffffffL else size, 4)
        le(nb.size.toLong(), 2)
        le(if (big) 20 else 0, 2)
        out.write(nb)
        offset += nb.size
        if (big) {
            le(1, 2)
            le(16, 2)
            le(size, 8)
            le(comp, 8)
        }
        val counter = object : OutputStream() {
            var n = 0L
            override fun write(b: Int) {
                out.write(b)
                n++
            }
            override fun write(b: ByteArray, off: Int, len: Int) {
                out.write(b, off, len)
                n += len
            }
        }
        write(counter)
        if (counter.n != comp) throw EngineException("Tamaño inesperado al copiar $name.")
        offset += comp
        central.add(Central(nb, method, time, date, crc, comp, size, start))
    }

    fun finish() {
        val cdStart = offset
        for (e in central) {
            val big = e.size >= 0xffffffffL || e.comp >= 0xffffffffL
            val far = e.offset >= 0xffffffffL
            val extra = ArrayList<Long>()
            if (big) {
                extra.add(e.size)
                extra.add(e.comp)
            }
            if (far) extra.add(e.offset)
            val version = if (big || far) 45L else 20L
            le(0x02014b50, 4)
            le(version, 2)
            le(version, 2)
            le(0x0800, 2)
            le(e.method.toLong(), 2)
            le(e.time.toLong(), 2)
            le(e.date.toLong(), 2)
            le(e.crc, 4)
            le(if (big) 0xffffffffL else e.comp, 4)
            le(if (big) 0xffffffffL else e.size, 4)
            le(e.name.size.toLong(), 2)
            le(if (extra.isEmpty()) 0L else 4L + 8 * extra.size, 2)
            le(0, 2) // comentario
            le(0, 2) // disco
            le(0, 2) // atributos internos
            le(0, 4) // atributos externos
            le(if (far) 0xffffffffL else e.offset, 4)
            out.write(e.name)
            offset += e.name.size
            if (extra.isNotEmpty()) {
                le(1, 2)
                le(8L * extra.size, 2)
                for (v in extra) le(v, 8)
            }
        }
        val cdSize = offset - cdStart
        val zip64 = central.size > 0xffff || cdSize >= 0xffffffffL || cdStart >= 0xffffffffL
        if (zip64) {
            val z64 = offset
            le(0x06064b50, 4)
            le(44, 8)
            le(45, 2)
            le(45, 2)
            le(0, 4)
            le(0, 4)
            le(central.size.toLong(), 8)
            le(central.size.toLong(), 8)
            le(cdSize, 8)
            le(cdStart, 8)
            le(0x07064b50, 4)
            le(0, 4)
            le(z64, 8)
            le(1, 4)
        }
        le(0x06054b50, 4)
        le(0, 2)
        le(0, 2)
        le(minOf(central.size.toLong(), 0xffffL), 2)
        le(minOf(central.size.toLong(), 0xffffL), 2)
        le(minOf(cdSize, 0xffffffffL), 4)
        le(minOf(cdStart, 0xffffffffL), 4)
        le(0, 2)
        out.flush()
    }
}

private fun crcOf(open: () -> java.io.InputStream, onBytes: (Int) -> Unit, shouldStop: () -> Boolean): Long {
    val crc = java.util.zip.CRC32()
    val buf = ByteArray(1 shl 16)
    open().use { s ->
        while (true) {
            if (shouldStop()) throw ScanStopped()
            val n = s.read(buf)
            if (n < 0) break
            crc.update(buf, 0, n)
            onBytes(n)
        }
    }
    return crc.value
}

private fun copyStream(open: () -> java.io.InputStream, out: OutputStream, onBytes: (Int) -> Unit, shouldStop: () -> Boolean) {
    val buf = ByteArray(1 shl 16)
    open().use { s ->
        while (true) {
            if (shouldStop()) throw ScanStopped()
            val n = s.read(buf)
            if (n < 0) break
            out.write(buf, 0, n)
            onBytes(n)
        }
    }
}

/**
 * Crea el mundo modificado en `out`: todo lo original (sin descomprimir si viene
 * de un ZIP) más el .log de borrado en db/. mcworld = true: solo el mundo y con
 * level.dat en la raíz (para abrirlo con Minecraft); false: misma estructura que el original.
 * Si `zip` es null, los ficheros salen de `files` (carpeta o .tar.gz descomprimido).
 */
fun writeEditedWorld(
    zip: ZipArchive?,
    files: List<SourceFile>,
    prefix: String,
    log: File,
    logName: String,
    mcworld: Boolean,
    out: OutputStream,
    onProgress: (Double) -> Unit,
    shouldStop: () -> Boolean = { false },
) {
    val logPath = prefix + "db/" + logName
    val strip = if (mcworld) prefix.length else 0
    val keep = { path: String -> if (mcworld || zip == null) path.startsWith(prefix) && path.length > prefix.length else true }
    if (mcworld && (zip?.entries?.none { it.name == prefix + "level.dat" } ?: files.none { it.path == prefix + "level.dat" })) {
        throw EngineException("El mundo no tiene level.dat: no se puede crear un .mcworld. Guarda el .zip.")
    }
    val (time, date) = dosTime().let { it[0] to it[1] }
    val w = ZipWriter(out)
    var done = 0L
    val count = { n: Int ->
        done += n
    }
    if (zip != null) {
        val list = zip.entries.filter { keep(it.name) }
        if (list.any { it.name == logPath }) throw EngineException("Conflicto de nombres al crear el registro de borrado.")
        val total = maxOf(1L, list.sumOf { it.compSize })
        var last = 0L
        for (e in list) {
            if (shouldStop()) throw ScanStopped()
            w.entry(e.name.substring(strip), e.method, e.time, e.date, e.crc, e.compSize, e.size) { o ->
                zip.copyRaw(e, o) { n ->
                    count(n)
                    if (done - last > 8 shl 20) {
                        last = done
                        if (shouldStop()) throw ScanStopped()
                        onProgress(done.toDouble() / total)
                    }
                }
            }
        }
    } else {
        val list = files.filter { keep(it.path) }
        if (list.any { it.path == logPath }) throw EngineException("Conflicto de nombres al crear el registro de borrado.")
        val total = maxOf(1L, list.sumOf { it.size } * 2)
        var last = 0L
        val tick = { n: Int ->
            count(n)
            if (done - last > 8 shl 20) {
                last = done
                onProgress(done.toDouble() / total)
            }
        }
        for (f in list) {
            val crc = crcOf({ f.openStream() }, tick, shouldStop)
            w.entry(f.path.substring(strip), 0, time, date, crc, f.size, f.size) { o -> copyStream({ f.openStream() }, o, tick, shouldStop) }
        }
    }
    val crc = crcOf({ log.inputStream() }, {}, shouldStop)
    w.entry(logPath.substring(strip), 0, time, date, crc, log.length(), log.length()) { o -> copyStream({ log.inputStream() }, o, {}, shouldStop) }
    w.finish()
    onProgress(1.0)
}

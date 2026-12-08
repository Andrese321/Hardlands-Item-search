package hardlands.engine

// Convierte la base de datos de un mundo Bedrock en el índice de objetos.
// Misma lógica que js/world.js (scanWorld), para que la app dé lo mismo que la web.

private const val TAG_BLOCK_ENTITY = 49
private const val TAG_ENTITY = 50

private val P_ACTOR = ascii("actorprefix")
private val P_DIGP = ascii("digp")
private val P_PLAYER = ascii("player_")
private val P_LOCAL = ascii("~local_player")
private val OTHER_PREFIXES = listOf(P_ACTOR, P_DIGP, P_PLAYER, P_LOCAL)
private val PLAYER_PREFIXES = listOf(P_PLAYER, P_LOCAL)

private fun isChunkTag(key: ByteArray): Boolean {
    if (key.size == 9) return key[8].toInt() == TAG_BLOCK_ENTITY || key[8].toInt() == TAG_ENTITY
    if (key.size == 13) {
        val dim = i32le(key, 8)
        return (dim == 1 || dim == 2) && (key[12].toInt() == TAG_BLOCK_ENTITY || key[12].toInt() == TAG_ENTITY)
    }
    return false
}

// ---------------------------------------------------------------- zona

fun inArea(area: Area?, dim: Int, x: Double?, z: Double?): Boolean {
    if (area == null) return true
    if (dim != area.dim || x == null || z == null) return false
    val dx = x + 0.5 - (area.x + 0.5)
    val dz = z + 0.5 - (area.z + 0.5)
    return dx * dx + dz * dz <= area.r.toDouble() * area.r
}

fun chunkInArea(area: Area?, dim: Int, cx: Int, cz: Int): Boolean {
    if (area == null) return true
    if (dim != area.dim) return false
    val px = area.x + 0.5
    val pz = area.z + 0.5
    val nx = maxOf(cx * 16.0, minOf(px, cx * 16.0 + 16))
    val nz = maxOf(cz * 16.0, minOf(pz, cz * 16.0 + 16))
    return (nx - px) * (nx - px) + (nz - pz) * (nz - pz) <= area.r.toDouble() * area.r
}

fun wantKey(key: ByteArray): Boolean {
    if (isChunkTag(key)) return true
    if (key.isEmpty()) return false
    return when (key[0].toInt()) {
        0x61 -> key.size == 19 && startsWith(key, P_ACTOR)
        0x64 -> (key.size == 12 || key.size == 16) && startsWith(key, P_DIGP)
        0x70 -> startsWith(key, P_PLAYER)
        0x7e -> startsWith(key, P_LOCAL)
        else -> false
    }
}

private fun wantKeyNoEntities(key: ByteArray): Boolean {
    if (isChunkTag(key)) return key[key.size - 1].toInt() == TAG_BLOCK_ENTITY
    if (key.isEmpty()) return false
    return when (key[0].toInt()) {
        0x70 -> startsWith(key, P_PLAYER)
        0x7e -> startsWith(key, P_LOCAL)
        else -> false
    }
}

/** Claves que interesan: sin `entities`, solo contenedores y jugadores. */
fun wantKeyIn(area: Area?, entities: Boolean): (ByteArray) -> Boolean {
    val base: (ByteArray) -> Boolean = if (entities) ::wantKey else ::wantKeyNoEntities
    if (area == null) return base
    return { key ->
        if (isChunkTag(key)) {
            if (!entities && key[key.size - 1].toInt() != TAG_BLOCK_ENTITY) {
                false
            } else {
                val dim = if (key.size == 13) i32le(key, 8) else 0
                chunkInArea(area, dim, i32le(key, 0), i32le(key, 4))
            }
        } else {
            base(key)
        }
    }
}

/** ¿Puede haber alguna clave que empiece por `p` entre lo y hi? */
private fun rangeHasPrefix(lo: ByteArray?, hi: ByteArray, p: ByteArray): Boolean {
    if (compareBytes(hi, p) < 0) return false
    if (lo == null) return true
    return compareBytes(lo, 0, minOf(lo.size, p.size), p) <= 0
}

// Número sin signo con el orden de los 4 bytes little-endian de v (el orden de LevelDB).
private fun leOrder(v: Int): Long = Integer.reverseBytes(v).toLong() and 0xffffffffL

private fun beAt(key: ByteArray, at: Int): Long {
    var v = 0L
    for (i in 0 until 4) v = (v shl 8) or (if (at + i < key.size) (key[at + i].toLong() and 0xff) else 0L)
    return v
}

private class XRow(val key: Long, val zs: LongArray)

/** Primera clave de contenedor/entidad de la zona ≥ lo (null = ninguna). Como areaKeys en JS. */
private fun areaKeys(area: Area, entities: Boolean): (ByteArray?) -> ByteArray? {
    val cmin = Math.floorDiv(area.x - area.r, 16)
    val cmax = Math.floorDiv(area.x + area.r, 16)
    val zmin = Math.floorDiv(area.z - area.r, 16)
    val zmax = Math.floorDiv(area.z + area.r, 16)
    val rows = ArrayList<XRow>()
    for (cx in cmin..cmax) {
        val zs = ArrayList<Long>()
        for (cz in zmin..zmax) if (chunkInArea(area, area.dim, cx, cz)) zs.add(leOrder(cz))
        if (zs.isNotEmpty()) rows.add(XRow(leOrder(cx), zs.toLongArray().also { it.sort() }))
    }
    rows.sortBy { it.key }
    val tags = if (entities) intArrayOf(TAG_BLOCK_ENTITY, TAG_ENTITY) else intArrayOf(TAG_BLOCK_ENTITY)
    val suffixes = tags.map { t -> if (area.dim == 0) byteArrayOf(t.toByte()) else byteArrayOf(area.dim.toByte(), 0, 0, 0, t.toByte()) }
    fun make(xi: Int, zi: Int, si: Int): ByteArray {
        val s = suffixes[si]
        val out = ByteArray(8 + s.size)
        val a = rows[xi].key
        val b = rows[xi].zs[zi]
        for (i in 0 until 4) {
            out[i] = (a ushr (24 - 8 * i)).toByte()
            out[4 + i] = (b ushr (24 - 8 * i)).toByte()
        }
        System.arraycopy(s, 0, out, 8, s.size)
        return out
    }
    fun firstGE(n: Int, v: Long, get: (Int) -> Long): Int {
        var a = 0
        var b = n
        while (a < b) {
            val m = (a + b) ushr 1
            if (get(m) < v) a = m + 1 else b = m
        }
        return a
    }
    return next@{ lo ->
        if (rows.isEmpty()) return@next null
        if (lo == null) return@next make(0, 0, 0)
        val lx = beAt(lo, 0)
        var xi = firstGE(rows.size, lx) { rows[it].key }
        if (xi < rows.size && rows[xi].key == lx && lo.size > 4) {
            val zs = rows[xi].zs
            val lz = beAt(lo, 4)
            var zi = firstGE(zs.size, lz) { zs[it] }
            if (zi < zs.size && zs[zi] == lz && lo.size > 8) {
                for (si in suffixes.indices) {
                    val k = make(xi, zi, si)
                    if (compareBytes(lo, k) <= 0) return@next k
                }
                zi++
            }
            if (zi < zs.size) return@next make(xi, zi, 0)
            xi++
        }
        if (xi < rows.size) make(xi, 0, 0) else null
    }
}

/**
 * Filtro para saltarse bloques (y tablas enteras) que solo tienen datos que no
 * interesan, mirando solo su rango de claves. Como blockFilterFor en JS.
 */
fun blockFilterFor(area: Area?, entities: Boolean): BlockFilter {
    val next = if (area != null) areaKeys(area, entities) else null
    val prefixes = if (entities) OTHER_PREFIXES else PLAYER_PREFIXES
    val tags = if (entities) intArrayOf(TAG_BLOCK_ENTITY, TAG_ENTITY) else intArrayOf(TAG_BLOCK_ENTITY)
    fun inRange(lo: ByteArray?, hi: ByteArray, k: ByteArray) = (lo == null || compareBytes(lo, k) <= 0) && compareBytes(k, hi) <= 0
    return filter@{ lo, hi ->
        for (p in prefixes) if (rangeHasPrefix(lo, hi, p)) return@filter true
        if (next != null) {
            val k = next(lo)
            return@filter k != null && compareBytes(k, hi) <= 0
        }
        if (lo == null || lo.size < 8 || hi.size < 8) return@filter true
        for (i in 0 until 8) if (lo[i] != hi[i]) return@filter true
        // todas las claves del bloque son del mismo chunk
        for (dim in 0..2) {
            val k = if (dim == 0) ByteArray(9) else ByteArray(13)
            System.arraycopy(lo, 0, k, 0, 8)
            if (dim != 0) k[8] = dim.toByte()
            for (tag in tags) {
                k[k.size - 1] = tag.toByte()
                if (inRange(lo, hi, k)) return@filter true
            }
        }
        false
    }
}

// ---------------------------------------------------------------- objetos

private val EXCLUDED_KEYS = setOf("Offers", "persistingOffers", "Recipes", "buyA", "buyB", "sell")

/** typeof v === 'number' en JS (los long de NBT son BigInt allí). */
private fun isJsNumber(v: Any?) = v is Byte || v is Short || v is Int || v is Float || v is Double

/** num() de JS: número o long → Double; lo demás → null. */
internal fun num(v: Any?): Double? = when (v) {
    is Long -> v.toDouble()
    is Number -> v.toDouble()
    else -> null
}

private fun isObj(v: Any?) = v is Map<*, *> || v is List<*> || v === NbtArray

internal fun get(node: Any?, key: String): Any? = (node as? Map<*, *>)?.get(key)

internal fun truthy(v: Any?): Boolean = when (v) {
    null -> false
    is String -> v.isNotEmpty()
    is Long -> v != 0L
    is Number -> v.toDouble().let { it != 0.0 && !it.isNaN() }
    else -> true
}

private fun isItem(o: Map<*, *>): Boolean {
    val name = o["Name"]
    val count = o["Count"]
    return name is String && name != "" && name != "minecraft:air" && isJsNumber(count) && (count as Number).toDouble() > 0
}

private fun itemInfo(o: Map<*, *>): ItemInfo {
    val tag = o["tag"] as? Map<*, *>
    val dmg = num(o["Damage"])
    var name: String? = null
    var ench: List<IntArray>? = null
    if (tag != null) {
        val custom = get(tag["display"], "Name")
        if (custom is String && custom.isNotEmpty()) name = custom
        val e = tag["ench"]
        if (e is List<*> && e.isNotEmpty()) {
            ench = e.filter { it != null && isObj(it) }.map { x ->
                intArrayOf((num(get(x, "id")) ?: -1.0).toInt(), (num(get(x, "lvl")) ?: 0.0).toInt())
            }
        }
    }
    val d = if (dmg != null && dmg != 0.0 && !dmg.isNaN()) dmg.toInt() else 0
    val sl = num(o["Slot"])
    val slot = if (sl != null && sl == Math.floor(sl) && sl >= 0 && sl < 255) sl.toInt() else 255
    return ItemInfo(o["Name"] as String, (o["Count"] as Number).toDouble().toInt(), d, name, ench, slot)
}

/** emit(info, via, section, parent) → número del montón. */
typealias Emit = (ItemInfo, List<String>, String?, Int) -> Int

/** Recorre un NBT y llama a emit por cada objeto (como collectItems en JS). */
fun collectItems(node: Any?, emit: Emit, via: List<String> = emptyList(), section: String? = null, depth: Int = 0, parent: Int = -1) {
    if (depth > 64) return
    when (node) {
        is List<*> -> for (el in node) if (el is Map<*, *> || el is List<*>) collectItems(el, emit, via, section, depth + 1, parent)
        is Map<*, *> -> {
            if (isItem(node)) {
                val me = emit(itemInfo(node), via, section, parent)
                val inner = via + (node["Name"] as String)
                for ((k, v) in node) {
                    if ((v is Map<*, *> || v is List<*>) && k !in EXCLUDED_KEYS) collectItems(v, emit, inner, section, depth + 1, me)
                }
                return
            }
            for ((k, v) in node) {
                if (!(v is Map<*, *> || v is List<*>) || k in EXCLUDED_KEYS) continue
                collectItems(v, emit, via, section ?: (k as String), depth + 1, parent)
            }
        }
    }
}

internal fun floorPos(pos: Any?): DoubleArray? {
    if (pos !is List<*> || pos.size < 3) return null
    val v = DoubleArray(pos.size) { i -> Math.floor(num(pos[i]) ?: Double.NaN) }
    return if (v.all { !it.isNaN() && !it.isInfinite() }) v else null
}

private fun printable(k: String): String =
    k.map { c -> if (c in ' '..'~') c else '·' }.joinToString("").take(40)

interface ScanListener {
    fun progress(p: Double, detail: String?)
    fun status(text: String)
}

/**
 * Escanea un mundo. `files` = ficheros del .zip o de la carpeta; `prefix` =
 * carpeta del mundo dentro de ellos ("" si está en la raíz).
 */
fun scanWorld(
    files: List<SourceFile>,
    prefix: String,
    area: Area?,
    entities: Boolean,
    listener: ScanListener,
    shouldStop: () -> Boolean = { false },
): WorldIndex {
    val dbPrefix = prefix + "db/"
    val dbFiles = files
        .filter { it.path.startsWith(dbPrefix) && !it.path.substring(dbPrefix.length).contains('/') }
        .map { DbFile(it.path.substring(dbPrefix.length), it.size, it) }
    if (dbFiles.isEmpty()) throw EngineException("No se encontró la carpeta db/ del mundo.")

    var worldName = ""
    files.find { it.path == prefix + "levelname.txt" }?.let {
        try {
            worldName = String(it.readAll(), Charsets.UTF_8).trim()
        } catch (_: Exception) {
        }
    }
    if (worldName.isEmpty()) worldName = prefix.removeSuffix("/").split('/').last().ifEmpty { "Mundo" }

    listener.status("Buscando objetos en el mundo…")
    val warnings = ArrayList<String>()
    val places = PlaceBuilder()
    val playerLoc = HashMap<String, Int>()
    val playerIds = HashMap<String, List<String>>() // player_server_… → identificadores de la cuenta (XUID)
    val items = ItemBuilder()
    val players = ArrayList<Player>()
    val stats = Stats()

    fun add(info: ItemInfo, loc: Int, via: List<String>, parent: Int): Int {
        stats.stacks++
        stats.total += info.count
        return items.add(info, loc, via, parent)
    }

    val entityTypes = HashMap<String, Int>()
    fun topTypes() = entityTypes.entries.sortedByDescending { it.value }.take(3)
        .joinToString(", ") { "${it.key.replace("minecraft:", "")} ${it.value}" }

    fun entityItems(nbt: Any?, dim: Int): Int {
        val type = (get(nbt, "identifier") as? String) ?: "desconocida"
        val pos = floorPos(get(nbt, "Pos"))
        var loc = -1
        collectItems(nbt, { info, via, _, parent ->
            if (loc < 0) {
                val label = (get(nbt, "CustomName") as? String)?.ifEmpty { null }
                loc = places.add(1, type, dim, pos?.get(0), pos?.get(1), pos?.get(2), label)
            }
            add(info, loc, via, parent)
        })
        if (loc >= 0) {
            stats.entities++
            entityTypes[type] = (entityTypes[type] ?: 0) + 1
        }
        return loc
    }

    // Entidades modernas: su dimensión llega en las claves digp (antes o después).
    var pending = IntArray(3 * 4096)
    var pendingN = 0
    val actorDim = KeyTable()

    var keys = 0L
    fun handle(kb: ByteArray, value: ByteArray, off: Int, vlen: Int) {
        val len = kb.size
        val c0 = kb[0].toInt()
        val isChunk = (len == 9 || len == 13) && c0 != 0x7e && !startsWith(kb, P_PLAY)
        if (isChunk) {
            val dim = if (len == 13) i32le(kb, 8) else 0
            val tag = kb[len - 1].toInt()
            val list = readNbtList(value, off, vlen)
            if (tag == TAG_BLOCK_ENTITY) {
                for (be in list) {
                    if (be !is Map<*, *>) continue
                    val type = (be["id"] as? String) ?: "Bloque"
                    val x = num(be["x"])
                    val y = num(be["y"])
                    val z = num(be["z"])
                    if (area != null && !inArea(area, dim, x, z)) continue
                    val items0 = be["Items"]
                    if (truthy(be["LootTable"]) && !(items0 is List<*> && items0.isNotEmpty())) stats.lootChests++
                    var loc = -1
                    collectItems(be, { info, via, _, parent ->
                        if (loc < 0) {
                            val label = (be["CustomName"] as? String)?.ifEmpty { null }
                            loc = places.add(0, type, dim, x, y, z, label)
                        }
                        add(info, loc, via, parent)
                    })
                    if (loc >= 0) stats.containers++
                }
            } else {
                for (ent in list) {
                    if (!(ent is Map<*, *> || ent is List<*>)) continue
                    val pos = floorPos(get(ent, "Pos"))
                    if (area != null && !inArea(area, dim, pos?.get(0), pos?.get(2))) continue
                    entityItems(ent, dim)
                }
            }
        } else if (startsWith(kb, P_DIGP)) {
            val dim = if (len == 16) i32le(kb, 12) else 0
            if (dim != 0) {
                var p = 0
                while (p + 8 <= vlen) {
                    actorDim.set(value, dim.toLong(), off + p, 8)
                    p += 8
                }
            }
        } else if (startsWith(kb, P_ACTOR)) {
            val nbt = readNbt(value, off, vlen)
            if (!(nbt is Map<*, *> || nbt is List<*>)) return
            if (area != null) {
                val pos = floorPos(get(nbt, "Pos"))
                if (!inArea(area, area.dim, pos?.get(0), pos?.get(2))) return
            }
            val loc = entityItems(nbt, 0)
            if (loc < 0 || len != 19) return
            if (pendingN + 3 > pending.size) pending = pending.copyOf(pending.size * 2)
            pending[pendingN++] = i32le(kb, 11)
            pending[pendingN++] = i32le(kb, 15)
            pending[pendingN++] = loc
        } else {
            val k = latin1(kb)
            if (k.startsWith("player_") && !k.startsWith("player_server_")) {
                // player_<id> = {MsaId, SelfSignedId, ServerId…}: une al jugador del servidor con sus identificadores
                val nbt = readNbt(value, off, vlen) as? Map<*, *> ?: return
                val server = nbt["ServerId"] as? String ?: return
                if (server !in playerIds) playerIds[server] = idsOfPlayer(k, nbt)
                return
            }
            if (k != "~local_player" && !k.startsWith("player_server_")) return
            val nbt = readNbt(value, off, vlen) ?: return
            val pos = floorPos(get(nbt, "Pos"))
            val dim = (num(get(nbt, "DimensionId")) ?: 0.0).toInt()
            val player = Player(k, k == "~local_player", dim, pos?.get(0), pos?.get(1)?.minus(1), pos?.get(2))
            if (area != null && !inArea(area, dim, player.x, player.z)) return
            players.add(player)
            stats.players++
            collectItems(nbt, { info, via, section, parent ->
                val lk = "$k|$section"
                var loc = playerLoc[lk]
                if (loc == null) {
                    loc = places.add(2, "", dim, player.x, player.y, player.z, null, k, section?.ifEmpty { null } ?: "Inventory")
                    playerLoc[lk] = loc
                }
                player.stacks++
                player.total += info.count
                add(info, loc, via, parent)
            })
        }
    }

    LevelDbScanner(
        dbFiles,
        wantKeyIn(area, entities),
        blockFilterFor(area, entities),
        onEntry = { key, value, off, len ->
            keys++
            if (value != null) {
                val t0 = Perf.now()
                try {
                    handle(key, value, off, len)
                } catch (e: Exception) {
                    stats.errors++
                    if (stats.errors <= 5) warnings.add("Dato dañado en la clave ${printable(latin1(key))}: ${e.message}")
                }
                Perf.add(Perf.ITEMS, Perf.now() - t0, len.toLong())
            }
        },
        onProgress = { p, detail ->
            listener.progress(
                p * 0.99,
                "$detail · $keys claves · ${items.size} objetos" +
                    if (entities) " · ${stats.entities} entidades" + (if (entityTypes.isNotEmpty()) " (${topTypes()})" else "") else " · sin entidades",
            )
        },
        onWarning = { warnings.add(it) },
        shouldStop = shouldStop,
    ).run()

    // Dimensión de las entidades modernas (y, con zona, quitar las de otra dimensión).
    val id8 = ByteArray(8)
    val outside = HashSet<Int>()
    var i = 0
    while (i < pendingN) {
        for (b in 0 until 4) {
            id8[b] = (pending[i] ushr (8 * b)).toByte()
            id8[4 + b] = (pending[i + 1] ushr (8 * b)).toByte()
        }
        val dim = (actorDim.get(id8) ?: 0L).toInt()
        if (dim != 0) places.setDim(pending[i + 2], dim)
        if (area != null && dim != area.dim) outside.add(pending[i + 2])
        i += 3
    }
    actorDim.clear()
    if (outside.isNotEmpty()) {
        val r = items.dropLocs(outside)
        stats.stacks -= r[0]
        stats.total -= r[1]
        stats.entities -= outside.size
    }
    if (stats.errors > 5) warnings.add("${stats.errors} entradas dañadas en total se han ignorado.")

    for (p in players) playerIds[p.id]?.let { p.xuids = it }
    val sorted = players.sortedWith { a, b ->
        if (a.local == b.local) b.total.compareTo(a.total) else if (a.local) -1 else 1
    }
    listener.progress(1.0, null)
    return WorldIndex(entities, worldName, area, System.currentTimeMillis(), items, places, sorted, stats, warnings)
}

private val P_PLAY = ascii("play")

/**
 * Identificadores de una cuenta (clave player_<id>): el de la clave y los textos
 * del NBT (MsaId, SelfSignedId…), y en decimal los que están en hexadecimal.
 */
internal fun idsOfPlayer(key: String, nbt: Map<*, *>): List<String> {
    val ids = ArrayList<String>()
    fun push(v: String) {
        if (v.isNotEmpty() && v !in ids) ids.add(v)
    }
    push(key.removePrefix("player_"))
    for ((k, v) in nbt) if (v is String && k != "ServerId") push(v)
    val hex = Regex("^[0-9a-fA-F]{16}$")
    for (v in ids.toList()) if (hex.matches(v)) push(java.math.BigInteger(v, 16).toString())
    return ids
}

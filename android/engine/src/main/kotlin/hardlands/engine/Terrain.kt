package hardlands.engine

// Vista satélite (igual que js/terrain.js): qué se ve desde arriba de cada
// columna, o en «corte» el primer suelo por debajo de una altura Y.
//
// Subchunk de Bedrock (clave de chunk con etiqueta 47 + índice Y):
//   versión 8/9: [8|9] [nº de capas] ([índice Y] si es 9) capa...
//   versión 1:   [1] capa
//   capa: [bits por bloque << 1 | 0] palabras uint32 LE · [tamaño de paleta int32] · paleta NBT
//   Orden de los 4096 bloques: XZY → índice = (x << 8) | (z << 4) | y.

private const val KIND_AIR = 0
private const val KIND_WATER = 1
private const val KIND_LAVA = 2
private const val KIND_SOLID = 3
private const val KIND_WATER_PLANT = 4
private const val KIND_UNKNOWN = 5

private const val STYLE_AIR = 0
private const val STYLE_WATER = 1
private const val STYLE_UNKNOWN = 2

const val NO_HEIGHT: Short = -32768
const val TILE_CHUNKS = 16

private val AIR_NAMES = setOf("air", "cave_air", "void_air", "structure_void", "barrier", "light")
private val WATER_PLANTS = Regex("^(seagrass|tall_seagrass|kelp|kelp_plant|sea_pickle|.*coral_fan|.*coral_wall_fan|.*_coral|bubble_column)$")
private val COLORS16 = listOf("white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray", "light_gray", "cyan", "purple", "blue", "brown", "green", "red", "black")
private val WOODS = listOf("oak", "spruce", "birch", "jungle", "acacia", "dark_oak")
private val COLOR_BASES = mapOf(
    "wool" to "wool", "carpet" to "carpet", "concrete" to "concrete", "concrete_powder" to "concrete_powder",
    "stained_glass" to "stained_glass", "stained_glass_pane" to "stained_glass_pane",
    "stained_hardened_clay" to "terracotta", "shulker_box" to "shulker_box",
)
private val STONE_TYPES = mapOf(
    "stone" to "stone", "granite" to "granite", "granite_smooth" to "polished_granite", "diorite" to "diorite",
    "diorite_smooth" to "polished_diorite", "andesite" to "andesite", "andesite_smooth" to "polished_andesite",
)
private val GUESSES = listOf(
    "water" to "3a7bd5", "lava|magma" to "d9691a", "leaves" to "547921", "grass|moss|vine|fern|bush|azalea" to "698940",
    "sand" to "dbcfa3", "snow|powder_snow" to "f4f8f8", "ice" to "92b8fe", "netherrack|nylium|wart" to "7a2a2a",
    "basalt|blackstone" to "3a3a40", "deepslate|tuff" to "57575a", "end_stone|purpur" to "d8d49c",
    "plank|log|wood|stem|hyphae|door|fence|stair|slab" to "9a7a4a", "dirt|mud|clay|path|farmland|podzol" to "866043",
    "copper" to "b8693e", "gold" to "f2d34a", "iron" to "d8d8d8", "diamond" to "5ad8d0", "glass" to "c0dde0",
    "brick" to "985a4a", "stone|cobble|rock|ore" to "7e7e7e",
).map { Regex(it.first) to it.second }

/** Colores y tipos de bloque (una tabla por vista: no es compartida entre hilos). */
class BlockStyles(private val colors: Map<String, String>) {
    private val index = HashMap<String, Int>()
    var color = IntArray(64)
        private set
    var kind = IntArray(64)
        private set
    private var n = 0

    init {
        add("·air", 0, KIND_AIR)
        add("·water", 0x3a7bd5, KIND_WATER)
        add("·unknown", 0x8a8a8a, KIND_UNKNOWN)
    }

    private fun add(key: String, c: Int, k: Int): Int {
        if (n == color.size) {
            color = color.copyOf(n * 2)
            kind = kind.copyOf(n * 2)
        }
        color[n] = c
        kind[n] = k
        index[key] = n
        return n++
    }

    private fun modernName(short: String, states: Map<*, *>?, v: Int?): String? {
        fun pick(list: List<String>, state: String): String? {
            var x = states?.get(state)
            if (x == null && v != null) x = list.getOrNull(v)
            if (x == "silver") x = "light_gray"
            return x as? String
        }
        COLOR_BASES[short]?.let { base -> pick(COLORS16, "color")?.let { return "${it}_$base" } }
        if (short == "planks") pick(WOODS, "wood_type")?.let { return "${it}_planks" }
        if (short == "log" || short == "log2") {
            val w = if (short == "log") pick(WOODS.subList(0, 4), "old_log_type") else pick(listOf("acacia", "dark_oak"), "new_log_type")
            if (w != null) return "${w}_log"
        }
        if (short == "leaves" || short == "leaves2") {
            val w = if (short == "leaves") pick(WOODS.subList(0, 4), "old_leaf_type") else pick(listOf("acacia", "dark_oak"), "new_leaf_type")
            if (w != null) return "${w}_leaves"
        }
        if (short == "stone") pick(STONE_TYPES.keys.toList(), "stone_type")?.let { return STONE_TYPES[it] ?: "stone" }
        if (short == "sand" && pick(listOf("normal", "red"), "sand_type") == "red") return "red_sand"
        if (short == "dirt" && pick(listOf("normal", "coarse"), "dirt_type") == "coarse") return "coarse_dirt"
        if (short == "grass") return "grass_block"
        return null
    }

    /** Estilo (color + tipo) de una entrada de paleta. */
    fun styleOf(entry: Any?): Int {
        val m = entry as? Map<*, *>
        val name = m?.get("name") as? String ?: ""
        val st = m?.get("states") as? Map<*, *>
        val v = (m?.get("val") as? Number)?.toInt()
        val sub = if (st != null) {
            (st["color"] ?: st["wood_type"] ?: st["old_log_type"] ?: st["new_log_type"] ?: st["old_leaf_type"]
                ?: st["new_leaf_type"] ?: st["stone_type"] ?: st["sand_type"] ?: st["dirt_type"] ?: "").toString()
        } else {
            v?.toString() ?: ""
        }
        val key = "$name|$sub"
        index[key]?.let { return it }
        val short = name.removePrefix("minecraft:")
        val k = when {
            name.isEmpty() || short in AIR_NAMES || short.startsWith("light_block") -> KIND_AIR
            short == "water" || short == "flowing_water" -> KIND_WATER
            short == "lava" || short == "flowing_lava" -> KIND_LAVA
            WATER_PLANTS.matches(short) -> KIND_WATER_PLANT
            else -> KIND_SOLID
        }
        var hex: String? = null
        val modern = if (name.startsWith("minecraft:")) modernName(short, st, v) else null
        if (modern != null) hex = colors["minecraft:$modern"]
        if (hex == null) hex = colors[name]
        if (hex == null) hex = GUESSES.firstOrNull { it.first.containsMatchIn(short) }?.second
        return add(key, (hex ?: "8a8a8a").toInt(16), k)
    }
}

private class Layer(val bits: Int, val words: IntArray?, val styles: IntArray, kind: IntArray) {
    val perWord = if (bits != 0) 32 / bits else 0
    val mask = if (bits == 0) 0 else if (bits == 32) -1 else (1 shl bits) - 1
    val allAir = styles.all { kind[it] == KIND_AIR }
    val single = if (bits == 0 || styles.size == 1) styles[0] else -1

    fun get(i: Int): Int {
        if (single >= 0) return single
        val w = words!![i / perWord]
        val p = (w ushr ((i % perWord) * bits)) and mask
        return if (p < styles.size) styles[p] else STYLE_AIR
    }
}

private class Sub(val unknown: Boolean, val layers: List<Layer>)

private val VALID_BITS = setOf(0, 1, 2, 3, 4, 5, 6, 8, 16)

private fun readLayer(b: ByteArray, r: IntArray, st: BlockStyles): Layer {
    val header = b[r[0]++].toInt() and 0xff
    if (header and 1 != 0) throw EngineException("capa en formato de red")
    val bits = header shr 1
    if (bits !in VALID_BITS) throw EngineException("bits por bloque no válidos: $bits")
    var words: IntArray? = null
    if (bits != 0) {
        val perWord = 32 / bits
        val n = (4096 + perWord - 1) / perWord
        if (r[0] + n * 4 > b.size) throw EngineException("subchunk truncado")
        words = IntArray(n) { i32le(b, r[0] + it * 4) }
        r[0] += n * 4
    }
    var count = 1
    if (bits != 0) {
        count = i32le(b, r[0])
        r[0] += 4
        if (count < 1 || count > 4096) throw EngineException("paleta no válida")
    }
    val nbt = NbtReader(b, r[0], b.size)
    val styles = IntArray(count) { st.styleOf(nbt.root()) }
    r[0] = nbt.pos
    return Layer(bits, words, styles, st.kind)
}

private fun decodeSub(b: ByteArray, st: BlockStyles): Sub {
    val version = b[0].toInt() and 0xff
    val r = intArrayOf(1)
    var count = 1
    if (version == 8 || version == 9) {
        count = b[r[0]++].toInt() and 0xff
        if (version == 9) r[0]++
    } else if (version != 1) {
        return Sub(true, emptyList())
    }
    val layers = ArrayList<Layer>()
    for (k in 0 until minOf(count, 2)) layers.add(readLayer(b, r, st))
    return Sub(false, layers)
}

/** Columnas de un chunk: altura, estilo y profundidad del agua (res × res). */
class Columns(res: Int) {
    val h = ShortArray(res * res) { NO_HEIGHT }
    val c = IntArray(res * res)
    val d = ByteArray(res * res)
}

/** @param slice null = desde arriba; si no, altura del corte. */
fun renderColumns(subs: Map<Int, ByteArray>, slice: Int?, res: Int, st: BlockStyles): Columns {
    val out = Columns(res)
    if (subs.isEmpty()) return out
    val n = res * res
    val step = 16 / res
    val decoded = HashMap<Int, Sub?>()
    fun sub(idx: Int): Sub? = decoded.getOrPut(idx) {
        val raw = subs[idx]
        if (raw == null) null else try {
            decodeSub(raw, st)
        } catch (_: Exception) {
            Sub(true, emptyList())
        }
    }
    val maxIdx = subs.keys.max()
    val minIdx = subs.keys.min()
    val top = if (slice != null) minOf(slice, maxIdx * 16 + 15) else maxIdx * 16 + 15
    val bottom = minIdx * 16
    val kind = st.kind
    for (col in 0 until n) {
        val x = (col % res) * step
        val z = (col / res) * step
        val base = (x shl 8) or (z shl 4)
        var waterTop = NO_HEIGHT.toInt()
        var state = 0 // corte: 0 inicio, 1 dentro de bloques, 2 en aire
        var y = top
        var found = false
        while (y >= bottom) {
            val s = sub(y shr 4)
            var style = STYLE_AIR
            var water1 = false
            if (s != null) {
                if (s.unknown) {
                    style = STYLE_UNKNOWN
                } else {
                    val l0 = s.layers[0]
                    val l1 = s.layers.getOrNull(1)
                    if (l0.allAir && (l1 == null || l1.allAir)) {
                        if (slice != null && state != 2) state = 2
                        y = (y shr 4) * 16 - 1
                        continue
                    }
                    val i = base or (y and 15)
                    style = l0.get(i)
                    if (l1 != null && !l1.allAir) water1 = kind[l1.get(i)] == KIND_WATER
                }
            }
            val k = kind[style]
            if (slice != null) {
                val empty = k == KIND_AIR && !water1
                if (state == 0) {
                    state = if (empty) 2 else 1
                } else if (state == 1) {
                    if (empty) state = 2
                } else if (!empty) {
                    out.h[col] = y.toShort()
                    out.c[col] = if (water1 && k != KIND_SOLID && k != KIND_LAVA) STYLE_WATER else style
                    found = true
                    break
                }
                y--
                continue
            }
            if (k == KIND_AIR && !water1) {
                y--
                continue
            }
            val isWater = k == KIND_WATER || (water1 && (k == KIND_AIR || k == KIND_WATER_PLANT))
            if (isWater) {
                if (waterTop == NO_HEIGHT.toInt()) waterTop = y
                y--
                continue
            }
            if (waterTop != NO_HEIGHT.toInt()) {
                out.h[col] = waterTop.toShort()
                out.c[col] = STYLE_WATER
                out.d[col] = minOf(255, waterTop - y).toByte()
            } else {
                out.h[col] = y.toShort()
                out.c[col] = style
            }
            found = true
            break
        }
        if (!found && out.h[col] == NO_HEIGHT && waterTop != NO_HEIGHT.toInt()) {
            out.h[col] = waterTop.toShort()
            out.c[col] = STYLE_WATER
            out.d[col] = 64
        }
    }
    return out
}

class Tile(val tx: Int, val tz: Int, val rgba: ByteArray)

/** Teselas RGBA de TILE_CHUNKS × TILE_CHUNKS chunks con sombreado de relieve (luz del noroeste). */
fun composeTiles(chunks: Map<Long, Columns>, slice: Boolean, res: Int, st: BlockStyles): List<Tile> {
    val px = TILE_CHUNKS * res
    val step = 16 / res
    val tiles = HashMap<Long, Tile>()
    fun key(x: Int, z: Int) = (x.toLong() shl 32) or (z.toLong() and 0xffffffffL)
    fun heightAt(cx0: Int, cz0: Int, x0: Int, z0: Int, fallback: Int): Int {
        var cx = cx0
        var cz = cz0
        var x = x0
        var z = z0
        if (x < 0) {
            cx--
            x += res
        }
        if (z < 0) {
            cz--
            z += res
        }
        val v = chunks[key(cx, cz)]?.h?.get(z * res + x) ?: NO_HEIGHT
        return if (v == NO_HEIGHT) fallback else v.toInt()
    }
    for ((k, ch) in chunks) {
        val cx = (k shr 32).toInt()
        val cz = k.toInt()
        val tx = Math.floorDiv(cx, TILE_CHUNKS)
        val tz = Math.floorDiv(cz, TILE_CHUNKS)
        val tile = tiles.getOrPut(key(tx, tz)) { Tile(tx, tz, ByteArray(px * px * 4)) }
        val ox = (cx - tx * TILE_CHUNKS) * res
        val oz = (cz - tz * TILE_CHUNKS) * res
        for (col in 0 until res * res) {
            val x = col % res
            val z = col / res
            val p = ((oz + z) * px + ox + x) * 4
            val hh = ch.h[col].toInt()
            val data = tile.rgba
            if (hh == NO_HEIGHT.toInt()) {
                if (slice) {
                    data[p] = 24
                    data[p + 1] = 12
                    data[p + 2] = 12
                    data[p + 3] = -1
                }
                continue
            }
            val style = ch.c[col]
            val rgb = st.color[style]
            val f = if (style == STYLE_WATER) {
                1.05 - minOf(ch.d[col].toInt() and 0xff, 30) / 30.0 * 0.45
            } else {
                val hn = heightAt(cx, cz, x, z - 1, hh)
                val hw = heightAt(cx, cz, x - 1, z, hh)
                val dh = (hh - hn + (hh - hw)).toDouble() / step
                1 + maxOf(-6.0, minOf(6.0, dh)) * 0.055
            }
            data[p] = clamp(((rgb shr 16) and 255) * f)
            data[p + 1] = clamp(((rgb shr 8) and 255) * f)
            data[p + 2] = clamp((rgb and 255) * f)
            data[p + 3] = -1
        }
    }
    return tiles.values.toList()
}

private fun clamp(v: Double): Byte = Math.round(maxOf(0.0, minOf(255.0, v))).toInt().toByte()

class TerrainResult(val tiles: List<Tile>, val chunks: Int, val res: Int)

/**
 * Vista satélite de una dimensión entera. slice = null (desde arriba) o la altura del corte.
 * Devuelve null si se canceló.
 */
fun renderDimension(
    files: List<SourceFile>,
    prefix: String,
    dim: Int,
    slice: Int?,
    res: Int,
    colors: Map<String, String>,
    onProgress: (Double) -> Unit,
    shouldStop: () -> Boolean,
): TerrainResult? {
    val dbPrefix = prefix + "db/"
    val dbFiles = files
        .filter { it.path.startsWith(dbPrefix) && !it.path.substring(dbPrefix.length).contains('/') }
        .map { DbFile(it.path.substring(dbPrefix.length), it.size, it) }
    val st = BlockStyles(colors)
    val keyLen = if (dim != 0) 14 else 10
    val tagPos = if (dim != 0) 12 else 8
    val want = { k: ByteArray -> k.size == keyLen && k[tagPos].toInt() == 47 && (dim == 0 || i32le(k, 8) == dim) }
    val result = HashMap<Long, Columns>()
    var groupKey = Long.MIN_VALUE
    var group = HashMap<Int, ByteArray>()
    fun flush() {
        if (groupKey != Long.MIN_VALUE && group.isNotEmpty()) {
            val cols = renderColumns(group, slice, res, st)
            val prev = result[groupKey]
            if (prev == null) {
                result[groupKey] = cols
            } else {
                // el chunk está repartido (registro y tablas): se combina columna a columna
                for (i in 0 until res * res) {
                    if (cols.h[i] > prev.h[i]) {
                        prev.h[i] = cols.h[i]
                        prev.c[i] = cols.c[i]
                        prev.d[i] = cols.d[i]
                    }
                }
            }
        }
        groupKey = Long.MIN_VALUE
        group = HashMap()
    }
    try {
        LevelDbScanner(
            dbFiles, want, null,
            onEntry = { key, value, off, len ->
                val cid = (i32le(key, 0).toLong() shl 32) or (i32le(key, 4).toLong() and 0xffffffffL)
                if (cid != groupKey) {
                    flush()
                    groupKey = cid
                }
                if (value != null) group[key[tagPos + 1].toInt()] = value.copyOfRange(off, off + len)
            },
            onProgress = { p, _ -> onProgress(p * 0.95) },
            onWarning = {},
            shouldStop = shouldStop,
        ).run()
    } catch (_: ScanStopped) {
        return null
    }
    flush()
    val tiles = composeTiles(result, slice != null, res, st)
    onProgress(1.0)
    return TerrainResult(tiles, result.size, res)
}

/** Teselas en un fichero para la página: "HLTR", nº, px, y por tesela tx, tz (int32) + RGBA. */
fun writeTiles(t: TerrainResult, out: java.io.OutputStream) {
    val px = TILE_CHUNKS * t.res
    val head = java.nio.ByteBuffer.allocate(16).order(java.nio.ByteOrder.LITTLE_ENDIAN)
    head.put("HLTR".toByteArray()).putInt(t.tiles.size).putInt(px).putInt(t.chunks)
    out.write(head.array())
    val tb = java.nio.ByteBuffer.allocate(8).order(java.nio.ByteOrder.LITTLE_ENDIAN)
    for (tile in t.tiles) {
        tb.clear()
        tb.putInt(tile.tx).putInt(tile.tz)
        out.write(tb.array())
        out.write(tile.rgba)
    }
}

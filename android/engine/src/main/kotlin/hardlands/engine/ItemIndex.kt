package hardlands.engine

import java.io.DataOutputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

// Índice de objetos en columnas, igual que js/itemindex.js (versión 3), y su
// paso a un fichero binario que la interfaz web lee con js/nativeindex.js.

class ItemExtra(
    val damage: Int,
    val name: String?,
    val ench: List<IntArray>?,
    val via: List<String>?,
    var parent: Int,
)

/** slot = casilla del contenedor o inventario (255 = sin casilla). */
class ItemInfo(val id: String, val count: Int, val damage: Int, val name: String?, val ench: List<IntArray>?, val slot: Int = 255)

class ItemBuilder {
    val ids = ArrayList<String>()
    private val idOf = HashMap<String, Int>()
    internal var id = ShortList()
    internal var count = ShortList()
    internal var loc = IntList()
    internal var slot = ByteList()
    val extra = HashMap<Int, ItemExtra>()
    val size get() = id.size

    fun add(info: ItemInfo, location: Int, via: List<String>, parent: Int): Int {
        var k = idOf[info.id]
        if (k == null) {
            k = ids.size
            if (k > 0xffff) throw EngineException("Demasiados tipos de objeto distintos.")
            ids.add(info.id)
            idOf[info.id] = k
        }
        val n = id.size
        id.add(k)
        count.add(minOf(info.count, 0xffff))
        loc.add(location)
        slot.add(info.slot)
        val inside = parent >= 0
        if (info.damage != 0 || info.name != null || info.ench != null || via.isNotEmpty() || inside) {
            extra[n] = ItemExtra(info.damage, info.name, info.ench, via.ifEmpty { null }, if (inside) parent else -1)
        }
        return n
    }

    /** Quita los montones de los sitios de `drop`. Devuelve [montones, total]. */
    fun dropLocs(drop: Set<Int>): LongArray {
        val n = id.size
        var w = 0
        var total = 0L
        val newIndex = IntArray(n) { -1 }
        val moved = HashMap<Int, ItemExtra>()
        for (r in 0 until n) {
            if (loc.data[r] in drop) {
                total += count.data[r].toInt() and 0xffff
                continue
            }
            id.data[w] = id.data[r]
            count.data[w] = count.data[r]
            loc.data[w] = loc.data[r]
            slot.data[w] = slot.data[r]
            newIndex[r] = w
            extra[r]?.let { moved[w] = it }
            w++
        }
        id.size = w
        count.size = w
        loc.size = w
        slot.size = w
        extra.clear()
        for ((k, e) in moved) {
            if (e.parent >= 0) e.parent = newIndex[e.parent]
            extra[k] = e
        }
        return longArrayOf((n - w).toLong(), total)
    }
}

const val NONE = Int.MIN_VALUE

class LocExtra(val label: String?, val player: String?, val section: String?)

class PlaceBuilder {
    val types = ArrayList<String>()
    private val typeOf = HashMap<String, Int>()
    internal val kind = ByteList()
    internal val type = IntList()
    internal val dim = ByteList()
    internal val x = IntList()
    internal val y = IntList()
    internal val z = IntList()
    val extra = HashMap<Int, LocExtra>()
    val size get() = kind.size

    private fun coord(v: Double?): Int =
        if (v == null || v.isNaN() || v.isInfinite()) NONE else maxOf(-2147483647.0, minOf(2147483647.0, Math.floor(v))).toInt()

    /** kind: 0 contenedor, 1 entidad, 2 jugador. */
    fun add(kind: Int, type: String, dim: Int, x: Double?, y: Double?, z: Double?, label: String? = null, player: String? = null, section: String? = null): Int {
        val n = this.kind.size
        this.kind.add(kind)
        var k = typeOf[type]
        if (k == null) {
            k = types.size
            types.add(type)
            typeOf[type] = k
        }
        this.type.add(k)
        this.dim.add(dim)
        this.x.add(coord(x))
        this.y.add(coord(y))
        this.z.add(coord(z))
        if (kind == 2) extra[n] = LocExtra(null, player, section)
        else if (!label.isNullOrEmpty()) extra[n] = LocExtra(label, null, null)
        return n
    }

    fun setDim(i: Int, d: Int) {
        dim.data[i] = d.toByte()
    }
}

class Area(val x: Int, val z: Int, val r: Int, val dim: Int, val fromX: Int? = null, val fromZ: Int? = null, val fromR: Int? = null) {
    init {
        if (r < 1 || r > MAX_RADIUS) throw EngineException("El radio debe estar entre 1 y $MAX_RADIUS bloques.")
        if (dim !in 0..2) throw EngineException("Dimensión no válida.")
    }

    companion object {
        const val MAX_RADIUS = 8000
    }
}

class Player(val id: String, val local: Boolean, val dim: Int, val x: Double?, val y: Double?, val z: Double?) {
    var stacks = 0
    var total = 0L
    /** Identificadores de la cuenta (de la clave player_<id>), para reconocer el XUID. */
    var xuids: List<String>? = null
}

class Stats {
    var containers = 0
    var entities = 0
    var players = 0
    var lootChests = 0
    var stacks = 0L
    var total = 0L
    var errors = 0
}

class WorldIndex(
    val entities: Boolean,
    val worldName: String,
    val area: Area?,
    val scannedAt: Long,
    val items: ItemBuilder,
    val places: PlaceBuilder,
    val players: List<Player>,
    val stats: Stats,
    val warnings: List<String>,
    var timing: String = "",
) {
    /**
     * Fichero binario: "HLIX", versión del formato, longitud de la cabecera
     * JSON, la cabecera y luego las columnas (little-endian, cada una alineada a 8).
     */
    fun write(out: OutputStream) {
        val n = items.size
        val m = places.size
        // via: listas de contenedores repetidas → tabla común
        val viaIndex = HashMap<List<String>, Int>()
        val vias = ArrayList<List<String>>()
        val metas = ArrayList<ItemExtra>()
        val keys = items.extra.keys.sorted()
        val xi = IntArray(keys.size)
        val xd = IntArray(keys.size)
        val xp = IntArray(keys.size)
        val xv = IntArray(keys.size)
        val xm = IntArray(keys.size)
        for ((j, k) in keys.withIndex()) {
            val e = items.extra[k]!!
            xi[j] = k
            xd[j] = e.damage
            xp[j] = e.parent
            xv[j] = e.via?.let { v -> viaIndex.getOrPut(v) { vias.add(v); vias.size - 1 } } ?: -1
            xm[j] = if (e.name != null || e.ench != null) { metas.add(e); metas.size - 1 } else -1
        }

        val j = Json()
        j.obj {
            j.key("version").num(3)
            j.key("entities").bool(entities)
            j.key("worldName").str(worldName)
            j.key("area")
            if (area == null) j.nul() else j.obj {
                j.key("x").num(area.x); j.key("z").num(area.z); j.key("r").num(area.r); j.key("dim").num(area.dim)
                if (area.fromX != null && area.fromZ != null && area.fromR != null) {
                    j.key("from").obj { j.key("x").num(area.fromX); j.key("z").num(area.fromZ); j.key("r").num(area.fromR) }
                }
            }
            j.key("scannedAt").num(scannedAt)
            j.key("players").arr(players) { p ->
                j.obj {
                    j.key("id").str(p.id)
                    j.key("local").bool(p.local)
                    j.key("dim").num(p.dim)
                    if (p.x != null) j.key("x").numD(p.x)
                    if (p.y != null) j.key("y").numD(p.y)
                    if (p.z != null) j.key("z").numD(p.z)
                    j.key("stacks").num(p.stacks)
                    j.key("total").num(p.total)
                    p.xuids?.let { ids -> j.key("xuids").arr(ids) { j.str(it) } }
                }
            }
            j.key("stats").obj {
                j.key("containers").num(stats.containers)
                j.key("entities").num(stats.entities)
                j.key("players").num(stats.players)
                j.key("lootChests").num(stats.lootChests)
                j.key("stacks").num(stats.stacks)
                j.key("total").num(stats.total)
                j.key("errors").num(stats.errors)
            }
            j.key("warnings").arr(warnings) { j.str(it) }
            j.key("timing").obj { j.key("text").str(timing) }
            j.key("ids").arr(items.ids) { j.str(it) }
            j.key("types").arr(places.types) { j.str(it) }
            j.key("nItems").num(n)
            j.key("nLocs").num(m)
            j.key("nExtra").num(keys.size)
            j.key("vias").arr(vias) { v -> j.arr(v) { j.str(it) } }
            j.key("metas").arr(metas) { e ->
                j.obj {
                    if (e.name != null) j.key("name").str(e.name)
                    if (e.ench != null) j.key("ench").arr(e.ench) { p -> j.arr(p.toList()) { j.num(it) } }
                }
            }
            j.key("locExtra").arr(places.extra.keys.sorted()) { k ->
                val e = places.extra[k]!!
                j.arr(listOf(0)) {
                    j.num(k)
                    j.obj {
                        if (e.player != null) {
                            j.key("player").str(e.player)
                            j.key("section").str(e.section ?: "Inventory")
                        } else if (e.label != null) {
                            j.key("label").str(e.label)
                        }
                    }
                }
            }
        }
        val header = j.toString().toByteArray(Charsets.UTF_8)

        val d = DataOutputStream(out.buffered(1 shl 16))
        var written = 0L
        fun raw(b: ByteArray) {
            d.write(b)
            written += b.size
        }
        fun pad() {
            while (written % 8 != 0L) {
                d.write(0)
                written++
            }
        }
        val head = ByteBuffer.allocate(12).order(ByteOrder.LITTLE_ENDIAN)
        head.put("HLIX".toByteArray(Charsets.US_ASCII)).putInt(2).putInt(header.size)
        raw(head.array())
        raw(header)
        pad()
        fun shorts(a: ShortArray, len: Int) {
            val bb = ByteBuffer.allocate(len * 2).order(ByteOrder.LITTLE_ENDIAN)
            bb.asShortBuffer().put(a, 0, len)
            raw(bb.array())
            pad()
        }
        fun ints(a: IntArray, len: Int) {
            val bb = ByteBuffer.allocate(len * 4).order(ByteOrder.LITTLE_ENDIAN)
            bb.asIntBuffer().put(a, 0, len)
            raw(bb.array())
            pad()
        }
        fun bytes(a: ByteArray, len: Int) {
            d.write(a, 0, len)
            written += len
            pad()
        }
        shorts(items.id.data, n)
        shorts(items.count.data, n)
        ints(items.loc.data, n)
        bytes(places.kind.data, m)
        ints(places.type.data, m)
        bytes(places.dim.data, m)
        ints(places.x.data, m)
        ints(places.y.data, m)
        ints(places.z.data, m)
        for (col in arrayOf(xi, xd, xp, xv, xm)) ints(col, col.size)
        bytes(items.slot.data, n) // formato 2: casilla de cada montón
        d.flush()
    }
}

/** JSON mínimo (sin dependencias). */
internal class Json {
    private val sb = StringBuilder()
    private val first = ArrayList<Boolean>()

    private fun sep() {
        if (first.isEmpty()) return
        if (first[first.size - 1]) first[first.size - 1] = false else sb.append(',')
    }

    private var afterKey = false

    private fun value() {
        if (afterKey) afterKey = false else sep()
    }

    fun obj(body: () -> Unit): Json {
        value()
        sb.append('{')
        first.add(true)
        body()
        first.removeAt(first.size - 1)
        sb.append('}')
        return this
    }

    fun <T> arr(list: List<T>, each: (T) -> Unit): Json {
        value()
        sb.append('[')
        first.add(true)
        for (x in list) each(x)
        first.removeAt(first.size - 1)
        sb.append(']')
        return this
    }

    fun key(k: String): Json {
        sep()
        quote(k)
        sb.append(':')
        afterKey = true
        return this
    }

    fun str(s: String): Json {
        value()
        quote(s)
        return this
    }

    fun num(v: Number): Json {
        value()
        sb.append(v.toString())
        return this
    }

    /** Número como lo escribiría JSON.stringify (enteros sin ".0"). */
    fun numD(v: Double): Json {
        value()
        if (v == Math.rint(v) && Math.abs(v) < 9e15) sb.append(v.toLong().toString()) else sb.append(v.toString())
        return this
    }

    fun bool(v: Boolean): Json {
        value()
        sb.append(if (v) "true" else "false")
        return this
    }

    fun nul(): Json {
        value()
        sb.append("null")
        return this
    }

    private fun quote(s: String) {
        sb.append('"')
        for (c in s) {
            when {
                c == '"' -> sb.append("\\\"")
                c == '\\' -> sb.append("\\\\")
                c == '\n' -> sb.append("\\n")
                c == '\r' -> sb.append("\\r")
                c == '\t' -> sb.append("\\t")
                c < ' ' || c == ' ' || c == ' ' -> sb.append(String.format("\\u%04x", c.code))
                else -> sb.append(c)
            }
        }
        sb.append('"')
    }

    override fun toString() = sb.toString()
}

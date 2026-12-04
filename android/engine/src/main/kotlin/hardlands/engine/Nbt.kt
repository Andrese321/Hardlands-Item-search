package hardlands.engine

// Lector de NBT "little-endian" (el de Minecraft Bedrock), como js/nbt.js:
//   compound → LinkedHashMap, list → ArrayList, números → Byte/Short/Int/Long/Float/Double.
// Los arrays de números (byte/int/long array) no tienen objetos dentro: se
// saltan y quedan como NbtArray para no gastar memoria.

object NbtArray

internal class NbtReader(private val b: ByteArray, var pos: Int, private val end: Int) {
    val remaining get() = end - pos

    private fun need(n: Int) {
        if (pos + n > end) throw EngineException("NBT: datos truncados")
    }

    fun u8(): Int {
        need(1)
        return b[pos++].toInt() and 0xff
    }

    private fun i16(): Short {
        need(2)
        val v = (b[pos].toInt() and 0xff) or (b[pos + 1].toInt() shl 8)
        pos += 2
        return v.toShort()
    }

    private fun i32(): Int {
        need(4)
        val v = i32le(b, pos)
        pos += 4
        return v
    }

    private fun i64(): Long {
        need(8)
        val v = u64le(b, pos)
        pos += 8
        return v
    }

    fun string(): String {
        need(2)
        val len = u16le(b, pos)
        pos += 2
        if (pos + len > end) throw EngineException("NBT: cadena fuera de rango")
        val s = if (len == 0) "" else String(b, pos, len, Charsets.UTF_8)
        pos += len
        return s
    }

    private fun count(): Int {
        val n = i32()
        if (n < 0) return 0
        if (n > remaining) throw EngineException("NBT: tamaño de lista no válido")
        return n
    }

    fun payload(type: Int, depth: Int): Any? {
        if (depth > 512) throw EngineException("NBT: anidamiento demasiado profundo")
        return when (type) {
            1 -> {
                need(1)
                b[pos++]
            }
            2 -> i16()
            3 -> i32()
            4 -> i64()
            5 -> java.lang.Float.intBitsToFloat(i32())
            6 -> java.lang.Double.longBitsToDouble(i64())
            7 -> {
                val n = count()
                need(n)
                pos += n
                NbtArray
            }
            8 -> string()
            9 -> {
                val itemType = u8()
                val n = count()
                val out = ArrayList<Any?>(minOf(n, 1024))
                for (i in 0 until n) out.add(payload(itemType, depth + 1))
                out
            }
            10 -> {
                val obj = LinkedHashMap<String, Any?>()
                while (true) {
                    val t = u8()
                    if (t == 0) break
                    val name = string()
                    obj[name] = payload(t, depth + 1)
                }
                obj
            }
            11 -> {
                val n = count()
                need(n * 4)
                pos += n * 4
                NbtArray
            }
            12 -> {
                val n = count()
                need(n * 8)
                pos += n * 8
                NbtArray
            }
            else -> throw EngineException("NBT: tipo de etiqueta desconocido $type")
        }
    }

    /** Etiqueta raíz con nombre (normalmente un compound sin nombre). null si es TAG_End. */
    fun root(): Any? {
        val type = u8()
        if (type == 0) return null
        string()
        return payload(type, 0)
    }
}

fun readNbt(b: ByteArray, off: Int = 0, len: Int = b.size - off): Any? = NbtReader(b, off, off + len).root()

/** Varios NBT raíz seguidos (así guarda Bedrock los cofres de un chunk). */
fun readNbtList(b: ByteArray, off: Int = 0, len: Int = b.size - off): List<Any?> {
    val r = NbtReader(b, off, off + len)
    val out = ArrayList<Any?>()
    while (r.remaining > 0) {
        val v = r.root() ?: break
        out.add(v)
    }
    return out
}

package hardlands.engine

// Utilidades de bytes (todo little-endian, como Minecraft Bedrock y LevelDB).

internal fun u8(b: ByteArray, p: Int): Int = b[p].toInt() and 0xff

internal fun i32le(b: ByteArray, p: Int): Int =
    (b[p].toInt() and 0xff) or ((b[p + 1].toInt() and 0xff) shl 8) or
        ((b[p + 2].toInt() and 0xff) shl 16) or ((b[p + 3].toInt() and 0xff) shl 24)

internal fun u32le(b: ByteArray, p: Int): Long = i32le(b, p).toLong() and 0xffffffffL

internal fun u16le(b: ByteArray, p: Int): Int = (b[p].toInt() and 0xff) or ((b[p + 1].toInt() and 0xff) shl 8)

internal fun u64le(b: ByteArray, p: Int): Long = u32le(b, p) or (u32le(b, p + 4) shl 32)

/** Orden de LevelDB: byte a byte, sin signo. */
internal fun compareBytes(a: ByteArray, b: ByteArray): Int {
    val n = minOf(a.size, b.size)
    for (i in 0 until n) {
        val d = (a[i].toInt() and 0xff) - (b[i].toInt() and 0xff)
        if (d != 0) return d
    }
    return a.size - b.size
}

/** Compara a[aOff, aOff+aLen) con b. */
internal fun compareBytes(a: ByteArray, aOff: Int, aLen: Int, b: ByteArray): Int {
    val n = minOf(aLen, b.size)
    for (i in 0 until n) {
        val d = (a[aOff + i].toInt() and 0xff) - (b[i].toInt() and 0xff)
        if (d != 0) return d
    }
    return aLen - b.size
}

internal fun startsWith(key: ByteArray, prefix: ByteArray): Boolean {
    if (key.size < prefix.size) return false
    for (i in prefix.indices) if (key[i] != prefix[i]) return false
    return true
}

internal fun ascii(s: String): ByteArray = ByteArray(s.length) { s[it].code.toByte() }

/** Clave como texto (un carácter por byte, igual que keyToString en JS). */
internal fun latin1(b: ByteArray): String {
    val c = CharArray(b.size) { (b[it].toInt() and 0xff).toChar() }
    return String(c)
}

class Varint {
    var value = 0L
    var pos = 0
}

/** Lee un varint de LevelDB; deja el valor y la posición siguiente en `out`. */
internal fun readVarint(b: ByteArray, start: Int, end: Int, out: Varint): Varint {
    var result = 0L
    var shift = 0
    var p = start
    for (i in 0 until 10) {
        if (p >= end) throw EngineException("LevelDB: varint truncado")
        val x = b[p++].toInt() and 0xff
        result = result or ((x and 0x7f).toLong() shl shift)
        if (x < 0x80) {
            out.value = result
            out.pos = p
            return out
        }
        shift += 7
    }
    throw EngineException("LevelDB: varint no válido")
}

class EngineException(message: String) : Exception(message)

/** Lista creciente de bytes. */
internal class ByteList(cap: Int = 1024) {
    var data = ByteArray(cap)
    var size = 0
    fun add(v: Int) {
        if (size == data.size) data = data.copyOf(data.size * 2)
        data[size++] = v.toByte()
    }
    fun toArray(): ByteArray = data.copyOf(size)
}

internal class ShortList(cap: Int = 1024) {
    var data = ShortArray(cap)
    var size = 0
    fun add(v: Int) {
        if (size == data.size) data = data.copyOf(data.size * 2)
        data[size++] = v.toShort()
    }
}

internal class IntList(cap: Int = 1024) {
    var data = IntArray(cap)
    var size = 0
    fun add(v: Int) {
        if (size == data.size) data = data.copyOf(data.size * 2)
        data[size++] = v
    }
    operator fun get(i: Int) = data[i]
    operator fun set(i: Int, v: Int) {
        data[i] = v
    }
}

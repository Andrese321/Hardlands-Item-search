package hardlands.engine

/**
 * Tabla de claves (bytes) → número. Solo guarda una huella de 64 bits de cada
 * clave (16 bytes por clave en total), no la clave: con millones de claves no
 * llena la memoria. Dos claves distintas con la misma huella son prácticamente
 * imposibles.
 */
internal class KeyTable {
    private var cap = 1 shl 16
    private var hashes = LongArray(cap)
    private var values = LongArray(cap)
    var size = 0
        private set

    private fun hash(key: ByteArray, off: Int = 0, len: Int = key.size): Long {
        var h = -0x340d631b7bdddcdbL // FNV-1a 64
        for (i in off until off + len) {
            h = h xor (key[i].toLong() and 0xff)
            h *= 0x100000001b3L
        }
        h = h xor (len.toLong() shl 56)
        // mezcla final (murmur3)
        h = h xor (h ushr 33)
        h *= -0xae502812aa7333L
        h = h xor (h ushr 33)
        h *= -0x3b314601e57a13adL
        h = h xor (h ushr 33)
        return if (h == 0L) 1L else h
    }

    private fun slot(h: Long): Int {
        var i = (h xor (h ushr 32)).toInt() and (cap - 1)
        while (true) {
            val x = hashes[i]
            if (x == h || x == 0L) return i
            i = (i + 1) and (cap - 1)
        }
    }

    private fun grow() {
        val oh = hashes
        val ov = values
        cap *= 2
        hashes = LongArray(cap)
        values = LongArray(cap)
        for (j in oh.indices) {
            val h = oh[j]
            if (h == 0L) continue
            val i = slot(h)
            hashes[i] = h
            values[i] = ov[j]
        }
    }

    private fun insert(i: Int, h: Long, v: Long) {
        hashes[i] = h
        values[i] = v
        if (++size * 4 > cap * 3) grow()
    }

    /** Valor de la clave o null. */
    fun get(key: ByteArray, off: Int = 0, len: Int = key.size): Long? {
        val i = slot(hash(key, off, len))
        return if (hashes[i] == 0L) null else values[i]
    }

    fun set(key: ByteArray, v: Long, off: Int = 0, len: Int = key.size) {
        val h = hash(key, off, len)
        val i = slot(h)
        if (hashes[i] == 0L) insert(i, h, v) else values[i] = v
    }

    /** Añade la clave; true si no estaba. */
    fun add(key: ByteArray): Boolean {
        val h = hash(key)
        val i = slot(h)
        if (hashes[i] != 0L) return false
        insert(i, h, 0)
        return true
    }

    fun clear() {
        cap = 1 shl 16
        hashes = LongArray(cap)
        values = LongArray(cap)
        size = 0
    }
}

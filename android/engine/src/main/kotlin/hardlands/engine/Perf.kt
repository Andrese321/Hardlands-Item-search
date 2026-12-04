package hardlands.engine

/** Cuánto tiempo se va en cada fase (se muestra al terminar, como en la web). */
object Perf {
    const val READ = 0
    const val ZIP = 1
    const val LOGS = 2
    const val TABLES = 3
    const val ITEMS = 4
    private val LABELS = arrayOf(
        "leer el archivo", "descomprimir el zip", "leer los .log", "leer la base de datos", "sacar los objetos",
    )
    private val ns = LongArray(LABELS.size)
    private val bytes = LongArray(LABELS.size)
    private var start = System.nanoTime()

    @Synchronized fun reset() {
        ns.fill(0)
        bytes.fill(0)
        start = System.nanoTime()
    }

    @Synchronized fun add(phase: Int, t: Long, n: Long) {
        ns[phase] += t
        bytes[phase] += n
    }

    fun now(): Long = System.nanoTime()

    private fun dur(nanos: Long): String {
        val s = nanos / 1e9
        return when {
            s < 1 -> "${(s * 1000).toLong()} ms"
            s < 60 -> String.format(java.util.Locale.ROOT, "%.1f s", s).replace('.', ',')
            else -> "${(s / 60).toLong()} min ${(s % 60).toLong()} s"
        }
    }

    /** Tiempo acumulado de una fase (para medir otras sin contarla). */
    @Synchronized fun time(phase: Int): Long = ns[phase]

    /** "1 min 2 s en total: leer el archivo 20 s (8,5 MB/s) · …" */
    @Synchronized fun text(): String {
        val total = System.nanoTime() - start
        val parts = ArrayList<String>()
        var accounted = 0L
        for (i in LABELS.indices) {
            val t = ns[i]
            accounted += t
            if (t < 50_000_000L) continue
            var s = "${LABELS[i]} ${dur(t)}"
            if (bytes[i] > 0) {
                val mbs = bytes[i] / 1048576.0 / (t / 1e9)
                s += " (" + String.format(java.util.Locale.ROOT, "%.1f", mbs).replace('.', ',') + " MB/s)"
            }
            parts.add(s)
        }
        val rest = total - accounted
        if (rest >= 50_000_000L) parts.add("otros ${dur(rest)}")
        return "${dur(total)} en total: " + parts.joinToString(" · ")
    }
}

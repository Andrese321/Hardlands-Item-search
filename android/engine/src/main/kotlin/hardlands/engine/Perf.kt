package hardlands.engine

/**
 * Cuánto tiempo se va en cada fase (se muestra al terminar, como en la web).
 * Lo que hacen los hilos de trabajo (leer y descomprimir tablas a la vez) se
 * cuenta aparte: es tiempo sumado de varios núcleos, no tiempo de reloj.
 */
object Perf {
    const val READ = 0
    const val ZIP = 1
    const val LOGS = 2
    const val TABLES = 3
    const val ITEMS = 4
    const val INFLATE = 5
    const val WAIT = 6
    const val TAR = 7
    private val LABELS = arrayOf(
        "leer el archivo", "descomprimir el zip", "leer los .log", "leer la base de datos", "sacar los objetos",
        "descomprimir la base de datos", "esperar a las tablas", "descomprimir el .tar.gz",
    )
    private val ns = LongArray(LABELS.size)
    private val bytes = LongArray(LABELS.size)
    private val parNs = LongArray(LABELS.size)
    private val parBytes = LongArray(LABELS.size)
    private var start = System.nanoTime()
    @Volatile private var main: Thread? = null

    /** Hilos de trabajo para leer y descomprimir tablas a la vez. */
    val threads: Int = (Runtime.getRuntime().availableProcessors() - 1).coerceIn(1, 6)

    @Synchronized fun reset() {
        ns.fill(0)
        bytes.fill(0)
        parNs.fill(0)
        parBytes.fill(0)
        start = System.nanoTime()
        main = Thread.currentThread()
    }

    @Synchronized fun add(phase: Int, t: Long, n: Long) {
        val m = main
        if (m == null || Thread.currentThread() === m) {
            ns[phase] += t
            bytes[phase] += n
        } else {
            parNs[phase] += t
            parBytes[phase] += n
        }
    }

    fun now(): Long = System.nanoTime()

    /** Tiempo acumulado de una fase en el hilo principal (para medir otras sin contarla). */
    @Synchronized fun time(phase: Int): Long = ns[phase]

    private fun dur(nanos: Long): String {
        val s = nanos / 1e9
        return when {
            s < 1 -> "${(s * 1000).toLong()} ms"
            s < 60 -> String.format(java.util.Locale.ROOT, "%.1f s", s).replace('.', ',')
            else -> "${(s / 60).toLong()} min ${(s % 60).toLong()} s"
        }
    }

    private fun mbs(b: Long, t: Long): String =
        " (" + String.format(java.util.Locale.ROOT, "%.1f", b / 1048576.0 / (t / 1e9)).replace('.', ',') + " MB/s)"

    /** "1 min 2 s en total: leer el archivo 20 s (8,5 MB/s) · … · en paralelo (6 hilos): …" */
    @Synchronized fun text(): String {
        val total = System.nanoTime() - start
        val parts = ArrayList<String>()
        var accounted = 0L
        for (i in LABELS.indices) {
            val t = ns[i]
            accounted += t
            if (t < 50_000_000L) continue
            parts.add("${LABELS[i]} ${dur(t)}" + if (bytes[i] > 0) mbs(bytes[i], t) else "")
        }
        val rest = total - accounted
        if (rest >= 50_000_000L) parts.add("otros ${dur(rest)}")
        val par = LABELS.indices.filter { parNs[it] >= 50_000_000L }.map { i ->
            "${LABELS[i]} ${dur(parNs[i])}" + if (parBytes[i] > 0) mbs(parBytes[i], parNs[i]) else ""
        }
        val tail = if (par.isEmpty()) "" else " · a la vez en $threads hilos (tiempo sumado): " + par.joinToString(", ")
        return "${dur(total)} en total: " + parts.joinToString(" · ") + tail
    }
}

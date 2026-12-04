package hardlands.engine

import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Un ZIP que ya está en memoria (un paquete dentro de otro ZIP). */
class BytesAccess(private val b: ByteArray) : RandomAccess {
    override val size: Long = b.size.toLong()
    override fun readFully(pos: Long, dst: ByteArray, off: Int, len: Int) {
        if (pos < 0 || pos + len > b.size) throw EngineException("Lectura fuera del archivo.")
        System.arraycopy(b, pos.toInt(), dst, off, len)
    }
}

/**
 * Saca del paquete de recursos oficial de Minecraft (el .zip que elige el
 * usuario) solo las imágenes que hacen falta para los iconos y las guarda en
 * un archivo pequeño que lee la página:
 *   "HLPK", formato (u32), longitud de la cabecera JSON (u32), cabecera
 *   {name, root, files: [[ruta, ext, desde, bytes]…]} y después las imágenes.
 * Las imágenes no salen nunca del móvil.
 */
object TexturePack {
    /** Rutas de imagen (sin extensión) que aparecen en data/item_icons.json. */
    fun pathsFromIconMap(json: String): Set<String> =
        Regex("\"(textures/[^\"]+)\"").findAll(json).map { it.groupValues[1] }.toCollection(LinkedHashSet())

    class Result(val found: Int, val wanted: Int, val root: String)

    fun extract(
        files: List<SourceFile>,
        wanted: Set<String>,
        name: String,
        out: OutputStream,
        status: (String) -> Unit = {},
        depth: Int = 0,
    ): Result {
        val byPath = HashMap<String, SourceFile>(files.size * 2)
        for (f in files) byPath[f.path.replace('\\', '/')] = f
        // raíz del paquete: la carpeta que contiene textures/ con más imágenes de las que hacen falta
        val roots = LinkedHashSet<String>()
        for (p in byPath.keys) {
            val i = p.indexOf("textures/")
            if (i >= 0 && (i == 0 || p[i - 1] == '/')) roots.add(p.substring(0, i))
        }
        fun hits(root: String) = wanted.count { byPath.containsKey("$root$it.png") || byPath.containsKey("$root$it.tga") }
        var best = ""
        var bestHits = -1
        for (r in roots) {
            val h = hits(r) * 4 + (if (r.contains("resource_pack")) 1 else 0) - (if (r.contains("behavior")) 2 else 0)
            if (h > bestHits) {
                bestHits = h
                best = r
            }
        }
        val n = if (bestHits < 0) 0 else hits(best)
        if (n < 50 && depth == 0) {
            // el paquete puede venir dentro de otro ZIP (p. ej. resource_pack.zip dentro del zip descargado)
            val inner = files.filter {
                val l = it.path.lowercase()
                (l.endsWith(".zip") || l.endsWith(".mcpack")) && !l.contains("behavior") && it.size in 1..900_000_000
            }.sortedByDescending { (if (it.path.lowercase().contains("resource")) 1L shl 40 else 0L) + it.size }
            for (f in inner.take(3)) {
                status("Abriendo ${f.path.substringAfterLast('/')}…")
                val sub = try {
                    ZipArchive(BytesAccess(f.readAll())).files()
                } catch (_: EngineException) {
                    continue
                }
                val buf = java.io.ByteArrayOutputStream()
                val r = extract(sub, wanted, name, buf, status, depth + 1)
                if (r.found >= 50) {
                    buf.writeTo(out)
                    return r
                }
            }
        }
        if (n < 50) {
            throw EngineException(
                "Este archivo no parece el paquete de recursos de Minecraft Bedrock: no tiene las texturas " +
                    "de los objetos (carpeta textures/items y textures/blocks).",
            )
        }
        status("Copiando $n imágenes…")
        val list = ArrayList<Triple<String, String, ByteArray>>()
        for (p in wanted) {
            val ext = if (byPath.containsKey("$best$p.png")) "png" else if (byPath.containsKey("$best$p.tga")) "tga" else continue
            val data = try {
                byPath.getValue("$best$p.$ext").readAll()
            } catch (_: EngineException) {
                continue
            }
            list.add(Triple(p, ext, data))
        }
        val json = Json()
        var off = 0L
        json.obj {
            json.key("name").str(name)
            json.key("root").str(best)
            json.key("files").arr(list) { (p, ext, data) ->
                json.arr(listOf(0)) {
                    json.str(p).str(ext).num(off).num(data.size)
                }
                off += data.size
            }
        }
        val header = json.toString().toByteArray(Charsets.UTF_8)
        val head = ByteBuffer.allocate(12).order(ByteOrder.LITTLE_ENDIAN)
        head.put("HLPK".toByteArray(Charsets.US_ASCII)).putInt(1).putInt(header.size)
        out.write(head.array())
        out.write(header)
        for ((_, _, data) in list) out.write(data)
        return Result(list.size, wanted.size, best)
    }
}

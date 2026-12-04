package hardlands.app

import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import hardlands.engine.Area
import hardlands.engine.ChannelAccess
import hardlands.engine.EngineException
import hardlands.engine.Perf
import hardlands.engine.ScanListener
import hardlands.engine.ScanStopped
import hardlands.engine.SourceFile
import hardlands.engine.TarArchive
import hardlands.engine.CountingStream
import hardlands.engine.folderFiles
import hardlands.engine.TexturePack
import hardlands.engine.ZipArchive
import hardlands.engine.findWorlds
import hardlands.engine.scanWorld
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.nio.ByteBuffer
import java.util.concurrent.Executors

/**
 * La interfaz es la página web del buscador (copiada en la app); lo que la web
 * hace lento en el móvil (leer y descomprimir el mundo) lo hace aquí el motor
 * nativo, que deja el índice en files/native/index.bin para la página.
 */
class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    private val worker = Executors.newSingleThreadExecutor()

    @Volatile private var cancelled = false
    private var options = JSONObject()
    private var files: List<SourceFile>? = null
    private var openFd: ParcelFileDescriptor? = null
    private var extractedDir: File? = null // mundo sacado de un .tar.gz (se borra al terminar)

    private val pickFile = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> picked(uri, false) }
    private val pickFolder = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri -> picked(uri, true) }
    private val pickPack = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> pickedPack(uri) }
    private val pickTextFile = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> pickedText(uri) }
    private var textPurpose = ""

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        web = WebView(this)
        setContentView(web)
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)

        val nativeDir = File(filesDir, "native").apply { mkdirs() }
        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .addPathHandler("/native/", WebViewAssetLoader.InternalStoragePathHandler(this, nativeDir))
            .build()
        web.webViewClient = object : WebViewClientCompat() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                loader.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.url.host == HOST) return false
                // enlaces de fuera (la web con las otras herramientas…): al navegador
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, request.url))
                } catch (_: Exception) {
                }
                return true
            }
        }
        with(web.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
        }
        web.addJavascriptInterface(Bridge(), "HardlandsNative")
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack()) {
                    web.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })
        // restos de un .tar.gz descomprimido si la app se cerró a medias
        worker.execute { File(cacheDir, TAR_DIR).deleteRecursively() }
        if (savedInstanceState == null) web.loadUrl("https://$HOST/assets/web/index.html")
        else web.restoreState(savedInstanceState)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onDestroy() {
        cancelled = true
        closeSource()
        web.destroy()
        super.onDestroy()
    }

    // ------------------------------------------------------------ puente con la página

    inner class Bridge {
        @JavascriptInterface
        fun version(): String = BuildConfig.VERSION_NAME

        /** kind = "zip" o "folder"; opts = {"area": {...}|null, "entities": bool} */
        @JavascriptInterface
        fun open(kind: String, opts: String) {
            runOnUiThread {
                options = try {
                    JSONObject(opts)
                } catch (_: Exception) {
                    JSONObject()
                }
                try {
                    if (kind == "folder") pickFolder.launch(null) else pickFile.launch(arrayOf("*/*"))
                } catch (e: Exception) {
                    send(JSONObject().put("type", "error").put("message", "No se pudo abrir el selector de archivos: ${e.message}"))
                }
            }
        }

        /** Escanear el mundo `prefix` (cuando el archivo tiene varios). */
        @JavascriptInterface
        fun scan(prefix: String) {
            worker.execute { runScan(prefix) }
        }

        @JavascriptInterface
        fun cancel() {
            cancelled = true
        }

        /** Elegir un archivo de texto (p. ej. xuids.txt con «XUID: gamertag»); llega como evento text-file. */
        @JavascriptInterface
        fun pickText(purpose: String) {
            runOnUiThread {
                textPurpose = purpose
                try {
                    pickTextFile.launch(arrayOf("text/*", "application/octet-stream", "*/*"))
                } catch (e: Exception) {
                    send(JSONObject().put("type", "text-error").put("message", "No se pudo abrir el selector de archivos: ${e.message}"))
                }
            }
        }

        /** Elegir el paquete de recursos oficial (.zip/.mcpack) para sacar las texturas de los iconos. */
        @JavascriptInterface
        fun importPack() {
            runOnUiThread {
                try {
                    pickPack.launch(arrayOf("*/*"))
                } catch (e: Exception) {
                    send(JSONObject().put("type", "pack-error").put("message", "No se pudo abrir el selector de archivos: ${e.message}"))
                }
            }
        }
    }

    private fun send(msg: JSONObject) {
        val js = "window.hlNativeEvent && window.hlNativeEvent(${msg})"
        runOnUiThread { web.evaluateJavascript(js, null) }
    }

    private fun status(text: String) = send(JSONObject().put("type", "status").put("text", text))

    private fun fail(message: String) {
        closeSource()
        send(JSONObject().put("type", "error").put("message", message))
    }

    // ------------------------------------------------------------ abrir el mundo

    private fun picked(uri: Uri?, folder: Boolean) {
        if (uri == null) {
            send(JSONObject().put("type", "cancelled"))
            return
        }
        cancelled = false
        worker.execute {
            try {
                Perf.reset()
                closeSource()
                status("Abriendo archivo…")
                val list = if (folder) treeFiles(uri) else zipFiles(uri)
                files = list
                val worlds = findWorlds(list.map { it.path })
                when {
                    worlds.isEmpty() -> fail(
                        "No se encontró ningún mundo. El archivo debe contener la carpeta \"db\" del mundo " +
                            "(un .mcworld, el .zip de una copia de seguridad o la carpeta del mundo).",
                    )
                    worlds.size == 1 -> runScan(worlds[0])
                    else -> send(JSONObject().put("type", "choose").put("worlds", JSONArray(worlds)))
                }
            } catch (e: ScanStopped) {
                closeSource()
                send(JSONObject().put("type", "cancelled"))
            } catch (e: EngineException) {
                fail(e.message ?: "Error")
            } catch (e: OutOfMemoryError) {
                fail("El móvil se quedó sin memoria al abrir el archivo.")
            } catch (e: Exception) {
                fail("No se pudo abrir: ${e.message ?: e.javaClass.simpleName}")
            }
        }
    }

    private fun displayName(uri: Uri): String = try {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        } ?: ""
    } catch (_: Exception) {
        ""
    }

    private fun zipFiles(uri: Uri): List<SourceFile> {
        val fd = contentResolver.openFileDescriptor(uri, "r") ?: throw EngineException("No se pudo abrir el archivo.")
        openFd = fd
        val ch = FileInputStream(fd.fileDescriptor).channel
        // se mira el contenido (no el nombre): .zip/.mcworld o .tar.gz/.tar
        val head = ByteArray(512)
        val n = ch.read(ByteBuffer.wrap(head), 0)
        val kind = TarArchive.kindOf(head, maxOf(n, 0)) ?: return ZipArchive(ChannelAccess(ch)).files()
        return tarFiles(ch, kind == "gz")
    }

    /**
     * Un .tar.gz solo se puede leer de principio a fin: se descomprimen los archivos
     * del mundo en la memoria interna de la app y se leen desde ahí (se borran al terminar).
     */
    private fun tarFiles(ch: java.nio.channels.FileChannel, gz: Boolean): List<SourceFile> {
        val size = ch.size()
        val dir = File(cacheDir, TAR_DIR)
        dir.deleteRecursively()
        dir.mkdirs()
        extractedDir = dir
        val gb = { b: Long -> String.format(java.util.Locale("es", "ES"), "%.1f", b / 1e9) }
        val free = dir.usableSpace
        if (free < size + 300_000_000L) {
            throw EngineException(
                "Para abrir un .tar.gz de ${gb(size)} GB la app necesita unos ${gb(size + 300_000_000L)} GB libres " +
                    "en el móvil (lo descomprime y lo borra al terminar) y hay ${gb(free)} GB. Libera espacio, " +
                    "o descomprímelo y crea un .zip sin compresión con la carpeta del mundo (ver «¿Cómo consigo el archivo del mundo?»).",
            )
        }
        status("Descomprimiendo el .tar.gz…")
        ch.position(0)
        val counter = CountingStream(java.nio.channels.Channels.newInputStream(ch))
        var last = 0L
        val t0 = System.nanoTime()
        val (files, _) = TarArchive.extract(counter, gz, dir, shouldStop = {
            val t = System.currentTimeMillis()
            if (t - last >= 250) {
                last = t
                val done = counter.count
                send(
                    JSONObject().put("type", "progress").put("value", done.toDouble() / maxOf(size, 1L))
                        .put("detail", "Descomprimiendo el .tar.gz: ${gb(done)} de ${gb(size)} GB"),
                )
            }
            cancelled
        })
        Perf.add(Perf.TAR, System.nanoTime() - t0, counter.count)
        if (files == 0) throw EngineException("El .tar.gz no tiene ningún mundo (carpeta \"db\").")
        return folderFiles(dir)
    }

    /** Ficheros de una carpeta elegida con el selector (sin copiarlos). */
    private fun treeFiles(tree: Uri): List<SourceFile> {
        val out = ArrayList<SourceFile>()
        val skip = setOf("behavior_packs", "resource_packs")
        fun walk(docId: String, rel: String, depth: Int) {
            val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, docId)
            val cols = arrayOf(
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE,
                DocumentsContract.Document.COLUMN_SIZE,
            )
            contentResolver.query(children, cols, null, null, null)?.use { c ->
                while (c.moveToNext()) {
                    val id = c.getString(0)
                    val name = c.getString(1) ?: continue
                    val mime = c.getString(2)
                    if (mime == DocumentsContract.Document.MIME_TYPE_DIR) {
                        if (depth < 3 && name !in skip) walk(id, "$rel$name/", depth + 1)
                    } else {
                        out.add(DocFile("$rel$name", if (c.isNull(3)) 0 else c.getLong(3), DocumentsContract.buildDocumentUriUsingTree(tree, id)))
                    }
                }
            }
        }
        walk(DocumentsContract.getTreeDocumentId(tree), "", 0)
        return out
    }

    private inner class DocFile(override val path: String, override val size: Long, private val uri: Uri) : SourceFile {
        override fun readAll(): ByteArray {
            val t0 = System.nanoTime()
            val fd = contentResolver.openFileDescriptor(uri, "r") ?: throw EngineException("No se pudo abrir $path")
            fd.use {
                val ch = FileInputStream(it.fileDescriptor).channel
                val n = ch.size().toInt()
                val out = ByteArray(n)
                val buf = ByteBuffer.wrap(out)
                while (buf.hasRemaining()) if (ch.read(buf) < 0) break
                Perf.add(Perf.READ, System.nanoTime() - t0, n.toLong())
                return if (buf.position() == n) out else out.copyOf(buf.position())
            }
        }

        override fun openStream(): InputStream =
            contentResolver.openInputStream(uri) ?: throw EngineException("No se pudo abrir $path")
    }

    private fun closeSource() {
        try {
            openFd?.close()
        } catch (_: Exception) {
        }
        openFd = null
        extractedDir?.deleteRecursively()
        extractedDir = null
    }

    // ------------------------------------------------------------ archivo de texto

    private fun pickedText(uri: Uri?) {
        val purpose = textPurpose
        if (uri == null) {
            send(JSONObject().put("type", "text-cancelled").put("purpose", purpose))
            return
        }
        worker.execute {
            try {
                val bytes = (contentResolver.openInputStream(uri) ?: throw EngineException("No se pudo abrir el archivo.")).use { input ->
                    val out = java.io.ByteArrayOutputStream()
                    val buf = ByteArray(65536)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        if (out.size() > 4_000_000) throw EngineException("El archivo es demasiado grande para ser una lista de nombres.")
                    }
                    out.toByteArray()
                }
                send(
                    JSONObject().put("type", "text-file").put("purpose", purpose).put("name", displayName(uri))
                        .put("text", bytes.toString(Charsets.UTF_8)),
                )
            } catch (e: EngineException) {
                send(JSONObject().put("type", "text-error").put("purpose", purpose).put("message", e.message ?: "Error"))
            } catch (e: Exception) {
                send(JSONObject().put("type", "text-error").put("purpose", purpose).put("message", e.message ?: e.javaClass.simpleName))
            }
        }
    }

    // ------------------------------------------------------------ texturas

    private fun pickedPack(uri: Uri?) {
        if (uri == null) {
            send(JSONObject().put("type", "pack-cancelled"))
            return
        }
        worker.execute {
            var fd: ParcelFileDescriptor? = null
            try {
                send(JSONObject().put("type", "pack-status").put("text", "Abriendo el paquete…"))
                val name = displayName(uri)
                val wanted = assets.open("web/data/item_icons.json").use { TexturePack.pathsFromIconMap(it.readBytes().toString(Charsets.UTF_8)) }
                fd = contentResolver.openFileDescriptor(uri, "r") ?: throw EngineException("No se pudo abrir el archivo.")
                val list = ZipArchive(ChannelAccess(FileInputStream(fd.fileDescriptor).channel)).files()
                val dir = File(filesDir, "native").apply { mkdirs() }
                val tmp = File(dir, "pack.tmp")
                tmp.outputStream().buffered().use { out ->
                    TexturePack.extract(list, wanted, name, out, { send(JSONObject().put("type", "pack-status").put("text", it)) })
                }
                val out = File(dir, "pack.bin")
                if (!tmp.renameTo(out)) throw EngineException("No se pudieron guardar las texturas.")
                send(JSONObject().put("type", "pack-done").put("url", "/native/pack.bin?t=${System.currentTimeMillis()}"))
            } catch (e: EngineException) {
                send(JSONObject().put("type", "pack-error").put("message", e.message ?: "Error"))
            } catch (e: OutOfMemoryError) {
                send(JSONObject().put("type", "pack-error").put("message", "El móvil se quedó sin memoria al abrir el paquete."))
            } catch (e: Exception) {
                send(JSONObject().put("type", "pack-error").put("message", "No se pudo leer el paquete: ${e.message ?: e.javaClass.simpleName}"))
            } finally {
                try {
                    fd?.close()
                } catch (_: Exception) {
                }
            }
        }
    }

    // ------------------------------------------------------------ escaneo

    private fun parseArea(o: JSONObject?): Area? {
        if (o == null) return null
        val from = o.optJSONObject("from")
        return Area(
            o.getInt("x"), o.getInt("z"), o.getInt("r"), o.optInt("dim", 0),
            from?.optInt("x"), from?.optInt("z"), from?.optInt("r"),
        )
    }

    private fun runScan(prefix: String) {
        val list = files ?: return fail("Vuelve a elegir el archivo del mundo.")
        runOnUiThread { window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
        try {
            val area = parseArea(options.optJSONObject("area"))
            val entities = options.optBoolean("entities", false)
            var lastProgress = 0L
            var lastSpeed = 0L
            val index = scanWorld(list, prefix, area, entities, object : ScanListener {
                override fun progress(p: Double, detail: String?) {
                    val t = System.currentTimeMillis()
                    if (t - lastProgress >= 250 || p >= 1.0) {
                        lastProgress = t
                        val m = JSONObject().put("type", "progress").put("value", p)
                        if (detail != null) m.put("detail", detail)
                        send(m)
                    }
                    if (t - lastSpeed >= 1000) {
                        lastSpeed = t
                        send(JSONObject().put("type", "speed").put("text", Perf.text()))
                    }
                }

                override fun status(text: String) = this@MainActivity.status(text)
            }) { cancelled }
            index.timing = Perf.text()
            status("Guardando el índice…")
            val dir = File(filesDir, "native").apply { mkdirs() }
            val tmp = File(dir, "index.tmp")
            tmp.outputStream().use { index.write(it) }
            val out = File(dir, "index.bin")
            if (!tmp.renameTo(out)) throw EngineException("No se pudo guardar el índice.")
            send(JSONObject().put("type", "done").put("url", "/native/index.bin?t=${System.currentTimeMillis()}"))
        } catch (e: ScanStopped) {
            send(JSONObject().put("type", "cancelled"))
        } catch (e: EngineException) {
            fail(e.message ?: "Error")
        } catch (e: OutOfMemoryError) {
            fail("El móvil se quedó sin memoria. Prueba sin entidades o con una zona más pequeña.")
        } catch (e: Exception) {
            fail("Error al leer el mundo: ${e.message ?: e.javaClass.simpleName}")
        } finally {
            closeSource()
            files = null
            runOnUiThread { window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) }
        }
    }

    companion object {
        const val HOST = "appassets.androidplatform.net"
        const val TAR_DIR = "mundo-targz"
    }
}

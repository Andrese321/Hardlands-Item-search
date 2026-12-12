# Hardlands · Buscador de objetos

Aplicación web (funciona en **móvil y PC**, se puede instalar como app) para
encontrar objetos en un mundo de **Minecraft Bedrock**: escribes el nombre del
objeto y te dice **dónde está** (coordenadas y dimensión) o **qué jugador lo tiene**.

- Busca en español o en inglés, con nombre exacto **o parecido** (tolera tildes y faltas: «netherita» → *Lingote de inframundita*).
- También encuentra objetos por **nombre personalizado** (yunque) y por **encantamiento** («filo», «reparación»…).
- Mira dentro de **todos los contenedores**: cofres, barriles, cajas de shulker, tolvas, hornos, dispensadores, soltadores, soportes de pociones, marcos, atriles, vasijas, librerías…
- Mira dentro de los **objetos que contienen objetos**: una caja de shulker dentro de un cofre, por ejemplo.
- **Jugadores:** inventario, armadura, mano secundaria y cofre de Ender, también de jugadores desconectados.
  Para ver su gamertag se puede cargar un archivo de texto con líneas `XUID: gamertag` (p. ej. el
  `xuids.txt` de un bot del servidor): el mundo guarda en las claves `player_<id>` qué cuenta es cada
  `player_server_…`, y con eso se pone el nombre solo (se guarda en el dispositivo para todos los mundos).
- **Entidades:** objetos tirados en el suelo, vagonetas con cofre, burros/llamas con cofre, soportes de armadura, mobs con objetos…
- Tiene botones para copiar las coordenadas o el comando `/tp`, incluido el del Nether y el End.
- Filtros por tipo (contenedores / jugadores / entidades), por dimensión y por jugador.
- **Ver qué hay dentro:** cada resultado tiene «Ver qué hay aquí» / «Ver contenido»: todo lo que hay
  en ese cofre, barril, entidad o inventario, con cada **shulker** (o bolsa) desplegable con lo que
  lleva dentro; se abre sola la que tiene lo buscado. En *Jugadores*, «Ver inventario y cofre de
  Ender» enseña inventario, armadura, mano secundaria y cofre de Ender de esa persona.
- **Buscar alrededor de un jugador:** en *Jugadores*, «Buscar alrededor» busca en lo que lleva esa
  persona y en los cofres, barriles, entidades… que hay en el radio que elijas (hasta 2.000 bloques)
  alrededor de su última posición; sin escribir nada salen todos. Si otro jugador está dentro de ese
  radio, se busca también en un radio igual alrededor de él (lo del principio se queda); se puede
  desactivar. En un desplegable aparte salen los jugadores que están dentro. También se puede
  empezar desde una búsqueda normal: los resultados de un jugador tienen «Buscar alrededor», que
  mantiene lo que buscabas. Funciona con el mundo
  entero o con una zona escaneada; si la búsqueda se sale de la zona, lo avisa.
- **Como en el juego:** el contenido se ve en casillas de 9 en 9, como el inventario de Minecraft,
  con el dibujo de cada objeto, su número, el brillo de los encantados y la casilla exacta en la que
  está (la barra rápida del jugador abajo, la armadura en su sitio…). Al tocar una casilla salen el
  nombre, el identificador, el nombre personalizado y los encantamientos; las shulkers y bolsas se
  abren con doble toque (o con *Abrir*) y se ven debajo con su propia cuadrícula, estén donde estén
  (cofre, barril, tolva, dispensador…). Lo buscado sale en **casillas verdes** (y con borde verde la
  shulker o bolsa que lo lleva dentro, que se abre sola). En un jugador hay dos desplegables:
  *Inventario* (con armadura y manos) y *Cofre de Ender*. Los dibujos salen del **paquete de recursos oficial** de
  Minecraft Bedrock (las texturas son de Mojang, así que no vienen incluidas): se descarga una vez
  de [github.com/Mojang/bedrock-samples](https://github.com/Mojang/bedrock-samples/releases/latest)
  (*Source code (zip)*) y se carga en *Dibujos de los objetos*; se guarda solo en el dispositivo,
  ya convertido en una imagen pequeña con todos los iconos. Sin cargarlo se ve el nombre en cada
  casilla, y un objeto sin dibujo se ve como «objeto raro» (los cuadros morados y negros del juego).
  También hay vista en *Lista*.
- **Varias cosas a la vez:** separadas por comas, p. ej. `shulker azul, shulker negra`. «Netherita»
  también encuentra lo que en la traducción oficial es «inframundita».
- **Buscar alrededor de un punto:** antes de abrir el mundo eliges X, Z, dimensión y un radio de
  hasta **8000 bloques** (o todo el mundo). Solo se buscan los contenedores, entidades y jugadores
  dentro del círculo y los resultados salen del más cercano al más lejano, con la distancia.
  Es más rápido: la base de datos se lee por bloques y los que solo tienen chunks de fuera del
  círculo ni se descomprimen (se sabe por el índice de cada tabla). Con un radio de 100 bloques en
  un mundo de ~1500×1500 bloques, 32 ms en vez de 711 ms. Si casi todo el mundo cae dentro del
  círculo, tarda lo mismo que buscar en todo el mundo.
  **Entidades** (objetos tirados en el suelo, mobs, vagonetas y barcas con cofre, burros, soportes
  de armadura…): solo si se marca la casilla. Sin ella se buscan contenedores y jugadores (con su
  cofre de ender), y las tablas de la base de datos que solo tienen entidades ni se leen: en mundos
  de servidor hay millones (un mundo real de 8,6 GB tenía 2,2 millones de objetos tirados en el
  suelo). Con 3 millones de entidades: 7 s en vez de 45 s.
  En el **Nether** hay una casilla para escribir coordenadas del mundo normal: se pasan al Nether
  dividiendo X, Z y el radio entre 8 (como los portales) y se muestra el resultado antes de abrir.

## Borrar chunks (`chunks.html`)

Segunda herramienta, en la pestaña **Borrar chunks**: elimina zonas del mundo para que
Minecraft las **vuelva a generar** desde la semilla (terreno, estructuras y minerales nuevos).

- **Vista satélite:** el mapa muestra el terreno real visto desde arriba (un píxel por bloque, con
  sombreado de relieve, agua más oscura cuanto más profunda), así que se ven las construcciones.
  En el Nether (y en cualquier dimensión) hay **corte en Y**: se ve el primer suelo por debajo de
  esa altura, para mirar las cuevas bajo el techo de roca madre. También hay vista de cuadrícula.
- **Herramientas:** Mover, **Pintar** y **Quitar** (se pasa el dedo por los chunks; pincel de 1, 3×3,
  5×5 o 9×9) y Rectángulo (dos esquinas). Con dos dedos se mueve y se hace zoom. Hay **Deshacer**.
- Los chunks con cofres con objetos y los jugadores se marcan sobre el mapa.
- Las zonas también se pueden escribir: rectángulo (X1 Z1 X2 Z2) o punto y radio.
- Hay dos modos: **borrar lo marcado**, o **borrar todo lo demás** (para reiniciar el mapa conservando las bases).
- Antes de crear el archivo avisa de cuántos chunks, contenedores y objetos se perderán.
- Borra todo lo del chunk: terreno, cofres, entidades (animales, objetos tirados…) y datos auxiliares.
- Se descarga como **.mcworld** (con `level.dat` en la raíz, para abrirlo con Minecraft en el móvil,
  PC o consola: se importa como un mundo nuevo) o como **.zip** con la misma estructura que el
  archivo original (para subirlo a un servidor). Si el mundo venía dentro de una carpeta (por
  ejemplo `ybHBK9W9eIM=/` de un móvil o `worlds/MiMundo/` de un servidor), el .mcworld la quita.
- **Nunca modifica el archivo original.** Crea uno nuevo (`<nombre>-chunks-borrados.mcworld/.zip`) con los mismos ficheros más un registro de borrado de LevelDB (`db/NNNNNN.log`). Al abrir el mundo, Minecraft aplica los borrados.

Uso con un servidor: **apágalo** (los chunks cargados en un servidor encendido se volverían
a guardar), descarga el mundo, edítalo aquí y súbelo como copia de seguridad a restaurar.
En un Realm: abre el .mcworld con Minecraft y usa *Reemplazar mundo* en los ajustes del Realm.

## Archivos y estructuras (`files.html`)

Tercera herramienta, en la pestaña **Archivos**:

- **Estructuras:** saca como archivos `.mcstructure` las estructuras guardadas con un bloque de
  estructuras (modo «Guardar») o con `/structure save`. Minecraft las guarda dentro de la base
  de datos del mundo y en el móvil no se pueden exportar. Para cada una muestra el tamaño, los
  bloques principales y desde dónde se guardó. Se descargan una a una o todas en un .zip.
  También lista los `.mcstructure` que haya dentro de los packs del mundo.
- **Borrar estructuras:** marca una, varias o todas y crea una **copia del mundo** sin ellas
  (el original no se toca). Las guardadas en el mundo se borran con un registro de borrado de
  LevelDB, igual que «Borrar chunks»; las de los packs se quitan de la copia. Las construcciones
  ya puestas en el mapa no cambian: solo se borra la plantilla guardada.
- **Meter estructuras** (`.mcstructure` sueltos), de dos formas:
  1. **Crear .mcpack:** un paquete de comportamiento con las estructuras en `structures/`, su
     `manifest.json` (con identificadores nuevos) e icono. Se abre con Minecraft y se activa en el
     mundo; vale para cualquier mundo, Realm o servidor.
  2. **Meter dentro de un mundo:** se escriben en la base de datos del mundo con la clave
     `structuretemplate_mystructure:<nombre>`, igual que el bloque de estructuras al «Guardar»,
     mediante un registro de LevelDB (como el borrado de chunks). No hace falta activar paquetes.
     Si ya había una con el mismo nombre, se reemplaza. Se descarga como .mcworld o .zip.
  En los dos casos se pegan con `/structure load mystructure:<nombre> ~ ~ ~`. La página muestra
  el comando de cada estructura desde el principio (con el nombre del paquete en las instrucciones)
  y lo ajusta a su tamaño: centrada en el jugador si es grande y con una altura que quepa en el
  mundo si es muy alta (p. ej. `~-40 64 ~-43` para una de 80 × 256 × 87). Los nombres se
  adaptan a lo que acepta el juego (minúsculas, sin espacios ni tildes) y se pueden cambiar. Las
  estructuras de Java (.nbt) se rechazan porque Bedrock no puede cargarlas.
- **Cargador automático** (casilla en las dos opciones, activada por defecto): un script para el
  juego (API estable `@minecraft/server` 1.12.0, Minecraft 1.21.0+, sin experimentos). Con
  `/scriptevent hardlands:cargar <nombre> [90|180|270]` crea áreas de carga (ticking areas) que
  cubren toda la zona, espera a que los chunks estén cargados mostrando el progreso, coloca la
  estructura entera (centrada en el jugador si es grande y a una altura que quepa) y quita las
  áreas de carga. Así las estructuras grandes aparecen enteras en vez de a trozos.
  `/scriptevent hardlands:lista` muestra las disponibles. Acepta nombres aproximados («eva01» o
  «eva» encuentran «eva-01-evangeli-u5wh26fb»; si varias coinciden, las lista). Un mismo paquete
  puede llevar varias estructuras, que se cargan una a una. En la opción 2 el cargador se mete en el
  mundo (behavior_packs/hardlands_cargador y world_behavior_packs.json, sin duplicarse).
  Comprobado con los tipos oficiales de la API (TypeScript) y con un Minecraft simulado
  (`tests/loader.test.js`).
- **Todos los archivos:** explorador de carpetas del mundo (o de cualquier .zip/.mcpack/.mcaddon)
  para descargar cualquier archivo suelto.

El mundo original nunca se modifica.

## HoloPrint en multijugador (`holoprint.html`)

La página `holoprint.html` (pestaña Herramientas) arregla los paquetes de texturas de
[HoloPrint](https://github.com/SuperLlama88888/holoprint) (CC BY-NC-SA 4.0). Los controles con objetos
de HoloPrint están en el render controller del jugador, que cada juego ejecuta para todos los
jugadores visibles: el golpe con cuero de otro jugador cambiaba tus capas, y varios jugadores
escribían a la vez en las mismas variables temporales (capas quietas o desincronizadas).
`js/holoprint-fix.js` marca al jugador local en el render controller de primera persona
(`v.hl_local=1`) y el de tercera persona solo ejecuta los controles si el jugador tiene esa marca.
El paquete sale con UUID nuevos y «· multijugador» en el nombre. Sigue siendo solo de texturas.
Lo que se hace en el propio soporte de armaduras (golpe, objeto, postura) sigue siendo compartido.

## Estructuras por semilla (`seed.html`)

Cuarta herramienta, en la pestaña **Semilla**: busca estructuras cercanas entre sí en una semilla,
sin necesitar el archivo del mundo. Tiene dos apartados:

- **Estructuras múltiples:** grupos de 2, 3, 4… estructuras **del mismo tipo** a como mucho la
  separación elegida (1 a 40 chunks) unas de otras: tres cabañas de bruja, un monumento doble…
  Se puede buscar un tipo o todos a la vez. Arriba sale un resumen, «Lo que encontré», con cuántos
  grupos hay de cada tamaño por tipo, destacando los de 3 o más, y dónde está el mejor de cada tipo.
  La lista se ordena por tamaño o por cercanía al centro, y se puede limitar a grupos de 3 o más.
- **Parejas diferentes:** una estructura con otra de otro tipo a 1–40 chunks (por ejemplo un
  monumento oceánico junto a un puesto de saqueadores), o listar un solo tipo.

Además:

- La semilla se escribe, o se lee de un mundo (`level.dat`), y el punto de aparición se puede usar
  como centro de la búsqueda.
- Estructuras: monumento oceánico, puesto de saqueadores, aldea, mansión, templo del desierto,
  templo de la jungla, cabaña de bruja e iglú.
- Radio de búsqueda de 5 000 a 1 000 000 de bloques. La búsqueda se reparte entre varios núcleos;
  con radios muy grandes puede tardar minutos en un móvil y se puede cancelar.
- Cada resultado da las coordenadas, el bioma y botones para copiar coordenadas o `/tp`.

Cómo se calcula:

- **Posiciones:** con el algoritmo de Bedrock (regiones + Mersenne Twister), en `js/seedfinder.js`.
  Referencias: [bedrockified](https://github.com/Earthcomputer/bedrockified) y
  [MCBEStructureFinder](https://github.com/hhhxiao/MCBEStructureFinder).
- **Biomas:** con [cubiomes](https://github.com/Cubitect/cubiomes) (MIT) compilado a WebAssembly
  (`vendor/cubiomes.wasm`; se regenera con `tools/build-cubiomes.sh`). Desde 1.18 los biomas
  son iguales en Bedrock y Java.
- **Comprobado** con posiciones publicadas de semillas de Bedrock 1.21 (monumentos, puestos de
  saqueadores, una aldea y una cabaña de bruja): están en `tests/seedfinder.test.js`. Las mansiones
  no están comprobadas con datos reales.
- Vale para terreno generado en 1.18 o posterior, y es una predicción: el juego puede no generar
  alguna estructura por el terreno.

## App de Android (más rápida)

En Chrome para Android leer el archivo es lento (cada lectura pasa por el navegador y todo se
descomprime en JavaScript): un mundo de 8,6 GB tardaba unos 30–60 minutos. La app de Android hace
lo mismo con código nativo:

- **Descarga:** <https://github.com/Andrese321/Hardlands-Item-search/releases/download/app-android/hardlands-objetos.apk>
  (Android 8 o posterior; hay que permitir instalar apps de origen desconocido). La compila GitHub
  sola (`.github/workflows/android.yml`) cada vez que cambia algo y cada versión se instala encima
  de la anterior. En la web, en Android, sale un enlace a la descarga.
- **Interfaz:** son las mismas páginas de la web, copiadas dentro de la app: el buscador de objetos
  y **Borrar chunks** (misma vista satélite, pincel, rectángulos y coordenadas). Archivos y semilla
  siguen en la web.
- **Borrar chunks en la app:** el motor nativo lee el mundo, dibuja la vista satélite (mismos píxeles
  que la web) y prepara el borrado como un `.log` nuevo de LevelDB con los registros de borrado. El
  mundo modificado no pasa por la memoria del navegador: se escribe directamente en el archivo que
  elijas (.mcworld y/o .zip con la misma estructura que el original). Si el original es un .zip, los
  ficheros se copian tal cual, sin descomprimir.
- **Filtros de chunks pesados** (solo en la app, opcionales):
  - **Morado:** chunks con al menos N montones de objetos tirados en el suelo (entidades
    `minecraft:item`; 50 por defecto). Al tocar el chunk o marcar una zona se ve cuántos montones y
    objetos hay y de qué tipo.
  - **Rojo:** chunks con objetos puestos por jugadores: bloques con inventario (cofres, barriles,
    shulkers, tolvas, marcos con objeto…; no bóvedas, generadores ni cofres de botín sin abrir) y
    entidades que guardan objetos (soportes de armadura, vagonetas y barcos con cofre, animales con
    cofre o montura, ayudantes). El detalle lista los objetos, también los de dentro de shulkers.
  - **Azul:** chunks sin objetos de jugadores ni objetos tirados (solo terreno explorado); azul
    intenso si la última posición de un jugador está a 4–32 chunks o menos.
  - Si un chunk cumple varios filtros activados, se divide en cuadros de cada color (solo morado y
    rojo pueden coincidir). La página explica cada filtro en «¿Cómo funciona cada filtro?».
- **Motor nativo** (`android/engine`, Kotlin sin Android): lector de ZIP (lecturas directas del
  fichero, `java.util.zip.Inflater`), LevelDB (MANIFEST, tablas mezcladas por nivel, .log en dos
  pasadas), NBT y extracción de objetos. Es la misma lógica que `js/`, y da **exactamente el mismo
  índice**: comprobado montón a montón con todos los mundos de prueba (también el de 5 GB, con y sin
  entidades, con zona en el mundo normal y en el Nether). En un ordenador, 3–5 veces más rápido que
  la versión web.
- Las tablas de la base de datos se leen y descomprimen **a la vez en varios núcleos** (hasta 6 hilos)
  mientras el hilo principal las recorre en orden; con 1,5 millones de entidades, 7 s en vez de 14 s.
- El índice pasa a la página como un fichero binario (`js/nativeindex.js` lo lee); luego se guarda
  como siempre, así que el último mundo se abre al instante.
- Abre **.zip / .mcworld** o la **carpeta del mundo** (con el selector de Android, sin el límite de
  Chrome con miles de ficheros). Los .tar.gz, en la web.

Compilar y probar el motor en un ordenador (Java 17+):

```
cd android/engine && gradle test
gradle installDist && build/install/engine/bin/engine mundo.zip indice.bin [--entidades] [--zona x,z,r,dim]
build/install/engine/bin/engine --chunks mundo.zip [--borrar dim x1 z1 x2 z2 salida.zip [--mcworld]] [--satelite dim res salida.bin [--corte y]]
```

## Privacidad y seguridad

El mundo se lee **solo en tu dispositivo** (en el navegador). No se sube a ningún servidor
y el archivo **nunca se modifica**. El último mundo escaneado se guarda en el propio
dispositivo para no tener que volver a abrirlo.

## Cómo se usa

1. Consigue el archivo del mundo:
   - **Servidor dedicado (BDS):** la carpeta `worlds/<mundo>`, comprimida en .zip.
   - **Hosting:** descarga una copia de seguridad del mundo (el .zip o .tar.gz sirve tal cual).
   - **Realm:** *Descargar mundo* en los ajustes del Realm y luego *Exportar mundo* (.mcworld).
   - **Mundo local:** *Editar mundo → Exportar mundo* (.mcworld).
2. Abre la app y pulsa **Abrir archivo** y elige el **.mcworld, .zip o .tar.gz** (en PC también puedes abrir la carpeta).
3. Escribe el nombre del objeto.

> Haz la copia con el servidor apagado, o después de `save hold` / `save query`
> (y luego `save resume`), para que los datos estén al día.

## Mundos grandes (9 GB y más, también en el móvil)

- La memoria ya **no** es el límite: los .zip/.mcworld se leen por partes y los **.tar.gz se
  descomprimen al almacenamiento del dispositivo** (Origin Private File System), no a la memoria.
  Probado con un .tar.gz de 5 GB simulando un móvil: la página y sus procesos se quedaron en
  unos cientos de MB.
- Lo que hace falta es **espacio libre**: un .tar.gz ocupa descomprimido ~1,15 veces su tamaño
  mientras usas la app (se borra solo al cerrarla o abrir otro), y si creas un mundo modificado
  hace falta otro tanto para descargarlo. La app avisa de cuánto hará falta, pero no puede
  saber el espacio libre de antemano (`navigator.storage.estimate()` da una cifra fija por
  privacidad, p. ej. 2 o 10 GB, aunque haya 100 GB libres): si de verdad se llena, lo dice al
  escribir. No conviene usar una pestaña de incógnito.
- **Tiempo**: unos 40 MB/s leyendo el mundo en un ordenador y 10–15 MB/s en un móvil, más la
  descompresión del .tar.gz. Para 9 GB en un móvil, cuenta con 15–30 minutos. La pantalla se
  mantiene encendida mientras trabaja; deja el móvil enchufado y la app en primer plano.
- En mundos enormes en el móvil la **vista satélite** no se carga sola (la cuadrícula sirve
  igual para elegir chunks); se puede activar en el menú de vista, y se simplifica sola
  (1 píxel = 2×2 o 4×4 bloques). `?satres=16|8|4` en la dirección la fuerza.
- **Objetos**: cada dato se procesa según se lee y se suelta, y los objetos encontrados y sus
  sitios (cofres, entidades, jugadores) se guardan en columnas numéricas. Las tablas se recorren
  como lo hace LevelDB: todos los niveles a la vez y en orden de clave (un cursor por nivel, con la
  posición de cada tabla que da el MANIFEST), así que no hace falta recordar qué claves ya se han
  visto y la memoria no crece con el tamaño del mundo. Probado con 3 millones de entidades, la
  mitad con objetos: 279 MB de memoria máxima (2,7 GB en la versión g, que cerraba la página en el
  móvil). Las entidades modernas se apuntan con 12 bytes hasta saber su dimensión (claves digp).
- Los **.log** de la base de datos (cambios recientes que Minecraft aún no ha ordenado; en un
  servidor que no se cerró bien pueden ocupar GB) se leen por partes y en dos pasadas: la primera
  anota la versión más nueva de cada clave (solo una huella de 64 bits por clave) y la segunda
  procesa esa versión en cuanto la lee, sin guardar copias. Las claves ya vistas también se
  recuerdan como huellas. Probado con un mundo de 3,2 GB más un .log de 1,5 GB: 220 MB de memoria
  máxima (6,7 GB en la versión e), y con un .log de 760 MB con 1,4 millones de entidades
  distintas: 390 MB (2,2 GB en la versión f).
- **Semilla**: con un .tar.gz deja de leer en cuanto encuentra el level.dat (segundos).
- El mundo modificado puede pasar de **4 GB** (se usa ZIP64). Probado en el navegador con
  archivos de 4,5 y 5 GB (`tests/browser-zip64.html`).
- **Medición de tiempos**: mientras lee el mundo se ve cuánto se va en cada fase (leer el archivo,
  descomprimir el zip, los .log, la base de datos, sacar los objetos), con su velocidad en MB/s y
  el tiempo que queda; al terminar queda anotado junto al nombre del mundo (`js/perf.js`).
- Si la página se cerró a mitad de un archivo grande, lo avisa la próxima vez, con el paso, el
  porcentaje y qué fichero de la base de datos estaba leyendo (y cuántas claves y objetos llevaba).

## Limitaciones

- **Nombres de jugadores:** Bedrock no guarda el gamertag dentro del mundo, solo un
  identificador. En la pestaña *Jugadores* puedes ponerle nombre a cada uno (se recuerda
  en tu dispositivo). Su última posición ayuda a reconocerlo.
- **Cofres de botín sin abrir** (aldeas, templos…): su contenido no existe hasta que alguien
  los abre, así que no se puede encontrar. La app indica cuántos hay.
- Es una **foto del momento** en que se hizo la copia del mundo.

## Publicarla (para usarla desde el móvil)

Es una web estática, sin servidor ni compilación. La forma más sencilla:

1. En GitHub: **Settings → Pages → Build and deployment → Deploy from a branch**,
   elige la rama y la carpeta `/ (root)`.
2. Abre la URL que te da GitHub (`https://<usuario>.github.io/<repo>/`) en el móvil.
3. Para instalarla, en Chrome usa *Menú → Añadir a pantalla de inicio*; en Safari, *Compartir → Añadir a inicio*.

GitHub Pages en repositorios privados requiere un plan de pago. Si el tuyo es privado,
puedes hacerlo público o usar otro hosting estático (Netlify, Cloudflare Pages…).

Para probarla en el ordenador: `npm start` y abre <http://localhost:8080>.

## Desarrollo

```
index.html, css/        interfaz
js/app.js               lógica de la interfaz
js/worker.js            lectura del mundo en segundo plano
js/zip.js               lector de .zip/.mcworld (bajo demanda, sin cargarlo entero)
js/archive.js           abre .zip/.mcworld, .tar.gz/.tgz y .tar (detecta el formato por el contenido)
js/sizewarn.js          avisos de tiempo y espacio libre, pantalla encendida y detección de cierres
js/leveldb.js           lector de la LevelDB de Mojang (zlib/raw, .ldb, .log, MANIFEST)
js/nbt.js               lector de NBT little-endian
js/world.js             extracción de objetos (contenedores, entidades, jugadores)
js/itemindex.js         lista compacta de objetos (columnas numéricas: millones de montones en pocos MB)
js/search.js            búsqueda exacta/parecida, nombres y encantamientos
js/nativeindex.js       lee el índice que crea la app de Android
js/icons.js             importa el paquete de recursos oficial y dibuja los iconos (atlas en IndexedDB)
js/inventory.js         cuadrícula de inventario (casillas, detalles, shulkers)
data/item_icons.json    qué textura usa cada objeto (tools/build-item-icons.py; sin imágenes)
android/engine/          motor nativo (Kotlin): zip, LevelDB, NBT, objetos
android/app/             app de Android (WebView con esta interfaz + motor nativo)
chunks.html             herramienta de borrar chunks
js/chunks.js            análisis de chunks y creación del registro de borrado
js/chunks-app.js        interfaz y mapa de la herramienta de chunks
js/chunks-worker.js     trabajo pesado de la herramienta de chunks
js/terrain.js           vista satélite: lectura de subchunks, columnas visibles y teselas
data/block_colors.json  color de cada bloque (media de su textura oficial; tools/build-block-colors.py)
tools.html              pestaña Herramientas: enlaces a archivos, semilla y HoloPrint
files.html              explorador de archivos y estructuras
js/files.js             extracción de estructuras (.mcstructure) y árbol de archivos
js/files-app.js         interfaz del explorador
js/files-worker.js      trabajo pesado del explorador
js/inject.js            meter estructuras: .mcpack o dentro del mundo
js/edit.js              copia del mundo con borrados (lo usan chunks y estructuras)
seed.html               buscador de estructuras por semilla
holoprint.html          arreglo multijugador para paquetes de HoloPrint
js/holoprint-fix.js     el arreglo (render controller del jugador y manifest)
js/holoprint-app.js     interfaz de la página de HoloPrint
js/seedfinder.js        posiciones de estructuras de Bedrock y búsqueda de parejas
js/seed-app.js          interfaz del buscador por semilla
js/seed-worker.js       trabajo pesado del buscador por semilla y lectura de level.dat
vendor/cubiomes.wasm    generador de biomas (cubiomes, MIT)
tools/                  envoltorio en C y script para recompilar cubiomes.wasm
data/names_es.json      nombres en español (sacados de los textos oficiales de Bedrock)
vendor/fflate.js        descompresión (fflate 0.8.3, MIT)
```

Pruebas: `npm test` (necesita Node 18+). Usan `tests/fixtures/test_world.mcworld`, un mundo
generado con la LevelDB real de Mojang mediante `tests/fixtures/generate_world.py`.
Las pruebas de chunks dejan los mundos editados en `.test-output/`; para comprobarlos con la
LevelDB real de Mojang:

```
uv venv -p 3.14 .venv && uv pip install -p .venv/bin/python amulet-leveldb
.venv/bin/python tests/fixtures/verify_with_leveldb.py tests/fixtures/test_world.mcworld .test-output/edited.mcworld
```

# App de Android

- `engine/`: motor en Kotlin puro (sin Android). Lee el .zip o la carpeta del mundo y crea el
  índice de objetos, igual que `js/world.js`. Se prueba en cualquier ordenador: `cd engine && gradle test`.
- `app/`: la app. Un WebView con la página del buscador (se copia de la raíz del repositorio al
  compilar) y el motor detrás (`window.HardlandsNative`).
- GitHub la compila (`.github/workflows/android.yml`) y la publica en Releases como
  `hardlands-objetos.apk`.

## Firma

`app/hardlands.keystore` (contraseña `android`) es una clave de firma hecha solo para esta app y
está en el repositorio a propósito: así cada versión que compila GitHub tiene la misma firma y se
instala encima de la anterior (sin desinstalar ni perder el mundo guardado). Al ser pública,
cualquiera podría firmar una app que Android aceptaría como actualización de esta; instálala solo
desde el enlace de este repositorio. Si algún día se publica en serio, hay que cambiarla por una
clave privada guardada como secreto de GitHub Actions.

// Avisos según el tamaño del archivo del mundo.
//
// Un mundo de varios GB tarda bastante en el móvil y necesita espacio libre
// (los .tar.gz se descomprimen al almacenamiento). Este módulo calcula el
// aviso, lo muestra bien visible y recuerda si la página se cerró a mitad de
// un archivo grande.

const MB = 1024 * 1024;
const GB = 1024 * MB;

/** Nombre del navegador, para los avisos (Brave se presenta como Chrome). */
export function browserName() {
  if (typeof navigator === 'undefined') return '';
  if (navigator.brave) return 'Brave';
  const ua = navigator.userAgent || '';
  if (/SamsungBrowser/.test(ua)) return 'Samsung Internet';
  if (/OPR\/|Opera/.test(ua)) return 'Opera';
  if (/EdgA?\//.test(ua)) return 'Edge';
  if (/Firefox\//.test(ua)) return 'Firefox';
  if (/Chrome\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua)) return 'Safari';
  return '';
}

export function isMobile() {
  if (typeof navigator === 'undefined') return false;
  if (navigator.userAgentData?.mobile) return true;
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(ua)) return true;
  // iPad moderno se presenta como Mac con pantalla táctil
  return /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
}

export function sizeText(bytes) {
  if (bytes >= GB) return `${(bytes / GB).toFixed(1).replace('.', ',')} GB`;
  if (bytes >= MB) return `${Math.round(bytes / MB)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function minutesText(seconds) {
  if (seconds < 90) return 'alrededor de un minuto';
  const m = Math.round(seconds / 60);
  return m < 60 ? `unos ${m} minutos` : `más de ${Math.floor(m / 60)} hora${m >= 120 ? 's' : ''}`;
}

/**
 * Calcula el aviso para un archivo.
 *
 * Los .zip se leen por partes y los .tar.gz se descomprimen al almacenamiento
 * del dispositivo (no a la memoria), así que lo que limita es el TIEMPO y el
 * ESPACIO LIBRE, no la memoria.
 *
 * @param size bytes del archivo (o de la carpeta)
 * @param opts.tar   si es .tar.gz/.tar (hay que descomprimirlo entero)
 * @param opts.tool  'items' | 'chunks' | 'files' | 'seed'
 * @param opts.mobile si es un móvil (por defecto se detecta)
 * @param opts.disk  si el navegador puede descomprimir al almacenamiento (OPFS)
 * @param opts.free  bytes libres que puede usar el navegador (null = no se sabe)
 * @returns null o { level: 'info'|'warn'|'danger', title, lines: [] }
 */
export function sizeAdvice(size, { tar = false, tool = 'items', mobile = isMobile(), disk = true, free = null, browser = '' } = {}) {
  // «Semilla» solo lee el level.dat (en un .tar.gz deja de leer al encontrarlo).
  if (tool === 'seed') return null;
  const lines = [];
  const where = mobile ? 'en el móvil' : 'en este ordenador';

  // Espacio: descomprimir el .tar.gz + (si se modifica el mundo) el mundo nuevo para descargar.
  const unpack = tar ? size * 1.15 : 0;
  const output = tool === 'chunks' || tool === 'files' ? size : 0;
  if (tar && !disk && size > (mobile ? 500 * MB : 3 * GB)) {
    return {
      level: 'danger',
      title: '⚠️ Este navegador no puede con un .tar.gz tan grande',
      lines: [
        `Para abrir un .tar.gz de ${sizeText(size)} la app lo descomprime en el almacenamiento del dispositivo, pero este navegador no lo permite y tendría que hacerlo en la memoria: casi seguro se cerrará.`,
        'Actualiza Chrome (o usa Chrome en vez de otro navegador), o descarga la copia en .zip.',
      ],
    };
  }
  // `free` solo se usa si se sabe de verdad (ahora no se pasa nunca: ver checkBeforeOpen).
  if (free != null && unpack > free) {
    return {
      level: 'danger',
      title: '⚠️ No hay espacio suficiente',
      lines: [
        `Para descomprimir este .tar.gz hacen falta unos ${sizeText(unpack)} libres y solo quedan ${sizeText(free)} para el navegador.`,
        'Libera espacio en el dispositivo (fotos, vídeos, apps…) y vuelve a intentarlo.',
      ],
    };
  }

  // Tiempo aproximado (medido): descomprimir ~40 MB/s en el móvil, leer el mundo ~12 MB/s.
  const speed = (mobile ? 12 : 40) * MB;
  const unzipSpeed = (mobile ? 40 : 150) * MB;
  const seconds = (tar ? size / unzipSpeed : 0) + size / speed;
  const minutes = seconds / 60;
  const level = (free != null && unpack + output > free) || (mobile && minutes >= 10) ? 'warn' : minutes >= 2 ? 'info' : null;
  if (!level) return null;

  lines.push(`Mundo grande (${sizeText(size)}): tardará ${minutesText(seconds)} ${where}${tool === 'chunks' ? ' en analizarlo (y la vista satélite, si la cargas, otro rato parecido)' : ''}.`);
  if (tar) lines.push(`El .tar.gz se descomprime en el almacenamiento del dispositivo (no en la memoria): necesitas unos ${sizeText(unpack)} libres mientras uses la app (se borra solo después). No uses una pestaña de incógnito.`);
  if (output) {
    lines.push(free != null && unpack + output > free
      ? `⚠️ Para descargar el mundo modificado harán falta otros ${sizeText(output)} libres, y ahora no los hay: libera espacio antes de crearlo.`
      : `Para descargar el mundo modificado necesitarás otros ${sizeText(output)} libres.`);
  }
  if (tar && browser && browser !== 'Chrome' && size > 1024 * MB) {
    lines.push(`Estás usando ${browser}: con un .tar.gz tan grande la app está probada en Chrome. Si la página se queda en blanco o se cierra, ábrela en Chrome.`);
  }
  if (mobile && level !== 'info') {
    lines.push('Deja el móvil enchufado y la app abierta en primer plano (la pantalla no se apagará sola). Si cambias de app, Android puede pausarla o cerrarla.');
  }
  return { level, title: level === 'warn' ? '⚠️ Mundo grande: tardará un rato' : 'Mundo grande', lines };
}

// ---------------------------------------------------------------- aviso en la página

function banner() {
  let el = document.getElementById('size-alert');
  if (!el) {
    el = document.createElement('div');
    el.id = 'size-alert';
    el.setAttribute('role', 'alert');
    document.querySelector('main')?.prepend(el);
  }
  return el;
}

/** Muestra (o quita, con null) el aviso grande al principio de la página. */
export function showSizeAlert(advice) {
  const el = banner();
  if (!advice) {
    el.hidden = true;
    return;
  }
  el.className = 'size-alert size-alert-' + advice.level;
  el.hidden = false;
  const title = document.createElement('strong');
  title.textContent = advice.title;
  const list = document.createElement('ul');
  for (const line of advice.lines) {
    const li = document.createElement('li');
    li.textContent = line;
    list.append(li);
  }
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'btn small';
  close.textContent = 'Entendido';
  close.addEventListener('click', () => (el.hidden = true));
  el.replaceChildren(title, list, close);
}

/**
 * Antes de abrir un archivo: calcula el aviso (con el espacio libre real), lo
 * muestra y, si hay un problema serio, pide confirmación. Devuelve false si el
 * usuario prefiere no seguir.
 */
export async function checkBeforeOpen(size, opts = {}) {
  // No se usa navigator.storage.estimate(): Chrome da una cifra fija por
  // privacidad (p. ej. 2 o 10 GB) aunque el móvil tenga 100 GB libres. Si de
  // verdad falta espacio, se avisa al escribir (archive.js).
  const free = null;
  const disk = typeof navigator !== 'undefined' && !!navigator.storage?.getDirectory;
  const advice = sizeAdvice(size, { ...opts, free, disk, browser: browserName() });
  showSizeAlert(advice);
  if (advice?.level === 'danger') {
    return window.confirm(`${advice.title}\n\n${advice.lines.join('\n\n')}\n\n¿Intentarlo de todos modos?`);
  }
  return true;
}

/** ¿Es un .tar.gz / .tgz / .tar? (por el nombre; el contenido se comprueba al abrir) */
export function looksLikeTar(name) {
  return /\.(tar\.gz|tgz|tar|gz)$/i.test(name || '');
}

// ---------------------------------------------------------------- cierres inesperados

const KEY = 'hardlands-procesando';

// Mantiene la pantalla encendida durante los procesos largos (si se apaga,
// Android puede pausar la página).
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && !wakeLock && navigator.wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener?.('release', () => (wakeLock = null));
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {
    // no disponible
  }
}

/** Recuerda que se está procesando un archivo grande (para detectar si la página se cierra). */
export function markStart(what, size) {
  if (size < 200 * MB) return;
  keepAwake(true);
  try {
    step = { status: '', pct: null };
    localStorage.setItem(KEY, JSON.stringify({ what, size, page: location.pathname, at: Date.now(), browser: browserName() }));
  } catch {
    /* sin almacenamiento */
  }
}

// Último paso y porcentaje del proceso en curso, para decir dónde se cerró.
let lastSave = 0;
let step = { status: '', pct: null };
function saveStep(force = false) {
  const now = Date.now();
  if (!force && now - lastSave < 1000) return;
  lastSave = now;
  try {
    const info = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!info) return;
    localStorage.setItem(KEY, JSON.stringify({ ...info, ...step }));
  } catch {
    /* sin almacenamiento */
  }
}
/** Texto del paso actual («Descomprimiendo… 40 %», «Buscando objetos…»). */
export function markStatus(text) {
  if (text && text !== step.status) {
    step = { status: text, pct: null, speed: step.speed };
    saveStep(true);
  }
}
/** Progreso (0–1) del paso actual. */
export function markProgress(value, detail) {
  step.pct = Math.round(value * 100);
  if (detail == null) return saveStep();
  // Qué fichero se estaba leyendo: se guarda en cuanto cambia (si la página se
  // cierra justo al abrir uno, así se sabe cuál fue).
  const file = detail.split(' · ')[0];
  const changed = file !== (step.detail || '').split(' · ')[0];
  step.detail = detail;
  saveStep(changed);
}

/** Tiempos de cada fase (se enseñan si la página se cierra). */
export function markSpeed(text) {
  step.speed = text;
  saveStep();
}

export function markDone() {
  step = { status: '', pct: null };
  keepAwake(false);
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* sin almacenamiento */
  }
}

/** Si la última vez la página se cerró a mitad de un archivo grande, avisa. */
export function checkPreviousCrash() {
  // Borra lo que quedara descomprimido de otras veces (si ninguna pestaña lo usa).
  import('./archive.js').then((m) => m.cleanupTemp()).catch(() => {});
  let info = null;
  try {
    info = JSON.parse(localStorage.getItem(KEY) || 'null');
    localStorage.removeItem(KEY);
  } catch {
    return;
  }
  if (!info || Date.now() - info.at > 6 * 3600 * 1000) return;
  showSizeAlert({
    level: 'danger',
    title: '⚠️ La última vez no terminó',
    lines: [
      `La página se cerró mientras procesaba ${info.what} (${sizeText(info.size)}).`,
      ...(info.status ? [`Iba por: «${info.status.replace(/\s*\d+ %$/, '')}»${info.pct != null ? ` (${info.pct} %)` : ''}${info.browser ? ` · navegador: ${info.browser}` : ''}. Si me lo pasas, sé dónde falló.`] : []),
      ...(info.detail ? [`Detalle: ${info.detail}.`] : []),
      ...(info.speed ? [`Tiempos: ${info.speed}.`] : []),
      info.browser && info.browser !== 'Chrome'
        ? `Con ${info.browser} los archivos muy grandes pueden cerrar la página: prueba en Chrome (normal, no incógnito), que es donde está probada.`
        : isMobile()
        ? 'Si se cerró sola, puede que Android la cerrara al cambiar de app o apagarse la pantalla, o que se quedara sin memoria. Vuelve a intentarlo con el móvil enchufado y la app en primer plano; si vuelve a pasar, prueba en un ordenador.'
        : 'Si se cerró sola, seguramente fue por falta de memoria. Cierra otras pestañas y vuelve a intentarlo, o prueba con una copia más pequeña.',
    ],
  });
}

/** Mensaje de error más útil cuando el navegador se queda sin memoria. */
export function explainError(message) {
  if (/Se llenó el espacio/.test(message || '')) return message;
  if (/memory|allocation|Array buffer|RangeError|out of|quota|NotReadableError/i.test(message || '')) {
    return `${message}. Parece que el navegador se quedó sin memoria o espacio con este archivo. ` +
      (isMobile() ? 'En el móvil, prueba en un ordenador o con una copia más pequeña del mundo.' : 'Cierra otras pestañas o prueba con una copia más pequeña.');
  }
  return message;
}

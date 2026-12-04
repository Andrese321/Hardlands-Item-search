// Cuánto tiempo se va en cada fase al leer un mundo (para saber qué es lo lento
// en cada dispositivo). Se suma desde los distintos módulos del mismo hilo.

const ms = {};
const bytes = {};
let start = 0;

export const now = () => performance.now();

export function resetPerf() {
  for (const k of Object.keys(ms)) delete ms[k];
  for (const k of Object.keys(bytes)) delete bytes[k];
  start = now();
}

export function addTime(phase, t, n = 0) {
  ms[phase] = (ms[phase] || 0) + t;
  if (n) bytes[phase] = (bytes[phase] || 0) + n;
}

export const timeOf = (phase) => ms[phase] || 0;

const LABELS = {
  abrir: 'abrir / descomprimir el .tar.gz',
  leer: 'leer el archivo',
  zip: 'descomprimir el zip',
  registros: 'leer los .log',
  tablas: 'leer la base de datos',
  objetos: 'sacar los objetos',
};

/** { total, phases: [{ phase, label, ms, bytes }] } con «otros» = lo no medido. */
export function perfSummary() {
  const total = now() - start;
  const phases = Object.keys(LABELS)
    .filter((k) => ms[k] > 0)
    .map((k) => ({ phase: k, label: LABELS[k], ms: Math.round(ms[k]), bytes: bytes[k] || 0 }));
  const other = total - phases.reduce((s, p) => s + p.ms, 0);
  if (other > 1000) phases.push({ phase: 'otros', label: 'otros', ms: Math.round(other), bytes: 0 });
  return { total: Math.round(total), phases };
}

function dur(t) {
  const s = Math.round(t / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min ${s % 60} s` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
const mbs = (b, t) => (t > 0 ? ((b / 1048576) / (t / 1000)).toFixed(1).replace('.', ',') + ' MB/s' : '');

/** Texto: «leer el archivo 12 min (2,4 MB/s) · descomprimir el zip 3 min …». */
export function perfText(sum = perfSummary()) {
  const parts = [...sum.phases]
    .sort((a, b) => b.ms - a.ms)
    .map((p) => `${p.label} ${dur(p.ms)}${p.bytes && p.ms > 2000 ? ` (${mbs(p.bytes, p.ms)})` : ''}`);
  return `${dur(sum.total)} en total: ${parts.join(' · ')}`;
}

export { dur };

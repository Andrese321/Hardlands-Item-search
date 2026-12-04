// Nombres con los códigos de formato de Minecraft («§3Hola §lmundo»): se
// pintan con sus colores (sobre fondo oscuro, como en el juego) sin mostrar los «§».

// Colores de Bedrock (incluidos los de materiales: §g, §h… §v).
const COLORS = {
  0: '#000000', 1: '#0000AA', 2: '#00AA00', 3: '#00AAAA', 4: '#AA0000', 5: '#AA00AA', 6: '#FFAA00',
  7: '#C6C6C6', 8: '#555555', 9: '#5555FF', a: '#55FF55', b: '#55FFFF', c: '#FF5555', d: '#FF55FF',
  e: '#FFFF55', f: '#FFFFFF', g: '#DDD605', h: '#E3D4D1', i: '#CECACA', j: '#443A3B', m: '#971607',
  n: '#B4684D', p: '#DEB12D', q: '#47A036', s: '#2CBAA8', t: '#21497B', u: '#9A5CC6', v: '#EB7114',
};

/** El texto sin códigos de formato. */
export function stripCodes(s) {
  return String(s).replace(/§[\s\S]?/g, '');
}

/** Nodo con el texto coloreado (o un texto normal si no tiene códigos). */
export function mcText(s) {
  s = String(s ?? '');
  if (!s.includes('§')) return document.createTextNode(s);
  const out = document.createElement('span');
  out.className = 'mc';
  out.title = stripCodes(s);
  let color = null;
  let bold = false;
  let italic = false;
  for (const part of s.split(/(§[\s\S]?)/)) {
    if (part.startsWith('§')) {
      const c = part.slice(1).toLowerCase();
      if (COLORS[c]) {
        color = COLORS[c];
        bold = italic = false; // en Minecraft, un color nuevo quita negrita y cursiva
      } else if (c === 'l') bold = true;
      else if (c === 'o') italic = true;
      else if (c === 'r') {
        color = null;
        bold = italic = false;
      }
      continue;
    }
    if (!part) continue;
    const span = document.createElement('span');
    span.textContent = part;
    if (color) span.style.color = color;
    if (bold) span.style.fontWeight = '700';
    if (italic) span.style.fontStyle = 'italic';
    out.append(span);
  }
  return out;
}

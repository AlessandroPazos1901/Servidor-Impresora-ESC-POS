// Comanda de 80 mm, CP850, 47 columnas. Port 1:1 de SUNAPI/app/Services/KitchenFormatter.php:
// si cambias el diseño aquí, el papel de los restaurantes que aún imprimen por SUNAPI no cambia.
const iconv = require("iconv-lite");

const W = 47;
const esc = (s) => Buffer.from(s, "latin1");

// Igual que wordwrap($s, $width, "\n", true) de PHP: corta en espacios y parte palabras largas.
function wrap(value, width) {
  const lines = [];
  for (const raw of value.split("\n")) {
    if (raw.length <= width) { lines.push(raw); continue; }
    let line = null; // null = línea vacía; "" es una palabra vacía (espacios iniciales) y se conserva
    for (let word of raw.split(" ")) {
      while (word.length > width) {
        if (line !== null) { lines.push(line); line = null; }
        lines.push(word.slice(0, width));
        word = word.slice(width);
      }
      if (line === null) line = word;
      else if (line.length + 1 + word.length <= width) line += " " + word;
      else { lines.push(line); line = word; }
    }
    if (line !== null) lines.push(line);
  }
  return lines.join("\n");
}

function text(value, width = W) {
  const clean = String(value).replace(/[\x00-\x1F\x7F-\x9F]/g, " ");
  return iconv.encode(wrap(clean, width) + "\n", "cp850");
}

// Dos columnas en la misma línea; si no caben, una debajo de la otra.
function row(left, right, width = W) {
  const gap = width - left.length - right.length;
  return gap >= 1 ? text(left + " ".repeat(gap) + right, width)
    : Buffer.concat([text(left, width), text(right, width)]);
}

const TITLES = { adicion: "ADICION", actualizacion: "ACTUALIZACION", cancelacion: "CANCELACION", reimpresion: "REIMPRESION" };

function limaParts(iso) {
  if (!iso) return { time: "", date: "" };
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { time: "", date: "" };
  const opts = { timeZone: "America/Lima" };
  return {
    time: new Intl.DateTimeFormat("en-GB", { ...opts, hour: "2-digit", minute: "2-digit", hour12: false }).format(d),
    date: new Intl.DateTimeFormat("en-GB", { ...opts, day: "2-digit", month: "2-digit", year: "numeric" }).format(d),
  };
}

// Una nota por unidad que la lleva (restaurante, lib/opciones.js#notaUnidad). Iguales se juntan con su
// cantidad y lo que queda sin nota sale como "normal", igual que la pantalla de cocina:
// 3 platos, 2 para llevar -> "2x Para llevar", "1x normal". Si todas las unidades llevan la misma nota,
// va sin cantidad. Port 1:1 de KitchenFormatter::groupNotes en SUNAPI.
function groupNotes(notes, cantidad) {
  const counts = new Map();
  for (const n of notes) {
    const k = String(n ?? "").trim();
    if (k) counts.set(k, (counts.get(k) || 0) + 1);
  }
  const withNote = [...counts.values()].reduce((a, b) => a + b, 0);
  const normal = Math.floor(Number(cantidad) || 0) - withNote;
  if (counts.size === 1 && normal <= 0) return [...counts.keys()];
  const lines = [...counts].map(([n, c]) => `${c}x ${n}`);
  if (counts.size && normal > 0) lines.push(`${normal}x normal`);
  return lines;
}

/** @param {{kind: string, station: string, ticket: object}} payload */
function formatComanda({ kind, station, ticket }) {
  const items = Array.isArray(ticket?.items) ? ticket.items : [];
  // ponytail: el aviso de cambio de mesa llega como item con ese prefijo (lo arma el trigger de Supabase).
  const notice = (item) => String(item.nombre ?? "").startsWith("CAMBIO DE MESA");
  const notes = (item) => (Array.isArray(item.notas) ? item.notas : []);
  let title = TITLES[kind] ?? "NUEVO PEDIDO";
  if (items.length === 1 && notice(items[0])) title = "CAMBIO DE MESA";

  const out = [esc("\x1B@\x1Bt\x02\x1B!\x00\x1Ba\x01\x1BE\x01\x1B!\x30"), text(title, 23), esc("\x1B!\x00"),
    text(String(station).toUpperCase()), esc("\x1BE\x00\x1Ba\x00" + "-".repeat(W) + "\n\x1B!\x20")];
  const { time, date } = limaParts(ticket.created_at);
  const mesa = String(ticket.mesa ?? "-");
  out.push(row("MESA: " + mesa, time, 23), esc("\x1B!\x00"), row("Por: " + (ticket.atendido_por ?? "Admin"), date));
  const service = String(ticket.servicio ?? "");
  if (service !== "" && !["mesa", mesa.toLowerCase()].includes(service.toLowerCase())) out.push(text("Servicio: " + service));
  out.push(esc("-".repeat(W) + "\n"));

  let section = null;
  for (const item of items) {
    if (notice(item)) {
      out.push(esc("\n\x1B!\x20"), text(String(item.nombre).slice(10), 23), esc("\x1B!\x00"));
      for (const n of notes(item)) out.push(text("  * " + n));
      continue;
    }
    const label = item.eliminado || kind === "cancelacion" ? "ELIMINA"
      : item.nota_actualizada ? "ESPECIFICACION"
      : kind === "adicion" || kind === "actualizacion" ? "AGREGA" : "PRODUCTOS";
    if (section !== label) {
      out.push(esc((section === null ? "" : "\n") + "\x1BE\x01"), text(label + ":"), esc("\x1BE\x00"));
      section = label;
    }
    // Producto en doble alto + doble ancho + negrita (23 columnas); notas en doble alto + negrita
    // (47 columnas). La negrita es lo que separa la "l" de la "i" en la letra de la impresora.
    out.push(esc("\n\x1B!\x38"), text(`- ${item.cantidad} ${item.nombre}`, 23), esc("\x1B!\x18"));
    for (const n of groupNotes(notes(item), item.cantidad)) out.push(text("  * " + n));
    if (item.nota_actualizada && notes(item).length === 0) out.push(text("  * Sin especificaciones"));
    out.push(esc("\x1B!\x00"));
  }
  out.push(esc("\n" + "-".repeat(W) + "\n\n\n\x1DV\x42\x00"));
  return Buffer.concat(out);
}

module.exports = { formatComanda, wrap, groupNotes };

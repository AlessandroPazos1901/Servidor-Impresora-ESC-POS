// node src/printer/formatter.selfcheck.js
const assert = require("assert");
const net = require("net");
const iconv = require("iconv-lite");
const { formatComanda, wrap, groupNotes } = require("./formatter");
const { send, deliver, privateIpv4 } = require("./transport");

const read = (buf) => iconv.decode(buf, "cp850");

// wrap = wordwrap(..., true) de PHP
assert.strictEqual(wrap("hola mundo", 47), "hola mundo");
assert.strictEqual(wrap("aaa bbb ccc", 7), "aaa bbb\nccc");
assert.strictEqual(wrap("abcdefghij", 4), "abcd\nefgh\nij");

const ticket = { mesa: "5", servicio: "Mesa", atendido_por: "Ana", created_at: "2026-11-22T19:05:00Z",
  items: [{ nombre: "Lomo saltado", cantidad: 2, notas: ["sin cebolla"] }, { nombre: "Chicha", cantidad: 1, eliminado: true }] };
const out = read(formatComanda({ kind: "pedido", station: "cocina", ticket }));
assert.ok(out.includes("NUEVO PEDIDO") && out.includes("COCINA"));
assert.ok(out.includes("14:05") && out.includes("22/11/2026"), "hora y fecha en Lima");
assert.ok(out.includes("PRODUCTOS:") && out.includes("- 2 Lomo saltado") && out.includes("  * 1x sin cebolla") && out.includes("  * 1x normal"));

// Notas por unidad agrupadas como en la pantalla de cocina.
assert.deepStrictEqual(groupNotes(["Para llevar", "Para llevar"], 3), ["2x Para llevar", "1x normal"]);
assert.deepStrictEqual(groupNotes(["Para llevar"], 3), ["1x Para llevar", "2x normal"]);
assert.deepStrictEqual(groupNotes(["Para llevar"], 1), ["Para llevar"], "todas iguales: sin cantidad");
assert.deepStrictEqual(groupNotes(["Para llevar", "Para llevar"], 2), ["Para llevar"]);
assert.deepStrictEqual(groupNotes(["Para llevar · Sin ensalada", "Para llevar"], 3), ["1x Para llevar · Sin ensalada", "1x Para llevar", "1x normal"]);
assert.deepStrictEqual(groupNotes([], 2), []);
assert.deepStrictEqual(groupNotes(["Sin ají"], 1.5), ["Sin ají"], "cantidad decimal");
assert.ok(out.includes("ELIMINA:") && out.includes("- 1 Chicha"));
assert.ok(!out.includes("Servicio:"), "servicio 'Mesa' no se imprime");
assert.ok(out.endsWith("\x1DV\x42\x00"), "corta el papel");
assert.ok(out.includes("\x1B!\x38- 2 Lomo saltado"), "producto grande y en negrita");
assert.ok(out.includes("\x1B!\x18  * 1x sin cebolla"), "notas en doble alto y negrita");

const add = read(formatComanda({ kind: "adicion", station: "barra", ticket: { ...ticket, servicio: "Delivery", items: [{ nombre: "Pisco", cantidad: 1, nota_actualizada: true }] } }));
assert.ok(add.includes("ADICION") && add.includes("ESPECIFICACION:") && add.includes("Sin especificaciones") && add.includes("Servicio: Delivery"));

const mesa = read(formatComanda({ kind: "actualizacion", station: "cocina", ticket: { ...ticket, items: [{ nombre: "CAMBIO DE MESA: 5 -> 8", cantidad: 1 }] } }));
assert.ok(mesa.includes("CAMBIO DE MESA") && mesa.includes("MESA: 5 -> 8") && !mesa.includes("AGREGA"));

assert.ok(read(formatComanda({ kind: "pedido", station: "cocina", ticket: { ...ticket, items: [{ nombre: "Ají de gallina", cantidad: 1 }] } })).includes("Ají de gallina"), "CP850 con tildes");

assert.ok(privateIpv4("192.168.1.50") && privateIpv4("10.0.0.1") && privateIpv4("172.20.1.1"));
assert.ok(!privateIpv4("8.8.8.8") && !privateIpv4("127.0.0.1") && !privateIpv4("172.32.0.1") && !privateIpv4("x"));

(async () => {
  assert.strictEqual((await send("8.8.8.8", 9100, Buffer.from("x"))).status, "failed", "IP pública rechazada");
  // Impresora falsa en loopback: recibe los bytes completos -> 'sent'.
  let received = Buffer.alloc(0);
  const server = net.createServer((s) => s.on("data", (d) => { received = Buffer.concat([received, d]); })).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const { port } = server.address();
  const bytes = formatComanda({ kind: "pedido", station: "cocina", ticket });
  assert.strictEqual((await deliver("127.0.0.1", port, bytes)).status, "sent");
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(received.equals(bytes), "la impresora recibe exactamente los bytes");
  server.close();
  // Puerto cerrado: no conectó, no salió papel -> 'failed' (se puede reintentar solo).
  assert.strictEqual((await deliver("127.0.0.1", port, bytes)).status, "failed");
  console.log("formatter.selfcheck OK");
})();

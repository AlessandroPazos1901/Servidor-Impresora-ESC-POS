// Envío TCP crudo a la impresora (9100). Ningún protocolo prueba que salió papel, así que un fallo
// DESPUÉS de conectar es ambiguo ('uncertain') y nunca se reimprime solo. Misma semántica que
// SUNAPI/app/Services/KitchenTransport.php.
const net = require("net");

function privateIpv4(ip) {
  const p = String(ip).split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  return p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168);
}

/** @returns {Promise<{status: 'sent'|'failed'|'uncertain', message: string}>} */
function send(ip, port, bytes) {
  if (!privateIpv4(ip) || !(port >= 1 && port <= 65535)) {
    return Promise.resolve({ status: "failed", message: "Dirección de impresora inválida." });
  }
  return deliver(ip, port, bytes);
}

function deliver(ip, port, bytes) {
  return new Promise((resolve) => {
    let connected = false;
    let done = false;
    const finish = (result) => { if (!done) { done = true; clearTimeout(deadline); socket.destroy(); resolve(result); } };
    const socket = net.connect({ host: ip, port });
    socket.setTimeout(3000);
    const deadline = setTimeout(() => finish(connected
      ? { status: "uncertain", message: "Tiempo agotado después de iniciar el envío. Revisa el papel antes de reintentar." }
      : { status: "failed", message: "No se pudo conectar a la impresora. Revisa la red y el encendido." }), 8000);
    socket.on("connect", () => {
      connected = true;
      socket.end(bytes, () => finish({ status: "sent", message: "Datos enviados a la impresora; confirma la salida de papel." }));
    });
    socket.on("timeout", () => socket.emit("error", new Error("timeout")));
    socket.on("error", () => finish(connected
      ? { status: "uncertain", message: "Envío interrumpido. Revisa el papel antes de reintentar." }
      : { status: "failed", message: "No se pudo conectar a la impresora. Revisa la red y el encendido." }));
  });
}

module.exports = { send, deliver, privateIpv4 };

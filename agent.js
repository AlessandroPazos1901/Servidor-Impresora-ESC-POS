// Agente de impresión de comandas. Abre la conexión HACIA Supabase (Realtime), sin ngrok ni puertos
// abiertos: escucha kitchen_print_jobs de su organización (RLS), reclama cada trabajo con un CAS en la
// base y lo manda por TCP a la impresora de su estación.
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { createClient } = require("@supabase/supabase-js");
const { formatComanda } = require("./src/printer/formatter");
const { send } = require("./src/printer/transport");

const LOG_DIR = path.join(__dirname, "logs");
fs.mkdirSync(LOG_DIR, { recursive: true });
function log(level, message) {
  const line = `${new Date().toISOString()} [${level}] ${message}`;
  console.log(line);
  // ponytail: un archivo por día; borrar los viejos a mano o con la tarea de limpieza si llegan a molestar.
  try { fs.appendFileSync(path.join(LOG_DIR, `agente-${line.slice(0, 10)}.log`), line + "\n"); } catch { /* el log nunca tumba la impresión */ }
}

const env = (name) => {
  const value = process.env[name];
  if (!value) { log("error", `Falta ${name} en .env`); process.exit(1); }
  return value;
};

function station(name) {
  const mode = process.env[`${name.toUpperCase()}_MODE`] || "screen";
  if (!["screen", "printer", "both"].includes(mode)) { log("error", `${name.toUpperCase()}_MODE inválido: ${mode}`); process.exit(1); }
  if (mode === "screen") return { mode };
  return { mode, ip: env(`${name.toUpperCase()}_IP`), port: Number(process.env[`${name.toUpperCase()}_PORT`] || 9100) };
}
const STATIONS = { cocina: station("cocina"), barra: station("barra") };
const MAX_ATTEMPTS = 4;          // reintentos automáticos solo para 'failed' (no conectó: no salió papel)
const WINDOW_MS = 15 * 60 * 1000; // igual que operaciones-locales: una comanda vieja ya no sirve en cocina

const supabase = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), {
  auth: { persistSession: false, autoRefreshToken: true },
});

// Una cola por impresora: cocina y barra pueden compartirla y las comandas no se mezclan en el papel.
const printerQueues = new Map();
const inFlight = new Set();
function enqueue(key, task) {
  const next = (printerQueues.get(key) || Promise.resolve()).then(task, task);
  printerQueues.set(key, next.catch(() => {}));
  return next;
}

async function process_(job) {
  const config = STATIONS[job.station];
  if (!config || config.mode === "screen" || inFlight.has(job.id)) return;
  if (!["pending", "failed"].includes(job.status) || job.attempts >= MAX_ATTEMPTS) return;
  if (Date.now() - new Date(job.created_at).getTime() > WINDOW_MS) return;
  inFlight.add(job.id);
  try {
    await enqueue(`${config.ip}:${config.port}`, async () => {
      // Formatear antes de reclamar: un ticket malformado no debe quedar 'uncertain'.
      let bytes;
      try { bytes = formatComanda({ kind: job.kind, station: job.station, ticket: job.ticket }); } catch (e) {
        log("error", `Comanda ${job.id} no se pudo formatear: ${e.message}`);
        return;
      }
      // El CAS deja el trabajo 'uncertain' ANTES de tocar el socket: si el agente muere a mitad, nadie lo reimprime solo.
      const { data: claimed, error } = await supabase.rpc("kitchen_print_job_claim", { p_job_id: job.id, p_attempts: job.attempts }).maybeSingle();
      if (error) { log("error", `No se pudo reclamar ${job.id}: ${error.message}`); return; }
      if (!claimed) return; // otro proceso lo tomó, cambió de estado o la estación no es del agente
      const result = await send(config.ip, config.port, bytes);
      const { error: finishError } = await supabase.rpc("kitchen_print_job_finish",
        { p_job_id: job.id, p_status: result.status, p_error: result.status === "sent" ? null : result.message });
      if (finishError) log("error", `Comanda ${job.id} quedó sin estado final: ${finishError.message}`);
      log(result.status === "sent" ? "info" : "warning", `Comanda ${job.id}, área ${job.station}, estado ${result.status}.`);
      if (result.status === "failed" && claimed.attempts < MAX_ATTEMPTS) {
        // ponytail: reintento con espera creciente en memoria; si el agente se reinicia, lo retoma catchUp().
        setTimeout(() => process_({ ...job, status: "failed", attempts: claimed.attempts }), 5000 * claimed.attempts);
      }
    });
  } finally {
    inFlight.delete(job.id);
  }
}

async function catchUp() {
  const since = new Date(Date.now() - WINDOW_MS).toISOString();
  const { data, error } = await supabase.from("kitchen_print_jobs").select("*")
    .in("status", ["pending", "failed"]).lt("attempts", MAX_ATTEMPTS).gte("created_at", since)
    .order("created_at", { ascending: true }).limit(100);
  if (error) return log("error", `No se pudo leer la cola: ${error.message}`);
  if (data.length) log("info", `Retomando ${data.length} comanda(s) pendientes.`);
  for (const job of data) process_(job);
}

// El claim solo toma jobs de estaciones con source='agente': registrar SIEMPRE antes de catchUp().
async function register() {
  const { error } = await supabase.rpc("kitchen_agent_register", { p_stations: STATIONS });
  if (error) { log("error", `No se pudo registrar el agente: ${error.message}`); return false; }
  return true;
}

async function main() {
  const { error } = await supabase.auth.signInWithPassword({ email: env("AGENT_EMAIL"), password: env("AGENT_PASSWORD") });
  if (error) { log("error", `Login fallido: ${error.message}`); process.exit(1); }
  log("info", `Sesión iniciada. Estaciones: ${JSON.stringify(STATIONS)}`);
  supabase.channel("kitchen-print-agent")
    .on("postgres_changes", { event: "*", schema: "public", table: "kitchen_print_jobs" }, ({ new: job }) => {
      if (job && job.status === "pending") process_(job);
    })
    .subscribe((status, err) => {
      // SUBSCRIBED también llega en cada reconexión: ahí se recupera lo que entró mientras no había red.
      if (status === "SUBSCRIBED") { log("info", "Conectado a Realtime."); register().then((ok) => ok && catchUp()); }
      else log("warning", `Realtime: ${status}${err ? ` (${err.message})` : ""}`);
    });
}

process.on("unhandledRejection", (e) => log("error", `Promesa rechazada: ${e?.message || e}`));
main();

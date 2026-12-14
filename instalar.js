// Punto de entrada del .exe. Con doble clic instala; la tarea programada lo arranca con --servicio y corre el agente.
const fs = require("fs");
const path = require("path");
const { execFileSync, spawn } = require("child_process");
const readline = require("node:readline/promises");


const SUPABASE_URL = "https://beujruzjlmgzyjihurkl.supabase.co";
// Llave pública (anon): la seguridad la pone RLS + la cuenta del restaurante.
const SUPABASE_ANON_KEY = process.env.BUILD_ANON_KEY; // la pone el build (npm run exe), sale de restaurante/.env
const DIR = path.join(process.env.ProgramData || "C:\\ProgramData", "AgenteImpresion");
const EXE = path.join(DIR, "agente-impresion.exe");
const TAREA = "AgenteImpresionComandas";
const ps = (script) => execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], { stdio: "pipe" }).toString();

function esAdmin() {
  try { execFileSync("net", ["session"], { stdio: "ignore" }); return true; } catch { return false; }
}

async function instalar() {
  if (!esAdmin()) {
    // Se vuelve a abrir pidiendo permisos de administrador (la tarea corre como SYSTEM al iniciar Windows).
    spawn("powershell", ["-NoProfile", "-Command", `Start-Process -FilePath '${process.execPath}' -Verb RunAs`], { detached: true, stdio: "ignore" }).unref();
    return;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log("Instalación del programa de impresión de comandas\n");
  const { createClient } = require("@supabase/supabase-js");
  const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });

  let email, password;
  for (;;) {
    const usuario = (await rl.question("Usuario del restaurante (el del admin): ")).trim().toLowerCase();
    password = (await rl.question("Contraseña: ")).trim();
    email = usuario.includes("@") ? usuario : (await supabase.rpc("get_email_by_username", { p_username: usuario })).data;
    const { data, error } = email ? await supabase.auth.signInWithPassword({ email, password }) : { error: true };
    if (!error && data?.user) break;
    console.log("Usuario o contraseña incorrectos. Intenta de nuevo.\n");
  }
  const ip = async (texto) => {
    for (;;) {
      const v = (await rl.question(texto)).trim();
      if (!v || /^\d{1,3}(\.\d{1,3}){3}$/.test(v)) return v;
      console.log("Escribe una IP como 192.168.1.200, o deja vacío.");
    }
  };
  const cocina = await ip("IP de la impresora de cocina (vacío si cocina no imprime): ");
  const barra = await ip("IP de la impresora de barra (vacío si barra no imprime): ");

  try { ps(`Stop-ScheduledTask -TaskName ${TAREA} -ErrorAction SilentlyContinue`); } catch { /* no estaba instalada */ }
  fs.mkdirSync(DIR, { recursive: true });
  if (path.resolve(process.execPath) !== path.resolve(EXE)) {
    for (let i = 0; ; i++) { // el proceso anterior puede tardar un momento en soltar el .exe
      try { fs.copyFileSync(process.execPath, EXE); break; } catch (e) { if (i > 10) throw e; await new Promise((r) => setTimeout(r, 500)); }
    }
  }
  const linea = (nombre, v) => `${nombre}_MODE=${v ? "printer" : "screen"}\n${nombre}_IP=${v}\n${nombre}_PORT=9100\n`;
  fs.writeFileSync(path.join(DIR, ".env"),
    `SUPABASE_URL=${SUPABASE_URL}\nSUPABASE_ANON_KEY=${SUPABASE_ANON_KEY}\nAGENT_EMAIL=${email}\nAGENT_PASSWORD=${password}\n` +
    linea("COCINA", cocina) + linea("BARRA", barra));
  // Mismo registro que install.ps1: arranca con Windows y se reinicia cada minuto si se cae.
  ps(`$a = New-ScheduledTaskAction -Execute '${EXE}' -Argument '--servicio' -WorkingDirectory '${DIR}'
$t = New-ScheduledTaskTrigger -AtStartup
$s = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$p = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName ${TAREA} -Action $a -Trigger $t -Settings $s -Principal $p -Force | Out-Null
Start-ScheduledTask -TaskName ${TAREA}`);
  console.log(`\nListo. El programa ya está imprimiendo y arranca solo con Windows.\nRegistro: ${path.join(DIR, "logs")}`);
  await rl.question("\nPresiona Enter para cerrar.");
  rl.close();
}

if (process.argv.includes("--servicio")) {
  process.chdir(path.dirname(process.execPath)); // el .env y los logs viven junto al .exe instalado
  require("./agent");
} else instalar().catch(async (e) => {
  console.error(`\nNo se pudo instalar: ${e.message}`);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  await rl.question("Presiona Enter para cerrar.");
  process.exit(1);
});

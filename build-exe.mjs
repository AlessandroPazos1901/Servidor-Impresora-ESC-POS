// Arma dist/agente-impresion.exe (Node SEA): un solo archivo, sin instalar Node en la PC del restaurante.
// Uso: npm run exe. La llave anon sale de ../restaurante/.env (VITE_SUPABASE_KEY) o de BUILD_ANON_KEY.
import { execSync } from "node:child_process";
import fs from "node:fs";

const envFile = new URL("../restaurante/.env", import.meta.url);
const key = process.env.BUILD_ANON_KEY ||
  (fs.existsSync(envFile) && fs.readFileSync(envFile, "utf8").match(/^VITE_SUPABASE_KEY=(.+)$/m)?.[1].trim());
if (!key) throw new Error("Falta la llave anon: BUILD_ANON_KEY o ../restaurante/.env");

const run = (cmd) => execSync(cmd, { stdio: "inherit" });
fs.mkdirSync("dist", { recursive: true });
run(`npx --yes esbuild@0.25 instalar.js --bundle --platform=node --format=cjs --outfile=dist/agente.cjs --define:process.env.BUILD_ANON_KEY=${JSON.stringify(JSON.stringify(key))}`);
fs.writeFileSync("dist/sea-config.json", JSON.stringify({ main: "dist/agente.cjs", output: "dist/sea.blob", disableExperimentalSEAWarning: true }));
run("node --experimental-sea-config dist/sea-config.json");
fs.copyFileSync(process.execPath, "dist/agente-impresion.exe");
run("npx --yes postject@1.0.0-alpha.6 dist/agente-impresion.exe NODE_SEA_BLOB dist/sea.blob --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2 --overwrite");
for (const f of ["agente.cjs", "sea-config.json", "sea.blob"]) fs.rmSync(`dist/${f}`);
console.log("Listo: dist/agente-impresion.exe");

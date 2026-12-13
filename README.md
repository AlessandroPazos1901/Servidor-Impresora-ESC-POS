# Agente de impresión de comandas

Corre en una PC del restaurante e imprime las comandas en impresoras térmicas de red (ESC/POS, TCP 9100).
Es para los restaurantes que no usan pantallas en cocina o barra.

No recibe conexiones: el agente **se conecta a Supabase** (Realtime), así que no hacen falta ngrok, IP pública ni
abrir puertos.

```
restaurante (navegador) ── inserta pedido ──► Supabase: trigger encola en kitchen_print_jobs
                                                  │ Realtime (WSS saliente)
                                                  ▼
                                          agente (esta PC) ── TCP 9100 ──► impresora LAN
```

## Cómo funciona

1. Inicia sesión con una cuenta del restaurante (`admin`, `cajero` o `cocina`). RLS le deja ver solo su organización.
2. Llama a `kitchen_agent_register` con los modos de `cocina` y `barra` (`screen | printer | both`). A partir de ahí,
   esas estaciones quedan con `source='agente'` y la Edge Function `operaciones-locales` deja de enviarlas a SUNAPI.
3. Al conectarse (y en cada reconexión) retoma los trabajos `pending`/`failed` de los últimos 15 minutos. Después
   escucha los cambios de `kitchen_print_jobs` por Realtime. No hace polling.
4. Para cada trabajo:
   - Formatea la comanda.
   - La reclama con `kitchen_print_job_claim`, un CAS en la base que la deja en `uncertain` antes de abrir el socket.
   - La envía por TCP.
   - Cierra el trabajo con `kitchen_print_job_finish`.
5. Estados finales:
   - `sent`: la impresora recibió todos los bytes.
   - `failed`: no se pudo conectar, así que no salió papel. Se reintenta solo, con espera creciente, hasta 4 intentos.
   - `uncertain`: se cortó después de conectar. **No se reimprime solo**: alguien revisa el papel y reintenta desde la
     cola de impresión de la app.

Una cola por impresora: si cocina y barra comparten impresora, las comandas no se mezclan en el papel.
El formato es una copia byte a byte de `SUNAPI/app/Services/KitchenFormatter.php` (80 mm, CP850, 47 columnas).

## Instalación

Requisitos: Windows, Node.js 22+ y que la PC esté en la misma red que las impresoras.

1. Elige la cuenta con la que entrará el programa. La del **admin** del restaurante sirve tal cual. Una de rol
   `cajero` o `cocina` también, pero su horario tiene que cubrir todo el servicio, porque fuera de horario la base
   no le muestra las comandas.
2. Copia `.env.example` a `.env` y complétalo: URL y anon key de Supabase, email y clave del usuario, y el modo, IP y
   puerto de cada estación.
3. Como administrador: `powershell -ExecutionPolicy Bypass -File .\install.ps1`

`install.ps1` instala las dependencias, corre el self-check y registra la tarea programada
`AgenteImpresionComandas`. La tarea arranca con Windows y reinicia el agente si se cae.

- Logs: `logs\agente-AAAA-MM-DD.log`
- Detener: `Stop-ScheduledTask AgenteImpresionComandas`
- Probar sin instalar: `npm install && npm start`
- Self-check (formato y envío contra una impresora falsa): `npm run check`

## Archivos

| Archivo | Qué hace |
|---|---|
| `agent.js` | Login, registro de estaciones, Realtime, cola por impresora, reintentos |
| `src/printer/formatter.js` | Comanda → bytes ESC/POS |
| `src/printer/transport.js` | Envío TCP con semántica `sent` / `failed` / `uncertain` (solo IPv4 privadas) |
| `src/printer/formatter.selfcheck.js` | Self-check con `assert` |
| `install.ps1` | Instalación como tarea programada |

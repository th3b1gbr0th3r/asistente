# Bitácora de Construcción y Cambios

Registro cronológico de todo lo implementado, corregido y verificado en el repositorio `/home/jgonzalezr/gemini/asistente`.

---

## 2026-12-06 — Puesta en marcha completa (Fase 1: `@sysadmin` + WhatsApp + CLI/`agy`)

### 1. Diagnóstico inicial y base del proyecto
- Base inicial del proyecto Node.js (ESM) con `@google/genai` (`2.32.0`), `@whiskeysockets/baileys` (`7.1.0`), `dotenv`, `pino` y `qrcode-terminal`.
- Módulos base de seguridad y ejecución: `src/config.js`, `src/security.js`, `src/executor.js` y `test/security.test.js` (5 tests).
- Compatibilidad con **Netskope** añadida en `asistente.service` mediante `NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt` y `SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt`.

### 2. Corrección de vinculación de WhatsApp en Baileys 7.1.0
- **Problema detectado:** Al intentar vincular el móvil mediante QR, WhatsApp rechazaba el emparejamiento y cerraba la conexión con `statusCode: 408`.
- **Causa raíz:** `browser: ['Asistente Linux', 'Desktop', '1.0.0']` provocaba que Baileys 7.1.0 generase un QR de tipo `CompanionWebClientType.ELECTRON` (`7`) y plataforma `Desktop` incompatible con `WEB_BROWSER`, además de usar `fetchLatestBaileysVersion()` en lugar de la versión actual de WhatsApp Web.
- **Solución aplicada en `src/index.js`:**
  - Cambio a `Browsers.ubuntu('Chrome')` (`['Ubuntu', 'Chrome', '22.04.4']`).
  - Uso de `fetchLatestWaWebVersion()` cacheado (con fallback a `fetchLatestBaileysVersion()`).
  - Uso de `makeCacheableSignalKeyStore(state.keys, logger)`.
  - Reconexión rápida (`0.5s`) ante `DisconnectReason.restartRequired` (`515`) tras completar el emparejamiento.
  - Soporte añadido para vinculación alternativa por código de 8 caracteres (`--pair <telefono>` o `WHATSAPP_PAIR_PHONE`).
- **Resultado:** Vinculación completada con éxito (`34XXXXXXXXX@s.whatsapp.net`) y confirmación funcional de `/ayuda` en el chat `"Tú"`.

### 3. Soporte nativo de notas de voz en WhatsApp
- Añadido `transcribeAudio(audioBuffer, mimeType)` en `src/agent.js` usando `inlineData` nativo de `@google/genai` (`gemini-2.5-flash`, `temperature: 0`), normalizando MIME types como `audio/ogg; codecs=opus` → `audio/ogg`.
- Añadida descarga segura de audios en `src/index.js` con `downloadMediaMessage()`, límite de `15 MB`, confirmación visual `🎙️ "_transcripción_"` y registro en `data/audit.log` (`voice_note_transcribed`).
- Añadida salvaguarda de seguridad: las aprobaciones de comandos con permisos (`aprobar` / `si`) están bloqueadas por voz y requieren confirmación escrita.
- Nivel de logs de Baileys ajustado por defecto a `error` para eliminar ruido de sincronización inicial.

### 4. Refactorización a arquitectura unificada (Multi-Agente + Socket IPC + CLI/`agy`)
- **Registro multi-agente:**
  - Creado `src/agents/sysadmin.js` (`@sysadmin`) encapsulando las herramientas `run_readonly_command` y `propose_admin_command` y sus instrucciones.
  - Creado `src/agents/index.js` (`AgentRegistry`) con validación contra colisión de herramientas, enrutado y listado (`/agentes`).
- **Núcleo compartido:**
  - Creado `src/core.js` (`PersonalAssistantCore`) desacoplado del transporte, con cola serializada compartida entre WhatsApp y CLI/`agy`, comandos rápidos (`/ayuda`, `/agentes`, `/estado`, `/pendientes`, `/limpiar`), soporte `@<agente> <mensaje>` y flujo unificado de aprobaciones.
  - Refactorizado `src/agent.js` para usar `AgentRegistry` e inyectar contexto del canal (`whatsapp`, `cli`, `agy`).
- **IPC local Unix Socket:**
  - Creado `src/ipc-server.js` exponiendo `GET /health`, `GET /agents`, `GET /pending` y `POST /message` en `data/asistente.sock` con permisos `0600`.
  - Refactorizado `src/index.js` como daemon único que arranca `PersonalAssistantCore`, el servidor IPC local y la sesión de WhatsApp.
- **Cliente CLI global:**
  - Creado `src/cli.js`, registrado en `package.json` (`bin.asistente`, script `npm run cli`) e instalado enlace simbólico en `~/.local/bin/asistente`.
  - Soporta consultas puntuales, chat interactivo REPL, `--status`, `--agy`, `--json`, `--agent <id>` y modo `--standalone`.

### 5. Despliegue de servicio en segundo plano y verificación
- Generado `/home/jgonzalezr/gemini/asistente/.env` con permisos `0600` (`GEMINI_API`, `LOGIN_ASISTENTE`, `GEMINI_MODEL=gemini-2.5-flash`).
- Actualizado `asistente.service` con `EnvironmentFile=/home/jgonzalezr/gemini/asistente/.env`, copiado a `~/.config/systemd/user/asistente.service`, habilitado y arrancado (`systemctl --user enable --now asistente.service`).
- Verificación completa:
  - `node --check` sobre todos los archivos en `src/` y `src/agents/` → OK.
  - `npm test` → **9/9 tests pasando** (`test/security.test.js` + `test/core-ipc.test.js`).
  - `systemctl --user status asistente.service` → `active (running)`.
  - `asistente --status` → socket IPC activo y WhatsApp conectado.
  - `asistente --agy /agentes` → respuesta live del daemon confirmada.

### 6. Documentación completa del repositorio
- Creados `docs/ARQUITECTURA.md`, `docs/OPERACION.md`, `docs/ROADMAP.md` (incluyendo especificación detallada de la Fase 2 `@gmail`) y `docs/BITACORA.md`.
- Actualizado `README.md` como portada e índice de documentación.

### 7. Corrección de error 404 de modelo Gemini y comandos por voz
- **Problema detectado:** Al enviar la nota de voz `"agentes"`, la API de Gemini devolvió `404 NOT_FOUND` porque `models/gemini-2.5-flash` dejó de estar disponible para nuevas cuentas, recomendando `models/gemini-3.5-flash-lite`.
- **Solución aplicada:**
  - Actualizado `GEMINI_MODEL` a `gemini-3.5-flash-lite` en `.env`, `.env.example` y `src/config.js`.
  - Mejorado `src/core.js` para que al dictar por nota de voz comandos rápidos sin barra (ej. `"agentes"`, `"ayuda"`, `"estado"`, `"pendientes"`, `"limpiar"`, incluso con puntuación final o `"barra agentes"`) se ejecuten directamente como comandos rápidos.
  - Reiniciado `asistente.service` y verificado extremo a extremo con consulta real a Gemini + `@sysadmin`.

### 8. Herramienta directa `lock_screen` y corrección de puntuación en aprobaciones
- **Problema detectado:** Al responder `"Sí."` por nota de voz para aprobar `loginctl lock-session`, el punto final impedía que `parseApprovalCommand` lo interceptara; además `loginctl lock-session` (singular) falla desde un servicio `systemd --user` al no tener `XDG_SESSION_ID`.
- **Solución aplicada:**
  - Añadida la herramienta directa `lock_screen` en `src/agents/sysadmin.js` (usa `cinnamon-screensaver-command -l` con fallback a `loginctl lock-sessions`, sin requerir confirmación extra).
  - Reforzadas las instrucciones de `@sysadmin` para que nunca afirme haber ejecutado un comando propuesto.
  - Mejorado `parseApprovalCommand` en `src/core.js` para ignorar puntuación (`Sí.`, `¡Sí!`, etc.) y cubierto en `test/core-ipc.test.js`.

### 9. Protección anti-bloqueo de cola para apps gráficas (`detached` + cierre seguro de pipes)
- **Problema detectado:** Al aprobar `flatpak run de.nagstamon.nagstamon`, la app gráfica heredó los descriptores `stdout`/`stderr` de `bash`, impidiendo que el evento `close` de Node se disparase tras el timeout y dejando congelada la cola de mensajes para peticiones posteriores (incluido el bloqueo de pantalla).
- **Solución aplicada:**
  - En `src/executor.js`: `runSpawn` ahora resuelve tras `exit` (250 ms de gracia) y tras timeout/SIGKILL destruyendo los streams heredados, garantizando que ningún subproceso nieto pueda congelar la cola.
  - Añadido modo `detached: true` en `src/executor.js`, `src/security.js` y `src/agents/sysadmin.js` para lanzar aplicaciones gráficas (`flatpak run`, etc.) en segundo plano (`detached: true, stdio: 'ignore', unref()`) con respuesta inmediata.
  - Añadido test específico en `test/security.test.js` (10/10 tests pasando).

### 10. Soporte solo lectura para Flatpak / ventanas (`flatpak ps`, `wmctrl -l`) y `KillMode=process`
- Permitidos comandos de solo lectura `flatpak` (`ps`, `list`, `info`, `search`, `history`, `remotes`, `permissions`) y `wmctrl -l` en `src/security.js` (manteniendo bloqueados `flatpak run` / `flatpak kill` / `wmctrl -c` para requerir aprobación).
- Actualizadas las instrucciones de `@sysadmin` en `src/agents/sysadmin.js` para inspeccionar apps con `flatpak ps` / `pgrep -fa` y detener Flatpaks con `flatpak kill <app_id>`.
- Añadido `KillMode=process` en `asistente.service` para que reiniciar el servicio no cierre aplicaciones gráficas lanzadas previamente en segundo plano.

### 11. Resumen obligatorio tras alcanzar el límite de rondas de herramientas (`MAX_TOOL_ROUNDS`)
- **Problema detectado:** En diagnósticos largos (ej. inspeccionando `/usr/share/applications/antigravity.desktop`), Gemini agotaba `MAX_TOOL_ROUNDS` (6) ejecutando comandos seguidos y el bucle terminaba sin una llamada final de respuesta, devolviendo `"No pude generar una respuesta en este momento"`.
- **Solución aplicada en `src/agent.js`:**
  - Subido `MAX_TOOL_ROUNDS` de 6 a 10.
  - Si se alcanza el límite de rondas, se realiza una llamada final a Gemini **sin herramientas** para resumir todo lo encontrado y proponer el siguiente paso en lugar de descartar los resultados.

### 12. Mejoras de prompt, memoria a largo plazo y flujos de comunicación (inspiradas en OpenClaw / Baileys)
- **Identidad y memoria file-first (`prompts/SOUL.md` + `src/memory.js` + `data/MEMORY.md`):**
  - Prompt del sistema compilado dinámicamente en cada turno con `prompts/SOUL.md`, fecha/hora/zona horaria actual, canal activo, aprobaciones pendientes y hechos de `data/MEMORY.md`.
  - Añadidas herramientas `remember_fact` / `forget_fact` y comandos `/memoria`, `/recordar <hecho>`, `/olvidar <texto>` (persisten aunque se ejecute `/limpiar`).
  - `transcribeAudio()` inyecta los términos de `MEMORY.md` como pista fonética para mejorar el dictado por voz de nombres técnicos (ej. Nagstamon, Antigravity).
- **Flujo de comunicación WhatsApp (`src/index.js` + `src/whatsapp-format.js`):**
  - Reacciones instantáneas en cada mensaje: `👀` al recibir → `✅` al completar o `❌` en error.
  - Refresco periódico de presencia `composing` (cada 8s) y retorno a `unavailable` al terminar para no suprimir notificaciones del móvil.
  - Debounce inteligente de ráfagas de texto (`WHATSAPP_DEBOUNCE_MS=2000ms`), con bypass inmediato para comandos `/...`, aprobaciones (`si`/`aprobar`/`rechazar`) y notas de voz.
  - Normalización automática de Markdown a formato nativo de WhatsApp (`**negrita**` → `*negrita*`, `### Título` → `*Título*`, `- ` → `• `) preservando bloques de código.
  - Timeout global por turno (`TURN_TIMEOUT_MS=90000ms`), telemetría ligera (`whatsapp_in`/`whatsapp_out` en `audit.log`) y `Restart=always` en `asistente.service`.

### 13. Seguimiento de tareas activas y avisos proactivos por WhatsApp (`/tareas`, `--notify`)
- Añadido seguimiento de tareas activas en `src/core.js` (`activeTasks`, comando `/tareas`) y avisos automáticos con control de frecuencia (`⚙️ *En curso (paso N):* ...`) durante tareas con múltiples consultas de herramientas.
- Expuestos `GET /tasks` y `POST /notify` en `src/ipc-server.js` y flags `--tasks` / `--notify` en `src/cli.js` para enviar avisos proactivos al chat `"Tú"` de WhatsApp desde `agy`, scripts o tareas en segundo plano.
- Guardada la preferencia del usuario en `prompts/SOUL.md` y `data/MEMORY.md`.

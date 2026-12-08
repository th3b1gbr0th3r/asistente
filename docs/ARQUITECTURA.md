# Arquitectura Técnica del Asistente Personal

Este documento describe en detalle la arquitectura interna, el flujo de mensajes, el protocolo IPC local, el modelo de seguridad y el contrato de agentes especialistas del proyecto `/home/jgonzalezr/gemini/asistente`.

---

## 1. Visión general

El sistema funciona como un **único daemon Node.js (ESM)** gestionado por `systemd --user` (`asistente.service`) que expone el mismo núcleo de agente personal (`PersonalAssistantCore`) simultáneamente por dos canales:

1. **WhatsApp** (chat privado contigo mismo `"Tú"`): admite **texto** y **notas de voz**.
2. **CLI local / `agy` CLI** (comando global `asistente`): se conecta al daemon mediante un **socket Unix local** (`data/asistente.sock`, `chmod 600`) con protocolo HTTP+JSON.

Ambos canales comparten en vivo:
- El mismo registro de agentes especialistas (`AgentRegistry`).
- La misma cola serializada (`core.enqueue`), evitando condiciones de carrera.
- La misma memoria de conversación persistente (`data/history.json`).
- El mismo almacén de aprobaciones pendientes (`ApprovalStore`), permitiendo proponer un comando en un canal y aprobarlo o rechazarlo desde cualquiera de los dos.
- El mismo registro de auditoría (`data/audit.log`) y el mismo motor de redacción de secretos (`redactSecrets`).

```text
                       ┌──────────────────────────────────────────────────┐
WhatsApp ("Tú")        │  src/index.js (Daemon único - systemd --user)    │
  • Texto              │  ┌────────────────────────────────────────────┐  │
  • Notas de voz ──────┼─►│ Baileys 7.1.0 + Transcripción Gemini       │  │
                       │  └────────────────────┬───────────────────────┘  │
                       │                       ▼                          │
Terminal / agy CLI     │  ┌────────────────────────────────────────────┐  │
  • `asistente ...` ───┼─►│ src/ipc-server.js (data/asistente.sock)    │  │
  • REPL interactivo   │  └────────────────────┬───────────────────────┘  │
                       │                       ▼                          │
                       │  ┌────────────────────────────────────────────┐  │
                       │  │ src/core.js (PersonalAssistantCore)        │  │
                       │  │  • Cola serializada                        │  │
                       │  │  • Comandos (/ayuda, /estado, /agentes...) │  │
                       │  │  • Aprobación/rechazo (ApprovalStore)      │  │
                       │  │  • Enrutado @agente y modo orquestador     │  │
                       │  └────────────────────┬───────────────────────┘  │
                       │                       ▼                          │
                       │  ┌────────────────────────────────────────────┐  │
                       │  │ src/agent.js (AssistantAgent + Gemini)     │  │
                       │  │  • Loop function-calling (hasta 6 rondas)  │  │
                       │  │  • transcribeAudio() (audio/ogg nativo)    │  │
                       │  │  • Memoria en data/history.json            │  │
                       │  └────────────────────┬───────────────────────┘  │
                       │                       ▼                          │
                       │  ┌────────────────────────────────────────────┐  │
                       │  │ src/agents/index.js (AgentRegistry)        │  │
                       │  │  ├── @sysadmin (src/agents/sysadmin.js)    │  │
                       │  │  └── [Próximo: @gmail (src/agents/gmail.js)]│ │
                       │  └────────────────────┬───────────────────────┘  │
                       │                       ▼                          │
                       │  ┌────────────────────────────────────────────┐  │
                       │  │ src/security.js + src/executor.js          │  │
                       │  │  • Whitelist solo lectura + validadores    │  │
                       │  │  • sudo -S -k por stdin tras aprobación    │  │
                       │  │  • Redacción de secretos + data/audit.log  │  │
                       │  └────────────────────────────────────────────┘  │
                       └──────────────────────────────────────────────────┘
```

---

## 2. Mapa completo de archivos del repositorio

| Archivo | Rol principal |
| --- | --- |
| `package.json` | Proyecto ESM (`"type": "module"`), dependencias (`@google/genai`, `@whiskeysockets/baileys`, `dotenv`, `pino`, `qrcode-terminal`), scripts (`start`, `cli`, `test`) y binario `asistente`. |
| `src/config.js` | Carga `.env` (`dotenv/config`) y variables de entorno; define rutas (`dataDir`, `authDir`, `auditLogPath`, `historyPath`, `socketPath`), modelo Gemini (`gemini-3.5-flash-lite`), límites y validación inicial (`validateRuntimeConfig`). |
| `src/security.js` | `redactSecrets`, `writeAuditLog`, `validateReadOnlyCommand` (lista blanca + validadores por subcomando + bloqueo de operadores shell y rutas sensibles) y `ApprovalStore` (códigos hex de 4 caracteres con TTL). |
| `src/executor.js` | `executeReadOnlyCommand` (sin `sudo`, validación obligatoria) y `executeApprovedCommand` (ejecución normal o `sudo -S -k` inyectando `LOGIN_ASISTENTE` solo por `stdin`). Limpia variables sensibles del entorno de subprocesos (`buildChildEnv`) y trunca salidas largas. |
| `src/agents/sysadmin.js` | Primer agente especialista (`@sysadmin`): expone las herramientas `run_readonly_command` y `propose_admin_command` con sus instrucciones específicas. |
| `src/agents/index.js` | `AgentRegistry`: registra agentes, valida que no existan herramientas duplicadas entre agentes, compone `systemInstruction` y despacha `functionCalls` al agente propietario. |
| `src/agent.js` | `AssistantAgent`: integración con `@google/genai`, historial persistente (`data/history.json`), bucle de `functionCalls` (máx. 6 rondas), registro de ejecuciones aprobadas (`recordCommandExecution`) y transcripción nativa de audio (`transcribeAudio`). |
| `src/core.js` | `PersonalAssistantCore`: núcleo compartido independiente del canal. Maneja cola serializada, comandos rápidos, menciones `@agente`, aprobaciones/rechazos, guardia contra aprobaciones por voz y estado del sistema. |
| `src/ipc-server.js` | Servidor HTTP sobre socket Unix (`data/asistente.sock`, `chmod 600`) con endpoints `GET /health`, `GET /agents`, `GET /pending` y `POST /message`. |
| `src/index.js` | Punto de entrada del daemon: arranca `PersonalAssistantCore`, levanta el socket IPC y gestiona la conexión de WhatsApp (QR, `--pair`, reconexión `515`, texto y notas de voz). |
| `src/cli.js` | Cliente CLI (`~/.local/bin/asistente`): consulta puntual, modo interactivo REPL, `--status`, `--agy`, `--json`, `--agent <id>` y modo `--standalone` (fallback si el servicio está detenido). |
| `asistente.service` | Unidad `systemd --user` con `EnvironmentFile=.env` y certificados CA del sistema (`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`) para compatibilidad con Netskope. |
| `test/security.test.js` | 5 tests de seguridad: lista blanca solo lectura, bloqueo de comandos peligrosos/rutas sensibles, `redactSecrets`, `ApprovalStore` y `executeReadOnlyCommand`. |
| `test/core-ipc.test.js` | 4 tests de integración: `AgentRegistry`, `parseAgentMention`, `PersonalAssistantCore` (incluyendo bloqueo de aprobación por voz) y servidor IPC sobre socket Unix con permisos `0600`. |

---

## 3. Flujo de mensajes en WhatsApp (`src/index.js`)

### 3.1 Conexión y emparejamiento (Baileys 7.1.0)
- **Identidad de navegador:** `Browsers.ubuntu('Chrome')` (`['Ubuntu', 'Chrome', '22.04.4']`), necesario en Baileys 7.x para que WhatsApp acepte el emparejamiento como cliente web estándar (`CompanionWebClientType.CHROME`).
- **Versión de WhatsApp Web:** `getWaVersion()` consulta `fetchLatestWaWebVersion()` con fallback a `fetchLatestBaileysVersion()` y la cachea en memoria para evitar cambios de versión en reconexiones.
- **Claves Signal:** `makeCacheableSignalKeyStore(state.keys, logger)` sobre `useMultiFileAuthState(config.authDir)`.
- **Vinculación:** por defecto muestra QR en terminal (`qrcode-terminal`); alternativamente acepta `--pair <telefono>` (o `WHATSAPP_PAIR_PHONE`) para generar código de 8 caracteres mediante `sock.requestPairingCode()`.
- **Reconexión:** ante `DisconnectReason.restartRequired` (`515`, obligatorio tras emparejar) reconecta en `0.5s`; ante otros cortes reconecta en `3s`; ante `DisconnectReason.loggedOut` se detiene y pide limpiar `data/auth_info/`.
- **Ruido de logs:** `LOG_LEVEL` por defecto en `'error'` para evitar inundación de avisos `warn` durante la sincronización inicial de otros chats.

### 3.2 Control de acceso y prevención de bucles
1. `isAuthorizedSelfMessage()` rechaza siempre grupos (`@g.us`), difusiones (`@broadcast`), canales (`@newsletter`) y estados (`status@broadcast`).
2. Solo acepta el chat propio (`sock.user.id` o `sock.user.lid`, normalizados con `jidNormalizedUser`) con `msg.key.fromMe === true` (o números explícitos en `ALLOWED_NUMBERS` con `fromMe === false`).
3. Ignora mensajes anteriores al arranque del daemon (`bootTimestampSec - 5`).
4. **Doble capa anti-bucle:** registra cada `sent.key.id` enviado por el bot (`sentMessageIds`, hasta 500 IDs) y además ignora cualquier mensaje que empiece por `config.botPrefix` (`🤖 `).

### 3.3 Notas de voz en WhatsApp
1. `extractAudioMessage()` normaliza el mensaje con `normalizeMessageContent()` y detecta `audioMessage`.
2. Valida tamaño máximo (`15 MB`, `MAX_AUDIO_BYTES`).
3. Descarga el buffer cifrado/desencriptado con `downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage })`.
4. `agent.transcribeAudio(audioBuffer, mimetype)` limpia parámetros del MIME (`audio/ogg; codecs=opus` → `audio/ogg`) y envía `inlineData` en base64 a `gemini-3.5-flash-lite` con `temperature: 0`.
5. Registra el evento `voice_note_transcribed` en `data/audit.log` (solo duración, bytes y si hubo transcripción; nunca guarda el audio).
6. Envía `🎙️ "_<transcripción>_"` como confirmación visual al chat y enruta la transcripción a `core.handleText(..., { source: 'whatsapp', fromVoice: true })`.
7. Con `fromVoice: true`, las aprobaciones de comandos con permisos (`aprobar` / `si`) quedan bloqueadas por seguridad y solicitan confirmación escrita.

---

## 4. Protocolo IPC local (`src/ipc-server.js`)

El daemon escucha en `/home/jgonzalezr/gemini/asistente/data/asistente.sock` (sobrescribible con `ASISTENTE_SOCKET`), creado con permisos `0600` y límite de cuerpo de `256 KB`:

| Método y ruta | Cuerpo (JSON) | Respuesta |
| --- | --- | --- |
| `GET /health` | — | Estado completo: `ok`, `model`, `uptimeSeconds`, `rootPasswordConfigured`, `whatsappConnected`, `whatsappUser`, `pendingCount`, `historyCount`, `maxHistoryMessages`, `agents`, `socketPath`. |
| `GET /agents` | — | `{ ok: true, agents: [...] }` con `id`, `name`, `description`, `capabilities`, `tools`. |
| `GET /pending` | — | `{ ok: true, pending: [...] }` con los comandos esperando confirmación. |
| `POST /message` | `{ "text": "...", "source": "cli" \| "agy", "agentId": "sysadmin" \| null }` | `{ ok, reply, messages, pendingCount }` ejecutado dentro de la cola serializada del núcleo. |

---

## 5. Modelo de seguridad y defensa en profundidad

1. **Lista blanca estricta de solo lectura (`validateReadOnlyCommand`):**
   - Bloquea operadores de encadenamiento/redirección/subshell (`&&`, `||`, `;`, `` ` ``, `$(`, `${`, `>`, `<`, saltos de línea, `&`) y elevación (`sudo`, `su`, `doas`, `pkexec`).
   - Bloquea acceso a rutas sensibles (`/etc/shadow`, `/etc/gshadow`, `/etc/sudoers`, `.ssh/id_*`, `.ssh/*key`, `.env`, `auth_info`, `creds.json`).
   - Divide tuberías (`|`) respetando comillas y valida cada etapa contra `SIMPLE_READONLY_CMDS` o `CONDITIONAL_READONLY_VALIDATORS` (`systemctl`, `journalctl`, `dmesg`, `find`, `awk`, `sed`, `top -b -n`, `ping -c`, `ip`, `ufw status`, `dpkg`, `apt`, `apt-cache`, `docker`, `git`, `nmcli`).
2. **Aprobación explícita con TTL (`ApprovalStore`):**
   - Todo comando fuera de la lista blanca o con `sudo` se convierte en un registro con ID hexadecimal de 4 caracteres y caducidad (`APPROVAL_TTL_SECONDS`, 300 s por defecto).
   - Si hay más de 1 comando pendiente, `si`/`aprobar` sin ID no ejecuta nada y exige el ID exacto.
   - Prohibida la aprobación mediante notas de voz.
3. **Aislamiento de credenciales (`executor.js` + `security.js`):**
   - `buildChildEnv()` elimina `LOGIN_ASISTENTE`, `GEMINI_API` y `GEMINI_API_KEY` antes de lanzar cualquier subproceso.
   - `sudo -S -k -p "" -- bash -c <cmd>` recibe `LOGIN_ASISTENTE` únicamente por `stdin` y nunca cachea credenciales (`-k`).
   - `redactSecrets()` reemplaza cualquier ocurrencia de `LOGIN_ASISTENTE` o `GEMINI_API` por `[REDACTED]` antes de enviar a WhatsApp, CLI, Gemini, `history.json` o `audit.log`.
4. **Permisos en disco:**
   - `.env`: `0600`
   - `data/auth_info/`: `0700`
   - `data/asistente.sock`: `0600`
   - `data/audit.log` y `data/history.json`: `0600`

---

## 6. Contrato para agentes especialistas (`src/agents/`)

Cada nuevo agente (como el futuro `@gmail`) debe exportar un objeto con esta interfaz y registrarse en `createDefaultRegistry()` dentro de `src/agents/index.js`:

```js
export const miAgente = {
  id: 'gmail',                        // Identificador único en minúsculas (invocable con @gmail)
  name: 'Correo Personal (Gmail)',    // Nombre visible en /agentes
  description: '...',                 // Descripción corta para /agentes
  capabilities: ['...'],              // Lista legible de capacidades

  getSystemInstruction() {
    return '...';                     // Reglas específicas inyectadas al prompt del sistema
  },

  functionDeclarations: [             // Declaraciones @google/genai (nombres únicos en todo el registro)
    { name: '...', description: '...', parameters: { ... } },
  ],

  async handleToolCall(call, ctx) {   // ctx = { approvalStore, agent }
    // Devuelve objeto JSON serializable con el resultado o null si no corresponde
  },
};
```

# Asistente Personal Linux (Gemini + WhatsApp + `systemd --user` + CLI/`agy`)

Asistente personal privado y modular impulsado por **Google Gemini** que corre de forma continua como servicio del usuario en **`systemd --user`** (`asistente.service`) para supervisar y administrar un equipo Linux desde **WhatsApp** (mensajes de texto y **notas de voz**) y desde **terminal / `agy` CLI**.

---

## 1. Cómo funciona el repositorio (arquitectura y gráfico de agentes activos)

Todo el sistema corre en un **único daemon Node.js (ESM)** (`src/index.js`) gestionado por `systemd --user` (`asistente.service`) que unifica WhatsApp y CLI/`agy` sobre el mismo núcleo (`PersonalAssistantCore`), optimizando la cuota de Gemini para que **solo las llamadas agénticas consuman API de Gemini**:

```mermaid
flowchart TD
    WA["WhatsApp privado 'Tu'<br/>Texto + Notas de voz"] --> DAEMON["Daemon Node.js<br/>asistente.service (systemd --user)"]
    CLI["Terminal / agy CLI<br/>asistente (Unix socket 0600)"] --> DAEMON

    DAEMON --> CORE["PersonalAssistantCore (src/core.js)<br/>Cola FIFO serializada + Tareas + Aprobaciones"]

    CORE -->|"0 llamadas Gemini"| FAST["Ruta Directa 0-Gemini"]
    FAST --> CMD["Comandos rapidos<br/>/estado, /agentes, /memoria, /tareas"]
    FAST --> WEB0["Clima, Noticias y Busqueda<br/>Open-Meteo, Google News RSS, Wikipedia, DDG"]
    FAST --> APR["Confirmacion escrita<br/>aprobar ID / rechazar ID"]

    CORE -->|"Turnos agenticos o @sysadmin / @linkedin"| ORCH["AssistantAgent (src/agent.js)<br/>Orquestador Principal + Gemini"]

    ORCH --> BASE["Herramientas Base del Orquestador"]
    BASE --> MEM["remember_fact / forget_fact<br/>data/MEMORY.md"]
    BASE --> WTOOL["web_search (0-Gemini por defecto)<br/>src/web-search.js"]

    ORCH --> REG["AgentRegistry (src/agents/index.js)"]
    REG --> SYS["Agente Especialista:<br/>@sysadmin (src/agents/sysadmin.js)"]
    REG --> LI["Agente Especialista:<br/>@linkedin (src/agents/linkedin.js)"]

    SYS --> RO["run_readonly_command<br/>Whitelist estricta sin sudo"]
    SYS --> LOCK["lock_screen<br/>Bloqueo inmediato Cinnamon/loginctl"]
    SYS --> PROP["propose_admin_command<br/>Codigo 4 hex + TTL en ApprovalStore"]

    LI --> LIDRAFT["linkedin_create_draft<br/>Anonimizacion + PNG 1200x675 + Preview WA"]
    LI --> LIPROP["linkedin_propose_publish<br/>Codigo 4 hex + TTL en ApprovalStore"]

    APR --> EXEC["executor.js + security.js + linkedin-client.js<br/>bash / detached / sudo -S -k / LinkedIn REST API"]
    RO --> EXEC
    PROP -.->|"Solo tras confirmacion escrita"| APR
    LIPROP -.->|"Solo tras confirmacion escrita"| APR
    EXEC --> AUDIT["redactSecrets + Bloqueo /molins y env<br/>data/audit.log (0600)"]
```

### Mapa de módulos principales

| Ruta | Función |
| --- | --- |
| `src/index.js` | Punto de entrada del daemon: arranca `PersonalAssistantCore`, levanta el socket IPC local y gestiona la sesión de WhatsApp con Baileys 7.1.0. |
| `src/core.js` | Núcleo compartido independiente del canal: cola serializada, ruta rápida **0-Gemini** (comandos, clima, noticias, búsqueda), seguimiento de tareas activas (`/tareas`), avisos proactivos (`notifyWhatsApp`), enrutado `@agente` y aprobaciones. |
| `src/agent.js` | `AssistantAgent`: integración con `@google/genai`, compilación del prompt (`prompts/SOUL.md` + tiempo real + `data/MEMORY.md`), historial (`data/history.json`), herramientas base (`remember_fact`, `forget_fact`, `web_search`), bucle de herramientas y transcripción de audio. |
| `src/web-search.js` | Motor de consultas externas sin cuota Gemini: clasificación 0-Gemini (`classifyZeroGeminiQuery`), clima en tiempo real (`Open-Meteo`), noticias (`Google News RSS`) y búsqueda pública (`Wikipedia ES` + `DuckDuckGo Instant Answer`). |
| `src/agents/index.js` | `AgentRegistry`: registra agentes especialistas, impide colisiones de herramientas y despacha cada `functionCall` al agente propietario. |
| `src/agents/sysadmin.js` | Agente especialista `@sysadmin` para inspección y administración Linux segura. |
| `src/agents/linkedin.js` | Agente especialista `@linkedin` para redactar posts técnicos anonimizados, generar diagramas PNG con vista previa en WhatsApp y publicar tras `aprobar <ID>`. |
| `src/diagram-renderer.js` | Renderizador local SVG→PNG (`1200×675`, 8-bit) de diagramas de arquitectura para LinkedIn. |
| `src/linkedin-client.js` | Cliente OAuth2 + API REST oficial de LinkedIn (subida de imágenes y publicación de posts en perfil personal). |
| `scripts/linkedin-auth.js` | Script de un solo uso (`npm run linkedin:auth`) para completar OAuth2 local y guardar `data/linkedin_token.json` (`0600`). |
| `src/security.js` | Lista blanca de comandos de solo lectura, validadores por subcomando, bloqueo de `/home/jgonzalezr/molins` y entorno del usuario, `ApprovalStore` (códigos hex de 4 caracteres con TTL), `redactSecrets` y `writeAuditLog`. |
| `src/executor.js` | Ejecución aislada de comandos de solo lectura, comandos aprobados (`bash` con variables GitHub autorizadas, `sudo -S -k` con `LOGIN_ASISTENTE` solo por `stdin`) y apps gráficas en segundo plano (`detached: true`). |
| `src/memory.js` | Carga de `prompts/SOUL.md` y gestión de memoria a largo plazo persistente en `data/MEMORY.md` (`0600`). |
| `src/ipc-server.js` | Servidor HTTP+JSON sobre socket Unix (`data/asistente.sock`, `chmod 600`) con `GET /health`, `GET /agents`, `GET /pending`, `GET /tasks`, `POST /message` y `POST /notify`. |
| `src/whatsapp-format.js` | Conversión segura de Markdown a formato nativo de WhatsApp y lógica de bypass de debounce. |
| `src/cli.js` | Cliente CLI global (`asistente`, instalado en `~/.local/bin/asistente`) para terminal, REPL interactivo y uso desde `agy`. |
| `prompts/SOUL.md` | Identidad, estilo de respuesta, veracidad de herramientas y reglas estrictas de seguridad/privacidad del asistente. |
| `asistente.service` | Unidad `systemd --user` que mantiene el asistente corriendo en segundo plano en el equipo. |

### Optimización de cuota Gemini (0-Gemini Fast-Path)
- **0 llamadas a Gemini:** comandos rápidos (`/estado`, `/agentes`, `/memoria`, `/tareas`, `/pendientes`), aprobaciones (`aprobar`/`rechazar`), clima (`/tiempo <ciudad>` o lenguaje natural como *"qué tiempo hace hoy en Barcelona"*), noticias (`/noticias [tema]` o *"noticias recientes sobre Linux"*) y búsqueda directa (`/buscar <consulta>`).
- **Consumo reservado solo a turnos agénticos:** consultas a `@sysadmin`, razonamiento/conversación compuesta, extracción de memoria y transcripción nativa de notas de voz.
- Incluso cuando Gemini invoca la herramienta base `web_search` en una petición compuesta, esta usa APIs públicas gratuitas (`0` llamadas extra a Gemini salvo que actives `GEMINI_WEB_GROUNDING=true`).

---

## 2. Cómo funciona el agente que corre en `systemd --user` como asistente del equipo

El asistente se ejecuta como servicio de usuario (`~/.config/systemd/user/asistente.service`, copia de `asistente.service`), gestionado por `systemctl --user`:

- **Ejecución continua y autorrecuperación:** arranca tras `network-online.target` con `Restart=always` y `RestartSec=5`. Con `sudo loginctl enable-linger $USER` sigue activo aunque no haya sesión gráfica abierta.
- **Preservación de aplicaciones gráficas (`KillMode=process`):** al reiniciar el servicio no se cierran las aplicaciones gráficas que el asistente haya lanzado previamente en modo `detached` (por ejemplo, apps Flatpak o navegadores).
- **Soporte TLS corporativo (Netskope):** la unidad define `NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt` y `SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt`.
- **Carga de configuración privada:** lee `EnvironmentFile=/home/jgonzalezr/gemini/asistente/.env` (permisos `0600`, ignorado por Git).
- **Dos niveles de acción del agente `@sysadmin`:**
  1. **Lectura automática sin `sudo` (`run_readonly_command`):** consultas seguras como `df -h`, `free -h`, `uptime`, `ps`, `pgrep`, `systemctl status`, `journalctl`, `docker ps`, `ip a`, `flatpak ps`, `wmctrl -l`, etc. Se ejecutan al momento tras validar cada etapa de tubería contra una lista blanca estricta.
  2. **Bloqueo inmediato de pantalla (`lock_screen`):** acción reversible e inmediata (`cinnamon-screensaver-command -l` con fallback a `loginctl lock-sessions`).
  3. **Cambios y acciones con `sudo` (`propose_admin_command`):** nunca ejecuta directamente. Registra una propuesta con un código de 4 caracteres (ej. `A1B2`) y caducidad (`APPROVAL_TTL_SECONDS`, 300 s por defecto). Solo tras tu confirmación escrita (`aprobar A1B2` o `si` si es la única pendiente) se ejecuta; si requiere `root`, `executor.js` invoca `sudo -S -k` inyectando `LOGIN_ASISTENTE` únicamente por `stdin` sin cachear credenciales.

### Gestión del servicio `systemctl --user`

```bash
# Instalar / actualizar unidad de usuario
mkdir -p ~/.config/systemd/user
cp /home/jgonzalezr/gemini/asistente/asistente.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now asistente.service

# Comprobar estado y salud completa (WhatsApp + IPC + agentes)
systemctl --user status asistente.service
asistente --status

# Ver logs en vivo o recientes
journalctl --user -u asistente.service -f
journalctl --user -u asistente.service -n 50 --no-pager

# Reiniciar tras cambios en código o prompts
systemctl --user restart asistente.service

# Mantener activo incluso sin sesión gráfica
sudo loginctl enable-linger $USER
```

---

## 3. Cómo hablamos con el asistente por WhatsApp

La comunicación se realiza a través de **Baileys 7.1.0** conectado como dispositivo vinculado de tu cuenta de WhatsApp, operando **exclusivamente en tu chat privado contigo mismo (`"Tú"`)**.

### 3.1 Privacidad y aislamiento del chat
- Ignora automáticamente **grupos** (`@g.us`), **difusiones** (`@broadcast`), **estados** (`status@broadcast`), **canales** (`@newsletter`) y mensajes de otros contactos (salvo números explícitos en `ALLOWED_NUMBERS`).
- Ignora mensajes anteriores al arranque del daemon (`bootTimestampSec - 5`).
- **Doble capa anti-bucle:** registra los IDs de los mensajes enviados por el propio bot (`sentMessageIds`) y prefija cada respuesta con `🤖 ` (`BOT_PREFIX`) para no re-procesar nunca sus propias salidas.

### 3.2 Conversación por texto
1. **Agrupación inteligente (debounce):** si envías varios mensajes cortos seguidos, el bot espera `WHATSAPP_DEBOUNCE_MS` (2 s) y los combina en un único turno. Los comandos rápidos (`/estado`, `/pendientes`...), las aprobaciones (`si`, `aprobar A1B2`, `rechazar A1B2`) y las notas de voz **omiten el debounce** y se atienden al instante.
2. **Feedback visual inmediato:**
   - Reacciona con `👀` nada más recibir tu mensaje.
   - Mantiene el estado `composing` ("escribiendo...") mientras procesa y vuelve a `unavailable` al terminar para no silenciar las notificaciones push de tu móvil.
   - Si una tarea encadena varias consultas, envía avisos breves de progreso (`⚙️ *En curso (paso N):* ...`).
   - Reacciona con `✅` al completar (o `❌` si hubo error).
3. **Formato limpio móvil:** `whatsapp-format.js` adapta el Markdown de Gemini al formato nativo de WhatsApp (`*negrita*`, viñetas `•`, bloques de código preservados) y trocea respuestas largas automáticamente.

### 3.3 Conversación por notas de voz
1. Graba una nota de voz en tu chat `"Tú"` (hasta `15 MB`).
2. `src/index.js` descarga el audio en memoria (nunca lo guarda en disco) y lo envía a Gemini (`transcribeAudio`) usando como pista fonética los términos de tu memoria a largo plazo (`data/MEMORY.md`).
3. El bot te responde primero con la confirmación literal `🎙️ "_<texto transcrito>_"` y a continuación procesa la petición igual que un mensaje de texto.
4. Puedes dictar también comandos rápidos sin barra (por ejemplo: *"estado"*, *"agentes"*, *"pendientes"*, *"tareas"*, *"memoria"*, *"ayuda"*).
5. **Regla de seguridad en voz:** por seguridad, las aprobaciones de comandos con permisos (`aprobar` / `si`) están **bloqueadas por nota de voz**; el bot te pedirá confirmar escribiendo `aprobar <ID>` o `si` por texto.

### 3.4 Flujo de ejemplo en WhatsApp
- **Consulta rápida:** *"¿Cuánto espacio libre queda en disco y cómo va la RAM?"* → `@sysadmin` ejecuta `df -h` y `free -h` automáticamente y responde con un resumen claro.
- **Acción con confirmación:** *"Reinicia el servicio nginx"* → `@sysadmin` llama a `propose_admin_command` y responde con el comando exacto, si usa `sudo`, el riesgo y el código (ej. `A1B2`). Tú respondes por texto `aprobar A1B2` (o `si` si es el único pendiente) → el daemon ejecuta el comando, registra el resultado en el historial compartido y te devuelve la salida.
- **Bloqueo rápido:** *"Bloquea la pantalla"* (texto o voz) → ejecuta `lock_screen` al instante.
- **Avisos proactivos desde terminal/`agy`:** cualquier script o tarea local puede enviarte un aviso directo a WhatsApp con `asistente --notify "🔄 Tarea terminada"`.

### 3.5 Comandos rápidos disponibles (WhatsApp y CLI)

| Comando | Descripción |
| --- | --- |
| `/ayuda` | Muestra los comandos y capacidades disponibles. |
| `/estado` | Muestra modelo Gemini, estado de WhatsApp, uptime, estado de variables autorizadas (`LOGIN_ASISTENTE`, `ASISTENTE_GITHUB_*`), agentes, pendientes y memoria. |
| `/agentes` | Lista los agentes especialistas activos y sus herramientas. |
| `@<agente> <mensaje>` | Dirige una consulta explícitamente a un agente (ej. `@sysadmin revisa servicios fallidos`). |
| `/pendientes` | Lista comandos esperando confirmación con su ID y tiempo restante. |
| `aprobar <ID>` / `si` | Aprueba y ejecuta un comando pendiente (solo por texto; si hay varios exige `<ID>`). |
| `rechazar <ID>` / `no` | Cancela un comando pendiente. |
| `/tareas` | Muestra las tareas activas en ejecución en este momento. |
| `/memoria` | Muestra los hechos guardados en `data/MEMORY.md`. |
| `/recordar <hecho>` | Añade un hecho persistente a la memoria a largo plazo. |
| `/olvidar <texto>` | Elimina hechos coincidentes de la memoria a largo plazo. |
| `/tiempo <ciudad>` | Consulta el tiempo actual y previsión de 3 días (Open-Meteo, **0 cuota Gemini**). |
| `/noticias [tema]` | Muestra titulares recientes (Google News RSS, **0 cuota Gemini**). |
| `/buscar <texto>` | Búsqueda pública rápida (DDG + Noticias + Wikipedia, **0 cuota Gemini**). |
| `/limpiar` | Reinicia el historial reciente (`data/history.json`) y limpia pendientes, conservando `data/MEMORY.md`. |

---

## 4. Uso desde terminal o `agy` CLI

El comando global `asistente` (enlace simbólico a `src/cli.js` en `~/.local/bin/asistente`) se conecta al mismo daemon activo mediante `data/asistente.sock` (`chmod 600`), compartiendo contexto y aprobaciones con WhatsApp:

```bash
# Consulta puntual
asistente "¿cómo va el disco y la RAM?"

# Dirigir a un agente concreto
asistente @sysadmin "revisa servicios fallidos"

# Comandos rápidos y aprobaciones
asistente /estado
asistente /agentes
asistente /pendientes
asistente aprobar A1B2

# Modo interactivo (REPL)
asistente

# Integración con agy CLI / automatizaciones
asistente --status --json
asistente --agy --json "¿qué carga tiene el sistema?"
asistente --tasks
asistente --notify "✅ Copia de seguridad finalizada"

# Modo local sin daemon activo
asistente --standalone /agentes
```

---

## 5. Seguridad, privacidad y variables de entorno

- **Prohibición de lectura del entorno del usuario:** el asistente nunca puede leer, inspeccionar ni imprimir las variables de entorno del usuario. `validateReadOnlyCommand` bloquea `env`, `printenv`, expansión `$VAR`, `awk ENVIRON`, `systemctl show -p Environment`, `/proc/*/environ`, `/etc/environment`, `.env`, `.bashrc`, `.profile`, `.zshrc`, `.git-credentials` y `.netrc`.
- **Variables de entorno autorizadas para uso interno/opaco:**
  - `GEMINI_API` — API key de Google AI Studio (uso interno exclusivo en Node).
  - `LOGIN_ASISTENTE` — contraseña `sudo` (inyectada solo por `stdin` a `sudo -S -k` tras aprobación escrita).
  - `ASISTENTE_GITHUB_USER`, `ASISTENTE_GITHUB_REPO`, `ASISTENTE_GITHUB_PAT` — autorizadas para operaciones Git/GitHub únicamente dentro de comandos aprobados por el usuario; nunca expuestas en comandos de solo lectura ni en logs.
- **Redacción automática (`redactSecrets`):** `LOGIN_ASISTENTE`, `GEMINI_API`, `GEMINI_API_KEY` y `ASISTENTE_GITHUB_PAT` (en plano y URL-encoded) se sustituyen por `[REDACTED]` antes de llegar a Gemini, WhatsApp, CLI, `data/history.json` o `data/audit.log`.
- **Directorios protegidos:** `/home/jgonzalezr/molins` (y `~/molins`) es estrictamente inmutable y no legible: bloqueado en el prompt, en `@sysadmin`, en `validateReadOnlyCommand` y en `executeApprovedCommand`.
- **Archivos excluidos de Git (`.gitignore`):** `node_modules/`, `data/` (sesión WhatsApp `auth_info/`, `history.json`, `MEMORY.md`, `audit.log`, `asistente.sock`), `.env` y credenciales/tokens nunca se suben al repositorio.

---

## 6. Instalación inicial y vinculación de WhatsApp

1. **Instalar dependencias:**
   ```bash
   npm install
   ```
2. **Configurar variables de entorno:** copia `.env.example` a `.env`, ajusta tus valores y protege permisos:
   ```bash
   cp .env.example .env
   chmod 600 .env
   ```
3. **Vincular WhatsApp (una sola vez):** detén `asistente.service` si estaba activo y arranca en primer plano para escanear el QR (o usar código numérico de 8 dígitos):
   ```bash
   npm start
   # O vinculación por código sin QR:
   # npm start -- --pair 34XXXXXXXXX
   ```
   Una vez aparezca `✅ Conectado a WhatsApp`, pulsa `Ctrl+C` y activa `asistente.service` con `systemctl --user enable --now asistente.service`.
4. **Ejecutar tests:**
   ```bash
   npm test
   ```

---

## 7. Añadir nuevos agentes especialistas

1. Crea `src/agents/<nombre>.js` exportando `{ id, name, description, capabilities, getSystemInstruction(), functionDeclarations, handleToolCall(call, ctx) }`.
2. Regístralo en `createDefaultRegistry()` dentro de [src/agents/index.js](src/agents/index.js).
3. Reinicia el servicio (`systemctl --user restart asistente.service`): quedará disponible automáticamente en WhatsApp (texto/voz) y en `asistente` CLI / `agy`.

## Documentación técnica adicional

- [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md) — Arquitectura interna, protocolo IPC, seguridad y contrato de agentes.
- [docs/OPERACION.md](docs/OPERACION.md) — Variables de entorno, gestión de `systemd --user`, uso diario y resolución de problemas.
- [docs/ROADMAP.md](docs/ROADMAP.md) — Hoja de ruta (`@sysadmin`, próxima Fase 2 `@gmail`, playbooks y despliegue Docker/VPS).
- [docs/BITACORA.md](docs/BITACORA.md) — Registro cronológico de evolución técnica y correcciones.

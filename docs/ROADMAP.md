# Hoja de Ruta y Diseño de Capacidades del Asistente Personal

Este documento define las capacidades del asistente personal por fases, desde el agente inicial de administración del equipo (`@sysadmin`) hasta la integración del correo personal de Gmail (`@gmail`) y futuras extensiones.

---

## Fase 1 (Completada ✅): `@sysadmin` — Administración del equipo Linux

**Objetivo:** Gestionar, diagnosticar y administrar este equipo Linux desde **WhatsApp** (texto y notas de voz) y desde **terminal / `agy` CLI**, con seguridad estricta y trazabilidad completa.

### Estado actual
- **Módulo:** `src/agents/sysadmin.js` registrado en `src/agents/index.js`.
- **Canales operativos:**
  - WhatsApp (chat privado `"Tú"`): texto y notas de voz transcritas nativamente por Gemini.
  - CLI global `asistente` (`~/.local/bin/asistente`) sobre socket Unix local (`data/asistente.sock`, `chmod 600`), usable manualmente y desde `agy`.
- **Herramientas activas:**
  - `run_readonly_command`: inspección automática sin `sudo` (whitelist + validadores por subcomando + bloqueo de rutas sensibles).
  - `propose_admin_command`: propuesta de cambios o comandos `sudo` con código de aprobación de 4 caracteres, TTL de 5 minutos y ejecución solo tras confirmación por texto.
- **Servicio:** `asistente.service` activo en `systemd --user` con soporte TLS para Netskope.

---

## Fase 2 (Siguiente 🔜): `@gmail` — Gestión del correo personal de Gmail

**Objetivo:** Permitir consultar, buscar, resumir, redactar, responder y organizar tu correo personal de **Gmail** desde WhatsApp (texto/voz) y desde `asistente` CLI / `agy`, siguiendo exactamente el mismo modelo de seguridad (**lectura automática + aprobación explícita para acciones que envían o modifican correos**).

### 2.1 Diseño técnico previsto

#### Módulos a añadir
- `src/agents/gmail.js` — agente especialista `@gmail` registrado en `src/agents/index.js`.
- `src/gmail-client.js` — cliente encapsulado sobre Gmail API (`googleapis`) con refresco automático de tokens OAuth2.
- `scripts/gmail-auth.js` — script interactivo de un solo uso para autorizar OAuth2 en el navegador y guardar `data/gmail_token.json`.

#### Autenticación y seguridad (OAuth2 local)
- **Tipo de cliente:** Google Cloud OAuth2 **Desktop App** (sin exponer ningún servidor público a internet).
- **Archivos locales protegidos (`chmod 600`, ignorados por git y bloqueados en `SENSITIVE_PATH_PATTERNS`):**
  - `data/gmail_credentials.json` — credenciales del cliente OAuth2 (client_id / client_secret).
  - `data/gmail_token.json` — `access_token` + `refresh_token` de tu cuenta personal.
- **Scopes mínimos necesarios:**
  - Fase 2A (solo lectura + borradores): `https://www.googleapis.com/auth/gmail.readonly` y `https://www.googleapis.com/auth/gmail.compose`.
  - Fase 2B (envío y gestión de etiquetas/archivo/papelera): `https://www.googleapis.com/auth/gmail.modify` (y `gmail.send`).
- **Reglas de protección:**
  - Ningún token ni contenido sensible de credenciales se pasa a Gemini ni se escribe en `data/audit.log` (`redactSecrets` ampliado).
  - Añadir `gmail_credentials.json` y `gmail_token.json` a `SENSITIVE_PATH_PATTERNS` en `src/security.js` para que `@sysadmin` nunca pueda leerlos automáticamente.
  - Compatibilidad TLS con Netskope garantizada por `NODE_EXTRA_CA_CERTS` y `SSL_CERT_FILE` en `asistente.service`.

#### Herramientas del agente `@gmail`

1. **Solo lectura (ejecución automática, sin confirmación):**
   - `gmail_list_messages({ query, max_results, label })` — lista correos usando la sintaxis nativa de búsqueda de Gmail (ej. `is:unread newer_than:2d`, `from:amazon`, `has:attachment`). Devuelve `id`, `threadId`, remitente, asunto, fecha y extracto (`snippet`).
   - `gmail_read_message({ message_id })` — lee el contenido completo en texto plano de un correo o hilo (truncado de forma segura para no saturar contexto).
   - `gmail_inbox_summary({ period })` — resume correos no leídos o recientes agrupados por prioridad/remitente.
   - `gmail_list_labels()` — lista etiquetas disponibles en tu cuenta.

2. **Acciones de escritura / mutación (con confirmación obligatoria `aprobar <ID>` por texto):**
   > Requiere generalizar `ApprovalStore` (o añadir `actionType: 'command' | 'gmail_send' | 'gmail_modify'`) para que el flujo `aprobar <ID>` / `rechazar <ID>` funcione de forma uniforme para **cualquier agente**, no solo comandos bash.
   - `gmail_create_draft({ to, subject, body, thread_id })` — crea un borrador en Gmail (riesgo bajo; no envía nada hasta que tú lo revises o apruebes el envío).
   - `gmail_propose_send({ to, cc, subject, body, thread_id })` — propone enviar o responder un correo; muestra destinatarios, asunto y cuerpo completo y exige `aprobar <ID>` por texto antes de enviarlo.
   - `gmail_propose_modify({ message_ids, action, label })` — propone archivar, marcar como leído/no leído, etiquetar o mover a la papelera (nunca borrado permanente `delete`, solo `trash`).

#### Flujos de ejemplo previstos (WhatsApp texto/voz o CLI)
- *"¿Qué correos importantes sin leer tengo hoy?"* → `@gmail` ejecuta `gmail_list_messages` y te devuelve un resumen ordenado.
- *"Léeme el correo del banco y prepárame una respuesta educada diciendo que lo reviso mañana"* → lee el correo, redacta borrador o propone envío con código `A3F1` para confirmar por texto.
- *"Archiva los boletines de hoy"* → muestra la lista exacta de correos afectados y pide `aprobar <ID>`.

#### Mejora opcional (Fase 2C — Notificaciones proactivas)
- Sondeo periódico configurable (por ejemplo cada 10-15 min) de correos no leídos que cumplan un filtro VIP (remitentes o palabras clave) para enviarte un aviso automático a tu chat `"Tú"` de WhatsApp.

### 2.2 Prerrequisitos para arrancar la Fase 2
1. Crear un proyecto en **Google Cloud Console** (o reutilizar el existente), habilitar **Gmail API**, configurar la pantalla de consentimiento OAuth (tipo *External* en modo *Testing* añadiendo tu propio Gmail como usuario de prueba) y descargar las credenciales **Desktop App** en `data/gmail_credentials.json` (`chmod 600`).
2. Instalar el paquete `googleapis` (o cliente REST ligero con `fetch` + OAuth2).
3. Generalizar `ApprovalStore` + `core.js` para soportar aprobaciones genéricas por agente (`kind: 'command' | 'agent_action'`).
4. Implementar `src/gmail-client.js`, `scripts/gmail-auth.js`, `src/agents/gmail.js` y sus tests unitarios con mocks en `test/gmail.test.js`.

---

## Fase 3 (Pendientes y futuras extensiones previstas)

### Pendiente prioritario: Sistema de aprendizaje continuo del SysAdmin
- **Cuaderno de soluciones verificadas (`data/PLAYBOOKS.md`):** guardar recetas estructuradas (*Problema → Causa → Solución exacta*) mediante la herramienta `learn_playbook` cuando `@sysadmin` resuelva incidencias o reciba correcciones del usuario.
- **Auto-consolidación de memoria (`/consolidar` y antes de `/limpiar`):** extraer automáticamente los hechos y soluciones nuevas del historial reciente (`data/history.json`) hacia `data/MEMORY.md` y `data/PLAYBOOKS.md` antes de vaciar el historial corto (sin duplicados ni secretos).
- **Versionado y respaldo del repo (`git init`):** inicializar Git en `/home/jgonzalezr/gemini/asistente` con `.gitignore` protegiendo `.env`, `data/auth_info/`, `data/audit.log`, `data/history.json`, sockets y tokens.

### Pendiente: Opción de despliegue en Docker sobre VPS (sin cambiar la instalación local en el SO)
- **Contenedorización opcional:** añadir `Dockerfile` (Node 22 slim, usuario no-root), `docker-compose.yml` y `.dockerignore` (excluyendo `.env`, `node_modules` y `data/`), montando volúmenes persistentes `chmod 600` para `data/` y `prompts/SOUL.md`.
- **Selección de agentes por entorno (`ENABLED_AGENTS`):** permitir arrancar el mismo código con distintos conjuntos de agentes (ej. `ENABLED_AGENTS=gmail` en VPS 24/7 vs `ENABLED_AGENTS=sysadmin,gmail` en local) y activar `lock_screen` solo si existe entorno gráfico.
- **Seguridad VPS:** cero puertos entrantes públicos (WhatsApp, Gemini y Gmail son 100% salientes), sin `--privileged`, socket IPC confinado al contenedor.
- **Evolución opcional Hub + Nodo remoto:** correr WhatsApp + `@gmail` 24/7 en el VPS y delegar `@sysadmin` al portátil vía Tailscale / WireGuard o túnel SSH inverso cuando el portátil esté encendido.

### Otras extensiones futuras
Gracias al registro modular en `src/agents/index.js`, una vez consolidados `@sysadmin` y `@gmail` se podrán añadir con mínimo esfuerzo:
- **Memoria semántica avanzada** (SQLite / búsqueda local) si `MEMORY.md` y `PLAYBOOKS.md` crecen mucho.
- **Calendario / Agenda (Google Calendar):** consultar citas del día y proponer creación/modificación de eventos con aprobación.
- **Agentes técnicos adicionales** (si decides integrarlos): `@zabbix` (alertas e infraestructura), `@rke2` (estado de clústeres/pods), o delegación controlada hacia tareas de código en `agy`.

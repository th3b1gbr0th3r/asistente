# Guía de Operación, Uso y Resolución de Problemas

Manual práctico para operar, supervisar y depurar el asistente personal en este equipo Linux (`mol-bastion`).

---

## 1. Configuración y variables de entorno

El servicio carga las credenciales desde `/home/jgonzalezr/gemini/asistente/.env` (permisos `0600`, ignorado en `.gitignore`) y también desde el entorno si se ejecuta manualmente.

| Variable | Obligatoria | Valor por defecto | Descripción |
| --- | --- | --- | --- |
| `GEMINI_API` (o `GEMINI_API_KEY`) | Sí | — | API key de Google AI Studio (autorizada solo para uso interno). |
| `LOGIN_ASISTENTE` | Recomendada | — | Contraseña `sudo` (solo usada en `sudo -S -k` tras confirmación explícita). |
| `ASISTENTE_GITHUB_USER` | Opcional | — | Usuario de GitHub autorizado para el asistente (solo uso en comandos aprobados). |
| `ASISTENTE_GITHUB_REPO` | Opcional | — | Repositorio de GitHub autorizado para el asistente (solo uso en comandos aprobados). |
| `ASISTENTE_GITHUB_PAT` | Opcional | — | Personal Access Token de GitHub autorizado (secreto; redactado automáticamente en salidas/logs). |
| `GEMINI_MODEL` | No | `gemini-3.5-flash-lite` | Modelo de Gemini para chat, tool-calling y transcripción de voz. |
| `APPROVAL_TTL_SECONDS` | No | `300` | Segundos antes de que expire un comando pendiente de aprobación. |
| `COMMAND_TIMEOUT_MS` | No | `30000` | Tiempo máximo de ejecución por comando (ms). |
| `TURN_TIMEOUT_MS` | No | `90000` | Tiempo máximo global por turno en la cola (ms). |
| `WHATSAPP_DEBOUNCE_MS` | No | `2000` | Ventana de agrupación para ráfagas rápidas de texto en WhatsApp (ms). |
| `WHATSAPP_ACK_REACTIONS` | No | `true` | Activa reacciones automáticas `👀` → `✅`/`❌` en WhatsApp. |
| `MAX_OUTPUT_CHARS` | No | `3500` | Límite de caracteres por salida antes de truncar. |
| `MAX_HISTORY_MESSAGES` | No | `30` | Número máximo de mensajes conservados en `data/history.json`. |
| `BOT_PREFIX` | No | `🤖 ` | Prefijo de respuestas del bot en WhatsApp (capa anti-bucle). |
| `LOG_LEVEL` | No | `error` | Nivel de logs de Baileys (`silent`, `error`, `warn`, `info`, `debug`). |
| `ASISTENTE_SOCKET` | No | `data/asistente.sock` | Ruta del socket Unix local para CLI / `agy`. |
| `ALLOWED_NUMBERS` | No | *(vacío)* | Números extra autorizados (solo dígitos con código de país, separados por coma). |
| `NODE_EXTRA_CA_CERTS` / `SSL_CERT_FILE` | En entornos con Netskope | `/etc/ssl/certs/ca-certificates.crt` | Permite confiar en los certificados corporativos de Netskope (`asistente.service` ya lo define). |

> **Nota sobre secretos:** nunca edites `.env` dejando permisos abiertos; verifica siempre `ls -la .env` → `-rw-------`.

---

## 2. Gestión del servicio `systemd --user`

El servicio está instalado en `~/.config/systemd/user/asistente.service` (copia de `/home/jgonzalezr/gemini/asistente/asistente.service`).

```bash
# Ver estado del servicio y del socket/WhatsApp
systemctl --user status asistente.service
asistente --status

# Ver logs en tiempo real
journalctl --user -u asistente.service -f

# Ver los últimos 50 logs
journalctl --user -u asistente.service -n 50 --no-pager

# Reiniciar tras modificar código o añadir un agente
systemctl --user restart asistente.service

# Detener o deshabilitar
systemctl --user stop asistente.service
systemctl --user disable asistente.service
```

Si modificas `asistente.service` en el repositorio, sincronízalo y recarga:
```bash
cp /home/jgonzalezr/gemini/asistente/asistente.service ~/.config/systemd/user/asistente.service
systemctl --user daemon-reload
systemctl --user restart asistente.service
```

Para que el servicio siga activo aunque cierres la sesión gráfica:
```bash
sudo loginctl enable-linger $USER
```

---

## 3. Uso diario desde WhatsApp

Abre el chat contigo mismo (**`"Tú"`**; desde el móvil también puedes abrir `https://wa.me/34XXXXXXXXX` o buscar tu propio número en WhatsApp).

### Mensajes de texto y notas de voz
- **Texto libre:** *"¿Cuánto espacio queda en disco y cómo va la RAM?"*
- **Nota de voz:** mantén pulsado el micrófono de WhatsApp y habla normalmente. El bot responderá con `🎙️ "_texto transcrito_"` seguido de la respuesta de Gemini.
- **Dirigir a un agente concreto:** `@sysadmin revisa si hay servicios fallidos`.

### Comandos rápidos
- `/ayuda` — lista de comandos y capacidades.
- `/agentes` — agentes especialistas activos y sus herramientas.
- `/estado` — modelo activo, estado de WhatsApp, uptime, estado de `LOGIN_ASISTENTE`, pendientes y memoria.
- `/memoria` | `/recordar <hecho>` | `/olvidar <texto>` — consulta o gestiona la memoria a largo plazo (`data/MEMORY.md`).
- `/pendientes` — comandos esperando tu aprobación.
- `aprobar <ID>` o `si` — ejecuta el comando pendiente (solo por texto; bloqueado por voz).
- `rechazar <ID>` o `no` — cancela el comando pendiente.
- `/limpiar` — reinicia `data/history.json` y limpia aprobaciones pendientes.

---

## 4. Uso diario desde terminal o `agy` CLI

El comando global `asistente` está instalado en `~/.local/bin/asistente` (enlace simbólico a `/home/jgonzalezr/gemini/asistente/src/cli.js`).

```bash
# Comprobar salud del servicio (WhatsApp + socket + agentes)
asistente --status
asistente --status --json

# Consulta puntual (usa el daemon activo y comparte memoria con WhatsApp)
asistente "¿qué servicios de usuario tengo activos?"
asistente @sysadmin "muestra los últimos 10 logs de asistente.service"

# Uso desde agy CLI o automatizaciones
asistente --agy --json "¿cuánta memoria libre queda?"
asistente --tasks
asistente --notify "🔄 *Tarea en curso:* actualizando configuración..."

# Gestionar aprobaciones propuestas desde WhatsApp o CLI
asistente /pendientes
asistente aprobar A1B2
asistente rechazar A1B2

# Chat interactivo en terminal
asistente

# Ejecutar sin daemon en segundo plano
asistente --standalone /agentes
```

---

## 5. Auditoría y datos persistentes (`data/`)

| Ruta | Contenido | Permisos |
| --- | --- | --- |
| `data/auth_info/` | Sesión multidispositivo de WhatsApp (claves Signal y credenciales Baileys). | `0700` |
| `data/asistente.sock` | Socket Unix local IPC mientras el daemon está corriendo. | `0600` |
| `data/history.json` | Últimos `MAX_HISTORY_MESSAGES` mensajes compartidos entre WhatsApp y CLI (secretos redactados). | `0600` |
| `data/audit.log` | Registro JSON Lines de eventos: `ipc_started`, `ipc_message`, `whatsapp_connected`, `whatsapp_disconnected`, `voice_note_transcribed`, `voice_error`, `readonly_exec`, `readonly_result`, `readonly_blocked`, `approval_proposed`, `approval_rejected`, `approval_expired`, `approved_user_exec`, `approved_sudo_exec`, `gemini_error`, `bot_shutdown`. | `0600` |

Inspeccionar los últimos eventos de auditoría:
```bash
tail -n 20 /home/jgonzalezr/gemini/asistente/data/audit.log
```

---

## 6. Verificación y tests

```bash
cd /home/jgonzalezr/gemini/asistente
npm test
```

La suite ejecuta **9 tests** (`node --test test/*.test.js`):
- `test/security.test.js` (5 tests): validación solo lectura, bloqueo de comandos peligrosos/rutas sensibles, redacción de secretos, `ApprovalStore` y ejecución segura real.
- `test/core-ipc.test.js` (4 tests): `AgentRegistry`, detección de herramientas duplicadas, parseo de `@agente`, bloqueo de aprobaciones por voz y pruebas completas del servidor IPC Unix socket (`0600`).

---

## 7. Resolución de problemas frecuentes

### 1. Re-vincular WhatsApp (sesión cerrada o error `401 loggedOut`)
```bash
systemctl --user stop asistente.service
rm -rf /home/jgonzalezr/gemini/asistente/data/auth_info/*
cd /home/jgonzalezr/gemini/asistente
npm start
# O sin QR usando código de 8 dígitos:
# npm start -- --pair 34XXXXXXXXX
```
Una vez veas `✅ Conectado a WhatsApp`, pulsa `Ctrl+C` y vuelve a arrancar el servicio:
```bash
systemctl --user start asistente.service
```

### 2. Error al vincular QR o `statusCode: 408`
- Nunca arranques dos instancias simultáneas del bot contra el mismo `data/auth_info/` (detén `asistente.service` antes de ejecutar `npm start` manualmente).
- Si el QR se deforma por el tamaño de fuente de la terminal, usa `npm start -- --pair 34XXXXXXXXX` para vincular con código numérico.

### 3. Errores TLS/certificados con Netskope
- Verifica que `NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt` esté activo (ya viene configurado en `asistente.service`).

### 4. `asistente --status` indica servicio detenido
- Comprueba `systemctl --user status asistente.service` y `journalctl --user -u asistente.service -n 30 --no-pager`.
- Recuerda que en cualquier momento puedes usar `asistente --standalone "<consulta>"` si necesitas operar sin el daemon.

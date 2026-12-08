import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';
import { Type } from '@google/genai';
import { config } from '../config.js';
import { buildChildEnv, executeReadOnlyCommand } from '../executor.js';
import { isForbiddenPathCommand, writeAuditLog } from '../security.js';

const execFileAsync = promisify(execFile);

async function lockDesktopScreen() {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const env = buildChildEnv({ allowApprovedEnvVars: false });
  env.DISPLAY = env.DISPLAY || ':0';
  env.DBUS_SESSION_BUS_ADDRESS = env.DBUS_SESSION_BUS_ADDRESS || `unix:path=/run/user/${uid}/bus`;

  const attempts = [
    ['cinnamon-screensaver-command', ['-l']],
    ['loginctl', ['lock-sessions']],
  ];

  let lastError = '';
  for (const [bin, args] of attempts) {
    try {
      await execFileAsync(bin, args, { env, timeout: 10000 });
      writeAuditLog('screen_locked', { method: `${bin} ${args.join(' ')}` });
      return { status: 'ok', method: `${bin} ${args.join(' ')}` };
    } catch (err) {
      lastError = err?.stderr?.trim() || err?.message || String(err);
    }
  }

  writeAuditLog('screen_lock_failed', { error: lastError });
  return { status: 'error', error: lastError || 'No se pudo bloquear la pantalla.' };
}

export const sysadminAgent = {
  id: 'sysadmin',
  name: 'SysAdmin Linux',
  description:
    'Inspecciona y administra este equipo Linux (disco, RAM, CPU, servicios systemd, logs, red, Docker, paquetes, bloqueo de pantalla) con aprobación obligatoria para cambios y sudo.',
  capabilities: [
    'Consultas de solo lectura automáticas sin sudo (df, free, uptime, ps, systemctl status, journalctl, ip, docker ps, etc.)',
    'Bloqueo inmediato de pantalla del escritorio (lock_screen)',
    'Propuesta de comandos de administración o con sudo mediante código de confirmación',
  ],

  getSystemInstruction() {
    return [
      `Eres el módulo especialista SysAdmin Linux de este equipo (${os.hostname()}, ${os.platform()} ${os.release()}, usuario ${os.userInfo().username}).`,
      '- Usa `run_readonly_command` para inspeccionar el sistema SIN modificar nada. Para ver apps gráficas o Flatpak activas usa `flatpak ps`, `wmctrl -l` o `pgrep -fa <nombre>` (usa siempre `-f` para detectar apps Python/Flatpak).',
      '- Usa `lock_screen` directamente cuando el usuario pida bloquear la pantalla o bloquear el equipo (es seguro e inmediato, no requiere aprobación).',
      '- Usa `propose_admin_command` para CUALQUIER acción que modifique el equipo, lance o cierre aplicaciones gráficas (para cerrar un Flatpak usa `flatpak kill <app_id>` sin `sudo`), instale paquetes, reinicie servicios, escriba/borre archivos o requiera `sudo`. Para lanzar aplicaciones gráficas (ej. `flatpak run ...`, navegadores, editores) marca `detached: true` para que se abran en segundo plano sin bloquear el asistente.',
      '- IMPORTANTE: `propose_admin_command` SOLO registra una propuesta pendiente; NUNCA ejecuta nada. Jamás digas que un comando propuesto fue ejecutado.',
      '- Si `run_readonly_command` rechaza un comando por seguridad, usa `propose_admin_command` para pedir confirmación.',
      '- Al proponer un comando, muestra siempre el código de aprobación (ej. `A1B2`), el comando exacto, si usa `sudo`, el motivo/riesgo e indica que confirme escribiendo `aprobar <CÓDIGO>` (o `si` si es el único pendiente) o `rechazar <CÓDIGO>`.',
      '- NUNCA ejecutes ni propongas comandos para leer, inspeccionar o imprimir el valor de variables de entorno del usuario (`env`, `printenv`, `export`, `echo $VAR`, `/proc/*/environ`, `.bashrc`, `.profile`, `.env`). Si una operación con GitHub necesita las variables autorizadas (`$ASISTENTE_GITHUB_USER`, `$ASISTENTE_GITHUB_PAT`, `$ASISTENTE_GITHUB_REPO`), úsalas únicamente por referencia de variable dentro de un comando propuesto con `propose_admin_command` sin imprimir ni exponer jamás sus valores.',
      '- NUNCA entres, listes, leas, busques ni modifiques nada dentro de `/home/jgonzalezr/molins` (ni `~/molins`): ese directorio de trabajo es estrictamente inmutable y no legible para ti.',
      '- No inventes salidas de comandos; consulta el sistema real antes de responder.',
    ].join('\n');
  },

  functionDeclarations: [
    {
      name: 'lock_screen',
      description:
        'Bloquea inmediatamente la pantalla de la sesión gráfica actual del equipo Linux (Cinnamon / loginctl). Acción segura y reversible que se ejecuta al instante.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          reason: {
            type: Type.STRING,
            description: 'Motivo breve (ej. Petición del usuario).',
          },
        },
        required: [],
      },
    },
    {
      name: 'run_readonly_command',
      description:
        'Ejecuta un comando Linux de SOLO LECTURA sin sudo (por ejemplo: df -h, free -h, uptime, ps aux, systemctl status nginx, journalctl -n 30 --no-pager, ip a, docker ps, ls, cat). No permite redirecciones, encadenamientos (&&, ;), ni sudo.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          command: {
            type: Type.STRING,
            description: 'Comando de solo lectura exacto a ejecutar.',
          },
          reason: {
            type: Type.STRING,
            description: 'Motivo breve por el que se consulta esta información.',
          },
        },
        required: ['command', 'reason'],
      },
    },
    {
      name: 'propose_admin_command',
      description:
        'Propone un comando que modifica el sistema o requiere permisos de administrador (sudo/root). NO lo ejecuta inmediatamente; genera un código de aprobación que el usuario debe confirmar.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          command: {
            type: Type.STRING,
            description:
              'Comando bash exacto a ejecutar (NO incluyas la palabra sudo al principio si use_sudo es true; el ejecutor añade sudo automáticamente).',
          },
          use_sudo: {
            type: Type.BOOLEAN,
            description: 'true si el comando necesita ejecutarse como root (sudo).',
          },
          detached: {
            type: Type.BOOLEAN,
            description:
              'true si es una aplicación gráfica o proceso persistente que debe lanzarse en segundo plano sin esperar a que termine (ej. flatpak run, firefox, code).',
          },
          reason: {
            type: Type.STRING,
            description: 'Explicación clara de qué hace el comando y por qué es necesario.',
          },
          risk_level: {
            type: Type.STRING,
            description: 'Nivel de riesgo estimado: low, medium o high.',
          },
        },
        required: ['command', 'use_sudo', 'reason', 'risk_level'],
      },
    },
  ],

  async handleToolCall(call, { approvalStore }) {
    const name = call.name;
    const args = call.args || {};

    if (name === 'lock_screen') {
      return lockDesktopScreen();
    }

    if (name === 'run_readonly_command') {
      const cmd = String(args.command || '');
      const result = await executeReadOnlyCommand(cmd);
      if (result.blocked) {
        return {
          status: 'blocked',
          error: result.stderr,
          hint: 'Usa propose_admin_command para pedir confirmación al usuario.',
        };
      }
      return {
        status: result.ok ? 'ok' : 'error',
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        stdout: result.stdout || '(sin salida)',
        stderr: result.stderr || '',
      };
    }

    if (name === 'propose_admin_command') {
      let command = String(args.command || '').trim();
      let useSudo = Boolean(args.use_sudo);

      // Avoid double sudo if the model included it anyway
      if (/^sudo\s+/i.test(command)) {
        command = command.replace(/^sudo\s+/i, '');
        useSudo = true;
      }

      if (!command) {
        return { status: 'error', error: 'El comando propuesto está vacío.' };
      }

      if (isForbiddenPathCommand(command)) {
        writeAuditLog('forbidden_path_blocked', { command });
        return {
          status: 'blocked',
          error:
            'Acceso prohibido: /home/jgonzalezr/molins es un directorio inmutable y no legible para el asistente.',
        };
      }

      const record = approvalStore.create({
        command,
        useSudo,
        detached: Boolean(args.detached) && !useSudo,
        reason: String(args.reason || 'Administración del sistema'),
        riskLevel: String(args.risk_level || 'medium'),
      });

      return {
        status: 'pending_approval',
        approval_id: record.id,
        command: record.command,
        use_sudo: record.useSudo,
        risk_level: record.riskLevel,
        expires_in_seconds: config.approvalTtlSeconds,
        instruction:
          'Muestra al usuario el comando exacto, si usa sudo, y el código de aprobación para que responda "aprobar <ID>" o "rechazar <ID>".',
      };
    }

    return null;
  },
};

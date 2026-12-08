import { spawn } from 'node:child_process';
import {
  APPROVED_COMMAND_ENV_VARS,
  AUTHORIZED_ENV_VARS,
  SECRET_ENV_VARS,
  config,
} from './config.js';
import {
  isForbiddenPathCommand,
  redactSecrets,
  validateReadOnlyCommand,
  writeAuditLog,
} from './security.js';

/**
 * Builds a sanitized environment for child processes:
 * - Always strips LOGIN_ASISTENTE, GEMINI_API and GEMINI_API_KEY.
 * - For read-only / detached commands, also strips ASISTENTE_GITHUB_* so they cannot be inspected.
 * - For explicitly user-approved non-sudo commands, exposes only the explicitly authorized
 *   command variables (ASISTENTE_GITHUB_REPO, ASISTENTE_GITHUB_PAT, ASISTENTE_GITHUB_USER)
 *   so the assistant can use them opaquely without ever reading or printing their values.
 */
export function buildChildEnv({ allowApprovedEnvVars = false } = {}) {
  const env = { ...process.env };
  for (const key of new Set([...AUTHORIZED_ENV_VARS, ...SECRET_ENV_VARS])) {
    delete env[key];
  }
  if (allowApprovedEnvVars) {
    const valueMap = {
      ASISTENTE_GITHUB_REPO: process.env.ASISTENTE_GITHUB_REPO || config.githubRepo,
      ASISTENTE_GITHUB_PAT: process.env.ASISTENTE_GITHUB_PAT || config.githubPat,
      ASISTENTE_GITHUB_USER: process.env.ASISTENTE_GITHUB_USER || config.githubUser,
    };
    for (const key of APPROVED_COMMAND_ENV_VARS) {
      if (valueMap[key]) {
        env[key] = valueMap[key];
      }
    }
  }
  env.LC_ALL = env.LC_ALL || 'C.UTF-8';
  return env;
}

function truncateOutput(text, maxChars = config.maxOutputChars) {
  if (!text) return '';
  if (text.length <= maxChars) return text;
  const omitted = text.length - maxChars;
  return `${text.slice(0, maxChars)}\n... [salida truncada: ${omitted} caracteres omitidos]`;
}

function runSpawn(
  bin,
  args,
  { stdinData = null, timeoutMs = config.commandTimeoutMs, allowApprovedEnvVars = false } = {}
) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, {
      env: buildChildEnv({ allowApprovedEnvVars }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let exitFallbackTimer = null;

    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (exitFallbackTimer) clearTimeout(exitFallbackTimer);
      try {
        child.stdout?.destroy();
        child.stderr?.destroy();
      } catch {
        // ignore
      }
      resolve({
        ok: code === 0 && !timedOut,
        exitCode: code ?? -1,
        timedOut,
        stdout: truncateOutput(redactSecrets(stdout.trimEnd())),
        stderr: truncateOutput(redactSecrets(stderr.trimEnd())),
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        // Never stay hung if a grandchild (e.g. GUI app / flatpak) inherited stdio pipes
        finish(-1);
      }, 1500).unref();
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      if (stdout.length < config.maxOutputChars * 2) {
        stdout += chunk.toString('utf8');
      }
    });

    child.stderr.on('data', (chunk) => {
      if (stderr.length < config.maxOutputChars * 2) {
        stderr += chunk.toString('utf8');
      }
    });

    child.on('error', (err) => {
      stderr = err.message;
      finish(-1);
    });

    child.on('exit', (code) => {
      // Allow brief window for stdio flush, then finish even if a detached child holds pipes open
      exitFallbackTimer = setTimeout(() => finish(code), 250);
      exitFallbackTimer.unref();
    });

    child.on('close', (code) => {
      finish(code);
    });

    if (stdinData !== null) {
      child.stdin.write(stdinData);
    }
    child.stdin.end();
  });
}

function launchDetachedCommand(command) {
  return new Promise((resolve) => {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
    const env = buildChildEnv();
    env.DISPLAY = env.DISPLAY || ':0';
    env.DBUS_SESSION_BUS_ADDRESS = env.DBUS_SESSION_BUS_ADDRESS || `unix:path=/run/user/${uid}/bus`;

    const child = spawn('bash', ['-c', command], {
      env,
      detached: true,
      stdio: 'ignore',
    });

    let settled = false;
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      resolve({
        ok: false,
        exitCode: -1,
        timedOut: false,
        stdout: '',
        stderr: redactSecrets(err.message),
      });
    });

    child.unref();
    setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({
        ok: true,
        exitCode: 0,
        timedOut: false,
        stdout: `Proceso lanzado en segundo plano (PID ${child.pid ?? 'desconocido'}).`,
        stderr: '',
      });
    }, 150);
  });
}

/**
 * Executes a validated read-only command directly without sudo.
 */
export async function executeReadOnlyCommand(command) {
  const check = validateReadOnlyCommand(command);
  if (!check.allowed) {
    writeAuditLog('readonly_blocked', { command, reason: check.reason });
    return {
      ok: false,
      blocked: true,
      exitCode: -1,
      stdout: '',
      stderr: check.reason,
    };
  }

  writeAuditLog('readonly_exec', { command });
  const result = await runSpawn('bash', ['-c', command]);
  writeAuditLog('readonly_result', {
    command,
    ok: result.ok,
    exitCode: result.exitCode,
    timedOut: result.timedOut,
  });
  return result;
}

/**
 * Executes an explicitly approved command (either normal user or elevated with sudo -S).
 */
export async function executeApprovedCommand({ id, command, useSudo, detached = false }) {
  if (isForbiddenPathCommand(command)) {
    writeAuditLog('forbidden_path_blocked', { id, command });
    return {
      ok: false,
      blocked: true,
      exitCode: -1,
      timedOut: false,
      stdout: '',
      stderr:
        'Acceso prohibido: /home/jgonzalezr/molins es un directorio inmutable y no legible para el asistente.',
    };
  }

  if (useSudo) {
    if (!config.rootPassword) {
      writeAuditLog('sudo_missing_password', { id, command });
      return {
        ok: false,
        exitCode: -1,
        timedOut: false,
        stdout: '',
        stderr:
          'No está definida la variable de entorno LOGIN_ASISTENTE para ejecutar sudo.',
      };
    }

    writeAuditLog('approved_sudo_exec', { id, command });
    // -S reads password from stdin, -k ignores cached credentials, -p "" hides prompt
    const result = await runSpawn('sudo', ['-S', '-k', '-p', '', '--', 'bash', '-c', command], {
      stdinData: `${config.rootPassword}\n`,
    });
    writeAuditLog('approved_sudo_result', {
      id,
      command,
      ok: result.ok,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
    });
    return result;
  }

  if (detached) {
    writeAuditLog('approved_detached_exec', { id, command });
    const result = await launchDetachedCommand(command);
    writeAuditLog('approved_detached_result', {
      id,
      command,
      ok: result.ok,
      exitCode: result.exitCode,
    });
    return result;
  }

  writeAuditLog('approved_user_exec', { id, command });
  const result = await runSpawn('bash', ['-c', command], { allowApprovedEnvVars: true });
  writeAuditLog('approved_user_result', {
    id,
    command,
    ok: result.ok,
    exitCode: result.exitCode,
    timedOut: result.timedOut,
  });
  return result;
}

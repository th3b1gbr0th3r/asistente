import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SECRET_ENV_VARS, config } from './config.js';

const runtimeSecrets = new Set();

/**
 * Registers an in-memory secret (such as an OAuth access token loaded at runtime)
 * so redactSecrets strips it from all outputs, history, and audit logs.
 */
export function registerRuntimeSecret(secret) {
  if (typeof secret === 'string' && secret.length >= 4) {
    runtimeSecrets.add(secret);
  }
}

/**
 * Redacts configured secrets from any string before logging or sending to Gemini/WhatsApp.
 */
export function redactSecrets(text, extraSecrets = []) {
  if (typeof text !== 'string' || text.length === 0) return text ?? '';
  let sanitized = text;
  const rawSecrets = [
    config.rootPassword,
    config.geminiApiKey,
    config.githubPat,
    config.linkedinClientSecret,
    ...SECRET_ENV_VARS.map((key) => process.env[key]),
    ...runtimeSecrets,
    ...extraSecrets,
  ];

  const secretSet = new Set();
  for (const value of rawSecrets) {
    if (typeof value === 'string' && value.length >= 4) {
      secretSet.add(value);
      try {
        const encoded = encodeURIComponent(value);
        if (encoded.length >= 4 && encoded !== value) {
          secretSet.add(encoded);
        }
      } catch {
        // ignore
      }
    }
  }

  const secrets = Array.from(secretSet).sort((a, b) => b.length - a.length);
  for (const secret of secrets) {
    sanitized = sanitized.split(secret).join('[REDACTED]');
  }
  return sanitized;
}

/**
 * Appends a structured audit entry to data/audit.log.
 */
export function writeAuditLog(event, details = {}) {
  try {
    fs.mkdirSync(path.dirname(config.auditLogPath), { recursive: true });
    const entry = {
      timestamp: new Date().toISOString(),
      event,
      ...JSON.parse(redactSecrets(JSON.stringify(details))),
    };
    fs.appendFileSync(config.auditLogPath, `${JSON.stringify(entry)}\n`, {
      mode: 0o600,
    });
  } catch {
    // Do not crash bot on audit write error
  }
}

// Dangerous shell operators that allow command chaining, redirection, env expansion, or subshells
const FORBIDDEN_SHELL_PATTERNS = [
  /&&/,
  /\|\|/,
  /;/,
  /`/,
  /\$\(/,
  /\$\{/,
  /\$[A-Za-z_][A-Za-z0-9_]*/,
  />>?/,
  /<</,
  /</,
  /[\r\n]/,
  /(^|\s)&(\s|$)/,
  /\bsudo\b/i,
  /\bsu\b/i,
  /\bdoas\b/i,
  /\bpkexec\b/i,
];

// Strictly immutable and unreadable directories (blocked in read-only, proposals, and execution)
const FORBIDDEN_WORKSPACE_PATTERNS = [
  /\/home\/jgonzalezr\/molins(?=\/|\b|[\s"'`:;]|$)/i,
  /(^|[\s"'=:`])~\/molins(?=\/|\b|[\s"'`:;]|$)/i,
];

export function isForbiddenPathCommand(command) {
  if (typeof command !== 'string') return false;
  return FORBIDDEN_WORKSPACE_PATTERNS.some((pattern) => pattern.test(command));
}

// Sensitive paths that must NEVER be read via automatic read-only commands
const SENSITIVE_PATH_PATTERNS = [
  /\/etc\/shadow\b/i,
  /\/etc\/gshadow\b/i,
  /\/etc\/sudoers/i,
  /\/etc\/environment\b/i,
  /\/proc\/[^/\s]+\/environ\b/i,
  /(^|\/)\.(bashrc|bash_profile|profile|zshrc|zprofile|zshenv|envrc)\b/i,
  /(^|\/)\.git-credentials\b/i,
  /(^|\/)\.netrc\b/i,
  /\.ssh\/id_/i,
  /\.ssh\/.*key/i,
  /(^|\/)\.env(\.|$)/i,
  /auth_info/i,
  /creds\.json/i,
  /linkedin_token\.json/i,
  /gmail_token\.json/i,
  /gmail_credentials\.json/i,
];

// Always-safe simple read-only binaries (checked per pipeline stage)
const SIMPLE_READONLY_CMDS = new Set([
  'uname',
  'hostname',
  'uptime',
  'date',
  'whoami',
  'id',
  'groups',
  'pwd',
  'ls',
  'll',
  'dir',
  'stat',
  'file',
  'cat',
  'head',
  'tail',
  'wc',
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'cut',
  'sort',
  'uniq',
  'tr',
  'diff',
  'which',
  'whereis',
  'realpath',
  'readlink',
  'basename',
  'dirname',
  'lscpu',
  'lsblk',
  'lsusb',
  'lspci',
  'lsmem',
  'free',
  'df',
  'du',
  'vmstat',
  'iostat',
  'mpstat',
  'ps',
  'pgrep',
  'who',
  'w',
  'last',
  'timedatectl',
  'hostnamectl',
  'lsb_release',
  'ss',
  'netstat',
  'dig',
  'nslookup',
  'host',
  'sensors',
  'acpi',
  'nproc',
  'arch',
  'getent',
  'cal',
]);

// Commands that require subcommand/flag checks to guarantee read-only behavior
const CONDITIONAL_READONLY_VALIDATORS = {
  systemctl(args) {
    const allowed = new Set([
      'status',
      'is-active',
      'is-enabled',
      'is-failed',
      'list-units',
      'list-unit-files',
      'list-timers',
      'list-sockets',
      'show',
      'cat',
    ]);
    const sub = args.find((a) => !a.startsWith('-'));
    if (!sub || !allowed.has(sub)) return false;
    if (sub === 'show') {
      const joined = args.join(' ');
      if (/\b(Environment|EnvironmentFiles|PassEnvironment|UnsetEnvironment)\b/i.test(joined)) {
        return false;
      }
    }
    return true;
  },
  journalctl(args) {
    return !args.some((a) =>
      /^--(vacuum|rotate|flush|sync|relinquish|update-catalog|setup-keys)/i.test(a)
    );
  },
  dmesg(args) {
    return !args.some((a) => /^(-[cCDEn]|--clear|--read-clear|--console)/i.test(a));
  },
  find(args) {
    return !args.some((a) =>
      /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/i.test(a)
    );
  },
  awk(args) {
    const joined = args.join(' ');
    return !/\bsystem\s*\(|\bgetline\b|\bENVIRON\b|[>|]/.test(joined);
  },
  sed(args) {
    return !args.some((a) => /^-i/.test(a) || /^--in-place/.test(a));
  },
  top(args) {
    return args.includes('-b') && args.includes('-n');
  },
  ping(args) {
    return args.includes('-c');
  },
  ip(args) {
    const mutating = new Set(['add', 'del', 'delete', 'set', 'replace', 'change', 'flush', 'up', 'down']);
    return !args.some((a) => mutating.has(a.toLowerCase()));
  },
  ufw(args) {
    return args[0] === 'status';
  },
  dpkg(args) {
    return args.some((a) => /^-(l|s|L|S)$/.test(a) || /^--(list|status|listfiles|search)$/.test(a));
  },
  apt(args) {
    return ['list', 'search', 'show', 'policy'].includes(args[0]);
  },
  'apt-cache'(args) {
    return ['search', 'show', 'policy', 'stats', 'depends', 'rdepends'].includes(args[0]);
  },
  docker(args) {
    const sub = args[0];
    if (['ps', 'images', 'logs', 'inspect', 'info', 'version', 'top', 'port', 'diff'].includes(sub)) {
      return true;
    }
    if (sub === 'stats') return args.includes('--no-stream');
    if (sub === 'compose') {
      return ['ps', 'logs', 'ls', 'config', 'images', 'version'].includes(args[1]);
    }
    if (sub === 'network' || sub === 'volume') {
      return ['ls', 'inspect'].includes(args[1]);
    }
    return false;
  },
  git(args) {
    // Allow optional -C <dir> before subcommand
    let i = 0;
    while (i < args.length && (args[i] === '-C' || args[i].startsWith('-'))) {
      i += args[i] === '-C' ? 2 : 1;
    }
    const sub = args[i];
    return ['status', 'log', 'diff', 'show', 'branch', 'rev-parse', 'describe'].includes(sub);
  },
  nmcli(args) {
    const forbidden = new Set(['up', 'down', 'add', 'modify', 'delete', 'edit', 'connect', 'disconnect', 'reload']);
    return !args.some((a) => forbidden.has(a.toLowerCase()));
  },
  flatpak(args) {
    const sub = args.find((a) => !a.startsWith('-'));
    return Boolean(sub && ['ps', 'list', 'info', 'search', 'history', 'remotes', 'permissions'].includes(sub));
  },
  wmctrl(args) {
    return args.length > 0 && args.every((a) => /^-[lGpxdm]+$/.test(a));
  },
};

function tokenizeStage(stage) {
  const tokens = [];
  let current = '';
  let quote = null;

  for (let i = 0; i < stage.length; i += 1) {
    const ch = stage[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (quote) return null; // unclosed quote
  if (current.length > 0) tokens.push(current);
  return tokens;
}

/**
 * Splits a command by unquoted single pipes `|`.
 */
function splitByPipe(command) {
  const stages = [];
  let current = '';
  let quote = null;

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = null;
      current += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
    } else if (ch === '|') {
      stages.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (quote) return null;
  if (current.trim().length > 0) stages.push(current.trim());
  return stages;
}

/**
 * Validates whether a command is strictly safe for automatic read-only execution.
 * Returns { allowed: boolean, reason?: string }.
 */
export function validateReadOnlyCommand(command) {
  if (typeof command !== 'string' || command.trim().length === 0) {
    return { allowed: false, reason: 'Comando vacío.' };
  }

  const trimmed = command.trim();

  if (isForbiddenPathCommand(trimmed)) {
    return {
      allowed: false,
      reason:
        'Acceso prohibido: /home/jgonzalezr/molins es un directorio inmutable y no legible para el asistente.',
    };
  }

  for (const pattern of FORBIDDEN_SHELL_PATTERNS) {
    if (pattern.test(trimmed)) {
      return {
        allowed: false,
        reason: 'Contiene operadores de shell, redirecciones o elevación de privilegios que requieren aprobación manual.',
      };
    }
  }

  for (const sensitive of SENSITIVE_PATH_PATTERNS) {
    if (sensitive.test(trimmed)) {
      return {
        allowed: false,
        reason: 'Accede a una ruta sensible y requiere aprobación manual.',
      };
    }
  }

  const stages = splitByPipe(trimmed);
  if (!stages || stages.length === 0) {
    return { allowed: false, reason: 'Sintaxis de comillas o tuberías inválida.' };
  }

  for (const stage of stages) {
    const tokens = tokenizeStage(stage);
    if (!tokens || tokens.length === 0) {
      return { allowed: false, reason: 'Etapa de comando vacía o mal formada.' };
    }

    const bin = path.basename(tokens[0]);
    const args = tokens.slice(1);

    if (SIMPLE_READONLY_CMDS.has(bin)) {
      continue;
    }

    const validator = CONDITIONAL_READONLY_VALIDATORS[bin];
    if (validator) {
      if (!validator(args)) {
        return {
          allowed: false,
          reason: `El subcomando o argumentos de "${bin}" no están permitidos en modo solo lectura automático.`,
        };
      }
      continue;
    }

    return {
      allowed: false,
      reason: `El comando "${bin}" no está en la lista blanca de solo lectura; requiere aprobación del usuario.`,
    };
  }

  return { allowed: true };
}

/**
 * Manages pending privileged/mutating command approvals with TTL.
 */
export class ApprovalStore {
  constructor(ttlSeconds = config.approvalTtlSeconds) {
    this.ttlMs = ttlSeconds * 1000;
    this.pending = new Map();
  }

  cleanup() {
    const now = Date.now();
    for (const [id, item] of this.pending.entries()) {
      if (item.expiresAt <= now) {
        this.pending.delete(id);
        writeAuditLog('approval_expired', { id, command: item.command, useSudo: item.useSudo });
      }
    }
  }

  create({
    kind = 'command',
    command = '',
    useSudo = false,
    detached = false,
    agentId = null,
    action = null,
    payload = null,
    summary = '',
    reason = '',
    riskLevel = 'medium',
  }) {
    this.cleanup();
    let id;
    do {
      id = crypto.randomBytes(2).toString('hex').toUpperCase();
    } while (this.pending.has(id));

    const now = Date.now();
    const record =
      kind === 'agent_action'
        ? {
            id,
            kind: 'agent_action',
            agentId: String(agentId || '').toLowerCase(),
            action: String(action || ''),
            payload: payload || {},
            summary: String(summary || '').trim(),
            command: String(summary || `${agentId}:${action}`).trim(),
            useSudo: false,
            detached: false,
            reason: String(reason || '').trim(),
            riskLevel,
            createdAt: now,
            expiresAt: now + this.ttlMs,
          }
        : {
            id,
            kind: 'command',
            command: String(command || '').trim(),
            useSudo: Boolean(useSudo),
            detached: Boolean(detached),
            reason: String(reason || '').trim(),
            riskLevel,
            createdAt: now,
            expiresAt: now + this.ttlMs,
          };
    this.pending.set(id, record);
    writeAuditLog('approval_proposed', {
      id: record.id,
      kind: record.kind,
      agentId: record.agentId || undefined,
      action: record.action || undefined,
      command: record.command,
      useSudo: record.useSudo,
      detached: record.detached,
      riskLevel: record.riskLevel,
      reason: record.reason,
    });
    return record;
  }

  list() {
    this.cleanup();
    return Array.from(this.pending.values());
  }

  take(id) {
    this.cleanup();
    const key = id ? id.toUpperCase() : null;
    if (key) {
      const record = this.pending.get(key);
      if (record) {
        this.pending.delete(key);
        return record;
      }
      return null;
    }

    // If no ID provided, only resolve unambiguously when there is exactly 1 pending approval
    if (this.pending.size === 1) {
      const [onlyKey, record] = this.pending.entries().next().value;
      this.pending.delete(onlyKey);
      return record;
    }
    return null;
  }

  reject(id) {
    const record = this.take(id);
    if (record) {
      writeAuditLog('approval_rejected', {
        id: record.id,
        command: record.command,
        useSudo: record.useSudo,
      });
    }
    return record;
  }

  clear() {
    const count = this.pending.size;
    this.pending.clear();
    if (count > 0) {
      writeAuditLog('approval_cleared', { count });
    }
    return count;
  }
}

import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function parsePositiveInt(value, fallback) {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export const AUTHORIZED_ENV_VARS = Object.freeze([
  'LOGIN_ASISTENTE',
  'GEMINI_API',
  'ASISTENTE_GITHUB_REPO',
  'ASISTENTE_GITHUB_PAT',
  'ASISTENTE_GITHUB_USER',
  'LINKEDIN_CLIENT_ID',
  'LINKEDIN_CLIENT_SECRET',
]);

export const SECRET_ENV_VARS = Object.freeze([
  'LOGIN_ASISTENTE',
  'GEMINI_API',
  'GEMINI_API_KEY',
  'ASISTENTE_GITHUB_PAT',
  'LINKEDIN_CLIENT_SECRET',
]);

// Authorized variables exposed to explicitly user-approved non-sudo commands
// (LOGIN_ASISTENTE is passed only to sudo via stdin; GEMINI_API stays internal to Node)
export const APPROVED_COMMAND_ENV_VARS = Object.freeze([
  'ASISTENTE_GITHUB_REPO',
  'ASISTENTE_GITHUB_PAT',
  'ASISTENTE_GITHUB_USER',
]);

export const config = {
  rootDir: ROOT_DIR,
  dataDir: path.join(ROOT_DIR, 'data'),
  authDir: path.join(ROOT_DIR, 'data', 'auth_info'),
  auditLogPath: path.join(ROOT_DIR, 'data', 'audit.log'),
  historyPath: path.join(ROOT_DIR, 'data', 'history.json'),
  memoryPath: path.join(ROOT_DIR, 'data', 'MEMORY.md'),
  soulPath: path.join(ROOT_DIR, 'prompts', 'SOUL.md'),
  socketPath: process.env.ASISTENTE_SOCKET || path.join(ROOT_DIR, 'data', 'asistente.sock'),

  geminiApiKey: process.env.GEMINI_API || process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
  rootPassword: process.env.LOGIN_ASISTENTE || '',
  githubRepo: process.env.ASISTENTE_GITHUB_REPO || '',
  githubPat: process.env.ASISTENTE_GITHUB_PAT || '',
  githubUser: process.env.ASISTENTE_GITHUB_USER || '',
  linkedinClientId: process.env.LINKEDIN_CLIENT_ID || '',
  linkedinClientSecret: process.env.LINKEDIN_CLIENT_SECRET || '',
  linkedinRedirectUri: process.env.LINKEDIN_REDIRECT_URI || 'http://127.0.0.1:8765/callback',
  linkedinApiVersion: process.env.LINKEDIN_API_VERSION || '202611',
  linkedinTokenPath: path.join(ROOT_DIR, 'data', 'linkedin_token.json'),
  linkedinDraftsDir: path.join(ROOT_DIR, 'data', 'linkedin_drafts'),
  marketingDir: path.join(ROOT_DIR, 'docs', 'marketing'),
  marketingPostsDir: path.join(ROOT_DIR, 'docs', 'marketing', 'posts'),
  marketingPlaybookPath: path.join(ROOT_DIR, 'docs', 'marketing', 'PLAYBOOK.md'),
  authorizedEnvVars: AUTHORIZED_ENV_VARS,

  // Bot behavior
  botPrefix: process.env.BOT_PREFIX || '🤖 ',
  approvalTtlSeconds: parsePositiveInt(process.env.APPROVAL_TTL_SECONDS, 300),
  commandTimeoutMs: parsePositiveInt(process.env.COMMAND_TIMEOUT_MS, 30000),
  turnTimeoutMs: parsePositiveInt(process.env.TURN_TIMEOUT_MS, 90000),
  whatsappDebounceMs: parsePositiveInt(process.env.WHATSAPP_DEBOUNCE_MS, 2000),
  ackReactions: process.env.WHATSAPP_ACK_REACTIONS !== 'false',
  maxOutputChars: parsePositiveInt(process.env.MAX_OUTPUT_CHARS, 3500),
  maxHistoryMessages: parsePositiveInt(process.env.MAX_HISTORY_MESSAGES, 30),

  // Optional: comma-separated extra phone numbers (digits only, with country code) if ever needed
  extraAllowedNumbers: (process.env.ALLOWED_NUMBERS || '')
    .split(',')
    .map((s) => s.replace(/\D/g, '').trim())
    .filter(Boolean),
};

export function isAuthorizedEnvVar(name) {
  return AUTHORIZED_ENV_VARS.includes(String(name || '').trim());
}

/**
 * Returns only presence status (boolean) for authorized env vars — never their values.
 */
export function getAuthorizedEnvStatus(env = process.env) {
  return AUTHORIZED_ENV_VARS.map((name) => ({
    name,
    configured: Boolean(env?.[name] || (name === 'GEMINI_API' && env?.GEMINI_API_KEY)),
  }));
}

export function validateRuntimeConfig() {
  const errors = [];
  if (!config.geminiApiKey) {
    errors.push(
      'Falta la variable de entorno GEMINI_API (tu API key de Google AI Studio).'
    );
  }
  return errors;
}

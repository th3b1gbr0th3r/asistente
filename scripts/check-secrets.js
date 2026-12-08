#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = process.cwd();
const STAGED_ONLY = process.argv.includes('--staged');

// Paths that must NEVER be committed to git
const FORBIDDEN_PATH_PATTERNS = [
  { re: /(^|\/)\.env(\.(?!example$).+)?$/i, label: 'Archivo .env con secretos' },
  { re: /^data\//i, label: 'Directorio data/ (sesiones, tokens, historial, logs)' },
  { re: /^tmp\//i, label: 'Directorio tmp/ (documentos temporales/privados)' },
  { re: /(^|\/)auth_info\//i, label: 'Sesión de WhatsApp (auth_info)' },
  { re: /(^|\/)(creds|linkedin_token|gmail_token|gmail_credentials)\.json$/i, label: 'Archivo de tokens/credenciales JSON' },
  { re: /\.(key|pem|p12|pfx|jks|crt|cer|sql|sql\.gz|sock)$/i, label: 'Certificado, clave privada, dump SQL o socket' },
  { re: /(^|\/)\.git-credentials$/i, label: 'Archivo .git-credentials' },
  { re: /(^|\/)\.netrc$/i, label: 'Archivo .netrc' },
];

// High-confidence secret patterns inside file contents
const CONTENT_SECRET_PATTERNS = [
  {
    name: 'Private Key Block',
    re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/,
  },
  {
    name: 'Google API Key',
    re: /\bAIza[0-9A-Za-z_-]{30,}\b/,
  },
  {
    name: 'GitHub Personal Access Token',
    re: /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9]{20,}|ghs_[A-Za-z0-9]{20,}|ghu_[A-Za-z0-9]{20,})\b/,
  },
  {
    name: 'LinkedIn OAuth Access Token',
    re: /\bAQ[VXY][A-Za-z0-9_-]{28,}\b/,
  },
  {
    name: 'AWS Access Key ID',
    re: /\bAKIA[0-9A-Z]{16}\b/,
  },
  {
    name: 'Hardcoded Assistant Secret Assignment',
    re: /\b(?:LOGIN_ASISTENTE|GEMINI_API|GEMINI_API_KEY|ASISTENTE_GITHUB_PAT|LINKEDIN_CLIENT_SECRET)\s*[:=]\s*['"]?(?!tu_|your_|fake|test|demo|example|\[REDACTED\]|\$|process\.env|\s*['"]?$)[^\s'"`]{8,}/i,
  },
  {
    name: 'Embedded Git Remote Credentials URL',
    re: /https?:\/\/[^/\s:@]+:[^/\s@]{8,}@(?:github\.com|gitlab\.com)\b/i,
  },
];

// Synthetic test fixture markers explicitly allowed ONLY inside test/
const TEST_FIXTURE_ALLOWLIST = [
  /Fake/i,
  /TestSecret/i,
  /SuperSecret/i,
  /demo-/i,
];

function getFilesToCheck() {
  if (STAGED_ONLY) {
    const out = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACM'], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
    });
    return out
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  const out = execFileSync('git', ['ls-files'], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
  });
  return out
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}

function isBinaryBuffer(buf) {
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  for (let i = 0; i < sample.length; i += 1) {
    if (sample[i] === 0) return true;
  }
  return false;
}

function checkGitignoreHygiene(violations) {
  const gitignorePath = path.join(ROOT_DIR, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    violations.push({ file: '.gitignore', reason: 'Falta el archivo .gitignore en la raíz del repo.' });
    return;
  }
  const content = fs.readFileSync(gitignorePath, 'utf8');
  for (const required of ['.env', 'data/', 'tmp/']) {
    const escaped = required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`^${escaped}$`, 'm').test(content)) {
      violations.push({
        file: '.gitignore',
        reason: `Falta la regla obligatoria "${required}" en .gitignore.`,
      });
    }
  }
}

function main() {
  const files = getFilesToCheck();
  const violations = [];

  checkGitignoreHygiene(violations);

  for (const relPath of files) {
    for (const rule of FORBIDDEN_PATH_PATTERNS) {
      if (rule.re.test(relPath)) {
        violations.push({
          file: relPath,
          reason: `Ruta prohibida detectada: ${rule.label}`,
        });
      }
    }

    const absPath = path.join(ROOT_DIR, relPath);
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) continue;

    // Skip scanning our own pattern definitions file and .env.example template
    if (relPath === 'scripts/check-secrets.js' || relPath === '.env.example') continue;

    const buf = fs.readFileSync(absPath);
    if (isBinaryBuffer(buf)) continue;

    const text = buf.toString('utf8');
    const lines = text.split('\n');
    const isTestFile = relPath.startsWith('test/');

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      for (const pattern of CONTENT_SECRET_PATTERNS) {
        const match = line.match(pattern.re);
        if (!match) continue;
        if (isTestFile && TEST_FIXTURE_ALLOWLIST.some((okRe) => okRe.test(match[0]) || okRe.test(line))) {
          continue;
        }
        violations.push({
          file: `${relPath}:${i + 1}`,
          reason: `Posible secreto detectado (${pattern.name})`,
        });
      }
    }
  }

  if (violations.length > 0) {
    console.error('❌ Detección de credenciales/rutas prohibidas:');
    for (const v of violations) {
      console.error(`   - ${v.file}: ${v.reason}`);
    }
    process.exit(1);
  }

  console.log(
    `✅ Escaneo de secretos OK (${files.length} archivos ${STAGED_ONLY ? 'en staging' : 'versionados'} revisados, 0 hallazgos).`
  );
}

main();

import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { redactSecrets, writeAuditLog } from './security.js';

const DEFAULT_MEMORY_HEADER = `# Memoria a Largo Plazo del Asistente

Hechos duraderos, preferencias y contexto del equipo (persiste aunque se ejecute \`/limpiar\`).
`;

export function loadSoulPrompt(soulPath = config.soulPath) {
  try {
    if (fs.existsSync(soulPath)) {
      return fs.readFileSync(soulPath, 'utf8').trim();
    }
  } catch {
    // Fallback handled by caller
  }
  return '';
}

export class LongTermMemory {
  constructor(memoryPath = config.memoryPath) {
    this.memoryPath = memoryPath;
  }

  ensureFile() {
    fs.mkdirSync(path.dirname(this.memoryPath), { recursive: true, mode: 0o700 });
    if (!fs.existsSync(this.memoryPath)) {
      fs.writeFileSync(this.memoryPath, `${DEFAULT_MEMORY_HEADER}\n`, { mode: 0o600 });
    }
  }

  readRaw() {
    try {
      if (!fs.existsSync(this.memoryPath)) return '';
      return fs.readFileSync(this.memoryPath, 'utf8').trim();
    } catch {
      return '';
    }
  }

  listFacts() {
    const raw = this.readRaw();
    if (!raw) return [];
    return raw
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('- '))
      .map((line) => line.slice(2).trim())
      .filter(Boolean);
  }

  addFact(fact) {
    const clean = redactSecrets(String(fact || '').replace(/[\r\n]+/g, ' ').trim());
    if (!clean) return { added: false, reason: 'Hecho vacío.' };

    this.ensureFile();
    const existing = this.listFacts();
    if (existing.some((f) => f.toLowerCase() === clean.toLowerCase())) {
      return { added: false, duplicate: true, fact: clean };
    }

    fs.appendFileSync(this.memoryPath, `- ${clean}\n`, { mode: 0o600 });
    writeAuditLog('memory_fact_added', { length: clean.length });
    return { added: true, fact: clean };
  }

  removeFact(query) {
    const needle = String(query || '').trim().toLowerCase();
    if (!needle) return { removed: 0 };

    const existing = this.listFacts();
    const kept = existing.filter((f) => !f.toLowerCase().includes(needle));
    const removed = existing.length - kept.length;
    if (removed > 0) {
      this.ensureFile();
      const body = kept.map((f) => `- ${f}`).join('\n');
      fs.writeFileSync(
        this.memoryPath,
        `${DEFAULT_MEMORY_HEADER}\n${body ? `${body}\n` : ''}`,
        { mode: 0o600 }
      );
      writeAuditLog('memory_fact_removed', { removed });
    }
    return { removed };
  }

  formatForPrompt() {
    const facts = this.listFacts();
    if (facts.length === 0) return '(Sin hechos guardados todavía)';
    return facts.map((f) => `- ${f}`).join('\n');
  }
}

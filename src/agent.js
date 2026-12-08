import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GoogleGenAI, Type } from '@google/genai';
import { createDefaultRegistry } from './agents/index.js';
import { config, getAuthorizedEnvStatus } from './config.js';
import { LongTermMemory, loadSoulPrompt } from './memory.js';
import { redactSecrets } from './security.js';

const MEMORY_TOOL_DECLARATIONS = [
  {
    name: 'remember_fact',
    description:
      'Guarda un hecho duradero o preferencia personal del usuario en la memoria a largo plazo (data/MEMORY.md) para recordarlo en futuras sesiones (ej. apps habituales, rutas, preferencias, zona horaria). Nunca guardes contraseñas ni secretos.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        fact: {
          type: Type.STRING,
          description: 'Hecho breve y concreto a recordar.',
        },
      },
      required: ['fact'],
    },
  },
  {
    name: 'forget_fact',
    description:
      'Elimina de la memoria a largo plazo los hechos que coincidan con un texto concreto cuando el usuario pida olvidarlos o actualizarlos.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Palabra o frase clave del hecho a eliminar.',
        },
      },
      required: ['query'],
    },
  },
];

function formatCurrentDateTime() {
  const now = new Date();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Madrid';
  const formatted = new Intl.DateTimeFormat('es-ES', {
    dateStyle: 'full',
    timeStyle: 'short',
    timeZone: tz,
  }).format(now);
  return `${formatted} (${tz})`;
}

function buildSystemInstruction(registry, memory, approvalStore, { source = 'whatsapp', agentId = null } = {}) {
  const soul = loadSoulPrompt();
  const channelLabel =
    source === 'whatsapp'
      ? 'WhatsApp (móvil, mensajería rápida)'
      : source === 'agy'
        ? 'agy CLI (terminal / automatización)'
        : 'CLI local (terminal)';

  const pendingCount = approvalStore?.list?.().length || 0;
  const authorizedEnvSummary = getAuthorizedEnvStatus()
    .map((v) => `${v.name} (${v.configured ? 'configurada' : 'no definida'})`)
    .join(', ');
  const runtimeContext = [
    '## Contexto en Tiempo Real',
    `- Fecha y hora actual: ${formatCurrentDateTime()}`,
    `- Equipo: ${os.hostname()} (${os.platform()} ${os.release()}, usuario ${os.userInfo().username})`,
    `- Canal activo: ${channelLabel}`,
    `- Comandos pendientes de aprobación ahora: ${pendingCount}`,
    `- Variables de entorno con permiso de uso (solo uso interno/opaco, NUNCA leer ni mostrar sus valores): ${authorizedEnvSummary}`,
  ].join('\n');

  const memoryBlock = [
    '## Memoria a Largo Plazo del Usuario',
    memory ? memory.formatForPrompt() : '(No disponible)',
  ].join('\n');

  const agentsBlock = registry.buildAgentsInstruction(agentId);

  return [
    soul ||
      `Eres el asistente personal central del propietario de este equipo (${os.hostname()}). Responde en español, directo y conciso.`,
    runtimeContext,
    memoryBlock,
    agentsBlock ? `## Agentes Especialistas Activos\n\n${agentsBlock}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export class AssistantAgent {
  constructor(
    approvalStore,
    registry = createDefaultRegistry(),
    memory = new LongTermMemory(config.memoryPath)
  ) {
    this.approvalStore = approvalStore;
    this.registry = registry;
    this.memory = memory;
    this.ai = new GoogleGenAI({ apiKey: config.geminiApiKey });
    this.history = this.loadHistory();
  }

  loadHistory() {
    try {
      if (!fs.existsSync(config.historyPath)) return [];
      const raw = fs.readFileSync(config.historyPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.slice(-config.maxHistoryMessages);
      }
    } catch {
      // Ignore corrupt history and start fresh
    }
    return [];
  }

  saveHistory() {
    try {
      fs.mkdirSync(path.dirname(config.historyPath), { recursive: true });
      const trimmed = this.history.slice(-config.maxHistoryMessages);
      this.history = trimmed;
      fs.writeFileSync(config.historyPath, JSON.stringify(trimmed, null, 2), {
        mode: 0o600,
      });
    } catch {
      // Non-fatal
    }
  }

  clearHistory() {
    this.history = [];
    this.saveHistory();
  }

  appendToHistory(role, text) {
    if (!text) return;
    this.history.push({
      role,
      parts: [{ text: redactSecrets(text) }],
    });
    this.saveHistory();
  }

  /**
   * Records an out-of-band approved command execution into conversation context
   * so Gemini remembers what was just run on the machine across all channels.
   */
  recordCommandExecution({ id, command, useSudo, result }) {
    const prefix = useSudo ? 'sudo ' : '';
    const summary = [
      `[Evento del sistema] El usuario aprobó y ejecutó el comando ${id}: \`${prefix}${command}\``,
      `Código de salida: ${result.exitCode}${result.timedOut ? ' (timeout)' : ''}`,
      result.stdout ? `STDOUT:\n${result.stdout}` : '',
      result.stderr ? `STDERR:\n${result.stderr}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    this.appendToHistory('user', summary);
    this.appendToHistory(
      'model',
      `Entendido, he registrado el resultado de la ejecución de \`${prefix}${command}\`.`
    );
  }

  async handleToolCall(call) {
    const name = call.name;
    const args = call.args || {};

    if (name === 'remember_fact') {
      const res = this.memory.addFact(args.fact);
      return { status: res.added || res.duplicate ? 'ok' : 'error', ...res };
    }

    if (name === 'forget_fact') {
      const res = this.memory.removeFact(args.query);
      return { status: 'ok', ...res };
    }

    return this.registry.dispatchToolCall(call, {
      approvalStore: this.approvalStore,
      agent: this,
      memory: this.memory,
    });
  }

  async transcribeAudio(audioBuffer, mimeType = 'audio/ogg') {
    if (!audioBuffer || audioBuffer.length === 0) return '';
    const cleanMime = String(mimeType || 'audio/ogg')
      .split(';')[0]
      .trim()
      .toLowerCase();

    const memoryHint = this.memory.listFacts().slice(0, 15).join('; ');
    const prompt = [
      'Transcribe literalmente el audio en el idioma hablado (normalmente español).',
      'Devuelve SOLO el texto transcrito, sin comillas, sin prefijos ni explicaciones.',
      'Si no se entiende nada o solo hay silencio, devuelve una cadena vacía.',
      memoryHint
        ? `Contexto de términos habituales del usuario (úsalos solo si coinciden fonéticamente): ${memoryHint}`
        : '',
    ]
      .filter(Boolean)
      .join(' ');

    const response = await this.ai.models.generateContent({
      model: config.geminiModel,
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                mimeType: cleanMime || 'audio/ogg',
                data: audioBuffer.toString('base64'),
              },
            },
            { text: prompt },
          ],
        },
      ],
      config: {
        temperature: 0,
      },
    });

    return redactSecrets((response.text || '').trim());
  }

  async chat(userMessage, { source = 'whatsapp', agentId = null, onToolStep = null } = {}) {
    const cleanInput = redactSecrets(String(userMessage || '').trim());
    if (!cleanInput) return '';

    const systemInstruction = buildSystemInstruction(
      this.registry,
      this.memory,
      this.approvalStore,
      { source, agentId }
    );

    const agentTools = this.registry.getToolDeclarations(agentId);
    const mergedDecls = [
      ...MEMORY_TOOL_DECLARATIONS,
      ...(agentTools[0]?.functionDeclarations || []),
    ];
    const tools = mergedDecls.length > 0 ? [{ functionDeclarations: mergedDecls }] : [];

    const taggedInput = agentId
      ? `[Canal: ${source} | Agente: @${agentId}] ${cleanInput}`
      : `[Canal: ${source}] ${cleanInput}`;

    const workingContents = [
      ...this.history,
      { role: 'user', parts: [{ text: taggedInput }] },
    ];

    const MAX_TOOL_ROUNDS = 10;
    let finalText = '';
    let exhaustedToolRounds = false;

    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
      const response = await this.ai.models.generateContent({
        model: config.geminiModel,
        contents: workingContents,
        config: {
          systemInstruction,
          ...(tools.length > 0 ? { tools } : {}),
          temperature: 0.3,
        },
      });

      const calls = response.functionCalls;
      const modelContent = response.candidates?.[0]?.content;

      if (calls && calls.length > 0 && modelContent) {
        workingContents.push(modelContent);

        const responseParts = [];
        for (const call of calls) {
          if (onToolStep) {
            await Promise.resolve(
              onToolStep({ round: round + 1, toolName: call.name, args: call.args || {} })
            ).catch(() => {});
          }
          const output = await this.handleToolCall(call);
          responseParts.push({
            functionResponse: {
              id: call.id,
              name: call.name,
              response: { output },
            },
          });
        }

        workingContents.push({ role: 'user', parts: responseParts });
        if (round === MAX_TOOL_ROUNDS - 1) {
          exhaustedToolRounds = true;
        }
        continue;
      }

      finalText = (response.text || '').trim();
      break;
    }

    if (!finalText && exhaustedToolRounds) {
      workingContents.push({
        role: 'user',
        parts: [
          {
            text: '[Sistema] Has alcanzado el límite de consultas automáticas para este turno. Resume claramente lo que has comprobado con los resultados obtenidos hasta ahora y, si hace falta, propón el siguiente paso.',
          },
        ],
      });
      const summaryResponse = await this.ai.models.generateContent({
        model: config.geminiModel,
        contents: workingContents,
        config: {
          systemInstruction,
          temperature: 0.3,
        },
      });
      finalText = (summaryResponse.text || '').trim();
    }

    if (!finalText) {
      finalText = 'No pude generar una respuesta en este momento. Intenta reformular tu mensaje.';
    }

    const safeReply = redactSecrets(finalText);
    this.appendToHistory('user', taggedInput);
    this.appendToHistory('model', safeReply);
    return safeReply;
  }
}

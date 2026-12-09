import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Type } from '@google/genai';
import { config } from '../config.js';
import { renderArchitecturePng } from '../diagram-renderer.js';
import { getLinkedInStatus, publishLinkedInPost } from '../linkedin-client.js';
import { redactSecrets, writeAuditLog } from '../security.js';

function ensureDraftsDir(dir = config.linkedinDraftsDir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function draftJsonPath(draftId, dir = config.linkedinDraftsDir) {
  const safeId = String(draftId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return null;
  return path.join(dir, `${safeId}.json`);
}

export function loadLinkedInDraft(draftId, dir = config.linkedinDraftsDir) {
  const filePath = draftJsonPath(draftId, dir);
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function saveLinkedInDraft(draft, dir = config.linkedinDraftsDir) {
  ensureDraftsDir(dir);
  const filePath = draftJsonPath(draft.id, dir);
  fs.writeFileSync(filePath, `${JSON.stringify(draft, null, 2)}\n`, { mode: 0o600 });
  return filePath;
}

export function listLinkedInDrafts(dir = config.linkedinDraftsDir, limit = 10) {
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => path.join(dir, f));

  const drafts = [];
  for (const file of files) {
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      drafts.push({
        id: d.id,
        title: d.title,
        createdAt: d.createdAt,
        hasImage: Boolean(d.imagePath && fs.existsSync(d.imagePath)),
        published: Boolean(d.published),
        postUrl: d.postUrl || null,
      });
    } catch {
      // ignore corrupt file
    }
  }

  drafts.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return drafts.slice(0, limit);
}

export function createLinkedInAgent({
  draftsDir = config.linkedinDraftsDir,
  tokenPath = config.linkedinTokenPath,
  renderDiagram = renderArchitecturePng,
  publishPost = publishLinkedInPost,
  statusFn = getLinkedInStatus,
} = {}) {
  return {
    id: 'linkedin',
    name: 'LinkedIn Técnico',
    description:
      'Redacta posts técnicos anonimizados, genera diagramas de arquitectura en PNG (1200x675) con vista previa en WhatsApp y publica en tu perfil oficial de LinkedIn solo tras confirmación escrita.',
    capabilities: [
      'Redacción de posts técnicos de alto impacto profesional con anonimización estricta (NDA/empresa)',
      'Generación local de diagramas de arquitectura en PNG (1200x675) enviados por WhatsApp para revisión',
      'Publicación en tu perfil personal de LinkedIn vía API oficial únicamente tras confirmación escrita (aprobar <ID>)',
    ],

    getSystemInstruction() {
      return [
        'Eres el agente especialista @linkedin con doble sombrero: **Marketing Digital Técnico** (posicionamiento de marca personal, gancho, retención y alcance orgánico para perfiles Senior DevOps/GitOps/IA) + **Arquitectura DevOps/GitOps**.',
        '- ANONIMIZACIÓN OBLIGATORIA (NDA/confidencialidad): antes de redactar cualquier post o diseñar un diagrama sobre proyectos de empresa, ELIMINA siempre nombres reales de empresa, clientes, dominios internos, IPs, hostnames, rutas internas, repositorios privados y credenciales. Generaliza el caso técnico manteniendo intacto el valor arquitectónico.',
        '- NUNCA entres ni leas `/home/jgonzalezr/molins` ni variables de entorno del usuario.',
        '- REVISIÓN DE MARKETING DIGITAL TÉCNICO (texto):',
        '  • Gancho en las 2 primeras líneas (antes del botón "ver más"): usa una pregunta, contraste real o métrica verificada que frene el scroll de CTOs, Engineering Managers y Tech Recruiters.',
        '  • Escaneabilidad móvil: párrafos de 1–3 líneas, viñetas claras, lenguaje directo de ingeniero senior (sin humo, sin tópicos vacíos).',
        '  • Narrativa orientada a empleabilidad: Problema operativo → Arquitectura y controles de riesgo → Decisiones DevOps/GitOps clave → Resultado real medido → Pregunta/CTA final para activar conversación técnica + 4–5 hashtags estratégicos.',
        '- REVISIÓN DEVOPS/GITOPS (diagrama PNG):',
        '  • Usa terminología precisa de ingeniería (Event-Driven, Least Privilege, Shift-Left Ephemeral Docker, Zero-Trust CD, Hard Backup Gate, check-migrations, Selective Rollout, Smoke Probes, Closed-Loop Audit).',
        '- FLUJO OBLIGATORIO:',
        '  1. Primero usa `linkedin_create_draft` (incluyendo el objeto `diagram` con 2-4 capas limpias cuando el tema sea de arquitectura) para guardar el borrador y enviar el diagrama PNG de previsualización por WhatsApp.',
        '  2. Muestra el texto del borrador y el `draft_id` al usuario para que lo revise o pida cambios.',
        '  3. Solo cuando el usuario quiera publicarlo, usa `linkedin_propose_publish` para generar el código de confirmación de 4 caracteres.',
        '- IMPORTANTE: `linkedin_propose_publish` NUNCA publica directamente; solo crea una propuesta pendiente que el usuario debe confirmar escribiendo `aprobar <ID>` por texto.',
      ].join('\n');
    },

    functionDeclarations: [
      {
        name: 'linkedin_status',
        description:
          'Comprueba el estado de autenticación OAuth2 de LinkedIn (si está vinculado, días hasta caducidad) y cuántos borradores hay guardados.',
        parameters: {
          type: Type.OBJECT,
          properties: {},
          required: [],
        },
      },
      {
        name: 'linkedin_list_drafts',
        description: 'Lista los borradores recientes de posts de LinkedIn guardados en local.',
        parameters: {
          type: Type.OBJECT,
          properties: {},
          required: [],
        },
      },
      {
        name: 'linkedin_create_draft',
        description:
          'Guarda un borrador de post técnico anonimizado para LinkedIn y, si se proporciona `diagram`, genera un diagrama visual de arquitectura en PNG (1200x675) y envía la vista previa por WhatsApp.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            title: {
              type: Type.STRING,
              description: 'Título corto descriptivo del borrador (para identificarlo en listas).',
            },
            text: {
              type: Type.STRING,
              description:
                'Texto completo del post de LinkedIn ya anonimizado (sin datos confidenciales de empresa).',
            },
            diagram: {
              type: Type.OBJECT,
              description:
                'Opcional: diagrama de arquitectura en 2-4 capas horizontales que se renderizará a PNG 1200x675.',
              properties: {
                title: { type: Type.STRING, description: 'Título principal del diagrama.' },
                subtitle: { type: Type.STRING, description: 'Subtítulo breve del diagrama.' },
                footer: { type: Type.STRING, description: 'Pie técnico breve del diagrama.' },
                layers: {
                  type: Type.ARRAY,
                  description: 'Entre 2 y 4 capas horizontales de arriba hacia abajo.',
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      name: { type: Type.STRING, description: 'Nombre corto de la capa.' },
                      color: {
                        type: Type.STRING,
                        description: 'Color de acento: blue, indigo, emerald, amber, violet o rose.',
                      },
                      nodes: {
                        type: Type.ARRAY,
                        description: 'Entre 1 y 4 componentes dentro de la capa.',
                        items: {
                          type: Type.OBJECT,
                          properties: {
                            title: { type: Type.STRING, description: 'Nombre del componente.' },
                            detail: { type: Type.STRING, description: 'Detalle técnico breve.' },
                          },
                          required: ['title'],
                        },
                      },
                    },
                    required: ['name', 'nodes'],
                  },
                },
              },
              required: ['title', 'layers'],
            },
            send_whatsapp_preview: {
              type: Type.BOOLEAN,
              description: 'Si es true (por defecto), envía la imagen PNG de vista previa a WhatsApp si está conectado.',
            },
          },
          required: ['title', 'text'],
        },
      },
      {
        name: 'linkedin_propose_publish',
        description:
          'Propone publicar un borrador guardado en tu perfil personal de LinkedIn. NO publica inmediatamente; genera un código de aprobación que el usuario debe confirmar por texto con `aprobar <ID>`.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            draft_id: {
              type: Type.STRING,
              description: 'ID del borrador creado previamente con linkedin_create_draft.',
            },
            visibility: {
              type: Type.STRING,
              description: 'Visibilidad del post: PUBLIC (por defecto) o CONNECTIONS.',
            },
            reason: {
              type: Type.STRING,
              description: 'Motivo breve de la publicación.',
            },
          },
          required: ['draft_id'],
        },
      },
    ],

    async handleToolCall(call, ctx = {}) {
      const name = call.name;
      const args = call.args || {};

      if (name === 'linkedin_status') {
        const st = statusFn(tokenPath);
        const drafts = listLinkedInDrafts(draftsDir);
        return {
          status: 'ok',
          ...st,
          draftsCount: drafts.length,
          hint: !st.authenticated
            ? 'Para poder publicar necesitas autorizar LinkedIn una vez ejecutando `npm run linkedin:auth` en tu terminal (puedes crear borradores y diagramas igualmente desde ya).'
            : undefined,
        };
      }

      if (name === 'linkedin_list_drafts') {
        return {
          status: 'ok',
          drafts: listLinkedInDrafts(draftsDir),
        };
      }

      if (name === 'linkedin_create_draft') {
        const title = redactSecrets(String(args.title || 'Post técnico').trim());
        const text = redactSecrets(String(args.text || '').trim());
        if (!text) {
          return { status: 'error', error: 'El texto del borrador está vacío.' };
        }

        const draftId = `LI-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
        let imagePath = null;
        let diagramBytes = 0;

        if (args.diagram && Array.isArray(args.diagram.layers) && args.diagram.layers.length > 0) {
          ensureDraftsDir(draftsDir);
          const pngPath = path.join(draftsDir, `${draftId}.png`);
          const rendered = await renderDiagram(args.diagram, pngPath);
          imagePath = rendered.path;
          diagramBytes = rendered.bytes;
        }

        const draft = {
          id: draftId,
          title,
          text,
          diagram: args.diagram || null,
          imagePath,
          createdAt: new Date().toISOString(),
          published: false,
          postUrn: null,
          postUrl: null,
        };
        saveLinkedInDraft(draft, draftsDir);
        writeAuditLog('linkedin_draft_created', {
          draftId,
          hasImage: Boolean(imagePath),
          diagramBytes,
          textLength: text.length,
        });

        let previewSent = false;
        const wantPreview = args.send_whatsapp_preview !== false;
        if (wantPreview && imagePath && typeof ctx.notifyImage === 'function') {
          try {
            const previewRes = await ctx.notifyImage(
              imagePath,
              `📐 *Vista previa diagrama (${draftId})* — ${title}`
            );
            previewSent = Boolean(previewRes?.ok);
          } catch {
            previewSent = false;
          }
        }

        return {
          status: 'ok',
          draft_id: draftId,
          title,
          image_path: imagePath,
          preview_sent_to_whatsapp: previewSent,
          text_length: text.length,
          instruction:
            'Muestra al usuario el borrador completo y el draft_id para que revise o pida ajustes. Solo llama a linkedin_propose_publish cuando te diga que quiere publicarlo.',
        };
      }

      if (name === 'linkedin_propose_publish') {
        const draftId = String(args.draft_id || '').trim();
        const draft = loadLinkedInDraft(draftId, draftsDir);
        if (!draft) {
          return {
            status: 'error',
            error: `No encontré ningún borrador con ID "${draftId}". Usa linkedin_list_drafts para ver los disponibles.`,
          };
        }

        const st = statusFn(tokenPath);
        if (!st.authenticated) {
          return {
            status: 'error',
            error:
              'LinkedIn aún no está autorizado (o el token caducó). Ejecuta `npm run linkedin:auth` en tu terminal para vincular tu cuenta y después vuelve a proponer la publicación.',
          };
        }

        const visibility = args.visibility === 'CONNECTIONS' ? 'CONNECTIONS' : 'PUBLIC';
        const hasImage = Boolean(draft.imagePath && fs.existsSync(draft.imagePath));
        const record = ctx.approvalStore.create({
          kind: 'agent_action',
          agentId: 'linkedin',
          action: 'publish_post',
          payload: {
            draftId: draft.id,
            visibility,
          },
          summary: `Publicar en LinkedIn (${visibility}${hasImage ? ' + diagrama PNG' : ''}): "${draft.title}"`,
          reason: String(args.reason || 'Publicar post técnico en tu perfil de LinkedIn'),
          riskLevel: 'medium',
        });

        return {
          status: 'pending_approval',
          approval_id: record.id,
          draft_id: draft.id,
          visibility,
          has_image: hasImage,
          expires_in_seconds: config.approvalTtlSeconds,
          instruction:
            'Muestra al usuario el código de aprobación, la visibilidad, si incluye diagrama PNG y un resumen del post para que confirme por texto escribiendo `aprobar <ID>` o `rechazar <ID>`.',
        };
      }

      return null;
    },

    async executeApprovedAction(record) {
      if (record.action !== 'publish_post') {
        return { ok: false, error: `Acción desconocida de @linkedin: ${record.action}` };
      }

      const { draftId, visibility = 'PUBLIC' } = record.payload || {};
      const draft = loadLinkedInDraft(draftId, draftsDir);
      if (!draft) {
        return { ok: false, error: `El borrador ${draftId} ya no existe en disco.` };
      }

      try {
        const res = await publishPost({
          text: draft.text,
          imagePath: draft.imagePath && fs.existsSync(draft.imagePath) ? draft.imagePath : null,
          altText: draft.diagram?.title || draft.title,
          visibility,
          tokenPath,
        });

        draft.published = true;
        draft.publishedAt = new Date().toISOString();
        draft.postUrn = res.postUrn || null;
        draft.postUrl = res.postUrl || null;
        saveLinkedInDraft(draft, draftsDir);

        return {
          ok: true,
          postUrl: res.postUrl,
          message: [
            `*Post publicado en LinkedIn* (\`${draft.id}\`)${res.hasImage ? ' con diagrama PNG adjunto' : ''}.`,
            res.postUrl ? `• Enlace: ${res.postUrl}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
        };
      } catch (err) {
        const msg = redactSecrets(err?.message || String(err));
        writeAuditLog('linkedin_publish_error', { draftId, error: msg });
        return { ok: false, error: `No se pudo publicar en LinkedIn: ${msg}` };
      }
    },
  };
}

export const linkedinAgent = createLinkedInAgent();

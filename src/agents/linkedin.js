import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Type } from '@google/genai';
import { config } from '../config.js';
import { renderArchitecturePng } from '../diagram-renderer.js';
import {
  LINKEDIN_ACTIVITY_FALLBACK_URL,
  LINKEDIN_MAX_IMAGES,
  LINKEDIN_MAX_POST_CHARS,
  getLinkedInStatus,
  publishLinkedInPost,
} from '../linkedin-client.js';
import { archivePublishedPost } from './marketing.js';
import { isForbiddenPathCommand, redactSecrets, writeAuditLog } from '../security.js';

const ALLOWED_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const ALLOWED_VIDEO_EXTS = new Set(['.mp4']);

function resolveDraftVideo(draft) {
  if (draft?.videoPath && fs.existsSync(draft.videoPath)) {
    return draft.videoPath;
  }
  return null;
}

function resolveDraftImages(draft) {
  if (!draft) return [];
  if (Array.isArray(draft.images) && draft.images.length > 0) {
    return draft.images.filter((img) => img?.path && fs.existsSync(img.path));
  }
  if (draft.imagePath && fs.existsSync(draft.imagePath)) {
    return [{ path: draft.imagePath, altText: draft.diagram?.title || draft.title || 'Imagen adjunta' }];
  }
  return [];
}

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
      const existingImages = resolveDraftImages(d);
      const hasVideo = Boolean(resolveDraftVideo(d));
      drafts.push({
        id: d.id,
        title: d.title,
        createdAt: d.createdAt,
        hasImage: existingImages.length > 0,
        hasVideo,
        imageCount: existingImages.length,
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
  marketingPostsDir = null,
  renderDiagram = renderArchitecturePng,
  publishPost = publishLinkedInPost,
  statusFn = getLinkedInStatus,
  archivePost = archivePublishedPost,
} = {}) {
  const effectiveMarketingDir =
    marketingPostsDir ||
    (draftsDir === config.linkedinDraftsDir
      ? config.marketingPostsDir
      : path.join(path.dirname(draftsDir), 'marketing_posts'));
  return {
    id: 'linkedin',
    name: 'LinkedIn Técnico',
    description:
      'Redacta posts técnicos o de marca, adjunta imágenes locales (1 o varias en multi-imagen) o genera diagramas de arquitectura en PNG (1200x675) con vista previa en WhatsApp, y publica en tu perfil oficial de LinkedIn solo tras confirmación escrita.',
    capabilities: [
      'Redacción de posts técnicos y de casos de éxito con anonimización estricta en proyectos confidenciales (NDA)',
      'Adjunto de imágenes locales (soporte multi-imagen hasta 20 imágenes) y/o generación local de diagramas PNG (1200x675) con vista previa por WhatsApp',
      'Publicación en tu perfil personal de LinkedIn vía API oficial únicamente tras confirmación escrita (aprobar <ID>)',
    ],

    getSystemInstruction() {
      return [
        'Eres el agente especialista @linkedin con doble sombrero: **Marketing Digital Técnico** (posicionamiento de marca personal y de empresa, gancho, retención y alcance orgánico) + **Arquitectura DevOps/GitOps**.',
        '- CONFIDENCIALIDAD Y NDA: en proyectos de empleador o clientes confidenciales, ELIMINA siempre nombres reales de empresa, clientes, dominios internos, IPs, hostnames, rutas internas, repositorios privados y credenciales. Solo cuando el usuario pida explícitamente publicar sobre su propia empresa o un caso de éxito público ya autorizado en su web (ej. th3b1gbr0th3r IT), podrás usar los nombres públicos solicitados, sin exponer NUNCA secretos, precios internos, datos privados ni credenciales.',
        '- NUNCA entres ni leas `/home/jgonzalezr/molins` ni variables de entorno del usuario.',
        `- LÍMITE DE LINKEDIN: mantén siempre el texto del post por debajo de ${LINKEDIN_MAX_POST_CHARS} caracteres.`,
        '- REVISIÓN DE MARKETING DIGITAL TÉCNICO (texto):',
        '  • Gancho en las 2 primeras líneas (antes del botón "ver más"): usa una pregunta, contraste real o métrica verificada que frene el scroll de CTOs, Engineering Managers, Tech Recruiters o clientes potenciales.',
        '  • Escaneabilidad móvil: párrafos de 1–3 líneas, viñetas claras, lenguaje directo de ingeniero senior (sin humo, sin tópicos vacíos).',
        '  • Narrativa orientada a impacto: Problema operativo → Arquitectura y controles de riesgo → Decisiones clave → Resultado real medido → Pregunta/CTA final para activar conversación + 4–5 hashtags estratégicos.',
        '- IMÁGENES Y DIAGRAMAS:',
        '  • Puedes adjuntar 1 o varias imágenes existentes del proyecto con `image_paths` (ej. gráficos oficiales de la web o capturas) y/o generar un diagrama PNG 1200x675 con `diagram` (terminología precisa: Event-Driven, Least Privilege, Shift-Left Ephemeral Docker, Zero-Trust CD, Hard Backup Gate, Smoke Probes, Closed-Loop Audit).',
        '- FLUJO OBLIGATORIO:',
        '  1. Primero usa `linkedin_create_draft` (adjuntando `image_paths` y/o `diagram`) para guardar el borrador y enviar la vista previa por WhatsApp.',
        '  2. Muestra el texto completo del borrador, las imágenes adjuntas y el `draft_id` al usuario para que lo revise o pida cambios.',
        '  3. Solo cuando el usuario quiera publicarlo, usa `linkedin_propose_publish` para generar el código de confirmación de 4 caracteres.',
        '- IMPORTANTE: `linkedin_propose_publish` NUNCA publica directamente; solo crea una propuesta pendiente que el usuario debe confirmar escribiendo `aprobar <ID>` por texto.',
        '- ENLACE OBLIGATORIO TRAS PUBLICAR: ofrece siempre el enlace directo a la publicación (`postUrl`) inmediatamente después de publicar en LinkedIn.',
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
        name: 'linkedin_get_draft',
        description: 'Lee el contenido completo, imágenes adjuntas y estado de un borrador concreto de LinkedIn.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            draft_id: {
              type: Type.STRING,
              description: 'ID del borrador (por ejemplo LI-1F87).',
            },
          },
          required: ['draft_id'],
        },
      },
      {
        name: 'linkedin_update_draft',
        description:
          'Actualiza el título, el texto y/o las imágenes adjuntas de un borrador de LinkedIn no publicado todavía.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            draft_id: {
              type: Type.STRING,
              description: 'ID del borrador existente a modificar.',
            },
            title: {
              type: Type.STRING,
              description: 'Opcional: nuevo título descriptivo.',
            },
            text: {
              type: Type.STRING,
              description: 'Opcional: nuevo texto completo del post (máximo 3000 caracteres).',
            },
            image_paths: {
              type: Type.ARRAY,
              description:
                'Opcional: reemplaza las imágenes adjuntas por esta nueva lista de rutas locales (.png, .jpg, .jpeg, .gif, .webp).',
              items: { type: Type.STRING },
            },
            image_alt_texts: {
              type: Type.ARRAY,
              description: 'Opcional: textos alternativos accesibles para image_paths.',
              items: { type: Type.STRING },
            },
            video_path: {
              type: Type.STRING,
              description: 'Opcional: ruta absoluta a un vídeo local .mp4 para adjuntar al post (reemplaza imágenes).',
            },
            video_title: {
              type: Type.STRING,
              description: 'Opcional: título del vídeo para LinkedIn.',
            },
            send_whatsapp_preview: {
              type: Type.BOOLEAN,
              description: 'Si se reemplazan imágenes y es true (por defecto), envía vistas previas a WhatsApp.',
            },
          },
          required: ['draft_id'],
        },
      },
      {
        name: 'linkedin_create_draft',
        description:
          'Guarda un borrador de post para LinkedIn (máx. 3000 caracteres). Admite adjuntar imágenes locales existentes (`image_paths`, soporte multi-imagen hasta 20) y/o generar un diagrama de arquitectura PNG (`diagram`), enviando la vista previa por WhatsApp.',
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
                'Texto completo del post de LinkedIn (máximo 3000 caracteres, sin secretos ni datos confidenciales no autorizados).',
            },
            image_paths: {
              type: Type.ARRAY,
              description:
                'Opcional: lista de rutas absolutas a imágenes locales existentes (.png, .jpg, .jpeg, .gif, .webp) para adjuntar al post (hasta 20; se copian al borrador).',
              items: { type: Type.STRING },
            },
            image_alt_texts: {
              type: Type.ARRAY,
              description:
                'Opcional: textos alternativos accesibles correspondientes a cada imagen en image_paths.',
              items: { type: Type.STRING },
            },
            video_path: {
              type: Type.STRING,
              description: 'Opcional: ruta absoluta a un vídeo local .mp4 para adjuntar al post.',
            },
            video_title: {
              type: Type.STRING,
              description: 'Opcional: título del vídeo para LinkedIn.',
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

      if (name === 'linkedin_get_draft') {
        const draftId = String(args.draft_id || '').trim();
        const draft = loadLinkedInDraft(draftId, draftsDir);
        if (!draft) {
          return {
            status: 'error',
            error: `No encontré ningún borrador con ID "${draftId}".`,
          };
        }
        const draftImages = resolveDraftImages(draft);
        return {
          status: 'ok',
          draft: {
            id: draft.id,
            title: draft.title,
            text: draft.text,
            text_length: String(draft.text || '').length,
            max_text_length: LINKEDIN_MAX_POST_CHARS,
            images: draftImages,
            image_count: draftImages.length,
            published: Boolean(draft.published),
            postUrl: draft.postUrl || null,
            createdAt: draft.createdAt,
            updatedAt: draft.updatedAt || null,
          },
        };
      }

      if (name === 'linkedin_update_draft') {
        const draftId = String(args.draft_id || '').trim();
        const draft = loadLinkedInDraft(draftId, draftsDir);
        if (!draft) {
          return {
            status: 'error',
            error: `No encontré ningún borrador con ID "${draftId}".`,
          };
        }
        if (draft.published) {
          return {
            status: 'error',
            error: `El borrador "${draftId}" ya está publicado. Crea uno nuevo con linkedin_create_draft.`,
          };
        }

        const nextTitle =
          args.title !== undefined
            ? redactSecrets(String(args.title || '').trim()) || draft.title
            : draft.title;
        const nextText =
          args.text !== undefined ? redactSecrets(String(args.text || '').trim()) : draft.text;

        if (!nextText) {
          return { status: 'error', error: 'El texto del borrador no puede quedar vacío.' };
        }
        if (nextText.length > LINKEDIN_MAX_POST_CHARS) {
          return {
            status: 'error',
            error: `El texto supera el límite de LinkedIn (${nextText.length}/${LINKEDIN_MAX_POST_CHARS} caracteres). Acórtalo en ${
              nextText.length - LINKEDIN_MAX_POST_CHARS
            } caracteres.`,
          };
        }

        let images = resolveDraftImages(draft);
        let replacedImages = false;
        if (Array.isArray(args.image_paths)) {
          const rawImagePaths = args.image_paths.map((p) => String(p || '').trim()).filter(Boolean);
          const rawAltTexts = Array.isArray(args.image_alt_texts)
            ? args.image_alt_texts.map((t) => redactSecrets(String(t || '').trim()))
            : [];
          if (rawImagePaths.length > LINKEDIN_MAX_IMAGES) {
            return { status: 'error', error: `Máximo ${LINKEDIN_MAX_IMAGES} imágenes por post de LinkedIn.` };
          }
          for (const srcPath of rawImagePaths) {
            const resolvedSrc = path.resolve(srcPath);
            if (isForbiddenPathCommand(resolvedSrc) || isForbiddenPathCommand(srcPath)) {
              return { status: 'error', error: 'Ruta de imagen prohibida por política de seguridad.' };
            }
            const ext = path.extname(resolvedSrc).toLowerCase();
            if (!ALLOWED_IMAGE_EXTS.has(ext)) {
              return {
                status: 'error',
                error: `Formato de imagen no soportado (${ext || 'sin extensión'}): ${path.basename(resolvedSrc)}`,
              };
            }
            if (!fs.existsSync(resolvedSrc) || !fs.statSync(resolvedSrc).isFile()) {
              return { status: 'error', error: `No existe la imagen indicada: ${resolvedSrc}` };
            }
          }

          ensureDraftsDir(draftsDir);
          images = rawImagePaths.map((srcPath, idx) => {
            const resolvedSrc = path.resolve(srcPath);
            const ext = path.extname(resolvedSrc).toLowerCase();
            const destPath = path.join(draftsDir, `${draftId}-img-${idx + 1}${ext}`);
            if (resolvedSrc !== destPath) {
              fs.copyFileSync(resolvedSrc, destPath);
              try {
                fs.chmodSync(destPath, 0o600);
              } catch {
                // ignore
              }
            }
            return {
              path: destPath,
              altText: (rawAltTexts[idx] || `${nextTitle} (${idx + 1})`).slice(0, 300),
              sourceName: path.basename(resolvedSrc),
            };
          });
          replacedImages = true;
        }

        let videoPath = resolveDraftVideo(draft);
        let videoTitle = draft.videoTitle || nextTitle;
        if (args.video_path !== undefined) {
          const rawVid = String(args.video_path || '').trim();
          if (!rawVid) {
            videoPath = null;
          } else {
            const resolvedVid = path.resolve(rawVid);
            if (isForbiddenPathCommand(resolvedVid) || isForbiddenPathCommand(rawVid)) {
              return { status: 'error', error: 'Ruta de vídeo prohibida por política de seguridad.' };
            }
            const ext = path.extname(resolvedVid).toLowerCase();
            if (!ALLOWED_VIDEO_EXTS.has(ext)) {
              return { status: 'error', error: `Formato de vídeo no soportado (${ext || 'sin extensión'}). Usa .mp4.` };
            }
            if (!fs.existsSync(resolvedVid) || !fs.statSync(resolvedVid).isFile()) {
              return { status: 'error', error: `No existe el vídeo indicado: ${resolvedVid}` };
            }
            ensureDraftsDir(draftsDir);
            const destVid = path.join(draftsDir, `${draftId}-video${ext}`);
            if (resolvedVid !== destVid) {
              fs.copyFileSync(resolvedVid, destVid);
              try {
                fs.chmodSync(destVid, 0o600);
              } catch {
                // ignore
              }
            }
            videoPath = destVid;
            videoTitle = redactSecrets(String(args.video_title || nextTitle)).slice(0, 200);
            images = [];
          }
        }

        draft.title = nextTitle;
        draft.text = nextText;
        draft.images = images;
        draft.imagePath = images[0]?.path || null;
        draft.videoPath = videoPath;
        draft.videoTitle = videoTitle;
        draft.updatedAt = new Date().toISOString();
        saveLinkedInDraft(draft, draftsDir);

        writeAuditLog('linkedin_draft_updated', {
          draftId,
          imageCount: images.length,
          hasVideo: Boolean(videoPath),
          replacedImages,
          textLength: nextText.length,
        });

        let previewSentCount = 0;
        const wantPreview = args.send_whatsapp_preview !== false;
        if (replacedImages && wantPreview && images.length > 0 && typeof ctx.notifyImage === 'function') {
          for (let i = 0; i < images.length; i += 1) {
            const img = images[i];
            try {
              const previewRes = await ctx.notifyImage(
                img.path,
                `🖼️ *Vista previa actualizada ${i + 1}/${images.length} (${draftId})* — ${img.altText || nextTitle}`
              );
              if (previewRes?.ok) previewSentCount += 1;
            } catch {
              // ignore preview errors
            }
          }
        }

        return {
          status: 'ok',
          draft_id: draftId,
          title: nextTitle,
          image_count: images.length,
          image_paths: images.map((img) => img.path),
          video_path: videoPath,
          has_video: Boolean(videoPath),
          previews_sent_count: previewSentCount,
          text_length: nextText.length,
          max_text_length: LINKEDIN_MAX_POST_CHARS,
        };
      }

      if (name === 'linkedin_create_draft') {
        const title = redactSecrets(String(args.title || 'Post técnico').trim());
        const text = redactSecrets(String(args.text || '').trim());
        if (!text) {
          return { status: 'error', error: 'El texto del borrador está vacío.' };
        }
        if (text.length > LINKEDIN_MAX_POST_CHARS) {
          return {
            status: 'error',
            error: `El texto supera el límite de LinkedIn (${text.length}/${LINKEDIN_MAX_POST_CHARS} caracteres). Acórtalo en ${
              text.length - LINKEDIN_MAX_POST_CHARS
            } caracteres.`,
          };
        }

        const rawImagePaths = Array.isArray(args.image_paths)
          ? args.image_paths.map((p) => String(p || '').trim()).filter(Boolean)
          : [];
        const rawAltTexts = Array.isArray(args.image_alt_texts)
          ? args.image_alt_texts.map((t) => redactSecrets(String(t || '').trim()))
          : [];
        const hasDiagram = Boolean(
          args.diagram && Array.isArray(args.diagram.layers) && args.diagram.layers.length > 0
        );

        if (rawImagePaths.length + (hasDiagram ? 1 : 0) > LINKEDIN_MAX_IMAGES) {
          return {
            status: 'error',
            error: `Máximo ${LINKEDIN_MAX_IMAGES} imágenes por post de LinkedIn.`,
          };
        }

        for (const srcPath of rawImagePaths) {
          const resolvedSrc = path.resolve(srcPath);
          if (isForbiddenPathCommand(resolvedSrc) || isForbiddenPathCommand(srcPath)) {
            return { status: 'error', error: 'Ruta de imagen prohibida por política de seguridad.' };
          }
          const ext = path.extname(resolvedSrc).toLowerCase();
          if (!ALLOWED_IMAGE_EXTS.has(ext)) {
            return {
              status: 'error',
              error: `Formato de imagen no soportado (${ext || 'sin extensión'}): ${path.basename(resolvedSrc)}`,
            };
          }
          if (!fs.existsSync(resolvedSrc) || !fs.statSync(resolvedSrc).isFile()) {
            return { status: 'error', error: `No existe la imagen indicada: ${resolvedSrc}` };
          }
        }

        const draftId = `LI-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
        const images = [];
        let diagramBytes = 0;
        let videoPath = null;
        let videoTitle = title;

        if (args.video_path) {
          const rawVid = String(args.video_path || '').trim();
          const resolvedVid = path.resolve(rawVid);
          if (isForbiddenPathCommand(resolvedVid) || isForbiddenPathCommand(rawVid)) {
            return { status: 'error', error: 'Ruta de vídeo prohibida por política de seguridad.' };
          }
          const ext = path.extname(resolvedVid).toLowerCase();
          if (!ALLOWED_VIDEO_EXTS.has(ext)) {
            return { status: 'error', error: `Formato de vídeo no soportado (${ext || 'sin extensión'}). Usa .mp4.` };
          }
          if (!fs.existsSync(resolvedVid) || !fs.statSync(resolvedVid).isFile()) {
            return { status: 'error', error: `No existe el vídeo indicado: ${resolvedVid}` };
          }
          ensureDraftsDir(draftsDir);
          const destVid = path.join(draftsDir, `${draftId}-video${ext}`);
          fs.copyFileSync(resolvedVid, destVid);
          try {
            fs.chmodSync(destVid, 0o600);
          } catch {
            // ignore
          }
          videoPath = destVid;
          videoTitle = redactSecrets(String(args.video_title || title)).slice(0, 200);
        }

        if (!videoPath && rawImagePaths.length > 0) {
          ensureDraftsDir(draftsDir);
          rawImagePaths.forEach((srcPath, idx) => {
            const resolvedSrc = path.resolve(srcPath);
            const ext = path.extname(resolvedSrc).toLowerCase();
            const destPath = path.join(draftsDir, `${draftId}-img-${idx + 1}${ext}`);
            fs.copyFileSync(resolvedSrc, destPath);
            try {
              fs.chmodSync(destPath, 0o600);
            } catch {
              // ignore
            }
            images.push({
              path: destPath,
              altText: (rawAltTexts[idx] || `${title} (${idx + 1})`).slice(0, 300),
              sourceName: path.basename(resolvedSrc),
            });
          });
        }

        if (hasDiagram) {
          ensureDraftsDir(draftsDir);
          const pngPath = path.join(draftsDir, `${draftId}.png`);
          const rendered = await renderDiagram(args.diagram, pngPath);
          diagramBytes = rendered.bytes;
          images.push({
            path: rendered.path,
            altText: redactSecrets(String(args.diagram.title || title)).slice(0, 300),
            sourceName: `${draftId}.png`,
          });
        }

        const imagePath = images[0]?.path || null;

        const draft = {
          id: draftId,
          title,
          text,
          diagram: args.diagram || null,
          imagePath,
          images,
          videoPath,
          videoTitle,
          createdAt: new Date().toISOString(),
          published: false,
          postUrn: null,
          postUrl: null,
        };
        saveLinkedInDraft(draft, draftsDir);
        writeAuditLog('linkedin_draft_created', {
          draftId,
          hasImage: images.length > 0,
          imageCount: images.length,
          diagramBytes,
          textLength: text.length,
        });

        let previewSentCount = 0;
        const wantPreview = args.send_whatsapp_preview !== false;
        if (wantPreview && images.length > 0 && typeof ctx.notifyImage === 'function') {
          for (let i = 0; i < images.length; i += 1) {
            const img = images[i];
            const caption =
              images.length === 1 && hasDiagram
                ? `📐 *Vista previa diagrama (${draftId})* — ${title}`
                : `🖼️ *Vista previa ${i + 1}/${images.length} (${draftId})* — ${img.altText || title}`;
            try {
              const previewRes = await ctx.notifyImage(img.path, caption);
              if (previewRes?.ok) previewSentCount += 1;
            } catch {
              // continue with remaining previews
            }
          }
        }

        return {
          status: 'ok',
          draft_id: draftId,
          title,
          image_path: imagePath,
          image_paths: images.map((img) => img.path),
          image_count: images.length,
          preview_sent_to_whatsapp: previewSentCount > 0,
          previews_sent_count: previewSentCount,
          text_length: text.length,
          max_text_length: LINKEDIN_MAX_POST_CHARS,
          instruction:
            'Muestra al usuario el borrador completo, las imágenes adjuntas y el draft_id para que revise o pida ajustes. Solo llama a linkedin_propose_publish cuando te diga que quiere publicarlo.',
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
        const draftImages = resolveDraftImages(draft);
        const draftVideo = resolveDraftVideo(draft);
        const hasImage = draftImages.length > 0;
        const hasVideo = Boolean(draftVideo);
        const mediaLabel = hasVideo
          ? ' + vídeo MP4'
          : draftImages.length > 1
            ? ` + ${draftImages.length} imágenes`
            : hasImage
              ? draft.diagram
                ? ' + diagrama PNG'
                : ' + imagen'
              : '';
        const record = ctx.approvalStore.create({
          kind: 'agent_action',
          agentId: 'linkedin',
          action: 'publish_post',
          payload: {
            draftId: draft.id,
            visibility,
          },
          summary: `Publicar en LinkedIn (${visibility}${mediaLabel}): "${draft.title}"`,
          reason: String(args.reason || 'Publicar post en tu perfil de LinkedIn'),
          riskLevel: 'medium',
        });

        return {
          status: 'pending_approval',
          approval_id: record.id,
          draft_id: draft.id,
          visibility,
          has_image: hasImage,
          image_count: draftImages.length,
          expires_in_seconds: config.approvalTtlSeconds,
          instruction:
            'Muestra al usuario el código de aprobación, la visibilidad, cuántas imágenes incluye y un resumen del post para que confirme por texto escribiendo `aprobar <ID>` o `rechazar <ID>`.',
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
        const draftImages = resolveDraftImages(draft);
        const draftVideo = resolveDraftVideo(draft);
        const res = await publishPost({
          text: draft.text,
          imagePath: !draftVideo && draftImages.length === 1 ? draftImages[0].path : null,
          images: !draftVideo && draftImages.length > 0 ? draftImages : null,
          videoPath: draftVideo,
          videoTitle: draft.videoTitle || draft.title,
          altText: draftImages[0]?.altText || draft.diagram?.title || draft.title,
          visibility,
          tokenPath,
        });

        const finalPostUrl = res.postUrl || LINKEDIN_ACTIVITY_FALLBACK_URL;
        draft.published = true;
        draft.publishedAt = new Date().toISOString();
        draft.postUrn = res.postUrn || null;
        draft.postUrl = finalPostUrl;

        const imageCount = res.imageCount ?? (res.hasImage ? 1 : 0);
        const mediaText = res.hasVideo
          ? ' con vídeo MP4 adjunto'
          : imageCount > 1
            ? ` con ${imageCount} imágenes adjuntas`
            : imageCount === 1
              ? draft.diagram
                ? ' con diagrama PNG adjunto'
                : ' con imagen adjunta'
              : '';

        let archived = null;
        if (typeof archivePost === 'function') {
          try {
            const firstImgExt = draftImages[0]?.path ? path.extname(draftImages[0].path).toLowerCase() : '';
            const format = res.hasVideo
              ? 'vídeo MP4'
              : imageCount > 1
                ? `multi-imagen (${imageCount})`
                : imageCount === 1
                  ? firstImgExt === '.gif'
                    ? 'GIF animado'
                    : draft.diagram
                      ? 'diagrama PNG'
                      : 'imagen'
                  : 'texto';
            const mediaSummary = res.hasVideo
              ? path.basename(draftVideo)
              : draftImages.map((img) => img.sourceName || path.basename(img.path)).join(', ');
            archived = archivePost(
              {
                draftId: draft.id,
                title: draft.title,
                text: draft.text,
                postUrl: finalPostUrl,
                postUrn: res.postUrn || '',
                publishedAt: draft.publishedAt,
                visibility,
                channel: 'linkedin',
                format,
                mediaSummary,
              },
              effectiveMarketingDir
            );
            draft.marketingPostId = archived.postId;
            draft.marketingPostPath = archived.filePath;
          } catch {
            // Do not fail publish confirmation if archiving throws
          }
        }

        saveLinkedInDraft(draft, draftsDir);

        return {
          ok: true,
          postUrl: finalPostUrl,
          marketingPostId: archived?.postId || null,
          marketingPostPath: archived?.filePath || null,
          message: [
            `*Post publicado en LinkedIn* (\`${draft.id}\`)${mediaText}.`,
            `• Enlace a la publicación: ${finalPostUrl}`,
            archived?.postId ? `• Archivado por @marketing: \`${archived.postId}\` (${archived.fileName})` : '',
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

import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { redactSecrets, registerRuntimeSecret, writeAuditLog } from './security.js';

const DEFAULT_TIMEOUT_MS = 20000;
export const LINKEDIN_ACTIVITY_FALLBACK_URL = 'https://www.linkedin.com/in/me/recent-activity/all/';

/**
 * Escapes reserved characters for LinkedIn's REST Posts API "Little Text Format"
 * (\\ | { } @ [ ] ( ) < > * _ ~ and non-hashtag #) so LinkedIn never silently
 * truncates commentary on parentheses or symbols, while preserving URLs and #hashtags.
 */
export function escapeLinkedInCommentary(text) {
  const input = String(text || '');
  const urlPattern = /(https?:\/\/[^\s]+)/g;
  return input
    .split(urlPattern)
    .map((segment, idx) => {
      if (idx % 2 === 1) {
        return segment.replace(/([()[\]{}<>|\\])/g, '\\$1');
      }
      return segment
        .replace(/([\\|{}@[\]()<>*_~])/g, '\\$1')
        .replace(/#(?!\p{L}|\p{N})/gu, '\\#');
    })
    .join('');
}

function extractPostUrn(res, resText) {
  const headerUrn =
    res.headers?.get?.('x-restli-id') ||
    res.headers?.get?.('x-linkedin-id') ||
    '';
  if (headerUrn) return String(headerUrn).trim();
  if (resText) {
    try {
      const parsed = JSON.parse(resText);
      if (parsed?.id) return String(parsed.id).trim();
    } catch {
      // ignore non-JSON body
    }
  }
  return '';
}

export function buildLinkedInPostUrl(postUrn) {
  const urn = String(postUrn || '').trim();
  return urn
    ? `https://www.linkedin.com/feed/update/${urn}/`
    : LINKEDIN_ACTIVITY_FALLBACK_URL;
}
export const LINKEDIN_MAX_POST_CHARS = 3000;
export const LINKEDIN_MAX_IMAGES = 20;

const IMAGE_MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

export function detectImageContentType(filePath = '') {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return IMAGE_MIME_BY_EXT[ext] || 'image/png';
}

export function buildLinkedInAuthUrl({
  clientId = process.env.LINKEDIN_CLIENT_ID || config.linkedinClientId,
  redirectUri = config.linkedinRedirectUri,
  state,
  scopes = ['openid', 'profile', 'email', 'w_member_social'],
}) {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    state,
    scope: scopes.join(' '),
  });
  return `https://www.linkedin.com/oauth/v2/authorization?${params.toString()}`;
}

export function loadLinkedInToken(tokenPath = config.linkedinTokenPath) {
  try {
    if (!fs.existsSync(tokenPath)) return null;
    const raw = fs.readFileSync(tokenPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed?.accessToken) {
      registerRuntimeSecret(parsed.accessToken);
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveLinkedInToken(tokenData, tokenPath = config.linkedinTokenPath) {
  fs.mkdirSync(path.dirname(tokenPath), { recursive: true, mode: 0o700 });
  if (tokenData?.accessToken) {
    registerRuntimeSecret(tokenData.accessToken);
  }
  fs.writeFileSync(tokenPath, `${JSON.stringify(tokenData, null, 2)}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(tokenPath, 0o600);
  } catch {
    // ignore
  }
}

export function getLinkedInStatus(tokenPath = config.linkedinTokenPath) {
  const clientConfigured = Boolean(
    (process.env.LINKEDIN_CLIENT_ID || config.linkedinClientId) &&
      (process.env.LINKEDIN_CLIENT_SECRET || config.linkedinClientSecret)
  );
  const token = loadLinkedInToken(tokenPath);
  if (!token?.accessToken || !token?.personUrn) {
    return {
      clientConfigured,
      authenticated: false,
      expired: false,
      expiresInDays: 0,
      name: null,
    };
  }
  const msLeft = Number(token.expiresAt || 0) - Date.now();
  const expired = msLeft <= 0;
  return {
    clientConfigured,
    authenticated: !expired,
    expired,
    expiresInDays: expired ? 0 : Math.ceil(msLeft / (24 * 60 * 60 * 1000)),
    name: token.name || null,
  };
}

export async function exchangeLinkedInCode(
  {
    code,
    clientId = process.env.LINKEDIN_CLIENT_ID || config.linkedinClientId,
    clientSecret = process.env.LINKEDIN_CLIENT_SECRET || config.linkedinClientSecret,
    redirectUri = config.linkedinRedirectUri,
  },
  fetchImpl = fetch
) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    client_secret: clientSecret,
  });

  const res = await fetchImpl('https://www.linkedin.com/oauth/v2/accessToken', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Error intercambiando código OAuth (${res.status}): ${redactSecrets(text)}`);
  }

  const data = JSON.parse(text);
  if (!data.access_token) {
    throw new Error('LinkedIn no devolvió access_token.');
  }
  registerRuntimeSecret(data.access_token);
  return {
    accessToken: data.access_token,
    expiresIn: Number(data.expires_in || 5184000),
    scope: data.scope || '',
  };
}

export async function fetchLinkedInUserInfo(accessToken, fetchImpl = fetch) {
  const res = await fetchImpl('https://api.linkedin.com/v2/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Error consultando perfil OIDC (${res.status}): ${redactSecrets(text)}`);
  }
  const info = JSON.parse(text);
  if (!info.sub) {
    throw new Error('LinkedIn no devolvió el identificador de usuario (sub).');
  }
  return {
    personUrn: `urn:li:person:${info.sub}`,
    name: info.name || [info.given_name, info.family_name].filter(Boolean).join(' ') || 'Usuario',
    email: info.email || '',
  };
}

function restHeaders(accessToken) {
  return {
    Authorization: `Bearer ${accessToken}`,
    'Linkedin-Version': config.linkedinApiVersion,
    'X-Restli-Protocol-Version': '2.0.0',
    'Content-Type': 'application/json',
  };
}

export async function uploadLinkedInImage(
  { accessToken, personUrn, imageBuffer, contentType = 'image/png' },
  fetchImpl = fetch
) {
  const initRes = await fetchImpl('https://api.linkedin.com/rest/images?action=initializeUpload', {
    method: 'POST',
    headers: restHeaders(accessToken),
    body: JSON.stringify({
      initializeUploadRequest: {
        owner: personUrn,
      },
    }),
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });

  const initText = await initRes.text();
  if (!initRes.ok) {
    throw new Error(`Error inicializando subida de imagen (${initRes.status}): ${redactSecrets(initText)}`);
  }
  const initData = JSON.parse(initText);
  const uploadUrl = initData?.value?.uploadUrl;
  const imageUrn = initData?.value?.image;
  if (!uploadUrl || !imageUrn) {
    throw new Error('LinkedIn no devolvió uploadUrl o URN de imagen.');
  }

  const putRes = await fetchImpl(uploadUrl, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': contentType,
    },
    body: imageBuffer,
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });

  if (!putRes.ok) {
    const putText = await putRes.text().catch(() => '');
    throw new Error(`Error subiendo imagen a LinkedIn (${putRes.status}): ${redactSecrets(putText)}`);
  }

  return imageUrn;
}

function normalizeImageEntries({ imagePath = null, imagePaths = null, images = null, altText = '' }) {
  const rawList = [];
  if (Array.isArray(images) && images.length > 0) {
    for (const item of images) {
      if (typeof item === 'string') {
        rawList.push({ path: item, altText: '' });
      } else if (item && typeof item === 'object' && item.path) {
        rawList.push({ path: item.path, altText: item.altText || '' });
      }
    }
  } else if (Array.isArray(imagePaths) && imagePaths.length > 0) {
    for (const p of imagePaths) {
      if (typeof p === 'string' && p.trim()) {
        rawList.push({ path: p.trim(), altText: '' });
      }
    }
  } else if (imagePath) {
    rawList.push({ path: imagePath, altText });
  }

  return rawList.map((entry, idx) => ({
    path: String(entry.path || '').trim(),
    altText: redactSecrets(
      String(entry.altText || altText || `Imagen ${idx + 1}`).trim()
    ).slice(0, 300),
  }));
}

export async function uploadLinkedInVideo(
  {
    accessToken,
    personUrn,
    videoBuffer,
    pollIntervalMs = 2000,
    maxPollAttempts = 30,
  },
  fetchImpl = fetch
) {
  const initRes = await fetchImpl('https://api.linkedin.com/rest/videos?action=initializeUpload', {
    method: 'POST',
    headers: restHeaders(accessToken),
    body: JSON.stringify({
      initializeUploadRequest: {
        owner: personUrn,
        fileSizeBytes: videoBuffer.length,
        uploadCaptions: false,
        uploadThumbnail: false,
      },
    }),
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });

  const initText = await initRes.text();
  if (!initRes.ok) {
    throw new Error(`Error inicializando subida de vídeo (${initRes.status}): ${redactSecrets(initText)}`);
  }
  const initData = JSON.parse(initText);
  const videoUrn = initData?.value?.video;
  const instructions = initData?.value?.uploadInstructions;
  if (!videoUrn || !Array.isArray(instructions) || instructions.length === 0) {
    throw new Error('LinkedIn no devolvió instrucciones válidas de subida de vídeo.');
  }

  const uploadedPartIds = [];
  for (const part of instructions) {
    const start = Number(part.firstByte || 0);
    const end = Number(part.lastByte ?? videoBuffer.length - 1);
    const chunk = videoBuffer.subarray(start, end + 1);
    const putRes = await fetchImpl(part.uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
      },
      body: chunk,
      signal: AbortSignal.timeout(60000),
    });
    if (!putRes.ok) {
      const putText = await putRes.text().catch(() => '');
      throw new Error(`Error subiendo parte de vídeo a LinkedIn (${putRes.status}): ${redactSecrets(putText)}`);
    }
    const etag = String(putRes.headers?.get?.('etag') || putRes.headers?.get?.('ETag') || '')
      .replace(/^"|"$/g, '')
      .trim();
    if (!etag) {
      throw new Error('LinkedIn no devolvió ETag tras subir una parte del vídeo.');
    }
    uploadedPartIds.push(etag);
  }

  const finRes = await fetchImpl('https://api.linkedin.com/rest/videos?action=finalizeUpload', {
    method: 'POST',
    headers: restHeaders(accessToken),
    body: JSON.stringify({
      finalizeUploadRequest: {
        video: videoUrn,
        uploadToken: initData?.value?.uploadToken || '',
        uploadedPartIds,
      },
    }),
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });
  if (!finRes.ok) {
    const finText = await finRes.text().catch(() => '');
    throw new Error(`Error finalizando subida de vídeo (${finRes.status}): ${redactSecrets(finText)}`);
  }

  // Poll until LinkedIn finishes transcoding the video (status === AVAILABLE)
  const encodedUrn = encodeURIComponent(videoUrn);
  for (let attempt = 0; attempt < maxPollAttempts; attempt += 1) {
    const stRes = await fetchImpl(`https://api.linkedin.com/rest/videos/${encodedUrn}`, {
      method: 'GET',
      headers: restHeaders(accessToken),
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
    if (stRes.ok) {
      const stText = await stRes.text();
      try {
        const stData = JSON.parse(stText);
        const status = String(stData?.status || '').toUpperCase();
        if (status === 'AVAILABLE') {
          return videoUrn;
        }
        if (status === 'PROCESSING_FAILED') {
          throw new Error('LinkedIn falló al procesar el vídeo (PROCESSING_FAILED).');
        }
      } catch (err) {
        if (err.message.includes('PROCESSING_FAILED')) throw err;
      }
    }
    if (attempt < maxPollAttempts - 1 && pollIntervalMs > 0) {
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }
  }

  return videoUrn;
}

export async function publishLinkedInPost(
  {
    text,
    imagePath = null,
    imagePaths = null,
    images = null,
    videoPath = null,
    videoTitle = 'Vídeo de demostración',
    altText = 'Diagrama de arquitectura técnica',
    visibility = 'PUBLIC',
    tokenPath = config.linkedinTokenPath,
    videoPollIntervalMs = 2000,
  },
  fetchImpl = fetch
) {
  const token = loadLinkedInToken(tokenPath);
  if (!token?.accessToken || !token?.personUrn) {
    throw new Error(
      'LinkedIn no está autenticado todavía. Ejecuta `npm run linkedin:auth` en tu terminal para autorizar tu cuenta.'
    );
  }
  if (Number(token.expiresAt || 0) <= Date.now()) {
    throw new Error(
      'El token OAuth de LinkedIn ha caducado. Ejecuta `npm run linkedin:auth` para renovarlo.'
    );
  }

  const rawCommentary = redactSecrets(String(text || '').trim());
  if (!rawCommentary) {
    throw new Error('El texto del post de LinkedIn está vacío.');
  }
  const safeCommentary = escapeLinkedInCommentary(rawCommentary);
  if (safeCommentary.length > LINKEDIN_MAX_POST_CHARS) {
    throw new Error(
      `El texto del post supera el límite de LinkedIn (${safeCommentary.length}/${LINKEDIN_MAX_POST_CHARS} caracteres).`
    );
  }

  let contentBlock = {};
  let hasVideo = false;
  const uploadedImages = [];

  if (videoPath) {
    if (!fs.existsSync(videoPath)) {
      throw new Error(`No existe el vídeo adjunto: ${videoPath}`);
    }
    const videoBuffer = fs.readFileSync(videoPath);
    const videoUrn = await uploadLinkedInVideo(
      {
        accessToken: token.accessToken,
        personUrn: token.personUrn,
        videoBuffer,
        pollIntervalMs: videoPollIntervalMs,
      },
      fetchImpl
    );
    hasVideo = true;
    contentBlock = {
      content: {
        media: {
          id: videoUrn,
          title: redactSecrets(String(videoTitle || 'Vídeo técnico')).slice(0, 200),
        },
      },
    };
  } else {
    const imageEntries = normalizeImageEntries({ imagePath, imagePaths, images, altText });
    if (imageEntries.length > LINKEDIN_MAX_IMAGES) {
      throw new Error(
        `LinkedIn permite como máximo ${LINKEDIN_MAX_IMAGES} imágenes por publicación (recibidas: ${imageEntries.length}).`
      );
    }

    for (const entry of imageEntries) {
      if (!fs.existsSync(entry.path)) {
        throw new Error(`No existe la imagen adjunta: ${entry.path}`);
      }
      const imageBuffer = fs.readFileSync(entry.path);
      const contentType = detectImageContentType(entry.path);
      const imageUrn = await uploadLinkedInImage(
        {
          accessToken: token.accessToken,
          personUrn: token.personUrn,
          imageBuffer,
          contentType,
        },
        fetchImpl
      );
      uploadedImages.push({
        id: imageUrn,
        altText: entry.altText,
      });
    }

    if (uploadedImages.length === 1) {
      contentBlock = {
        content: {
          media: {
            id: uploadedImages[0].id,
            altText: uploadedImages[0].altText,
          },
        },
      };
    } else if (uploadedImages.length > 1) {
      contentBlock = {
        content: {
          multiImage: {
            images: uploadedImages.map((img) => ({
              id: img.id,
              altText: img.altText,
            })),
          },
        },
      };
    }
  }

  const payload = {
    author: token.personUrn,
    commentary: safeCommentary,
    visibility: visibility === 'CONNECTIONS' ? 'CONNECTIONS' : 'PUBLIC',
    distribution: {
      feedDistribution: 'MAIN_FEED',
      targetEntities: [],
      thirdPartyDistributionChannels: [],
    },
    lifecycleState: 'PUBLISHED',
    isReshareDisabledByAuthor: false,
    ...contentBlock,
  };

  const res = await fetchImpl('https://api.linkedin.com/rest/posts', {
    method: 'POST',
    headers: restHeaders(token.accessToken),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });

  const resText = await res.text();
  if (!res.ok) {
    throw new Error(`Error publicando en LinkedIn (${res.status}): ${redactSecrets(resText)}`);
  }

  const postUrn = extractPostUrn(res, resText);
  const postUrl = buildLinkedInPostUrl(postUrn);

  writeAuditLog('linkedin_post_published', {
    hasImage: uploadedImages.length > 0,
    hasVideo,
    imageCount: uploadedImages.length,
    visibility: payload.visibility,
    postUrn: postUrn || undefined,
    textLength: safeCommentary.length,
  });

  return {
    ok: true,
    postUrn,
    postUrl,
    hasImage: uploadedImages.length > 0,
    hasVideo,
    imageCount: uploadedImages.length,
  };
}

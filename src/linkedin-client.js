import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { redactSecrets, registerRuntimeSecret, writeAuditLog } from './security.js';

const DEFAULT_TIMEOUT_MS = 20000;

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
  { accessToken, personUrn, imageBuffer },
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
      'Content-Type': 'image/png',
    },
    body: imageBuffer,
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
  });

  if (!putRes.ok) {
    const putText = await putRes.text().catch(() => '');
    throw new Error(`Error subiendo binario PNG a LinkedIn (${putRes.status}): ${redactSecrets(putText)}`);
  }

  return imageUrn;
}

export async function publishLinkedInPost(
  {
    text,
    imagePath = null,
    altText = 'Diagrama de arquitectura técnica',
    visibility = 'PUBLIC',
    tokenPath = config.linkedinTokenPath,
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

  const safeCommentary = redactSecrets(String(text || '').trim());
  if (!safeCommentary) {
    throw new Error('El texto del post de LinkedIn está vacío.');
  }

  let imageUrn = null;
  if (imagePath) {
    if (!fs.existsSync(imagePath)) {
      throw new Error(`No existe la imagen adjunta: ${imagePath}`);
    }
    const imageBuffer = fs.readFileSync(imagePath);
    imageUrn = await uploadLinkedInImage(
      {
        accessToken: token.accessToken,
        personUrn: token.personUrn,
        imageBuffer,
      },
      fetchImpl
    );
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
    ...(imageUrn
      ? {
          content: {
            media: {
              id: imageUrn,
              altText: redactSecrets(String(altText || 'Diagrama de arquitectura')).slice(0, 300),
            },
          },
        }
      : {}),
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

  const postUrn = res.headers?.get?.('x-restli-id') || '';
  const postUrl = postUrn ? `https://www.linkedin.com/feed/update/${postUrn}/` : null;

  writeAuditLog('linkedin_post_published', {
    hasImage: Boolean(imageUrn),
    visibility: payload.visibility,
    postUrn: postUrn || undefined,
    textLength: safeCommentary.length,
  });

  return {
    ok: true,
    postUrn,
    postUrl,
    hasImage: Boolean(imageUrn),
  };
}

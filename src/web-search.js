import { redactSecrets } from './security.js';

const USER_AGENT = 'AsistentePersonalLinux/1.0 (+local-assistant)';
const FETCH_TIMEOUT_MS = 8000;

const WMO_WEATHER_ES = {
  0: 'Despejado',
  1: 'Mayormente despejado',
  2: 'Parcialmente nublado',
  3: 'Nublado',
  45: 'Niebla',
  48: 'Niebla con escarcha',
  51: 'Llovizna débil',
  53: 'Llovizna moderada',
  55: 'Llovizna intensa',
  56: 'Llovizna helada débil',
  57: 'Llovizna helada intensa',
  61: 'Lluvia débil',
  63: 'Lluvia moderada',
  65: 'Lluvia intensa',
  66: 'Lluvia helada débil',
  67: 'Lluvia helada intensa',
  71: 'Nieve débil',
  73: 'Nieve moderada',
  75: 'Nieve intensa',
  77: 'Granizo fino',
  80: 'Chubascos débiles',
  81: 'Chubascos moderados',
  82: 'Chubascos fuertes',
  85: 'Chubascos de nieve débiles',
  86: 'Chubascos de nieve fuertes',
  95: 'Tormenta',
  96: 'Tormenta con granizo débil',
  99: 'Tormenta con granizo fuerte',
};

const WEATHER_INTENT_RE =
  /\b(tiempo|clima|temperatura|lluvia|llover|llueve|previsi[oó]n|pron[oó]stico|meteo|meteorol[oó]g|weather|forecast|grados|viento)\b/i;

const NEWS_INTENT_RE = /\b(noticias|[uú]ltimas?\s+noticias|titulares|actualidad)\b/i;

// Signals that a message also involves local Linux sysadmin / agentic actions
const SYSADMIN_OR_AGENTIC_RE =
  /\b(disco|ram|cpu|servicio|servicios|systemd|systemctl|docker|flatpak|log|logs|journalctl|puerto|puertos|proceso|procesos|sudo|instala|instalar|reinicia|reiniciar|bloquea|bloquear|archivo|archivos|carpeta|git|github|commit|push|memoria|recuerda|olvida|script|comando|servidor|equipo|port[aá]til|nagstamon|uptime|red|wifi|ip)\b/i;

export function describeWmoCode(code) {
  return WMO_WEATHER_ES[Number(code)] || `Condición WMO ${code}`;
}

function cleanLocationCandidate(raw) {
  let s = String(raw || '')
    .replace(/[¿?¡!.,;:()]+/g, ' ')
    .replace(
      /\b(que|qué|c[oó]mo|cu[aá]l|dime|dame|mu[eé]strame|consulta|busca|el|la|los|las|un|una|hace|har[aá]|hay|est[aá]|va|a|hoy|ma[nñ]ana|pasado|ahora|actual|actualmente|esta|semana|tarde|noche|d[ií]a|tiempo|clima|temperatura|lluvia|llover|llueve|previsi[oó]n|pron[oó]stico|meteo|weather|forecast|grados|viento|por|favor|today|tomorrow)\b/gi,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();

  // Strip only leading/trailing prepositions so cities like "Palma de Mallorca" keep internal "de"
  s = s.replace(/^(?:en|in|para|de|del)\s+/i, '').replace(/\s+(?:en|in|para|de|del)$/i, '').trim();
  return s;
}

export function extractWeatherLocation(query) {
  const raw = String(query || '').trim();
  if (!WEATHER_INTENT_RE.test(raw)) return null;

  // Prefer explicit "en <ciudad>" / "in <city>" / "para <ciudad>" first
  const enMatch = raw.match(
    /\b(?:en|in|para)\s+([A-Za-zÁÉÍÓÚÜÑáéíóúüñ][A-Za-zÁÉÍÓÚÜÑáéíóúüñ\s'-]{1,50})/i
  );
  if (enMatch) {
    const cleaned = cleanLocationCandidate(enMatch[1]);
    if (cleaned.length >= 2) return cleaned;
  }

  // Fallback: "de <ciudad>" or whole query
  const deMatch = raw.match(
    /\bde\s+([A-Za-zÁÉÍÓÚÜÑáéíóúüñ][A-Za-zÁÉÍÓÚÜÑáéíóúüñ\s'-]{1,50})/i
  );
  const candidate = cleanLocationCandidate(deMatch ? deMatch[1] : raw);
  if (candidate.length < 2) return null;
  return candidate;
}

/**
 * Classifies pure direct info requests (weather/news) that can be answered directly
 * via public APIs with ZERO Gemini API calls.
 * Returns { kind: 'weather', location } | { kind: 'news', topic } | null.
 */
export function classifyZeroGeminiQuery(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed || trimmed.length > 160) return null;
  if (SYSADMIN_OR_AGENTIC_RE.test(trimmed)) return null;

  const weatherLoc = extractWeatherLocation(trimmed);
  if (weatherLoc) {
    return { kind: 'weather', location: weatherLoc };
  }

  if (NEWS_INTENT_RE.test(trimmed)) {
    const topicMatch = trimmed.match(
      /\b(?:sobre|de|del|acerca\s+de|en)\s+([A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ][A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ\s.+_-]{1,60})/i
    );
    let topic = topicMatch ? topicMatch[1] : '';
    topic = topic
      .replace(/[¿?¡!.,;:()]+/g, ' ')
      .replace(/\b(hoy|ayer|recientes|reciente|actuales|[uú]ltimas?|[uú]ltimos?|por\s+favor)\b/gi, ' ')
      .replace(/^(?:sobre|de|del|en)\s+/i, '')
      .replace(/\s+/g, ' ')
      .trim();

    return { kind: 'news', topic: topic || 'España' };
  }

  return null;
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchJson(url, fetchImpl = fetch) {
  const res = await fetchImpl(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.json();
}

async function fetchText(url, fetchImpl = fetch) {
  const res = await fetchImpl(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.text();
}

export async function fetchOpenMeteoWeather(location, fetchImpl = fetch) {
  const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(location)}&count=1&language=es&format=json`;
  const geo = await fetchJson(geoUrl, fetchImpl);
  const place = geo?.results?.[0];
  if (!place) return null;

  const forecastUrl =
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}` +
    '&current=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max' +
    '&timezone=auto&forecast_days=3';

  const wx = await fetchJson(forecastUrl, fetchImpl);
  const cur = wx?.current;
  if (!cur) return null;

  const placeLabel = [place.name, place.admin1, place.country].filter(Boolean).join(', ');
  const lines = [
    `*Tiempo actual en ${placeLabel}*`,
    `• *Estado:* ${describeWmoCode(cur.weather_code)}`,
    `• *Temperatura:* ${cur.temperature_2m} °C (sensación térmica ${cur.apparent_temperature} °C)`,
    `• *Humedad:* ${cur.relative_humidity_2m}% | *Viento:* ${cur.wind_speed_10m} km/h | *Lluvia:* ${cur.precipitation} mm`,
  ];

  const daily = wx?.daily;
  if (Array.isArray(daily?.time) && daily.time.length > 0) {
    lines.push('', '*Previsión:*');
    for (let i = 0; i < Math.min(3, daily.time.length); i += 1) {
      const date = daily.time[i];
      const label = i === 0 ? `Hoy (${date})` : i === 1 ? `Mañana (${date})` : date;
      const cond = describeWmoCode(daily.weather_code?.[i]);
      const tMin = daily.temperature_2m_min?.[i];
      const tMax = daily.temperature_2m_max?.[i];
      const rainProb = daily.precipitation_probability_max?.[i];
      lines.push(
        `• *${label}:* ${cond}, ${tMin} °C / ${tMax} °C${rainProb !== undefined ? ` (lluvia ${rainProb}%)` : ''}`
      );
    }
  }

  return {
    status: 'ok',
    provider: 'open-meteo',
    location: placeLabel,
    answer: redactSecrets(lines.join('\n')),
    sources: [{ title: `Open-Meteo (${place.name})`, uri: 'https://open-meteo.com/' }],
  };
}

function parseGoogleNewsRss(xml, maxItems = 5) {
  const items = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/g;
  let match;
  while ((match = itemRegex.exec(xml)) !== null && items.length < maxItems) {
    const block = match[1];
    const title = decodeHtmlEntities(block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '');
    const link = decodeHtmlEntities(block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || '');
    const pubDate = decodeHtmlEntities(block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] || '');
    const source = decodeHtmlEntities(block.match(/<source[^>]*>([\s\S]*?)<\/source>/i)?.[1] || '');
    if (title) {
      items.push({ title, link, pubDate, source });
    }
  }
  return items;
}

export async function fetchGoogleNews(topic, fetchImpl = fetch, maxItems = 5) {
  const cleanTopic = String(topic || 'España').trim();
  const xml = await fetchText(
    `https://news.google.com/rss/search?q=${encodeURIComponent(cleanTopic)}&hl=es&gl=ES&ceid=ES:es`,
    fetchImpl
  );
  const items = parseGoogleNewsRss(xml, maxItems);
  if (items.length === 0) return null;

  const lines = [`*Noticias recientes sobre ${cleanTopic}:*`, ''];
  const sources = [];
  for (const item of items) {
    const dateStr = item.pubDate
      ? item.pubDate.replace(/^[A-Za-z]+,\s*/, '').replace(/\s+GMT$/i, '')
      : '';
    lines.push(`• ${item.title}${dateStr ? ` _(${dateStr})_` : ''}`);
    if (item.link) {
      sources.push({
        title: redactSecrets(item.source || item.title),
        uri: redactSecrets(item.link),
      });
    }
  }

  return {
    status: 'ok',
    provider: 'google-news-rss',
    query: redactSecrets(cleanTopic),
    answer: redactSecrets(lines.join('\n')),
    sources: sources.slice(0, 5),
  };
}

export async function searchPublicApis(query, fetchImpl = fetch) {
  const cleanQuery = String(query || '').trim();
  const [ddgRes, wikiRes, newsRes] = await Promise.allSettled([
    fetchJson(
      `https://api.duckduckgo.com/?q=${encodeURIComponent(cleanQuery)}&format=json&no_html=1&skip_disambig=1`,
      fetchImpl
    ),
    fetchJson(
      `https://es.wikipedia.org/w/api.php?action=query&list=search&srlimit=3&format=json&srsearch=${encodeURIComponent(cleanQuery)}`,
      fetchImpl
    ),
    fetchText(
      `https://news.google.com/rss/search?q=${encodeURIComponent(cleanQuery)}&hl=es&gl=ES&ceid=ES:es`,
      fetchImpl
    ),
  ]);

  const sections = [];
  const sources = [];
  const seenUrls = new Set();

  const addSource = (title, uri) => {
    if (!uri || seenUrls.has(uri) || sources.length >= 5) return;
    seenUrls.add(uri);
    sources.push({
      title: redactSecrets(String(title || uri)),
      uri: redactSecrets(String(uri)),
    });
  };

  if (ddgRes.status === 'fulfilled' && ddgRes.value) {
    const d = ddgRes.value;
    if (d.AbstractText) {
      sections.push(`*Resumen (${d.AbstractSource || 'DuckDuckGo'}):*\n${d.AbstractText}`);
      addSource(d.Heading || d.AbstractSource || 'Resumen', d.AbstractURL);
    }
  }

  if (newsRes.status === 'fulfilled' && newsRes.value) {
    const newsItems = parseGoogleNewsRss(newsRes.value, 5);
    if (newsItems.length > 0) {
      sections.push(
        `*Noticias recientes:*\n${newsItems
          .map((n) => `• ${n.title}${n.pubDate ? ` _(${n.pubDate.replace(/\s+GMT$/i, '')})_` : ''}`)
          .join('\n')}`
      );
      for (const n of newsItems.slice(0, 3)) {
        addSource(n.source || n.title, n.link);
      }
    }
  }

  if (wikiRes.status === 'fulfilled' && Array.isArray(wikiRes.value?.query?.search)) {
    const wikiItems = wikiRes.value.query.search.slice(0, 3);
    if (wikiItems.length > 0) {
      sections.push(
        `*Referencias Wikipedia:*\n${wikiItems
          .map((w) => `• *${w.title}:* ${decodeHtmlEntities(w.snippet)}`)
          .join('\n')}`
      );
      for (const w of wikiItems.slice(0, 2)) {
        addSource(
          `Wikipedia: ${w.title}`,
          `https://es.wikipedia.org/wiki/${encodeURIComponent(w.title.replace(/ /g, '_'))}`
        );
      }
    }
  }

  if (sections.length === 0) {
    return null;
  }

  return {
    status: 'ok',
    provider: 'public-apis',
    query: redactSecrets(cleanQuery),
    answer: redactSecrets(sections.join('\n\n')),
    sources,
  };
}

'use strict';

const http = require('node:http');
const { URL } = require('node:url');

const PORT = Number(process.env.PORT) || 10000;
const DEFAULT_SOURCES = ['xnxx', 'xvideos', 'xhamster'];
const PROVIDERS = {
  xnxx: {
    name: 'XNXX',
    homepage: 'https://www.xnxx.com/',
    allowedHosts: ['xnxx.com']
  },
  xvideos: {
    name: 'XVideos',
    homepage: 'https://www.xvideos.com/',
    allowedHosts: ['xvideos.com']
  },
  xhamster: {
    name: 'xHamster',
    homepage: 'https://xhamster.com/',
    allowedHosts: ['xhamster.com']
  }
};

const FEED_ENV = {
  xnxx: 'XNXX_FEED_URL',
  xvideos: 'XVIDEOS_FEED_URL',
  xhamster: 'XHAMSTER_FEED_URL'
};

const FEED_CACHE_MS = Math.max(0, Number(process.env.FEED_CACHE_SECONDS || 120)) * 1000;
const MAX_RESULTS = Math.min(100, Math.max(1, Number(process.env.MAX_RESULTS || 20)));
const feedCache = new Map();

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function plain(res, status, message) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(message);
}

function safeHttpsUrl(value) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function safeProviderPageUrl(providerId, value) {
  const safe = safeHttpsUrl(value);
  if (!safe) return null;
  const host = new URL(safe).hostname.toLowerCase();
  const allowed = PROVIDERS[providerId].allowedHosts;
  return allowed.some(domain => host === domain || host.endsWith(`.${domain}`)) ? safe : null;
}

function decodeConfig(segment) {
  if (!segment) return { sources: DEFAULT_SOURCES, group: 1, groupTotal: 1 };
  try {
    const decoded = Buffer.from(segment, 'base64url').toString('utf8');
    const parsed = JSON.parse(decoded);
    const sources = Array.isArray(parsed.sources)
      ? [...new Set(parsed.sources.filter(id => Object.hasOwn(PROVIDERS, id)))]
      : DEFAULT_SOURCES;
    return {
      sources: sources.length ? sources : DEFAULT_SOURCES,
      group: Number.isInteger(parsed.group) && parsed.group > 0 ? parsed.group : 1,
      groupTotal: Number.isInteger(parsed.groupTotal) && parsed.groupTotal > 0 ? parsed.groupTotal : 1
    };
  } catch {
    return { sources: DEFAULT_SOURCES, group: 1, groupTotal: 1 };
  }
}

function getConfigAndRoute(pathname) {
  const parts = pathname.split('/').filter(Boolean);
  const knownRoutes = new Set(['manifest.json', 'catalog', 'meta', 'stream', 'health']);
  let configSegment = null;
  if (parts.length && !knownRoutes.has(parts[0])) configSegment = parts.shift();
  return { config: decodeConfig(configSegment), parts };
}

function itemId(providerId, providerItemId) {
  const raw = JSON.stringify({ p: providerId, i: String(providerItemId) });
  return `src_${Buffer.from(raw).toString('base64url')}`;
}

function parseItemId(id) {
  if (typeof id !== 'string' || !id.startsWith('src_')) return null;
  try {
    const parsed = JSON.parse(Buffer.from(id.slice(4), 'base64url').toString('utf8'));
    if (!Object.hasOwn(PROVIDERS, parsed.p) || typeof parsed.i !== 'string') return null;
    return { providerId: parsed.p, sourceItemId: parsed.i };
  } catch {
    return null;
  }
}

function manifestFor(config) {
  const catalogs = config.sources.map(providerId => ({
    type: 'movie',
    id: providerId,
    name: `${PROVIDERS[providerId].name} Feed`,
    extra: [{ name: 'search', isRequired: false }]
  }));

  return {
    id: `org.example.stremio.multisource.group${config.group}`,
    version: '2.0.0',
    name: 'Multi-Source Video Catalog',
    description: `Provider catalogs for ${config.sources.map(id => PROVIDERS[id].name).join(', ')}. Group ${config.group} of ${config.groupTotal}. Requires authorized provider JSON feeds for video listings and direct playback.`,
    resources: ['catalog', 'meta', 'stream'],
    types: ['movie'],
    catalogs,
    idPrefixes: ['src_'],
    behaviorHints: { configurable: false }
  };
}

function normalizeFeedItem(providerId, raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = raw.id === undefined || raw.id === null ? '' : String(raw.id).trim();
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!id || !title || title.length > 300 || id.length > 300) return null;

  const pageUrl = safeProviderPageUrl(providerId, raw.pageUrl || raw.url);
  const videoUrl = safeHttpsUrl(raw.videoUrl);
  const poster = safeHttpsUrl(raw.poster);
  const background = safeHttpsUrl(raw.background);
  const description = typeof raw.description === 'string' ? raw.description.slice(0, 4000) : '';
  const genres = Array.isArray(raw.genres)
    ? raw.genres.filter(value => typeof value === 'string').slice(0, 20)
    : [];

  // A feed entry needs either a provider page or a direct HTTPS media URL.
  if (!pageUrl && !videoUrl) return null;

  return {
    id,
    providerId,
    title,
    pageUrl,
    videoUrl,
    poster,
    background,
    description,
    genres,
    releaseInfo: typeof raw.releaseInfo === 'string' ? raw.releaseInfo.slice(0, 40) : undefined
  };
}

async function loadProviderFeed(providerId) {
  const feedUrl = process.env[FEED_ENV[providerId]];
  if (!feedUrl) return { configured: false, items: [] };

  const safeFeedUrl = safeHttpsUrl(feedUrl);
  if (!safeFeedUrl) {
    console.error(`${FEED_ENV[providerId]} must be a valid HTTPS URL without credentials.`);
    return { configured: true, items: [] };
  }

  const cached = feedCache.get(providerId);
  if (cached && Date.now() - cached.time < FEED_CACHE_MS) return cached.value;

  try {
    const response = await fetch(safeFeedUrl, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error(`Feed returned HTTP ${response.status}`);
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.toLowerCase().includes('json')) {
      throw new Error('Feed response is not JSON');
    }
    const text = await response.text();
    if (Buffer.byteLength(text) > 3 * 1024 * 1024) throw new Error('Feed response exceeds 3 MB');
    const payload = JSON.parse(text);
    const rawItems = Array.isArray(payload) ? payload : payload.items;
    if (!Array.isArray(rawItems)) throw new Error('Feed JSON must be an array or an object with an items array');

    const value = {
      configured: true,
      items: rawItems.map(item => normalizeFeedItem(providerId, item)).filter(Boolean).slice(0, MAX_RESULTS)
    };
    feedCache.set(providerId, { time: Date.now(), value });
    return value;
  } catch (error) {
    console.error(`Could not load ${providerId} feed: ${error.message}`);
    return { configured: true, items: [] };
  }
}

function launcherItem(providerId) {
  const provider = PROVIDERS[providerId];
  return {
    id: itemId(providerId, '__site_launcher__'),
    type: 'movie',
    name: `Open ${provider.name}`,
    description: `Opens the official ${provider.name} website. To display individual videos in this catalog, configure an authorized JSON feed for this provider.`,
    posterShape: 'landscape'
  };
}

async function handleCatalog(config, type, catalogId, extra) {
  if (type !== 'movie' || !config.sources.includes(catalogId)) return { metas: [] };
  const feed = await loadProviderFeed(catalogId);
  const search = extra.search ? String(extra.search).trim().toLowerCase() : '';

  if (!feed.configured || feed.items.length === 0) {
    const launcher = launcherItem(catalogId);
    if (search && !launcher.name.toLowerCase().includes(search) && !PROVIDERS[catalogId].name.toLowerCase().includes(search)) {
      return { metas: [] };
    }
    return { metas: [launcher] };
  }

  const metas = feed.items
    .filter(item => !search || `${item.title} ${item.description}`.toLowerCase().includes(search))
    .map(item => ({
      id: itemId(catalogId, item.id),
      type: 'movie',
      name: item.title,
      poster: item.poster || undefined,
      background: item.background || undefined,
      description: item.description || undefined,
      releaseInfo: item.releaseInfo
    }));
  return { metas };
}

async function findItem(config, providerId, sourceItemId) {
  if (!config.sources.includes(providerId)) return null;
  if (sourceItemId === '__site_launcher__') return { launcher: true, providerId };
  const feed = await loadProviderFeed(providerId);
  return feed.items.find(item => item.id === sourceItemId) || null;
}

async function handleMeta(config, type, id) {
  if (type !== 'movie') return { meta: null };
  const parsed = parseItemId(id);
  if (!parsed) return { meta: null };
  const item = await findItem(config, parsed.providerId, parsed.sourceItemId);
  if (!item) return { meta: null };

  if (item.launcher) {
    const provider = PROVIDERS[item.providerId];
    return {
      meta: {
        id,
        type: 'movie',
        name: `Open ${provider.name}`,
        description: `This is a website launcher, not a video feed. Add an authorized JSON feed URL in Render to show individual titles and playable links for ${provider.name}.`,
        links: [{ name: `Open ${provider.name} website`, category: 'website', url: provider.homepage }]
      }
    };
  }

  return {
    meta: {
      id,
      type: 'movie',
      name: item.title,
      poster: item.poster || undefined,
      background: item.background || undefined,
      description: item.description || undefined,
      genres: item.genres,
      releaseInfo: item.releaseInfo,
      links: item.pageUrl ? [{ name: 'Open original page', category: 'website', url: item.pageUrl }] : []
    }
  };
}

async function handleStreams(config, type, id) {
  if (type !== 'movie') return { streams: [] };
  const parsed = parseItemId(id);
  if (!parsed) return { streams: [] };
  const item = await findItem(config, parsed.providerId, parsed.sourceItemId);
  if (!item) return { streams: [] };

  if (item.launcher) {
    const provider = PROVIDERS[item.providerId];
    return {
      streams: [{
        name: `${provider.name} (opens website)`,
        description: 'Opens the provider website in an external browser. This is not native in-player video playback.',
        externalUrl: provider.homepage
      }]
    };
  }

  if (item.videoUrl) {
    return {
      streams: [{
        name: 'Authorized direct stream',
        description: 'Direct HTTPS media URL supplied by the configured provider feed.',
        url: item.videoUrl
      }]
    };
  }

  if (item.pageUrl) {
    return {
      streams: [{
        name: 'Open original website',
        description: 'Opens the provider page in an external browser. Native Stremio playback requires a direct HTTPS video URL in the authorized feed.',
        externalUrl: item.pageUrl
      }]
    };
  }

  return { streams: [] };
}

function parseExtra(segment) {
  const result = {};
  if (!segment) return result;
  const decoded = decodeURIComponent(segment);
  for (const pair of decoded.split('&')) {
    const [key, ...rest] = pair.split('=');
    if (key) result[key] = rest.join('=');
  }
  return result;
}

async function requestHandler(req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    return res.end();
  }
  if (req.method !== 'GET') return plain(res, 405, 'Method not allowed');

  let pathname;
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch {
    return plain(res, 400, 'Bad request');
  }

  if (pathname === '/' || pathname === '/health') {
    return json(res, 200, {
      status: 'ok',
      addon: 'Multi-Source Video Catalog',
      feedConfiguration: Object.fromEntries(Object.entries(FEED_ENV).map(([id, envName]) => [id, Boolean(process.env[envName])])),
      note: 'Provider catalogs need authorized JSON feed endpoints. Direct in-player playback needs an HTTPS media URL in a feed item.'
    });
  }

  const { config, parts } = getConfigAndRoute(pathname);
  if (parts.length === 1 && parts[0] === 'manifest.json') {
    return json(res, 200, manifestFor(config));
  }

  if (parts[0] === 'catalog' && parts.length >= 3) {
    const type = parts[1];
    const catalogId = parts[2].replace(/\.json$/, '');
    const extraPart = parts.length >= 4 ? parts.slice(3).join('/') .replace(/\.json$/, '') : '';
    try {
      const result = await handleCatalog(config, type, catalogId, parseExtra(extraPart));
      return json(res, 200, result);
    } catch (error) {
      console.error(`Catalog error: ${error.message}`);
      return json(res, 200, { metas: [] });
    }
  }

  if ((parts[0] === 'meta' || parts[0] === 'stream') && parts.length === 3) {
    const resource = parts[0];
    const type = parts[1];
    const id = parts[2].replace(/\.json$/, '');
    try {
      const result = resource === 'meta'
        ? await handleMeta(config, type, id)
        : await handleStreams(config, type, id);
      return json(res, 200, result);
    } catch (error) {
      console.error(`${resource} error: ${error.message}`);
      return json(res, 200, resource === 'meta' ? { meta: null } : { streams: [] });
    }
  }

  return plain(res, 404, 'Not found');
}

const server = http.createServer((req, res) => {
  requestHandler(req, res).catch(error => {
    console.error(`Request error: ${error.message}`);
    if (!res.headersSent) json(res, 500, { error: 'Internal server error' });
    else res.end();
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Stremio multi-source add-on listening on port ${PORT}`);
  console.log(`Configured feeds: ${Object.entries(FEED_ENV).filter(([, env]) => Boolean(process.env[env])).map(([id]) => id).join(', ') || 'none'}`);
});

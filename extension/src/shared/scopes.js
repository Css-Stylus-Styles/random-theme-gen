/**
 * @file scopes.js
 * Responsibility: URL parsing, 4-level scope key construction, specificity
 * matching (`path` > `subdomain` > `domain` > `global`), and strict light/dark
 * theme lookup.
 *
 * Public contract:
 * - Exports `SCOPE_TYPES`, `parseUrlParts`, `registrableDomain`, `buildScopeKey`,
 *   `normalizePathPrefix`, `matchesScope`, `resolveThemeForUrl`,
 *   `listMatchingScopesForUrl`, and `describeScope`.
 * - Invariant: `path` > `subdomain` > `domain` > `global`.
 * - Invariant: Only themes whose `mode` strictly matches `activeMode`
 *   ('light' | 'dark') can ever resolve. Light and Dark never cross-apply.
 *
 * Design notes:
 * - `injector.js` (classic `document_start` script) maintains an identical
 *   copy of the matching logic so FOUC prevention runs before any module load.
 * - Common multi-label public suffixes (co.uk, com.au, etc.) are handled
 *   compactly without bundling the full Public Suffix List.
 */

export const SCOPE_TYPES = Object.freeze(['path', 'subdomain', 'domain', 'global']);

const TWO_LABEL_SLDS = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
  'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp',
  'co.nz', 'org.nz', 'govt.nz',
  'com.br', 'org.br', 'net.br',
  'com.cn', 'net.cn', 'org.cn',
  'co.in', 'org.in', 'net.in',
  'co.za', 'com.mx', 'com.sg', 'com.hk', 'com.tw',
]);

/**
 * Extract the registrable domain (eTLD+1 heuristic) from a hostname.
 * IP addresses and single-label hosts (localhost) return themselves.
 */
export function registrableDomain(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host) return '';
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':') || !host.includes('.')) {
    return host;
  }
  const parts = host.split('.');
  if (parts.length <= 2) return host;
  const lastTwo = parts.slice(-2).join('.');
  if (TWO_LABEL_SLDS.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

/**
 * Normalize a pathname prefix for path-scoped rules: always starts with `/`,
 * strips trailing `/` unless it is root `/`.
 */
export function normalizePathPrefix(pathInput) {
  let p = String(pathInput || '/').trim();
  const qIdx = p.indexOf('?');
  if (qIdx !== -1) p = p.slice(0, qIdx);
  const hIdx = p.indexOf('#');
  if (hIdx !== -1) p = p.slice(0, hIdx);
  if (!p.startsWith('/')) p = '/' + p;
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p || '/';
}

/**
 * Parse a URL string into normalized hostname, registrable domain, and pathname.
 */
export function parseUrlParts(urlStr) {
  try {
    const u = new URL(String(urlStr || ''));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return { valid: false, protocol: u.protocol, hostname: '', domain: '', pathname: '/' };
    }
    const hostname = u.hostname.toLowerCase();
    return {
      valid: true,
      protocol: u.protocol,
      hostname,
      domain: registrableDomain(hostname),
      pathname: normalizePathPrefix(u.pathname || '/'),
    };
  } catch {
    return { valid: false, protocol: '', hostname: '', domain: '', pathname: '/' };
  }
}

/**
 * Build canonical scope key for storage under `byScope[type][key]`.
 * For `path`: `<hostname><normalizedPathPrefix>` (e.g. `google.com/aimode`).
 * For `subdomain`: `<hostname>` (e.g. `docs.google.com`).
 * For `domain`: `<registrableDomain>` (e.g. `google.com`).
 * For `global`: `'global'`.
 */
export function buildScopeKey(scopeType, urlOrHost, customPath = null) {
  const parts = String(urlOrHost || '').includes('://')
    ? parseUrlParts(urlOrHost)
    : parseUrlParts('https://' + String(urlOrHost || '').replace(/^\/+/, ''));

  if (scopeType === 'global') return 'global';
  if (!parts.valid) return '';
  if (scopeType === 'domain') return parts.domain;
  if (scopeType === 'subdomain') return parts.hostname;
  if (scopeType === 'path') {
    const path = customPath != null ? normalizePathPrefix(customPath) : parts.pathname;
    return parts.hostname + (path === '/' ? '/' : path);
  }
  return '';
}

/**
 * Check whether a saved `(scopeType, scopeKey)` matches a target URL's parsed parts.
 */
export function matchesScope(scopeType, scopeKey, urlParts) {
  if (!urlParts || !urlParts.valid) return false;
  if (scopeType === 'global') return true;
  if (!scopeKey) return false;

  if (scopeType === 'domain') {
    return urlParts.domain === scopeKey || urlParts.hostname === scopeKey || urlParts.hostname.endsWith('.' + scopeKey);
  }
  if (scopeType === 'subdomain') {
    return urlParts.hostname === scopeKey;
  }
  if (scopeType === 'path') {
    const slash = scopeKey.indexOf('/');
    const targetHost = slash === -1 ? scopeKey : scopeKey.slice(0, slash);
    const targetPath = slash === -1 ? '/' : normalizePathPrefix(scopeKey.slice(slash));
    const hostOk = urlParts.hostname === targetHost || urlParts.domain === targetHost;
    if (!hostOk) return false;
    if (targetPath === '/') return true;
    return urlParts.pathname === targetPath || urlParts.pathname.startsWith(targetPath + '/');
  }
  return false;
}

/**
 * Resolve the single highest-precedence saved theme matching `(url, activeMode)`.
 * Precedence: path (longest matching path first) > subdomain > domain > global.
 * Strictly filters by `mode === activeMode`.
 *
 * Supports both schemas: v2 (`themesById` + `activeByScope` pointers) and the
 * legacy v1 single-slot maps, so a page rendered before migration still applies.
 */
export function resolveThemeForUrl(data, url, activeMode) {
  if (data && data.themesById && data.activeByScope) return resolveActiveV2(data, url, activeMode);
  return resolveLegacyV1(data, url, activeMode);
}

/**
 * v2 resolution: walk `activeByScope` in specificity order and dereference the
 * pointer into `themesById`. A pointer whose theme no longer exists (or whose
 * mode does not match the slot) resolves to nothing, never to a wrong theme.
 */
function resolveActiveV2(data, url, activeMode) {
  const mode = activeMode === 'light' ? 'light' : 'dark';
  const parts = parseUrlParts(url);
  if (!parts.valid) return null;
  const active = data.activeByScope || {};
  const themes = data.themesById || {};

  const lookup = (scopeType, scopeKey) => {
    const slot =
      scopeType === 'global'
        ? active.global
        : active[scopeType] && active[scopeType][scopeKey];
    const id = slot ? slot[mode] : null;
    if (!id) return null;
    const theme = themes[id];
    if (!theme) return null;
    const themeMode = theme.mode === 'light' ? 'light' : 'dark';
    // Light and Dark never cross-apply, even if a pointer was hand-edited.
    if (themeMode !== mode) return null;
    return { scopeType, scopeKey: scopeType === 'global' ? 'global' : scopeKey, theme };
  };

  // 1. Path scope (most specific, longest path wins on nested paths)
  let best = null;
  for (const scopeKey of Object.keys(active.path || {})) {
    if (!matchesScope('path', scopeKey, parts)) continue;
    const hit = lookup('path', scopeKey);
    if (hit && (!best || scopeKey.length > best.scopeKey.length)) best = hit;
  }
  if (best) return best;

  // 2. Subdomain scope
  for (const scopeKey of Object.keys(active.subdomain || {})) {
    if (!matchesScope('subdomain', scopeKey, parts)) continue;
    const hit = lookup('subdomain', scopeKey);
    if (hit) return hit;
  }

  // 3. Domain scope
  for (const scopeKey of Object.keys(active.domain || {})) {
    if (!matchesScope('domain', scopeKey, parts)) continue;
    const hit = lookup('domain', scopeKey);
    if (hit) return hit;
  }

  // 4. Global scope
  return lookup('global', 'global');
}

function resolveLegacyV1(data, url, activeMode) {
  const mode = activeMode === 'light' ? 'light' : 'dark';
  const parts = parseUrlParts(url);
  if (!parts.valid || !data || !data.themes) return null;

  const byScope = data.themes.byScope || {};

  // 1. Path scope (most specific, longest path wins on nested paths)
  const pathMap = byScope.path || {};
  let bestPathEntry = null;
  let bestPathLen = -1;
  for (const [scopeKey, modesObj] of Object.entries(pathMap)) {
    const entry = modesObj && modesObj[mode];
    if (!entry) continue;
    if (matchesScope('path', scopeKey, parts) && scopeKey.length > bestPathLen) {
      bestPathLen = scopeKey.length;
      bestPathEntry = { scopeType: 'path', scopeKey, theme: entry };
    }
  }
  if (bestPathEntry) return bestPathEntry;

  // 2. Subdomain scope
  const subMap = byScope.subdomain || {};
  for (const [scopeKey, modesObj] of Object.entries(subMap)) {
    const entry = modesObj && modesObj[mode];
    if (entry && matchesScope('subdomain', scopeKey, parts)) {
      return { scopeType: 'subdomain', scopeKey, theme: entry };
    }
  }

  // 3. Domain scope
  const domMap = byScope.domain || {};
  for (const [scopeKey, modesObj] of Object.entries(domMap)) {
    const entry = modesObj && modesObj[mode];
    if (entry && matchesScope('domain', scopeKey, parts)) {
      return { scopeType: 'domain', scopeKey, theme: entry };
    }
  }

  // 4. Global scope
  const globalEntry = data.themes.global && data.themes.global[mode];
  if (globalEntry) {
    return { scopeType: 'global', scopeKey: 'global', theme: globalEntry };
  }

  return null;
}

/**
 * Return ALL saved themes matching the given URL, grouped strictly into `light`
 * and `dark`, each annotated with `isActive` and its owning scope. This is what
 * makes every theme for a site reachable in one click from the popup.
 */
export function listSavedThemesForUrl(data, url) {
  const result = { light: [], dark: [] };
  const parts = parseUrlParts(url);
  if (!parts.valid || !data) return result;

  if (data.themesById && data.activeByScope) {
    const active = data.activeByScope || {};
    const pointer = (scopeType, scopeKey, mode) => {
      if (scopeType === 'global') return active.global ? active.global[mode] || null : null;
      const slot = active[scopeType] && active[scopeType][scopeKey];
      return slot ? slot[mode] || null : null;
    };
    for (const theme of Object.values(data.themesById)) {
      if (!theme || !theme.scopeKey) continue;
      if (!matchesScope(theme.scopeType, theme.scopeKey, parts)) continue;
      const mode = theme.mode === 'light' ? 'light' : 'dark';
      result[mode].push({
        scopeType: theme.scopeType,
        scopeKey: theme.scopeKey,
        theme,
        isActive: pointer(theme.scopeType, theme.scopeKey, mode) === theme.id,
      });
    }
    const rank = { path: 0, subdomain: 1, domain: 2, global: 3 };
    for (const mode of ['light', 'dark']) {
      result[mode].sort(
        (a, b) =>
          rank[a.scopeType] - rank[b.scopeType] || String(a.theme.name).localeCompare(String(b.theme.name)),
      );
    }
    return result;
  }

  return listMatchingScopesForUrl(data, url);
}

/** Legacy v1 listing, kept so pre-migration payloads still render. */
export function listMatchingScopesForUrl(data, url) {
  const result = { light: [], dark: [] };
  const parts = parseUrlParts(url);
  if (!parts.valid || !data || !data.themes) return result;
  const byScope = data.themes.byScope || {};

  for (const mode of ['light', 'dark']) {
    for (const scopeType of ['path', 'subdomain', 'domain']) {
      const map = byScope[scopeType] || {};
      for (const [scopeKey, modesObj] of Object.entries(map)) {
        const entry = modesObj && modesObj[mode];
        if (entry && matchesScope(scopeType, scopeKey, parts)) {
          result[mode].push({ scopeType, scopeKey, theme: entry });
        }
      }
    }
    const gEntry = data.themes.global && data.themes.global[mode];
    if (gEntry) {
      result[mode].push({ scopeType: 'global', scopeKey: 'global', theme: gEntry });
    }
  }
  return result;
}

export function describeScope(scopeType, scopeKey) {
  if (scopeType === 'global') return 'Global (all websites)';
  if (scopeType === 'domain') return `Domain (${scopeKey})`;
  if (scopeType === 'subdomain') return `Subdomain (${scopeKey})`;
  if (scopeType === 'path') return `Path (${scopeKey})`;
  return scopeKey || scopeType;
}

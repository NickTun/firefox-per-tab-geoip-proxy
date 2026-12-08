import {
  DEFAULT_PROXY_PROFILES,
  DEFAULT_SETTINGS,
  GEOIP_MODES,
  GEOIP_PROVIDERS,
  LOOKUP_FAILURE_ACTIONS,
  PROXY_PROTOCOLS,
  RULE_ACTIONS,
  STORAGE_KEY,
} from "./constants.js";
import { parseCidr } from "./ip-utils.js";

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function sanitizeProxyProfile(profile, index) {
  if (!profile || typeof profile !== "object") return null;
  const host = String(profile.host || "").trim();
  const port = Number(profile.port);
  const protocol =
    String(profile.protocol || "").toLowerCase() === PROXY_PROTOCOLS.HTTP
      ? PROXY_PROTOCOLS.HTTP
      : PROXY_PROTOCOLS.SOCKS5;

  return {
    id: String(profile.id || `proxy-${index + 1}`).trim() || `proxy-${index + 1}`,
    name: String(profile.name || `${protocol.toUpperCase()} Proxy ${index + 1}`).trim(),
    protocol,
    host: host || "127.0.0.1",
    port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : protocol === PROXY_PROTOCOLS.HTTP ? 8080 : 1080,
    proxyDNS: protocol === PROXY_PROTOCOLS.SOCKS5 ? profile.proxyDNS !== false : false,
    username: String(profile.username || ""),
    password: String(profile.password || ""),
  };
}

function sanitizeDomainRule(rule, index) {
  if (!rule || typeof rule !== "object") return null;
  const pattern = String(rule.pattern || "").trim();
  if (!pattern) return null;
  const action =
    rule.action === RULE_ACTIONS.DIRECT ? RULE_ACTIONS.DIRECT : RULE_ACTIONS.PROXY;
  return {
    id: String(rule.id || `rule-${index + 1}`),
    pattern,
    action,
    proxyId: String(rule.proxyId || ""),
    enabled: rule.enabled !== false,
  };
}

function sanitizeLocalCidr(entry) {
  if (!entry || typeof entry !== "object") return null;
  const cidr = String(entry.cidr || "").trim();
  const countryCode = String(entry.countryCode || "").trim().toUpperCase();
  if (!cidr || !parseCidr(cidr) || !/^[A-Z]{2}$/.test(countryCode)) return null;
  return {
    cidr,
    countryCode,
    note: String(entry.note || "").trim(),
  };
}

export function normalizeCountryCodes(input) {
  const list = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(/[\s,;]+/)
      : [];
  const seen = new Set();
  for (const item of list) {
    const code = String(item || "").trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(code)) {
      seen.add(code);
    }
  }
  return Array.from(seen).sort();
}

export function normalizeSettings(raw) {
  const defaults = deepClone(DEFAULT_SETTINGS);
  if (!raw || typeof raw !== "object") {
    return defaults;
  }

  const rawProxies = Array.isArray(raw.proxies) ? raw.proxies : defaults.proxies;
  const proxies = rawProxies
    .map(sanitizeProxyProfile)
    .filter(Boolean);

  if (proxies.length === 0) {
    proxies.push(...deepClone(DEFAULT_PROXY_PROFILES));
  }

  // Ensure unique proxy IDs
  const usedIds = new Set();
  for (let i = 0; i < proxies.length; i += 1) {
    let id = proxies[i].id;
    while (usedIds.has(id)) {
      id = `${proxies[i].id}-${i + 1}`;
    }
    proxies[i].id = id;
    usedIds.add(id);
  }

  const defaultProxyId = usedIds.has(raw.defaultProxyId)
    ? raw.defaultProxyId
    : proxies[0].id;

  const rawGeo = raw.geoip && typeof raw.geoip === "object" ? raw.geoip : {};
  const validModes = new Set(Object.values(GEOIP_MODES));
  const validProviders = new Set(Object.values(GEOIP_PROVIDERS));

  const geoip = {
    mode: validModes.has(rawGeo.mode) ? rawGeo.mode : defaults.geoip.mode,
    countries: normalizeCountryCodes(rawGeo.countries),
    proxyId: usedIds.has(rawGeo.proxyId) ? rawGeo.proxyId : "",
    provider: validProviders.has(rawGeo.provider) ? rawGeo.provider : defaults.geoip.provider,
    customEndpoint: String(rawGeo.customEndpoint || "").trim(),
    customCountryField: String(rawGeo.customCountryField || "country_code").trim() || "country_code",
    cacheTtlMinutes: Math.max(
      0,
      Math.min(43200, Number.isFinite(Number(rawGeo.cacheTtlMinutes)) ? Number(rawGeo.cacheTtlMinutes) : defaults.geoip.cacheTtlMinutes)
    ),
    lookupTimeoutMs: Math.max(
      500,
      Math.min(30000, Number.isFinite(Number(rawGeo.lookupTimeoutMs)) ? Number(rawGeo.lookupTimeoutMs) : defaults.geoip.lookupTimeoutMs)
    ),
    localCidrs: Array.isArray(rawGeo.localCidrs)
      ? rawGeo.localCidrs.map(sanitizeLocalCidr).filter(Boolean)
      : [],
  };

  const domainRules = Array.isArray(raw.domainRules)
    ? raw.domainRules.map(sanitizeDomainRule).filter(Boolean)
    : [];

  return {
    version: 1,
    enabled: raw.enabled !== false,
    defaultProxyId,
    proxies,
    bypassPrivateNetworks: raw.bypassPrivateNetworks !== false,
    lookupFailureAction:
      raw.lookupFailureAction === LOOKUP_FAILURE_ACTIONS.PROXY
        ? LOOKUP_FAILURE_ACTIONS.PROXY
        : LOOKUP_FAILURE_ACTIONS.DIRECT,
    geoip,
    domainRules,
  };
}

export async function loadSettings(storageArea = browser.storage.local) {
  try {
    const data = await storageArea.get(STORAGE_KEY);
    return normalizeSettings(data?.[STORAGE_KEY]);
  } catch {
    return normalizeSettings(null);
  }
}

export async function saveSettings(settings, storageArea = browser.storage.local) {
  const normalized = normalizeSettings(settings);
  await storageArea.set({ [STORAGE_KEY]: normalized });
  return normalized;
}

export function exportSettingsJson(settings) {
  return JSON.stringify(normalizeSettings(settings), null, 2);
}

export function importSettingsJson(jsonText) {
  const parsed = JSON.parse(jsonText);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Settings JSON must be an object");
  }
  return normalizeSettings(parsed);
}

import {
  GEOIP_CACHE_STORAGE_KEY,
  GEOIP_PROVIDERS,
  getCountryName,
} from "./constants.js";
import {
  findMatchingLocalCidr,
  getIpVersion,
  isPrivateIp,
  normalizeHostname,
} from "./ip-utils.js";

const DNS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_CACHE_ENTRIES = 1000;

export function getByDotPath(obj, path) {
  if (!obj || typeof obj !== "object" || typeof path !== "string" || !path.trim()) {
    return undefined;
  }
  const segments = path.trim().split(".");
  let current = obj;
  for (const seg of segments) {
    if (current === null || current === undefined || typeof current !== "object") {
      return undefined;
    }
    current = current[seg];
  }
  return current;
}

async function fetchJsonWithTimeout(url, fetchImpl, timeoutMs) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  let timerId = null;
  try {
    if (controller && timeoutMs > 0) {
      timerId = setTimeout(() => controller.abort(), timeoutMs);
    }
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller ? controller.signal : undefined,
      cache: "no-store",
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return await response.json();
  } finally {
    if (timerId !== null) clearTimeout(timerId);
  }
}

async function queryIpWhoIs(ip, fetchImpl, timeoutMs) {
  const data = await fetchJsonWithTimeout(
    `https://ipwho.is/${encodeURIComponent(ip)}`,
    fetchImpl,
    timeoutMs
  );
  if (data.success === false || !data.country_code) {
    throw new Error(data.message || "ipwho.is lookup failed");
  }
  const code = String(data.country_code).trim().toUpperCase();
  return {
    ip,
    countryCode: code,
    countryName: data.country || getCountryName(code),
    region: data.region || "",
    city: data.city || "",
    isp: data.connection?.isp || data.connection?.org || "",
    source: GEOIP_PROVIDERS.IPWHOIS,
  };
}

async function queryIpApiCo(ip, fetchImpl, timeoutMs) {
  const data = await fetchJsonWithTimeout(
    `https://ipapi.co/${encodeURIComponent(ip)}/json/`,
    fetchImpl,
    timeoutMs
  );
  if (data.error || !data.country_code) {
    throw new Error(data.reason || "ipapi.co lookup failed");
  }
  const code = String(data.country_code).trim().toUpperCase();
  return {
    ip,
    countryCode: code,
    countryName: data.country_name || getCountryName(code),
    region: data.region || "",
    city: data.city || "",
    isp: data.org || "",
    source: GEOIP_PROVIDERS.IPAPI_CO,
  };
}

async function queryIpApiCom(ip, fetchImpl, timeoutMs) {
  const data = await fetchJsonWithTimeout(
    `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,message,country,countryCode,regionName,city,isp`,
    fetchImpl,
    timeoutMs
  );
  if (data.status !== "success" || !data.countryCode) {
    throw new Error(data.message || "ip-api.com lookup failed");
  }
  const code = String(data.countryCode).trim().toUpperCase();
  return {
    ip,
    countryCode: code,
    countryName: data.country || getCountryName(code),
    region: data.regionName || "",
    city: data.city || "",
    isp: data.isp || "",
    source: GEOIP_PROVIDERS.IP_API_COM,
  };
}

async function queryCustomEndpoint(ip, geoipSettings, fetchImpl, timeoutMs) {
  const template = String(geoipSettings?.customEndpoint || "").trim();
  if (!template) {
    throw new Error("Custom GeoIP endpoint URL is not configured");
  }
  const url = template.includes("{ip}")
    ? template.replaceAll("{ip}", encodeURIComponent(ip))
    : `${template.replace(/\/$/, "")}/${encodeURIComponent(ip)}`;

  const data = await fetchJsonWithTimeout(url, fetchImpl, timeoutMs);
  const fieldPath = geoipSettings?.customCountryField || "country_code";
  const rawCode =
    getByDotPath(data, fieldPath) ??
    data.country_code ??
    data.countryCode ??
    data.country;

  if (!rawCode || typeof rawCode !== "string" || !/^[A-Za-z]{2}$/.test(rawCode.trim())) {
    throw new Error(`Custom GeoIP response missing 2-letter country code at "${fieldPath}"`);
  }

  const code = rawCode.trim().toUpperCase();
  return {
    ip,
    countryCode: code,
    countryName: data.country_name || data.countryName || getCountryName(code),
    region: data.region || data.regionName || "",
    city: data.city || "",
    isp: data.isp || data.org || "",
    source: GEOIP_PROVIDERS.CUSTOM,
  };
}

export function createGeoIpResolver({
  dnsResolve,
  fetchImpl = globalThis.fetch?.bind(globalThis),
  storage = null,
  offlineDb = null,
  now = () => Date.now(),
} = {}) {
  const dnsCache = new Map(); // hostname -> { ip, expiresAt }
  const ipGeoCache = new Map(); // ip -> { geo, expiresAt }
  const inflightDns = new Map(); // hostname -> Promise<string>
  const inflightGeo = new Map(); // key -> Promise<object>
  let storageHydrated = false;
  let persistTimer = null;

  async function hydrateFromStorage() {
    if (storageHydrated || !storage) return;
    storageHydrated = true;
    try {
      const stored = await storage.get(GEOIP_CACHE_STORAGE_KEY);
      const entries = stored?.[GEOIP_CACHE_STORAGE_KEY];
      if (entries && typeof entries === "object") {
        const currentTime = now();
        for (const [ip, item] of Object.entries(entries)) {
          if (item && item.expiresAt > currentTime && item.geo?.countryCode) {
            ipGeoCache.set(ip, item);
          }
        }
      }
    } catch {
      // Ignore storage read errors
    }
  }

  function schedulePersist() {
    if (!storage) return;
    if (persistTimer !== null) return;
    persistTimer = setTimeout(async () => {
      persistTimer = null;
      try {
        const currentTime = now();
        const obj = {};
        for (const [ip, item] of ipGeoCache.entries()) {
          if (item.expiresAt > currentTime) {
            obj[ip] = item;
          }
        }
        await storage.set({ [GEOIP_CACHE_STORAGE_KEY]: obj });
      } catch {
        // Ignore storage write errors
      }
    }, 500);
  }

  function trimCache(map) {
    if (map.size <= MAX_CACHE_ENTRIES) return;
    const excess = map.size - MAX_CACHE_ENTRIES;
    let removed = 0;
    for (const key of map.keys()) {
      map.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }

  async function resolveHostnameToIp(hostname) {
    const host = normalizeHostname(hostname);
    if (!host) throw new Error("Empty hostname");

    // Already an IP literal
    if (getIpVersion(host) !== 0) {
      return host;
    }

    const currentTime = now();
    const cached = dnsCache.get(host);
    if (cached && cached.expiresAt > currentTime) {
      return cached.ip;
    }

    if (inflightDns.has(host)) {
      return inflightDns.get(host);
    }

    const promise = (async () => {
      if (typeof dnsResolve !== "function") {
        throw new Error("DNS resolver unavailable");
      }
      const record = await dnsResolve(host);
      const addresses = Array.isArray(record?.addresses) ? record.addresses : [];
      if (addresses.length === 0) {
        throw new Error(`DNS resolution returned no addresses for ${host}`);
      }
      // Prefer IPv4 address if present because most GeoIP providers have richer IPv4 data
      const preferredIp = addresses.find((addr) => getIpVersion(addr) === 4) || addresses[0];
      dnsCache.set(host, { ip: preferredIp, expiresAt: now() + DNS_CACHE_TTL_MS });
      trimCache(dnsCache);
      return preferredIp;
    })();

    inflightDns.set(host, promise);
    try {
      return await promise;
    } finally {
      inflightDns.delete(host);
    }
  }

  async function lookupIpOnline(ip, geoipSettings) {
    const provider = geoipSettings?.provider || GEOIP_PROVIDERS.AUTO;
    const timeoutMs = Number(geoipSettings?.lookupTimeoutMs) || 4000;

    if (provider === GEOIP_PROVIDERS.LOCAL_DB) {
      const installed = offlineDb?.getStatus?.()?.installed;
      return {
        ip,
        countryCode: null,
        error: installed
          ? "IP not found in downloaded local GeoIP database"
          : "Local GeoIP database is not downloaded yet",
        source: GEOIP_PROVIDERS.LOCAL_DB,
      };
    }

    if (provider === GEOIP_PROVIDERS.OFFLINE_ONLY) {
      return {
        ip,
        countryCode: null,
        error: "Offline-only mode: IP did not match local database or CIDR overrides",
        source: GEOIP_PROVIDERS.OFFLINE_ONLY,
      };
    }

    if (typeof fetchImpl !== "function") {
      throw new Error("fetch API unavailable");
    }

    if (provider === GEOIP_PROVIDERS.CUSTOM) {
      return queryCustomEndpoint(ip, geoipSettings, fetchImpl, timeoutMs);
    }
    if (provider === GEOIP_PROVIDERS.IPWHOIS) {
      return queryIpWhoIs(ip, fetchImpl, timeoutMs);
    }
    if (provider === GEOIP_PROVIDERS.IPAPI_CO) {
      return queryIpApiCo(ip, fetchImpl, timeoutMs);
    }
    if (provider === GEOIP_PROVIDERS.IP_API_COM) {
      return queryIpApiCom(ip, fetchImpl, timeoutMs);
    }

    // AUTO fallback chain
    const providers = [queryIpWhoIs, queryIpApiCo, queryIpApiCom];
    const errors = [];
    for (const fn of providers) {
      try {
        return await fn(ip, fetchImpl, timeoutMs);
      } catch (err) {
        errors.push(err?.message || "unknown error");
      }
    }
    throw new Error(`All GeoIP providers failed: ${errors.join("; ")}`);
  }

  async function lookupIp(ip, settings) {
    await hydrateFromStorage();
    const cleanedIp = normalizeHostname(ip);
    const geoipSettings = settings?.geoip || {};

    // 1. Check user's local CIDR overrides first (works offline and overrides online APIs)
    const localMatch = findMatchingLocalCidr(cleanedIp, geoipSettings.localCidrs);
    if (localMatch) {
      return {
        ip: cleanedIp,
        countryCode: localMatch.countryCode,
        countryName: getCountryName(localMatch.countryCode),
        region: "",
        city: localMatch.note || "",
        isp: "Local CIDR Rule",
        source: "local-cidr",
        cidr: localMatch.cidr,
      };
    }

    // 2. Private/local IP check
    if (isPrivateIp(cleanedIp)) {
      return {
        ip: cleanedIp,
        countryCode: "LOCAL",
        countryName: "Local / Private Network",
        isPrivate: true,
        source: "local",
      };
    }

    // 3. Downloaded local offline GeoIP database (100% local O(log N) binary search, zero network calls)
    const provider = geoipSettings.provider || GEOIP_PROVIDERS.AUTO;
    const shouldCheckLocalDb =
      provider === GEOIP_PROVIDERS.AUTO ||
      provider === GEOIP_PROVIDERS.LOCAL_DB ||
      provider === GEOIP_PROVIDERS.OFFLINE_ONLY;

    if (shouldCheckLocalDb && offlineDb) {
      const dbMatch = offlineDb.lookupIp(cleanedIp);
      if (dbMatch && dbMatch.countryCode) {
        return dbMatch;
      }
    }

    // 4. Cache check (keyed by IP + provider so changing providers doesn't serve stale data)
    const providerKey = `${geoipSettings.provider || GEOIP_PROVIDERS.AUTO}:${geoipSettings.customEndpoint || ""}`;
    const cacheKey = `${providerKey}|${cleanedIp}`;
    const currentTime = now();
    const cached = ipGeoCache.get(cacheKey);
    if (cached && cached.expiresAt > currentTime) {
      return { ...cached.geo, cached: true };
    }

    // 4. Deduplicate in-flight requests
    if (inflightGeo.has(cacheKey)) {
      return inflightGeo.get(cacheKey);
    }

    const promise = (async () => {
      const result = await lookupIpOnline(cleanedIp, geoipSettings);
      const ttlMinutes = Math.max(0, Number(geoipSettings.cacheTtlMinutes ?? 1440));
      if (result?.countryCode && ttlMinutes > 0) {
        ipGeoCache.set(cacheKey, {
          geo: result,
          expiresAt: now() + ttlMinutes * 60 * 1000,
        });
        trimCache(ipGeoCache);
        schedulePersist();
      }
      return result;
    })();

    inflightGeo.set(cacheKey, promise);
    try {
      return await promise;
    } finally {
      inflightGeo.delete(cacheKey);
    }
  }

  async function lookupHost(hostname, settings) {
    let ip;
    try {
      ip = await resolveHostnameToIp(hostname);
    } catch (err) {
      return {
        ip: null,
        countryCode: null,
        error: err?.message || "DNS resolution failed",
        source: "dns-error",
      };
    }

    try {
      return await lookupIp(ip, settings);
    } catch (err) {
      return {
        ip,
        countryCode: null,
        error: err?.message || "GeoIP lookup failed",
        source: "geoip-error",
      };
    }
  }

  async function clearCache() {
    dnsCache.clear();
    ipGeoCache.clear();
    if (persistTimer !== null) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (storage) {
      try {
        await storage.remove(GEOIP_CACHE_STORAGE_KEY);
      } catch {
        // ignore
      }
    }
  }

  function getCacheStats() {
    const currentTime = now();
    let validGeo = 0;
    for (const item of ipGeoCache.values()) {
      if (item.expiresAt > currentTime) validGeo += 1;
    }
    let validDns = 0;
    for (const item of dnsCache.values()) {
      if (item.expiresAt > currentTime) validDns += 1;
    }
    return { dnsEntries: validDns, geoEntries: validGeo };
  }

  return {
    resolveHostnameToIp,
    lookupIp,
    lookupHost,
    clearCache,
    getCacheStats,
  };
}

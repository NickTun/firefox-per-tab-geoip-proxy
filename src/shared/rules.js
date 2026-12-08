import {
  GEOIP_MODES,
  LOOKUP_FAILURE_ACTIONS,
  PROXY_PROTOCOLS,
  RULE_ACTIONS,
} from "./constants.js";
import { isLocalHostname, isPrivateIp, normalizeHostname } from "./ip-utils.js";

export const DIRECT_PROXY_INFO = Object.freeze({ type: "direct" });

function escapeRegexChar(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function encodeBasicAuth(username, password) {
  const raw = `${username}:${password}`;
  if (typeof btoa === "function") {
    // Handle UTF-8 credentials safely
    const bytes = new TextEncoder().encode(raw);
    let binary = "";
    for (const b of bytes) binary += String.fromCharCode(b);
    return `Basic ${btoa(binary)}`;
  }
  // Node.js fallback
  return `Basic ${Buffer.from(raw, "utf8").toString("base64")}`;
}

/**
 * Matches a normalized hostname against a user domain rule pattern:
 * - Regex: `/pattern/flags`
 * - Leading wildcard: `*.example.com` matches `example.com` and `a.b.example.com`
 * - Leading dot suffix: `.example.com` or `.ru` matches `example.com` / `site.ru` and subdomains
 * - Glob wildcards: `*cdn*.example.com`
 * - Exact domain: `example.com`
 */
export function matchDomainPattern(hostname, rawPattern) {
  const host = normalizeHostname(hostname);
  if (!host || typeof rawPattern !== "string") return false;
  const pattern = rawPattern.trim();
  if (!pattern) return false;

  // Regex syntax: /expr/flags
  if (pattern.startsWith("/") && pattern.lastIndexOf("/") > 0) {
    const lastSlash = pattern.lastIndexOf("/");
    const expr = pattern.slice(1, lastSlash);
    const flags = pattern.slice(lastSlash + 1);
    try {
      const re = new RegExp(expr, flags.includes("i") ? flags : `${flags}i`);
      return re.test(host);
    } catch {
      return false;
    }
  }

  const lowerPattern = normalizeHostname(pattern);
  if (!lowerPattern) return false;

  // `*.example.com` -> matches both `example.com` and any subdomain `*.example.com`
  if (lowerPattern.startsWith("*.") && !lowerPattern.slice(2).includes("*")) {
    const base = lowerPattern.slice(2);
    return host === base || host.endsWith(`.${base}`);
  }

  // `.example.com` or `.ru` -> suffix match
  if (lowerPattern.startsWith(".") && !lowerPattern.includes("*")) {
    const base = lowerPattern.slice(1);
    return host === base || host.endsWith(`.${base}`);
  }

  // General wildcard glob
  if (lowerPattern.includes("*")) {
    const regexStr = `^${lowerPattern.split("*").map(escapeRegexChar).join(".*")}$`;
    return new RegExp(regexStr, "i").test(host);
  }

  // Exact match
  return host === lowerPattern;
}

export function evaluateDomainRules(hostname, domainRules) {
  if (!hostname || !Array.isArray(domainRules)) return null;
  for (const rule of domainRules) {
    if (!rule || rule.enabled === false) continue;
    if (matchDomainPattern(hostname, rule.pattern)) {
      return rule;
    }
  }
  return null;
}

export function evaluateGeoIpRules(geoResult, geoipSettings) {
  if (!geoipSettings || geoipSettings.mode === GEOIP_MODES.DISABLED) {
    return { matched: false, action: RULE_ACTIONS.DIRECT, reason: "GeoIP rules disabled" };
  }

  const countries = new Set(
    (geoipSettings.countries || [])
      .map((c) => String(c).trim().toUpperCase())
      .filter(Boolean)
  );

  const code = geoResult?.countryCode ? String(geoResult.countryCode).toUpperCase() : null;
  if (!code) {
    return { matched: false, action: null, reason: "Country could not be determined" };
  }

  if (geoipSettings.mode === GEOIP_MODES.INCLUDE) {
    if (countries.has(code)) {
      return {
        matched: true,
        action: RULE_ACTIONS.PROXY,
        proxyId: geoipSettings.proxyId || "",
        reason: `GeoIP country ${code} is in proxy include list`,
      };
    }
    return {
      matched: false,
      action: RULE_ACTIONS.DIRECT,
      reason: `GeoIP country ${code} is not in proxy include list`,
    };
  }

  if (geoipSettings.mode === GEOIP_MODES.EXCLUDE) {
    if (countries.has(code)) {
      return {
        matched: false,
        action: RULE_ACTIONS.DIRECT,
        reason: `GeoIP country ${code} is in direct exclude list`,
      };
    }
    return {
      matched: true,
      action: RULE_ACTIONS.PROXY,
      proxyId: geoipSettings.proxyId || "",
      reason: `GeoIP country ${code} is outside exclude list`,
    };
  }

  return { matched: false, action: RULE_ACTIONS.DIRECT, reason: "No GeoIP rule matched" };
}

export function resolveProxyProfile(settings, preferredProxyId) {
  const proxies = Array.isArray(settings?.proxies) ? settings.proxies : [];
  if (proxies.length === 0) return null;

  if (preferredProxyId) {
    const found = proxies.find((p) => p.id === preferredProxyId);
    if (found) return found;
  }

  if (settings?.defaultProxyId) {
    const def = proxies.find((p) => p.id === settings.defaultProxyId);
    if (def) return def;
  }

  return proxies[0];
}

/**
 * Converts a proxy profile into a Firefox `browser.proxy.ProxyInfo` object.
 * - HTTP proxy: `type: "http"`, with optional `proxyAuthorizationHeader` for Basic auth.
 * - SOCKS5 proxy: `type: "socks"`, with `proxyDNS` and optional `username`/`password`.
 */
export function buildFirefoxProxyInfo(proxyProfile) {
  if (!proxyProfile || !proxyProfile.host) {
    return DIRECT_PROXY_INFO;
  }

  const host = String(proxyProfile.host).trim();
  const port = Number(proxyProfile.port);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    return DIRECT_PROXY_INFO;
  }

  const protocol = String(proxyProfile.protocol || "").toLowerCase();

  if (protocol === PROXY_PROTOCOLS.SOCKS5 || protocol === "socks") {
    const info = {
      type: "socks",
      host,
      port,
      proxyDNS: proxyProfile.proxyDNS !== false,
    };
    if (proxyProfile.username) {
      info.username = String(proxyProfile.username);
      if (proxyProfile.password) {
        info.password = String(proxyProfile.password);
      }
    }
    return info;
  }

  // HTTP proxy
  const info = {
    type: "http",
    host,
    port,
  };
  if (proxyProfile.username) {
    info.proxyAuthorizationHeader = encodeBasicAuth(
      String(proxyProfile.username),
      String(proxyProfile.password || "")
    );
  }
  return info;
}

export function formatProxyLabel(proxyProfile) {
  if (!proxyProfile) return "Direct";
  const proto = proxyProfile.protocol === PROXY_PROTOCOLS.SOCKS5 ? "SOCKS5" : "HTTP";
  return `${proxyProfile.name || proto} (${proto} ${proxyProfile.host}:${proxyProfile.port})`;
}

/**
 * Evaluates the proxy routing decision for a tab's main host.
 */
export async function evaluateHostDecision({
  hostname,
  settings,
  resolveGeoIp,
  manualOverride = null,
}) {
  const host = normalizeHostname(hostname);
  const timestamp = Date.now();

  const makeResult = ({
    action,
    proxyId = "",
    reason,
    matchedRule = null,
    geo = null,
    isManualOverride = false,
  }) => {
    if (action === RULE_ACTIONS.PROXY) {
      const proxyProfile = resolveProxyProfile(settings, proxyId);
      const proxyInfo = buildFirefoxProxyInfo(proxyProfile);
      if (proxyInfo.type === "direct") {
        return {
          hostname: host,
          action: RULE_ACTIONS.DIRECT,
          proxyProfile: null,
          proxyInfo: DIRECT_PROXY_INFO,
          reason: `${reason} (no valid proxy profile configured)`,
          matchedRule,
          geo,
          isManualOverride,
          timestamp,
        };
      }
      return {
        hostname: host,
        action: RULE_ACTIONS.PROXY,
        proxyProfile,
        proxyInfo,
        reason,
        matchedRule,
        geo,
        isManualOverride,
        timestamp,
      };
    }

    return {
      hostname: host,
      action: RULE_ACTIONS.DIRECT,
      proxyProfile: null,
      proxyInfo: DIRECT_PROXY_INFO,
      reason,
      matchedRule,
      geo,
      isManualOverride,
      timestamp,
    };
  };

  if (!host) {
    return makeResult({
      action: RULE_ACTIONS.DIRECT,
      reason: "Non-proxyable or internal URL",
    });
  }

  // 1. Global enabled toggle
  if (!settings?.enabled) {
    return makeResult({
      action: RULE_ACTIONS.DIRECT,
      reason: "Extension is paused",
    });
  }

  // 2. Per-tab manual override (from popup)
  if (manualOverride && (manualOverride.action === RULE_ACTIONS.PROXY || manualOverride.action === RULE_ACTIONS.DIRECT)) {
    return makeResult({
      action: manualOverride.action,
      proxyId: manualOverride.proxyId || "",
      reason:
        manualOverride.action === RULE_ACTIONS.PROXY
          ? "Manual tab override: Force Proxy"
          : "Manual tab override: Force Direct",
      isManualOverride: true,
    });
  }

  // 3. Domain rules take priority over GeoIP and can even match private/internal hostnames if user explicitly adds one
  const matchedDomainRule = evaluateDomainRules(host, settings.domainRules);
  if (matchedDomainRule) {
    return makeResult({
      action: matchedDomainRule.action === RULE_ACTIONS.PROXY ? RULE_ACTIONS.PROXY : RULE_ACTIONS.DIRECT,
      proxyId: matchedDomainRule.proxyId || "",
      reason: `Matched domain rule "${matchedDomainRule.pattern}" → ${matchedDomainRule.action.toUpperCase()}`,
      matchedRule: { type: "domain", pattern: matchedDomainRule.pattern, action: matchedDomainRule.action },
    });
  }

  // 4. Bypass localhost / private networks by default
  if (settings.bypassPrivateNetworks !== false && isLocalHostname(host)) {
    return makeResult({
      action: RULE_ACTIONS.DIRECT,
      reason: "Local/private host bypassed",
      geo: { ip: isPrivateIp(host) ? host : null, countryCode: "LOCAL", countryName: "Local Network", source: "local" },
    });
  }

  // 5. GeoIP rules
  const geoMode = settings.geoip?.mode || GEOIP_MODES.DISABLED;
  if (geoMode === GEOIP_MODES.DISABLED) {
    return makeResult({
      action: RULE_ACTIONS.DIRECT,
      reason: "No domain rule matched (GeoIP disabled)",
    });
  }

  // Optimization: if INCLUDE mode has no countries configured, nothing can match
  if (geoMode === GEOIP_MODES.INCLUDE && (!settings.geoip?.countries || settings.geoip.countries.length === 0)) {
    return makeResult({
      action: RULE_ACTIONS.DIRECT,
      reason: "No countries configured in GeoIP include list",
    });
  }

  let geo = null;
  try {
    geo = typeof resolveGeoIp === "function" ? await resolveGeoIp(host, settings) : null;
  } catch (err) {
    geo = { error: err?.message || "GeoIP lookup failed" };
  }

  // If resolved IP turned out to be a private/local IP (e.g. intranet domain via local DNS)
  if (geo?.isPrivate && settings.bypassPrivateNetworks !== false) {
    return makeResult({
      action: RULE_ACTIONS.DIRECT,
      reason: `Resolved to private IP (${geo.ip}) — bypassed`,
      geo,
    });
  }

  // Lookup failed or returned no country code -> apply failure fallback
  if (!geo || !geo.countryCode || geo.isPrivate) {
    const fallbackAction =
      settings.lookupFailureAction === LOOKUP_FAILURE_ACTIONS.PROXY
        ? RULE_ACTIONS.PROXY
        : RULE_ACTIONS.DIRECT;
    const errorDetail = geo?.error ? ` (${geo.error})` : "";
    return makeResult({
      action: fallbackAction,
      proxyId: settings.geoip?.proxyId || "",
      reason: `GeoIP lookup unavailable${errorDetail} → fallback ${fallbackAction.toUpperCase()}`,
      geo,
    });
  }

  const geoEval = evaluateGeoIpRules(geo, settings.geoip);
  return makeResult({
    action: geoEval.action || RULE_ACTIONS.DIRECT,
    proxyId: geoEval.proxyId || "",
    reason: geoEval.reason,
    matchedRule: geoEval.matched
      ? { type: "geoip", mode: geoMode, countryCode: geo.countryCode }
      : null,
    geo,
  });
}

const PROXYABLE_PROTOCOLS = new Set(["http:", "https:", "ws:", "wss:", "ftp:"]);

export function normalizeHostname(host) {
  if (typeof host !== "string") return "";
  let cleaned = host.trim().toLowerCase();
  if (cleaned.startsWith("[") && cleaned.endsWith("]")) {
    cleaned = cleaned.slice(1, -1);
  }
  while (cleaned.endsWith(".")) {
    cleaned = cleaned.slice(0, -1);
  }
  return cleaned;
}

export function extractHostname(url) {
  if (typeof url !== "string" || !url) return null;
  try {
    const parsed = new URL(url);
    if (!PROXYABLE_PROTOCOLS.has(parsed.protocol)) {
      return null;
    }
    const host = normalizeHostname(parsed.hostname);
    return host || null;
  } catch {
    return null;
  }
}

export function parseIPv4(ip) {
  if (typeof ip !== "string") return null;
  const parts = ip.trim().split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith("0")) return null;
    const num = Number(part);
    if (num < 0 || num > 255) return null;
    value = (value * 256) + num;
  }
  return value >>> 0;
}

export function isIPv4(ip) {
  return parseIPv4(ip) !== null;
}

export function parseIPv6(rawIp) {
  if (typeof rawIp !== "string") return null;
  let ip = rawIp.trim().toLowerCase();
  if (ip.startsWith("[") && ip.endsWith("]")) {
    ip = ip.slice(1, -1);
  }
  // Strip zone index (e.g. fe80::1%eth0)
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) {
    ip = ip.slice(0, zoneIdx);
  }
  if (!ip.includes(":")) return null;

  // Handle embedded IPv4 suffix (e.g., ::ffff:192.0.2.128)
  const lastColon = ip.lastIndexOf(":");
  const tail = ip.slice(lastColon + 1);
  if (tail.includes(".")) {
    const ipv4 = parseIPv4(tail);
    if (ipv4 === null) return null;
    const high = ((ipv4 >>> 16) & 0xffff).toString(16);
    const low = (ipv4 & 0xffff).toString(16);
    ip = `${ip.slice(0, lastColon)}:${high}:${low}`;
  }

  const doubleColonParts = ip.split("::");
  if (doubleColonParts.length > 2) return null;

  let groups;
  if (doubleColonParts.length === 2) {
    const left = doubleColonParts[0] ? doubleColonParts[0].split(":") : [];
    const right = doubleColonParts[1] ? doubleColonParts[1].split(":") : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...Array(missing).fill("0"), ...right];
  } else {
    groups = ip.split(":");
    if (groups.length !== 8) return null;
  }

  let result = 0n;
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    result = (result << 16n) | BigInt(parseInt(group, 16));
  }
  return result;
}

export function isIPv6(ip) {
  return parseIPv6(ip) !== null;
}

export function getIpVersion(host) {
  const cleaned = normalizeHostname(host);
  if (!cleaned) return 0;
  if (isIPv4(cleaned)) return 4;
  if (isIPv6(cleaned)) return 6;
  return 0;
}

function makeIPv4Mask(prefix) {
  if (prefix === 0) return 0;
  return (~0 << (32 - prefix)) >>> 0;
}

function makeIPv6Mask(prefix) {
  if (prefix === 0) return 0n;
  const full = (1n << 128n) - 1n;
  return (full << BigInt(128 - prefix)) & full;
}

export function parseCidr(cidrStr) {
  if (typeof cidrStr !== "string") return null;
  const trimmed = cidrStr.trim();
  if (!trimmed) return null;

  const slashIdx = trimmed.indexOf("/");
  const ipPart = slashIdx === -1 ? trimmed : trimmed.slice(0, slashIdx).trim();
  const prefixPart = slashIdx === -1 ? null : trimmed.slice(slashIdx + 1).trim();

  const v4 = parseIPv4(ipPart);
  if (v4 !== null) {
    const prefix = prefixPart === null ? 32 : Number(prefixPart);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
    const mask = makeIPv4Mask(prefix);
    return { version: 4, network: (v4 & mask) >>> 0, mask, prefix };
  }

  const v6 = parseIPv6(ipPart);
  if (v6 !== null) {
    const prefix = prefixPart === null ? 128 : Number(prefixPart);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 128) return null;
    const mask = makeIPv6Mask(prefix);
    return { version: 6, network: v6 & mask, mask, prefix };
  }

  return null;
}

export function matchCidr(ip, cidrStr) {
  const parsed = typeof cidrStr === "string" ? parseCidr(cidrStr) : cidrStr;
  if (!parsed) return false;

  if (parsed.version === 4) {
    const v4 = parseIPv4(ip);
    if (v4 === null) return false;
    return ((v4 & parsed.mask) >>> 0) === parsed.network;
  }

  const v6 = parseIPv6(ip);
  if (v6 === null) return false;
  return (v6 & parsed.mask) === parsed.network;
}

const PRIVATE_V4_CIDRS = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "240.0.0.0/4",
].map(parseCidr);

const PRIVATE_V6_CIDRS = [
  "::/128",
  "::1/128",
  "fc00::/7",
  "fe80::/10",
  "ff00::/8",
  "2001:db8::/32",
].map(parseCidr);

const V4_MAPPED_PREFIX = parseCidr("::ffff:0:0/96");

export function isPrivateIp(ip) {
  const cleaned = normalizeHostname(ip);
  if (!cleaned) return false;

  const v4 = parseIPv4(cleaned);
  if (v4 !== null) {
    return PRIVATE_V4_CIDRS.some((cidr) => ((v4 & cidr.mask) >>> 0) === cidr.network);
  }

  const v6 = parseIPv6(cleaned);
  if (v6 !== null) {
    // Check IPv4-mapped IPv6 address (::ffff:a.b.c.d)
    if ((v6 & V4_MAPPED_PREFIX.mask) === V4_MAPPED_PREFIX.network) {
      const embeddedV4 = Number(v6 & 0xffffffffn) >>> 0;
      return PRIVATE_V4_CIDRS.some((cidr) => ((embeddedV4 & cidr.mask) >>> 0) === cidr.network);
    }
    return PRIVATE_V6_CIDRS.some((cidr) => (v6 & cidr.mask) === cidr.network);
  }

  return false;
}

export function isLocalHostname(hostname) {
  const cleaned = normalizeHostname(hostname);
  if (!cleaned) return true;
  if (
    cleaned === "localhost" ||
    cleaned.endsWith(".localhost") ||
    cleaned.endsWith(".local") ||
    cleaned.endsWith(".internal") ||
    cleaned.endsWith(".lan")
  ) {
    return true;
  }
  return isPrivateIp(cleaned);
}

/**
 * Finds the most specific (longest prefix) local CIDR override matching `ip`.
 */
export function findMatchingLocalCidr(ip, localCidrs) {
  if (!ip || !Array.isArray(localCidrs) || localCidrs.length === 0) {
    return null;
  }

  let bestMatch = null;
  let bestPrefix = -1;

  for (const entry of localCidrs) {
    if (!entry || !entry.cidr || !entry.countryCode) continue;
    const parsed = parseCidr(entry.cidr);
    if (!parsed) continue;
    if (matchCidr(ip, parsed) && parsed.prefix > bestPrefix) {
      bestPrefix = parsed.prefix;
      bestMatch = {
        ...entry,
        countryCode: String(entry.countryCode).trim().toUpperCase(),
      };
    }
  }

  return bestMatch;
}

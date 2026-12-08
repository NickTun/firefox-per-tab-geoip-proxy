export const STORAGE_KEY = "geoipProxySettings";
export const GEOIP_CACHE_STORAGE_KEY = "geoipLookupCache";

export const PROXY_PROTOCOLS = Object.freeze({
  HTTP: "http",
  SOCKS5: "socks5",
});

export const GEOIP_MODES = Object.freeze({
  INCLUDE: "include", // Proxy tabs whose main host is in the selected countries
  EXCLUDE: "exclude", // Proxy tabs whose main host is NOT in the selected countries
  DISABLED: "disabled", // Domain rules only
});

export const RULE_ACTIONS = Object.freeze({
  PROXY: "proxy",
  DIRECT: "direct",
});

export const LOOKUP_FAILURE_ACTIONS = Object.freeze({
  DIRECT: "direct",
  PROXY: "proxy",
});

export const GEOIP_PROVIDERS = Object.freeze({
  AUTO: "auto", // Local downloaded DB (if installed) -> ipwho.is -> ipapi.co -> ip-api.com
  LOCAL_DB: "local-db", // Downloaded offline GeoIP database only (never makes online API calls)
  IPWHOIS: "ipwho.is",
  IPAPI_CO: "ipapi.co",
  IP_API_COM: "ip-api.com",
  CUSTOM: "custom",
  OFFLINE_ONLY: "offline", // Downloaded DB + Local CIDR overrides only
});

export const OFFLINE_DB_PRESETS = Object.freeze({
  "asn-country": {
    id: "asn-country",
    name: "ASN Country (Compact — ~3.5 MB IPv4 / ~3.8 MB IPv6)",
    description: "Fastest & smallest global GeoIP database (CC0 via jsDelivr).",
    ipv4Url: "https://cdn.jsdelivr.net/npm/@ip-location-db/asn-country/asn-country-ipv4-num.csv",
    ipv6Url: "https://cdn.jsdelivr.net/npm/@ip-location-db/asn-country/asn-country-ipv6.csv",
  },
  "geo-whois-asn-country": {
    id: "geo-whois-asn-country",
    name: "Geo-Whois-ASN Country (Recommended — ~8.2 MB IPv4 / ~12.6 MB IPv6)",
    description: "High-accuracy merged WHOIS + ASN + Geo dataset (CC0 via jsDelivr).",
    ipv4Url:
      "https://cdn.jsdelivr.net/npm/@ip-location-db/geo-whois-asn-country/geo-whois-asn-country-ipv4-num.csv",
    ipv6Url:
      "https://cdn.jsdelivr.net/npm/@ip-location-db/geo-whois-asn-country/geo-whois-asn-country-ipv6.csv",
  },
  "dbip-country": {
    id: "dbip-country",
    name: "DB-IP Country Lite (~8.7 MB IPv4 / ~20 MB IPv6)",
    description: "DB-IP Lite country dataset (CC BY 4.0 via jsDelivr).",
    ipv4Url: "https://cdn.jsdelivr.net/npm/@ip-location-db/dbip-country/dbip-country-ipv4-num.csv",
    ipv6Url: "https://cdn.jsdelivr.net/npm/@ip-location-db/dbip-country/dbip-country-ipv6.csv",
  },
});

export const DEFAULT_PROXY_PROFILES = [
  {
    id: "local-socks5",
    name: "Local SOCKS5",
    protocol: PROXY_PROTOCOLS.SOCKS5,
    host: "127.0.0.1",
    port: 1080,
    proxyDNS: true,
    username: "",
    password: "",
  },
  {
    id: "local-http",
    name: "Local HTTP",
    protocol: PROXY_PROTOCOLS.HTTP,
    host: "127.0.0.1",
    port: 8080,
    proxyDNS: false,
    username: "",
    password: "",
  },
];

export const DEFAULT_SETTINGS = {
  version: 1,
  enabled: true,
  defaultProxyId: "local-socks5",
  proxies: DEFAULT_PROXY_PROFILES,
  bypassPrivateNetworks: true,
  lookupFailureAction: LOOKUP_FAILURE_ACTIONS.DIRECT,
  geoip: {
    mode: GEOIP_MODES.INCLUDE,
    countries: [],
    proxyId: "", // Empty string means use defaultProxyId
    provider: GEOIP_PROVIDERS.AUTO,
    customEndpoint: "", // e.g. http://127.0.0.1:8088/geoip/{ip}
    customCountryField: "country_code", // Dot path in JSON response
    cacheTtlMinutes: 1440, // 24 hours
    lookupTimeoutMs: 4000,
    localCidrs: [
      // Example: { cidr: "1.2.3.0/24", countryCode: "US", note: "Office" }
    ],
  },
  domainRules: [
    // Example: { id: "r1", pattern: "*.example.com", action: "proxy", proxyId: "", enabled: true }
  ],
};

// Common ISO 3166-1 alpha-2 countries for UI pickers & display names
export const COUNTRY_NAMES = Object.freeze({
  AE: "United Arab Emirates",
  AR: "Argentina",
  AT: "Austria",
  AU: "Australia",
  BE: "Belgium",
  BG: "Bulgaria",
  BR: "Brazil",
  BY: "Belarus",
  CA: "Canada",
  CH: "Switzerland",
  CL: "Chile",
  CN: "China",
  CO: "Colombia",
  CZ: "Czechia",
  DE: "Germany",
  DK: "Denmark",
  EE: "Estonia",
  EG: "Egypt",
  ES: "Spain",
  FI: "Finland",
  FR: "France",
  GB: "United Kingdom",
  GR: "Greece",
  HK: "Hong Kong",
  HR: "Croatia",
  HU: "Hungary",
  ID: "Indonesia",
  IE: "Ireland",
  IL: "Israel",
  IN: "India",
  IR: "Iran",
  IS: "Iceland",
  IT: "Italy",
  JP: "Japan",
  KR: "South Korea",
  KZ: "Kazakhstan",
  LT: "Lithuania",
  LU: "Luxembourg",
  LV: "Latvia",
  MD: "Moldova",
  MX: "Mexico",
  MY: "Malaysia",
  NL: "Netherlands",
  NO: "Norway",
  NZ: "New Zealand",
  PH: "Philippines",
  PK: "Pakistan",
  PL: "Poland",
  PT: "Portugal",
  RO: "Romania",
  RS: "Serbia",
  RU: "Russia",
  SA: "Saudi Arabia",
  SE: "Sweden",
  SG: "Singapore",
  SI: "Slovenia",
  SK: "Slovakia",
  TH: "Thailand",
  TR: "Turkey",
  TW: "Taiwan",
  UA: "Ukraine",
  US: "United States",
  VN: "Vietnam",
  ZA: "South Africa",
});

export function countryCodeToFlag(code) {
  if (!code || typeof code !== "string" || !/^[A-Za-z]{2}$/.test(code)) {
    return "";
  }
  const upper = code.toUpperCase();
  return String.fromCodePoint(
    0x1f1e6 + upper.charCodeAt(0) - 65,
    0x1f1e6 + upper.charCodeAt(1) - 65
  );
}

export function getCountryName(code) {
  if (!code || typeof code !== "string") return "";
  const upper = code.toUpperCase();
  if (COUNTRY_NAMES[upper]) return COUNTRY_NAMES[upper];
  try {
    if (typeof Intl !== "undefined" && typeof Intl.DisplayNames === "function") {
      const display = new Intl.DisplayNames(["en"], { type: "region" });
      return display.of(upper) || upper;
    }
  } catch {
    // ignore
  }
  return upper;
}

import { OFFLINE_DB_PRESETS, getCountryName } from "./constants.js";
import { parseCidr, parseIPv4, parseIPv6 } from "./ip-utils.js";

const IDB_NAME = "per-tab-geoip-proxy-offline-db";
const IDB_VERSION = 1;
const IDB_STORE = "databases";
const ACTIVE_KEY = "active";

const MASK_64 = (1n << 64n) - 1n;
const V4_MAPPED_MASK = ((1n << 96n) - 1n) << 32n;
const V4_MAPPED_PREFIX = 0xffffn << 32n;

export function encodeCountryCode(code) {
  if (!code || typeof code !== "string" || code.length !== 2) return 0;
  const c0 = code.charCodeAt(0);
  const c1 = code.charCodeAt(1);
  if (c0 < 65 || c0 > 90 || c1 < 65 || c1 > 90) return 0;
  return (c0 << 8) | c1;
}

export function decodeCountryCode(encoded) {
  if (!encoded || encoded <= 0) return null;
  return String.fromCharCode((encoded >>> 8) & 0xff, encoded & 0xff);
}

function stripQuotes(s) {
  const trimmed = s.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseNumericIPv4(str) {
  if (!/^\d{1,10}$/.test(str)) return null;
  const num = Number(str);
  if (!Number.isInteger(num) || num < 0 || num > 0xffffffff) return null;
  return num >>> 0;
}

function compareV6Pair(aHi, aLo, bHi, bLo) {
  if (aHi < bHi) return -1;
  if (aHi > bHi) return 1;
  if (aLo < bLo) return -1;
  if (aLo > bLo) return 1;
  return 0;
}

/**
 * Parses a GeoIP CSV/CIDR text into sorted, compact TypedArray tables for IPv4 and IPv6.
 * Supported line formats:
 *   1. Numeric IPv4 range: `16777216,16777471,AU`
 *   2. Dotted IPv4 range:  `1.0.0.0,1.0.0.255,AU`
 *   3. IPv6 range:         `2001:2::,2001:2::ffff:ffff:ffff:ffff:ffff,JP`
 *   4. IPv4/IPv6 CIDR:     `1.0.0.0/24,AU` or `2001:200::/32,JP`
 */
export function parseGeoIpCsv(text) {
  if (typeof text !== "string" || !text.trim()) {
    return {
      v4: { starts: new Uint32Array(0), ends: new Uint32Array(0), codes: new Uint16Array(0) },
      v6: {
        startHi: new BigUint64Array(0),
        startLo: new BigUint64Array(0),
        endHi: new BigUint64Array(0),
        endLo: new BigUint64Array(0),
        codes: new Uint16Array(0),
      },
    };
  }

  const v4Starts = [];
  const v4Ends = [];
  const v4Codes = [];
  let v4Sorted = true;
  let prevV4Start = -1;

  const v6StartHi = [];
  const v6StartLo = [];
  const v6EndHi = [];
  const v6EndLo = [];
  const v6Codes = [];
  let v6Sorted = true;
  let prevV6Hi = 0n;
  let prevV6Lo = 0n;
  let hasPrevV6 = false;

  const len = text.length;
  let lineStart = 0;

  while (lineStart < len) {
    let lineEnd = text.indexOf("\n", lineStart);
    if (lineEnd === -1) lineEnd = len;

    let rawLine = text.slice(lineStart, lineEnd);
    lineStart = lineEnd + 1;

    if (rawLine.endsWith("\r")) rawLine = rawLine.slice(0, -1);
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    // Fast comma split (only need first 3 columns)
    const c1 = trimmed.indexOf(",");
    if (c1 === -1) continue;
    const col0 = stripQuotes(trimmed.slice(0, c1));
    const c2 = trimmed.indexOf(",", c1 + 1);

    if (c2 === -1) {
      // 2-column format: CIDR,CC
      const cc = stripQuotes(trimmed.slice(c1 + 1)).toUpperCase();
      const codeNum = encodeCountryCode(cc);
      if (!codeNum) continue;

      const cidr = parseCidr(col0);
      if (!cidr) continue;

      if (cidr.version === 4) {
        const start = cidr.network >>> 0;
        const hostMask = cidr.prefix === 32 ? 0 : (~cidr.mask) >>> 0;
        const end = (start | hostMask) >>> 0;
        if (start < prevV4Start) v4Sorted = false;
        prevV4Start = start;
        v4Starts.push(start);
        v4Ends.push(end);
        v4Codes.push(codeNum);
      } else {
        const start = cidr.network;
        const hostMask = cidr.prefix === 128 ? 0n : ((1n << BigInt(128 - cidr.prefix)) - 1n);
        const end = start | hostMask;
        const sHi = start >> 64n;
        const sLo = start & MASK_64;
        const eHi = end >> 64n;
        const eLo = end & MASK_64;
        if (hasPrevV6 && compareV6Pair(sHi, sLo, prevV6Hi, prevV6Lo) < 0) v6Sorted = false;
        prevV6Hi = sHi;
        prevV6Lo = sLo;
        hasPrevV6 = true;
        v6StartHi.push(sHi);
        v6StartLo.push(sLo);
        v6EndHi.push(eHi);
        v6EndLo.push(eLo);
        v6Codes.push(codeNum);
      }
      continue;
    }

    const col1 = stripQuotes(trimmed.slice(c1 + 1, c2));
    const c3 = trimmed.indexOf(",", c2 + 1);
    const col2 = stripQuotes(c3 === -1 ? trimmed.slice(c2 + 1) : trimmed.slice(c2 + 1, c3));

    // Check if col0 is a CIDR with extra trailing columns (e.g. `1.0.0.0/24,AU,extra`)
    if (col0.includes("/")) {
      const cc = col1.toUpperCase();
      const codeNum = encodeCountryCode(cc);
      if (!codeNum) continue;
      const cidr = parseCidr(col0);
      if (!cidr) continue;

      if (cidr.version === 4) {
        const start = cidr.network >>> 0;
        const hostMask = cidr.prefix === 32 ? 0 : (~cidr.mask) >>> 0;
        const end = (start | hostMask) >>> 0;
        if (start < prevV4Start) v4Sorted = false;
        prevV4Start = start;
        v4Starts.push(start);
        v4Ends.push(end);
        v4Codes.push(codeNum);
      } else {
        const start = cidr.network;
        const hostMask = cidr.prefix === 128 ? 0n : ((1n << BigInt(128 - cidr.prefix)) - 1n);
        const end = start | hostMask;
        const sHi = start >> 64n;
        const sLo = start & MASK_64;
        const eHi = end >> 64n;
        const eLo = end & MASK_64;
        if (hasPrevV6 && compareV6Pair(sHi, sLo, prevV6Hi, prevV6Lo) < 0) v6Sorted = false;
        prevV6Hi = sHi;
        prevV6Lo = sLo;
        hasPrevV6 = true;
        v6StartHi.push(sHi);
        v6StartLo.push(sLo);
        v6EndHi.push(eHi);
        v6EndLo.push(eLo);
        v6Codes.push(codeNum);
      }
      continue;
    }

    // 3-column range format: start,end,CC
    const codeNum = encodeCountryCode(col2.toUpperCase());
    if (!codeNum) continue;

    // Fast path: numeric IPv4 range (e.g. 16777216,16777471,AU)
    const numStart = parseNumericIPv4(col0);
    if (numStart !== null) {
      const numEnd = parseNumericIPv4(col1);
      if (numEnd === null || numEnd < numStart) continue;
      if (numStart < prevV4Start) v4Sorted = false;
      prevV4Start = numStart;
      v4Starts.push(numStart);
      v4Ends.push(numEnd);
      v4Codes.push(codeNum);
      continue;
    }

    // Dotted IPv4 range
    const v4s = parseIPv4(col0);
    if (v4s !== null) {
      const v4e = parseIPv4(col1);
      if (v4e === null || v4e < v4s) continue;
      if (v4s < prevV4Start) v4Sorted = false;
      prevV4Start = v4s;
      v4Starts.push(v4s);
      v4Ends.push(v4e);
      v4Codes.push(codeNum);
      continue;
    }

    // IPv6 range
    const v6s = parseIPv6(col0);
    if (v6s !== null) {
      const v6e = parseIPv6(col1);
      if (v6e === null || v6e < v6s) continue;
      const sHi = v6s >> 64n;
      const sLo = v6s & MASK_64;
      const eHi = v6e >> 64n;
      const eLo = v6e & MASK_64;
      if (hasPrevV6 && compareV6Pair(sHi, sLo, prevV6Hi, prevV6Lo) < 0) v6Sorted = false;
      prevV6Hi = sHi;
      prevV6Lo = sLo;
      hasPrevV6 = true;
      v6StartHi.push(sHi);
      v6StartLo.push(sLo);
      v6EndHi.push(eHi);
      v6EndLo.push(eLo);
      v6Codes.push(codeNum);
    }
  }

  // Pack IPv4 TypedArrays (sort only if input was unsorted)
  let packedV4;
  if (v4Sorted) {
    packedV4 = {
      starts: Uint32Array.from(v4Starts),
      ends: Uint32Array.from(v4Ends),
      codes: Uint16Array.from(v4Codes),
    };
  } else {
    const order = Array.from({ length: v4Starts.length }, (_, i) => i);
    order.sort((a, b) => v4Starts[a] - v4Starts[b]);
    const starts = new Uint32Array(order.length);
    const ends = new Uint32Array(order.length);
    const codes = new Uint16Array(order.length);
    for (let i = 0; i < order.length; i += 1) {
      const idx = order[i];
      starts[i] = v4Starts[idx];
      ends[i] = v4Ends[idx];
      codes[i] = v4Codes[idx];
    }
    packedV4 = { starts, ends, codes };
  }

  // Pack IPv6 TypedArrays (sort only if input was unsorted)
  let packedV6;
  if (v6Sorted) {
    packedV6 = {
      startHi: BigUint64Array.from(v6StartHi),
      startLo: BigUint64Array.from(v6StartLo),
      endHi: BigUint64Array.from(v6EndHi),
      endLo: BigUint64Array.from(v6EndLo),
      codes: Uint16Array.from(v6Codes),
    };
  } else {
    const order = Array.from({ length: v6StartHi.length }, (_, i) => i);
    order.sort((a, b) =>
      compareV6Pair(v6StartHi[a], v6StartLo[a], v6StartHi[b], v6StartLo[b])
    );
    const startHi = new BigUint64Array(order.length);
    const startLo = new BigUint64Array(order.length);
    const endHi = new BigUint64Array(order.length);
    const endLo = new BigUint64Array(order.length);
    const codes = new Uint16Array(order.length);
    for (let i = 0; i < order.length; i += 1) {
      const idx = order[i];
      startHi[i] = v6StartHi[idx];
      startLo[i] = v6StartLo[idx];
      endHi[i] = v6EndHi[idx];
      endLo[i] = v6EndLo[idx];
      codes[i] = v6Codes[idx];
    }
    packedV6 = { startHi, startLo, endHi, endLo, codes };
  }

  return { v4: packedV4, v6: packedV6 };
}

function mergeParsedTables(a, b) {
  if (!a) return b;
  if (!b) return a;

  const mergeV4 = (t1, t2) => {
    if (!t1 || t1.starts.length === 0) return t2;
    if (!t2 || t2.starts.length === 0) return t1;
    const n1 = t1.starts.length;
    const n2 = t2.starts.length;
    const total = n1 + n2;
    const starts = new Uint32Array(total);
    const ends = new Uint32Array(total);
    const codes = new Uint16Array(total);
    // Two-pointer sorted merge
    let i = 0;
    let j = 0;
    let k = 0;
    while (i < n1 && j < n2) {
      if (t1.starts[i] <= t2.starts[j]) {
        starts[k] = t1.starts[i];
        ends[k] = t1.ends[i];
        codes[k] = t1.codes[i];
        i += 1;
      } else {
        starts[k] = t2.starts[j];
        ends[k] = t2.ends[j];
        codes[k] = t2.codes[j];
        j += 1;
      }
      k += 1;
    }
    while (i < n1) {
      starts[k] = t1.starts[i];
      ends[k] = t1.ends[i];
      codes[k] = t1.codes[i];
      i += 1;
      k += 1;
    }
    while (j < n2) {
      starts[k] = t2.starts[j];
      ends[k] = t2.ends[j];
      codes[k] = t2.codes[j];
      j += 1;
      k += 1;
    }
    return { starts, ends, codes };
  };

  const mergeV6 = (t1, t2) => {
    if (!t1 || t1.startHi.length === 0) return t2;
    if (!t2 || t2.startHi.length === 0) return t1;
    const n1 = t1.startHi.length;
    const n2 = t2.startHi.length;
    const total = n1 + n2;
    const startHi = new BigUint64Array(total);
    const startLo = new BigUint64Array(total);
    const endHi = new BigUint64Array(total);
    const endLo = new BigUint64Array(total);
    const codes = new Uint16Array(total);
    let i = 0;
    let j = 0;
    let k = 0;
    while (i < n1 && j < n2) {
      if (compareV6Pair(t1.startHi[i], t1.startLo[i], t2.startHi[j], t2.startLo[j]) <= 0) {
        startHi[k] = t1.startHi[i];
        startLo[k] = t1.startLo[i];
        endHi[k] = t1.endHi[i];
        endLo[k] = t1.endLo[i];
        codes[k] = t1.codes[i];
        i += 1;
      } else {
        startHi[k] = t2.startHi[j];
        startLo[k] = t2.startLo[j];
        endHi[k] = t2.endHi[j];
        endLo[k] = t2.endLo[j];
        codes[k] = t2.codes[j];
        j += 1;
      }
      k += 1;
    }
    while (i < n1) {
      startHi[k] = t1.startHi[i];
      startLo[k] = t1.startLo[i];
      endHi[k] = t1.endHi[i];
      endLo[k] = t1.endLo[i];
      codes[k] = t1.codes[i];
      i += 1;
      k += 1;
    }
    while (j < n2) {
      startHi[k] = t2.startHi[j];
      startLo[k] = t2.startLo[j];
      endHi[k] = t2.endHi[j];
      endLo[k] = t2.endLo[j];
      codes[k] = t2.codes[j];
      j += 1;
      k += 1;
    }
    return { startHi, startLo, endHi, endLo, codes };
  };

  return {
    v4: mergeV4(a.v4, b.v4),
    v6: mergeV6(a.v6, b.v6),
  };
}

function binarySearchV4(v4, ipNum) {
  if (!v4 || !v4.starts || v4.starts.length === 0) return null;
  let lo = 0;
  let hi = v4.starts.length - 1;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const start = v4.starts[mid];
    if (ipNum < start) {
      hi = mid - 1;
    } else if (ipNum > v4.ends[mid]) {
      lo = mid + 1;
    } else {
      return decodeCountryCode(v4.codes[mid]);
    }
  }
  return null;
}

function binarySearchV6(v6, targetHi, targetLo) {
  if (!v6 || !v6.startHi || v6.startHi.length === 0) return null;
  let lo = 0;
  let hi = v6.startHi.length - 1;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (compareV6Pair(targetHi, targetLo, v6.startHi[mid], v6.startLo[mid]) < 0) {
      hi = mid - 1;
    } else if (compareV6Pair(targetHi, targetLo, v6.endHi[mid], v6.endLo[mid]) > 0) {
      lo = mid + 1;
    } else {
      return decodeCountryCode(v6.codes[mid]);
    }
  }
  return null;
}

export function lookupInCompiledDb(record, ip) {
  if (!record || !ip) return null;

  const v4Num = parseIPv4(ip);
  if (v4Num !== null) {
    return binarySearchV4(record.v4, v4Num);
  }

  const v6Num = parseIPv6(ip);
  if (v6Num !== null) {
    // Handle IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) against IPv4 table
    if ((v6Num & V4_MAPPED_MASK) === V4_MAPPED_PREFIX) {
      const embeddedV4 = Number(v6Num & 0xffffffffn) >>> 0;
      const mapped = binarySearchV4(record.v4, embeddedV4);
      if (mapped) return mapped;
    }
    return binarySearchV6(record.v6, v6Num >> 64n, v6Num & MASK_64);
  }

  return null;
}

function computeByteSize(v4, v6) {
  const v4Bytes =
    (v4?.starts?.byteLength || 0) +
    (v4?.ends?.byteLength || 0) +
    (v4?.codes?.byteLength || 0);
  const v6Bytes =
    (v6?.startHi?.byteLength || 0) +
    (v6?.startLo?.byteLength || 0) +
    (v6?.endHi?.byteLength || 0) +
    (v6?.endLo?.byteLength || 0) +
    (v6?.codes?.byteLength || 0);
  return v4Bytes + v6Bytes;
}

async function fetchTextMaybeGzip(url, fetchImpl) {
  const response = await fetchImpl(url, {
    method: "GET",
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} downloading ${url}`);
  }

  const contentType = (response.headers?.get?.("content-type") || "").toLowerCase();
  const looksGzip =
    url.toLowerCase().endsWith(".gz") ||
    contentType.includes("gzip") ||
    contentType.includes("x-gzip");

  if (looksGzip && response.body && typeof DecompressionStream === "function") {
    const decompressed = response.body.pipeThrough(new DecompressionStream("gzip"));
    return new Response(decompressed).text();
  }

  return response.text();
}

export function createIndexedDbStore() {
  function openDb() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        resolve(null);
        return;
      }
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("Failed to open IndexedDB"));
    });
  }

  return {
    async get() {
      const db = await openDb();
      if (!db) return null;
      return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, "readonly");
        const req = tx.objectStore(IDB_STORE).get(ACTIVE_KEY);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    },
    async set(record) {
      const db = await openDb();
      if (!db) return;
      return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(record, ACTIVE_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },
    async clear() {
      const db = await openDb();
      if (!db) return;
      return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).delete(ACTIVE_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    },
  };
}

export function createOfflineGeoIpDb({
  store = createIndexedDbStore(),
  fetchImpl = globalThis.fetch?.bind(globalThis),
  now = () => Date.now(),
} = {}) {
  let activeRecord = null;
  let initPromise = null;

  async function init() {
    if (!initPromise) {
      initPromise = (async () => {
        try {
          const loaded = await store.get();
          if (loaded && loaded.meta && (loaded.v4 || loaded.v6)) {
            activeRecord = loaded;
          }
        } catch {
          // Ignore storage read errors on startup
        }
        return getStatus();
      })();
    }
    return initPromise;
  }

  function getStatus() {
    if (!activeRecord) {
      return {
        installed: false,
        presetId: null,
        label: "",
        updatedAt: null,
        ipv4Count: 0,
        ipv6Count: 0,
        byteSize: 0,
        sources: [],
      };
    }
    const { meta, v4, v6 } = activeRecord;
    return {
      installed: (v4?.starts?.length || 0) + (v6?.startHi?.length || 0) > 0,
      presetId: meta.presetId || null,
      label: meta.label || "Local GeoIP Database",
      updatedAt: meta.updatedAt || null,
      ipv4Count: v4?.starts?.length || 0,
      ipv6Count: v6?.startHi?.length || 0,
      byteSize: computeByteSize(v4, v6),
      sources: meta.sources || [],
    };
  }

  function lookupIp(ip) {
    if (!activeRecord) return null;
    const code = lookupInCompiledDb(activeRecord, ip);
    if (!code) return null;
    return {
      ip,
      countryCode: code,
      countryName: getCountryName(code),
      region: "",
      city: "",
      isp: activeRecord.meta?.label || "Local GeoIP DB",
      source: "local-db",
    };
  }

  async function commitRecord(parsed, meta) {
    const v4Count = parsed.v4?.starts?.length || 0;
    const v6Count = parsed.v6?.startHi?.length || 0;
    if (v4Count === 0 && v6Count === 0) {
      throw new Error("No valid IPv4 or IPv6 GeoIP entries were found in the downloaded data.");
    }

    const record = {
      meta: {
        ...meta,
        updatedAt: now(),
      },
      v4: parsed.v4,
      v6: parsed.v6,
    };

    await store.set(record);
    activeRecord = record;
    return getStatus();
  }

  async function downloadUrls({ urls, presetId = null, label = "Custom GeoIP Database" }) {
    if (typeof fetchImpl !== "function") {
      throw new Error("fetch API unavailable");
    }
    const cleanUrls = (urls || []).map((u) => String(u || "").trim()).filter(Boolean);
    if (cleanUrls.length === 0) {
      throw new Error("At least one download URL is required");
    }

    let merged = null;
    for (const url of cleanUrls) {
      const text = await fetchTextMaybeGzip(url, fetchImpl);
      const parsed = parseGeoIpCsv(text);
      merged = mergeParsedTables(merged, parsed);
    }

    return commitRecord(merged, {
      presetId,
      label,
      sources: cleanUrls,
    });
  }

  async function downloadPreset(presetId, { includeIpv6 = true } = {}) {
    const preset = OFFLINE_DB_PRESETS[presetId];
    if (!preset) {
      throw new Error(`Unknown GeoIP database preset: ${presetId}`);
    }
    const urls = [preset.ipv4Url];
    if (includeIpv6 && preset.ipv6Url) {
      urls.push(preset.ipv6Url);
    }
    return downloadUrls({
      urls,
      presetId: preset.id,
      label: preset.name.split("(")[0].trim(),
    });
  }

  async function importCsvText(text, { label = "Imported CSV Database" } = {}) {
    const parsed = parseGeoIpCsv(text);
    return commitRecord(parsed, {
      presetId: "imported",
      label,
      sources: ["local-file"],
    });
  }

  async function clear() {
    activeRecord = null;
    await store.clear();
    return getStatus();
  }

  return {
    init,
    getStatus,
    lookupIp,
    downloadPreset,
    downloadUrls,
    importCsvText,
    clear,
  };
}

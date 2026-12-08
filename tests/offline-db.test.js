import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { gzipSync } from "node:zlib";
import { DEFAULT_SETTINGS, GEOIP_PROVIDERS } from "../src/shared/constants.js";
import { createGeoIpResolver } from "../src/shared/geoip.js";
import {
  createOfflineGeoIpDb,
  decodeCountryCode,
  encodeCountryCode,
  lookupInCompiledDb,
  parseGeoIpCsv,
} from "../src/shared/offline-db.js";
import { normalizeSettings } from "../src/shared/storage.js";

function createMemoryStore() {
  let value = null;
  return {
    async get() {
      return value;
    },
    async set(record) {
      value = record;
    },
    async clear() {
      value = null;
    },
  };
}

describe("offline-db", () => {
  it("encodes and decodes 2-letter country codes", () => {
    const encoded = encodeCountryCode("DE");
    assert.equal(decodeCountryCode(encoded), "DE");
    assert.equal(encodeCountryCode("invalid"), 0);
    assert.equal(decodeCountryCode(0), null);
  });

  it("parses numeric IPv4 ranges, dotted IPv4 ranges, IPv6 ranges, and CIDRs (even unsorted)", () => {
    const csv = [
      "# comment line",
      "start_ip,end_ip,country",
      // Out-of-order IPv4 entries across all 3 formats:
      "134744072,134744327,US", // 8.8.8.8 - 8.8.9.7 (numeric)
      "1.0.0.0,1.0.0.255,AU", // dotted range
      '"185.10.10.0/24","DE"', // quoted CIDR
      // IPv6 range + CIDR (out of order)
      "2606:4700::/32,US",
      "2001:200::,2001:200:ffff:ffff:ffff:ffff:ffff:ffff,JP",
    ].join("\n");

    const parsed = parseGeoIpCsv(csv);
    assert.equal(parsed.v4.starts.length, 3);
    assert.equal(parsed.v6.startHi.length, 2);

    assert.equal(lookupInCompiledDb(parsed, "1.0.0.1"), "AU");
    assert.equal(lookupInCompiledDb(parsed, "8.8.8.8"), "US");
    assert.equal(lookupInCompiledDb(parsed, "185.10.10.42"), "DE");
    assert.equal(lookupInCompiledDb(parsed, "9.9.9.9"), null);

    // IPv4-mapped IPv6 address delegates to IPv4 table
    assert.equal(lookupInCompiledDb(parsed, "::ffff:185.10.10.42"), "DE");

    // IPv6 lookups
    assert.equal(lookupInCompiledDb(parsed, "2001:200::1234"), "JP");
    assert.equal(lookupInCompiledDb(parsed, "2606:4700:4700::1111"), "US");
    assert.equal(lookupInCompiledDb(parsed, "2a00:1450::1"), null);
  });

  it("downloads preset CSVs (IPv4 + IPv6), persists to store, and reloads cleanly", async () => {
    const store = createMemoryStore();
    const fetchedUrls = [];
    const fetchImpl = async (url) => {
      fetchedUrls.push(url);
      if (url.includes("ipv4")) {
        return {
          ok: true,
          headers: new Headers({ "content-type": "text/csv" }),
          text: async () => "16777216,16777471,AU\n134744072,134744327,US\n",
        };
      }
      if (url.includes("ipv6")) {
        return {
          ok: true,
          headers: new Headers({ "content-type": "text/csv" }),
          text: async () => "2001:2::,2001:2::ffff:ffff:ffff:ffff:ffff,JP\n",
        };
      }
      return { ok: false, status: 404 };
    };

    const db1 = createOfflineGeoIpDb({ store, fetchImpl, now: () => 1700000000000 });
    const status = await db1.downloadPreset("asn-country", { includeIpv6: true });

    assert.equal(status.installed, true);
    assert.equal(status.ipv4Count, 2);
    assert.equal(status.ipv6Count, 1);
    assert.equal(fetchedUrls.length, 2);
    assert.equal(db1.lookupIp("1.0.0.1")?.countryCode, "AU");
    assert.equal(db1.lookupIp("2001:2::1")?.countryCode, "JP");

    // Simulate extension restart: new instance hydrates from persisted store with zero network calls
    const db2 = createOfflineGeoIpDb({ store });
    const reloadedStatus = await db2.init();
    assert.equal(reloadedStatus.installed, true);
    assert.equal(reloadedStatus.ipv4Count, 2);
    assert.equal(db2.lookupIp("8.8.8.8")?.countryCode, "US");

    // Clear database
    const cleared = await db2.clear();
    assert.equal(cleared.installed, false);
    assert.equal(db2.lookupIp("8.8.8.8"), null);
  });

  it("decompresses gzipped .csv.gz custom URLs automatically", async () => {
    const store = createMemoryStore();
    const gzBytes = gzipSync(Buffer.from("93.184.216.0/24,US\n185.199.108.0/22,DE\n"));
    const fetchImpl = async () =>
      new Response(gzBytes, {
        status: 200,
        headers: { "content-type": "application/gzip" },
      });

    const db = createOfflineGeoIpDb({ store, fetchImpl });
    const status = await db.downloadUrls({
      urls: ["https://example.test/geoip.csv.gz"],
      label: "Gzip Test DB",
    });

    assert.equal(status.installed, true);
    assert.equal(status.ipv4Count, 2);
    assert.equal(db.lookupIp("93.184.216.34")?.countryCode, "US");
    assert.equal(db.lookupIp("185.199.109.10")?.countryCode, "DE");
  });

  it("integrates with GeoIP resolver: zero online calls once DB is downloaded, manual CIDRs still take precedence", async () => {
    const store = createMemoryStore();
    const db = createOfflineGeoIpDb({ store });
    await db.importCsvText("1.1.1.0/24,AU\n8.8.8.0/24,US\n", { label: "Test Local DB" });

    let onlineFetchCount = 0;
    const resolver = createGeoIpResolver({
      dnsResolve: async (host) => {
        if (host === "cloudflare.test") return { addresses: ["1.1.1.1"] };
        if (host === "google.test") return { addresses: ["8.8.8.8"] };
        return { addresses: ["9.9.9.9"] };
      },
      fetchImpl: async () => {
        onlineFetchCount += 1;
        return {
          ok: true,
          json: async () => ({ success: true, country_code: "GB", country: "United Kingdom" }),
        };
      },
      offlineDb: db,
    });

    const autoSettings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      geoip: {
        ...DEFAULT_SETTINGS.geoip,
        provider: GEOIP_PROVIDERS.AUTO,
        localCidrs: [{ cidr: "1.1.1.1/32", countryCode: "NZ", note: "Manual Override" }],
      },
    });

    // 1. Manual CIDR beats downloaded offline DB
    const overrideHit = await resolver.lookupHost("cloudflare.test", autoSettings);
    assert.equal(overrideHit.countryCode, "NZ");
    assert.equal(overrideHit.source, "local-cidr");
    assert.equal(onlineFetchCount, 0);

    // 2. Downloaded offline DB resolves locally with zero online calls in AUTO mode
    const localDbHit = await resolver.lookupHost("google.test", autoSettings);
    assert.equal(localDbHit.countryCode, "US");
    assert.equal(localDbHit.source, "local-db");
    assert.equal(onlineFetchCount, 0);

    // 3. In LOCAL_DB mode, an IP missing from the DB NEVER leaks to online APIs
    const localOnlySettings = normalizeSettings({
      ...autoSettings,
      geoip: { ...autoSettings.geoip, provider: GEOIP_PROVIDERS.LOCAL_DB },
    });
    const miss = await resolver.lookupHost("unknown.test", localOnlySettings);
    assert.equal(miss.countryCode, null);
    assert.equal(miss.source, GEOIP_PROVIDERS.LOCAL_DB);
    assert.equal(onlineFetchCount, 0);
  });
});

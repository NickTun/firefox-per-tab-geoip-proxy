import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_SETTINGS, GEOIP_PROVIDERS } from "../src/shared/constants.js";
import { createGeoIpResolver, getByDotPath } from "../src/shared/geoip.js";
import { normalizeSettings } from "../src/shared/storage.js";

describe("geoip", () => {
  it("extracts nested fields via dot path", () => {
    assert.equal(
      getByDotPath({ location: { country: { iso_code: "GB" } } }, "location.country.iso_code"),
      "GB"
    );
    assert.equal(getByDotPath({}, "a.b.c"), undefined);
  });

  it("checks local CIDR overrides before any online fetch", async () => {
    let fetchCalls = 0;
    const resolver = createGeoIpResolver({
      dnsResolve: async () => ({ addresses: ["203.0.113.55"] }),
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new Error("Should not fetch online");
      },
    });

    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      geoip: {
        ...DEFAULT_SETTINGS.geoip,
        localCidrs: [{ cidr: "203.0.113.0/24", countryCode: "JP", note: "Lab" }],
      },
    });

    const res = await resolver.lookupHost("lab.example.com", settings);
    assert.equal(fetchCalls, 0);
    assert.equal(res.countryCode, "JP");
    assert.equal(res.source, "local-cidr");
  });

  it("falls back across providers in auto mode and caches results", async () => {
    const calledUrls = [];
    const resolver = createGeoIpResolver({
      dnsResolve: async () => ({ addresses: ["2606:4700::1", "1.1.1.1"] }),
      fetchImpl: async (url) => {
        calledUrls.push(url);
        if (url.includes("ipwho.is")) {
          return { ok: false, status: 429 };
        }
        if (url.includes("ipapi.co")) {
          return {
            ok: true,
            json: async () => ({
              country_code: "AU",
              country_name: "Australia",
              region: "NSW",
              city: "Sydney",
              org: "Cloudflare",
            }),
          };
        }
        throw new Error(`Unexpected URL ${url}`);
      },
    });

    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      geoip: { ...DEFAULT_SETTINGS.geoip, provider: GEOIP_PROVIDERS.AUTO },
    });

    const first = await resolver.lookupHost("one.one.one.one", settings);
    assert.equal(first.ip, "1.1.1.1"); // preferred IPv4 over IPv6
    assert.equal(first.countryCode, "AU");
    assert.equal(first.source, GEOIP_PROVIDERS.IPAPI_CO);
    assert.equal(calledUrls.length, 2);

    // Second call hits cache with zero extra network calls
    const second = await resolver.lookupHost("one.one.one.one", settings);
    assert.equal(second.countryCode, "AU");
    assert.equal(second.cached, true);
    assert.equal(calledUrls.length, 2);

    await resolver.clearCache();
    assert.deepEqual(resolver.getCacheStats(), { dnsEntries: 0, geoEntries: 0 });
  });

  it("supports custom JSON GeoIP endpoints", async () => {
    let requestedUrl = "";
    const resolver = createGeoIpResolver({
      dnsResolve: async () => ({ addresses: ["93.184.216.34"] }),
      fetchImpl: async (url) => {
        requestedUrl = url;
        return {
          ok: true,
          json: async () => ({ meta: { iso: "us" }, city: "Norwell" }),
        };
      },
    });

    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      geoip: {
        ...DEFAULT_SETTINGS.geoip,
        provider: GEOIP_PROVIDERS.CUSTOM,
        customEndpoint: "http://127.0.0.1:8088/geo/{ip}",
        customCountryField: "meta.iso",
      },
    });

    const res = await resolver.lookupHost("example.com", settings);
    assert.equal(requestedUrl, "http://127.0.0.1:8088/geo/93.184.216.34");
    assert.equal(res.countryCode, "US");
    assert.equal(res.source, GEOIP_PROVIDERS.CUSTOM);
  });

  it("handles offline-only mode and private IPs cleanly", async () => {
    const resolver = createGeoIpResolver({
      dnsResolve: async (host) => ({
        addresses: [host === "intranet.corp" ? "10.0.0.5" : "93.184.216.34"],
      }),
    });

    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      geoip: { ...DEFAULT_SETTINGS.geoip, provider: GEOIP_PROVIDERS.OFFLINE_ONLY },
    });

    const priv = await resolver.lookupHost("intranet.corp", settings);
    assert.equal(priv.isPrivate, true);
    assert.equal(priv.countryCode, "LOCAL");

    const pub = await resolver.lookupHost("example.com", settings);
    assert.equal(pub.countryCode, null);
    assert.equal(pub.source, GEOIP_PROVIDERS.OFFLINE_ONLY);
  });
});

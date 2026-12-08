import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_SETTINGS,
  GEOIP_MODES,
  LOOKUP_FAILURE_ACTIONS,
  PROXY_PROTOCOLS,
  RULE_ACTIONS,
} from "../src/shared/constants.js";
import {
  DIRECT_PROXY_INFO,
  buildFirefoxProxyInfo,
  evaluateHostDecision,
  matchDomainPattern,
} from "../src/shared/rules.js";
import { normalizeSettings } from "../src/shared/storage.js";

describe("rules", () => {
  it("matches exact, wildcard, suffix, and regex domain patterns", () => {
    assert.equal(matchDomainPattern("example.com", "example.com"), true);
    assert.equal(matchDomainPattern("sub.example.com", "example.com"), false);

    assert.equal(matchDomainPattern("example.com", "*.example.com"), true);
    assert.equal(matchDomainPattern("a.b.example.com", "*.example.com"), true);
    assert.equal(matchDomainPattern("notexample.com", "*.example.com"), false);

    assert.equal(matchDomainPattern("news.yandex.ru", ".ru"), true);
    assert.equal(matchDomainPattern("ru", ".ru"), true);
    assert.equal(matchDomainPattern("example.com", ".ru"), false);

    assert.equal(matchDomainPattern("cdn-eu-1.assets.io", "*eu-*.assets.io"), true);
    assert.equal(matchDomainPattern("api.service.org", "/^api\\..*\\.org$/"), true);
    assert.equal(matchDomainPattern("www.service.org", "/^api\\..*\\.org$/"), false);
  });

  it("builds valid Firefox ProxyInfo for HTTP and SOCKS5 proxies (including local & auth)", () => {
    const socks5 = buildFirefoxProxyInfo({
      protocol: PROXY_PROTOCOLS.SOCKS5,
      host: "127.0.0.1",
      port: 1080,
      proxyDNS: true,
      username: "alice",
      password: "secret",
    });
    assert.deepEqual(socks5, {
      type: "socks",
      host: "127.0.0.1",
      port: 1080,
      proxyDNS: true,
      username: "alice",
      password: "secret",
    });

    const http = buildFirefoxProxyInfo({
      protocol: PROXY_PROTOCOLS.HTTP,
      host: "127.0.0.1",
      port: 8080,
      username: "bob",
      password: "pw",
    });
    assert.equal(http.type, "http");
    assert.equal(http.host, "127.0.0.1");
    assert.equal(http.port, 8080);
    assert.equal(http.proxyAuthorizationHeader, `Basic ${Buffer.from("bob:pw").toString("base64")}`);

    const httpNoAuth = buildFirefoxProxyInfo({
      protocol: PROXY_PROTOCOLS.HTTP,
      host: "localhost",
      port: 3128,
    });
    assert.deepEqual(httpNoAuth, { type: "http", host: "localhost", port: 3128 });

    // Invalid port falls back safely to direct
    assert.deepEqual(
      buildFirefoxProxyInfo({ protocol: PROXY_PROTOCOLS.HTTP, host: "127.0.0.1", port: 99999 }),
      DIRECT_PROXY_INFO
    );
  });

  it("evaluates domain rules before GeoIP and skips GeoIP lookup when matched", async () => {
    let geoCalled = false;
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      geoip: { ...DEFAULT_SETTINGS.geoip, mode: GEOIP_MODES.INCLUDE, countries: ["US"] },
      domainRules: [
        { id: "r1", pattern: "*.special.org", action: RULE_ACTIONS.PROXY, proxyId: "local-http", enabled: true },
        { id: "r2", pattern: "direct.org", action: RULE_ACTIONS.DIRECT, enabled: true },
      ],
    });

    const proxied = await evaluateHostDecision({
      hostname: "app.special.org",
      settings,
      resolveGeoIp: async () => {
        geoCalled = true;
        return { ip: "1.2.3.4", countryCode: "FR" };
      },
    });
    assert.equal(geoCalled, false);
    assert.equal(proxied.action, RULE_ACTIONS.PROXY);
    assert.equal(proxied.proxyInfo.type, "http");
    assert.equal(proxied.proxyInfo.port, 8080);

    const direct = await evaluateHostDecision({
      hostname: "direct.org",
      settings,
      resolveGeoIp: async () => {
        geoCalled = true;
        return { ip: "8.8.8.8", countryCode: "US" };
      },
    });
    assert.equal(geoCalled, false);
    assert.equal(direct.action, RULE_ACTIONS.DIRECT);
    assert.deepEqual(direct.proxyInfo, DIRECT_PROXY_INFO);
  });

  it("evaluates GeoIP include and exclude modes and failure fallback", async () => {
    const includeSettings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      defaultProxyId: "local-socks5",
      geoip: { ...DEFAULT_SETTINGS.geoip, mode: GEOIP_MODES.INCLUDE, countries: ["DE", "JP"] },
    });

    const deRes = await evaluateHostDecision({
      hostname: "site.de",
      settings: includeSettings,
      resolveGeoIp: async () => ({ ip: "185.1.1.1", countryCode: "DE", countryName: "Germany" }),
    });
    assert.equal(deRes.action, RULE_ACTIONS.PROXY);
    assert.equal(deRes.proxyInfo.type, "socks");
    assert.equal(deRes.proxyInfo.host, "127.0.0.1");
    assert.equal(deRes.proxyInfo.port, 1080);

    const usRes = await evaluateHostDecision({
      hostname: "site.us",
      settings: includeSettings,
      resolveGeoIp: async () => ({ ip: "8.8.8.8", countryCode: "US", countryName: "United States" }),
    });
    assert.equal(usRes.action, RULE_ACTIONS.DIRECT);

    // Exclude mode: proxy everything EXCEPT US
    const excludeSettings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      geoip: { ...DEFAULT_SETTINGS.geoip, mode: GEOIP_MODES.EXCLUDE, countries: ["US"] },
    });
    const frExRes = await evaluateHostDecision({
      hostname: "site.fr",
      settings: excludeSettings,
      resolveGeoIp: async () => ({ ip: "51.1.1.1", countryCode: "FR" }),
    });
    assert.equal(frExRes.action, RULE_ACTIONS.PROXY);

    const usExRes = await evaluateHostDecision({
      hostname: "site.us",
      settings: excludeSettings,
      resolveGeoIp: async () => ({ ip: "8.8.8.8", countryCode: "US" }),
    });
    assert.equal(usExRes.action, RULE_ACTIONS.DIRECT);

    // Failure fallback: fail-closed (proxy)
    const failClosed = normalizeSettings({
      ...includeSettings,
      lookupFailureAction: LOOKUP_FAILURE_ACTIONS.PROXY,
    });
    const failedRes = await evaluateHostDecision({
      hostname: "blocked.example",
      settings: failClosed,
      resolveGeoIp: async () => ({ ip: null, countryCode: null, error: "DNS blocked" }),
    });
    assert.equal(failedRes.action, RULE_ACTIONS.PROXY);
  });

  it("bypasses localhost and private IPs when bypassPrivateNetworks is enabled", async () => {
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      geoip: { ...DEFAULT_SETTINGS.geoip, mode: GEOIP_MODES.EXCLUDE, countries: ["US"] },
      bypassPrivateNetworks: true,
    });

    const localRes = await evaluateHostDecision({
      hostname: "localhost",
      settings,
      resolveGeoIp: async () => {
        throw new Error("Should not call GeoIP for localhost");
      },
    });
    assert.equal(localRes.action, RULE_ACTIONS.DIRECT);
    assert.equal(localRes.geo?.countryCode, "LOCAL");
  });
});

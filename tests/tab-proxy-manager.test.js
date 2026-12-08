import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TabProxyManager } from "../src/background/tab-proxy-manager.js";
import {
  DEFAULT_SETTINGS,
  GEOIP_MODES,
  RULE_ACTIONS,
} from "../src/shared/constants.js";
import { DIRECT_PROXY_INFO } from "../src/shared/rules.js";
import { normalizeSettings } from "../src/shared/storage.js";

function createTestSettings(overrides = {}) {
  return normalizeSettings({
    ...DEFAULT_SETTINGS,
    defaultProxyId: "local-socks5",
    geoip: {
      ...DEFAULT_SETTINGS.geoip,
      mode: GEOIP_MODES.INCLUDE,
      countries: ["DE", "JP"],
    },
    ...overrides,
  });
}

describe("TabProxyManager (whole-tab proxying & host transitions)", () => {
  it("proxies the entire tab (main_frame + third-party subresources) when main host matches GeoIP", async () => {
    const geoMap = {
      "german-site.de": { ip: "185.10.10.10", countryCode: "DE", countryName: "Germany" },
      "us-cdn.com": { ip: "104.16.1.1", countryCode: "US", countryName: "United States" },
      "us-site.com": { ip: "93.184.216.34", countryCode: "US", countryName: "United States" },
    };
    const settings = createTestSettings();
    const geoLookups = [];

    const manager = new TabProxyManager({
      getSettings: () => settings,
      resolveGeoIp: async (host) => {
        geoLookups.push(host);
        return geoMap[host] || { ip: "1.2.3.4", countryCode: "US" };
      },
    });

    // Tab 1 enters german-site.de -> should be proxied via Local SOCKS5
    const mainProxy = await manager.handleProxyRequest({
      tabId: 1,
      type: "main_frame",
      url: "https://german-site.de/",
    });
    assert.equal(mainProxy.type, "socks");
    assert.equal(mainProxy.host, "127.0.0.1");
    assert.equal(mainProxy.port, 1080);

    // Subresource requests from Tab 1 to a US CDN & websocket MUST also use the tab's SOCKS5 proxy
    const scriptProxy = await manager.handleProxyRequest({
      tabId: 1,
      type: "script",
      url: "https://us-cdn.com/app.js",
    });
    const wsProxy = await manager.handleProxyRequest({
      tabId: 1,
      type: "websocket",
      url: "wss://us-cdn.com/live",
    });
    const iframeProxy = await manager.handleProxyRequest({
      tabId: 1,
      type: "sub_frame",
      url: "https://us-site.com/embed",
    });

    assert.deepEqual(scriptProxy, mainProxy);
    assert.deepEqual(wsProxy, mainProxy);
    assert.deepEqual(iframeProxy, mainProxy);
    // GeoIP was only queried for the tab's main host, never for subresources
    assert.deepEqual(geoLookups, ["german-site.de"]);

    const state = manager.getTabState(1);
    assert.equal(state.stats.proxiedRequests, 4);
    assert.equal(state.stats.directRequests, 0);
  });

  it("re-evaluates the tab when its main host changes (proxied -> direct -> proxied)", async () => {
    const geoMap = {
      "tokyo.jp": { ip: "133.1.1.1", countryCode: "JP" },
      "california.us": { ip: "8.8.8.8", countryCode: "US" },
      "berlin.de": { ip: "185.1.1.1", countryCode: "DE" },
    };
    const settings = createTestSettings();
    const manager = new TabProxyManager({
      getSettings: () => settings,
      resolveGeoIp: async (host) => geoMap[host],
    });

    // 1. Enter tokyo.jp -> PROXIED
    let p = await manager.handleProxyRequest({
      tabId: 7,
      type: "main_frame",
      url: "https://tokyo.jp/home",
    });
    assert.equal(p.type, "socks");

    // 2. Same tab navigates to california.us -> re-evaluated -> DIRECT
    p = await manager.handleProxyRequest({
      tabId: 7,
      type: "main_frame",
      url: "https://california.us/",
    });
    assert.deepEqual(p, DIRECT_PROXY_INFO);

    // Subresources on california.us also go DIRECT (even if requesting a JP asset!)
    const imgProxy = await manager.handleProxyRequest({
      tabId: 7,
      type: "image",
      url: "https://tokyo.jp/logo.png",
    });
    assert.deepEqual(imgProxy, DIRECT_PROXY_INFO);

    // 3. Same tab redirected / navigated to berlin.de -> re-evaluated -> PROXIED again
    p = await manager.handleProxyRequest({
      tabId: 7,
      type: "main_frame",
      url: "https://berlin.de/news",
    });
    assert.equal(p.type, "socks");
    assert.equal(manager.getTabState(7).hostname, "berlin.de");
  });

  it("keeps subresources waiting while main_frame GeoIP decision is in flight (no direct leak)", async () => {
    let releaseLookup;
    const lookupPromise = new Promise((resolve) => {
      releaseLookup = resolve;
    });

    const settings = createTestSettings();
    const manager = new TabProxyManager({
      getSettings: () => settings,
      resolveGeoIp: async () => {
        await lookupPromise;
        return { ip: "185.2.2.2", countryCode: "DE" };
      },
    });

    const mainReq = manager.handleProxyRequest({
      tabId: 2,
      type: "main_frame",
      url: "https://slow-geo.de/",
    });

    // Subresource fires immediately before GeoIP finishes
    const subReq = manager.handleProxyRequest({
      tabId: 2,
      type: "xmlhttprequest",
      url: "https://api.anywhere.com/data",
    });

    releaseLookup();

    const [mainInfo, subInfo] = await Promise.all([mainReq, subReq]);
    assert.equal(mainInfo.type, "socks");
    assert.equal(subInfo.type, "socks");
  });

  it("prevents stale slow navigation from overwriting a newer host navigation", async () => {
    let releaseSlow;
    const slowGate = new Promise((resolve) => {
      releaseSlow = resolve;
    });

    const settings = createTestSettings();
    const manager = new TabProxyManager({
      getSettings: () => settings,
      resolveGeoIp: async (host) => {
        if (host === "slow-proxied.de") {
          await slowGate;
          return { ip: "185.1.1.1", countryCode: "DE" };
        }
        return { ip: "8.8.8.8", countryCode: "US" };
      },
    });

    const firstNav = manager.handleProxyRequest({
      tabId: 5,
      type: "main_frame",
      url: "https://slow-proxied.de/",
    });

    // User immediately navigates away to a US site before DE lookup finishes
    const secondNav = await manager.handleProxyRequest({
      tabId: 5,
      type: "main_frame",
      url: "https://fast-direct.us/",
    });
    assert.deepEqual(secondNav, DIRECT_PROXY_INFO);

    // Now the stale DE lookup completes — it must NOT overwrite Tab 5's state!
    releaseSlow();
    await firstNav;

    assert.equal(manager.getTabState(5).hostname, "fast-direct.us");
    const subReq = await manager.handleProxyRequest({
      tabId: 5,
      type: "fetch",
      url: "https://cdn.fast-direct.us/api",
    });
    assert.deepEqual(subReq, DIRECT_PROXY_INFO);
  });

  it("never proxies non-tab background requests (tabId === -1)", async () => {
    const settings = createTestSettings({
      geoip: { ...DEFAULT_SETTINGS.geoip, mode: GEOIP_MODES.EXCLUDE, countries: [] },
    });
    const manager = new TabProxyManager({
      getSettings: () => settings,
      resolveGeoIp: async () => {
        throw new Error("Should never evaluate GeoIP for tabId -1");
      },
    });

    const res = await manager.handleProxyRequest({
      tabId: -1,
      type: "xmlhttprequest",
      url: "https://ipwho.is/8.8.8.8",
    });
    assert.deepEqual(res, DIRECT_PROXY_INFO);
  });

  it("isolates multiple tabs independently and supports HTTP + SOCKS5 per-rule proxies", async () => {
    const settings = createTestSettings({
      domainRules: [
        { id: "http-rule", pattern: "*.http-only.test", action: RULE_ACTIONS.PROXY, proxyId: "local-http", enabled: true },
      ],
    });
    const manager = new TabProxyManager({
      getSettings: () => settings,
      resolveGeoIp: async (host) =>
        host === "de.test"
          ? { ip: "185.1.1.1", countryCode: "DE" }
          : { ip: "8.8.8.8", countryCode: "US" },
    });

    const tab1 = await manager.handleProxyRequest({ tabId: 10, type: "main_frame", url: "https://de.test/" });
    const tab2 = await manager.handleProxyRequest({ tabId: 11, type: "main_frame", url: "https://us.test/" });
    const tab3 = await manager.handleProxyRequest({ tabId: 12, type: "main_frame", url: "https://app.http-only.test/" });

    assert.equal(tab1.type, "socks");
    assert.equal(tab1.port, 1080);
    assert.deepEqual(tab2, DIRECT_PROXY_INFO);
    assert.equal(tab3.type, "http");
    assert.equal(tab3.port, 8080);

    // Subresources inherit their own tab's proxy
    assert.equal((await manager.handleProxyRequest({ tabId: 10, type: "fetch", url: "https://shared.cdn/a" })).type, "socks");
    assert.equal((await manager.handleProxyRequest({ tabId: 11, type: "fetch", url: "https://shared.cdn/a" })).type, "direct");
    assert.equal((await manager.handleProxyRequest({ tabId: 12, type: "fetch", url: "https://shared.cdn/a" })).type, "http");
  });

  it("clears manual tab override when the tab navigates to a different host", async () => {
    const settings = createTestSettings();
    const manager = new TabProxyManager({
      getSettings: () => settings,
      resolveGeoIp: async () => ({ ip: "8.8.8.8", countryCode: "US" }),
    });

    await manager.handleProxyRequest({ tabId: 20, type: "main_frame", url: "https://site-a.us/" });
    assert.equal(manager.getTabState(20).decision.action, RULE_ACTIONS.DIRECT);

    // User manually forces proxy on Tab 20
    await manager.setManualOverride(20, RULE_ACTIONS.PROXY, "local-http");
    assert.equal(manager.getTabState(20).decision.action, RULE_ACTIONS.PROXY);
    assert.equal(manager.getTabState(20).decision.proxyInfo.type, "http");

    // Tab navigates to a new host -> manual override must reset and rules re-run -> DIRECT
    const next = await manager.handleProxyRequest({ tabId: 20, type: "main_frame", url: "https://site-b.us/" });
    assert.deepEqual(next, DIRECT_PROXY_INFO);
    assert.equal(manager.getTabState(20).decision.isManualOverride, false);
  });

  it("handles cached/bfcache URL changes via handleTabUrlChanged and lazy-loads pre-existing tabs", async () => {
    const settings = createTestSettings();
    const manager = new TabProxyManager({
      getSettings: () => settings,
      resolveGeoIp: async (host) =>
        host === "cached.de"
          ? { ip: "185.1.1.1", countryCode: "DE" }
          : { ip: "8.8.8.8", countryCode: "US" },
      getTab: async (tabId) => (tabId === 99 ? { id: 99, url: "https://cached.de/page" } : null),
    });

    // Pre-existing tab 99 makes a fetch without a prior main_frame request
    const lazyRes = await manager.handleProxyRequest({
      tabId: 99,
      type: "fetch",
      url: "https://api.other.com/items",
    });
    assert.equal(lazyRes.type, "socks");

    // Cached back/forward navigation changes host to us.example
    await manager.handleTabUrlChanged(99, "https://us.example/prev");
    assert.equal(manager.getTabState(99).decision.action, RULE_ACTIONS.DIRECT);

    // Navigating to about:newtab clears tab state
    await manager.handleTabUrlChanged(99, "about:newtab");
    assert.equal(manager.getTabState(99), null);
  });
});

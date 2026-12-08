import { DEFAULT_SETTINGS, STORAGE_KEY } from "../shared/constants.js";
import { createGeoIpResolver } from "../shared/geoip.js";
import { createOfflineGeoIpDb } from "../shared/offline-db.js";
import { loadSettings, normalizeSettings, saveSettings } from "../shared/storage.js";
import { TabProxyManager, formatBadgeForState } from "./tab-proxy-manager.js";

let currentSettings = normalizeSettings(DEFAULT_SETTINGS);

const offlineGeoIpDb = createOfflineGeoIpDb({
  fetchImpl: globalThis.fetch.bind(globalThis),
});

const settingsReadyPromise = Promise.all([
  loadSettings(browser.storage.local).then((loaded) => {
    currentSettings = loaded;
    return loaded;
  }),
  offlineGeoIpDb.init().catch(() => null),
]);

const geoIpResolver = createGeoIpResolver({
  dnsResolve: (hostname) => browser.dns.resolve(hostname, ["disable_ipv6"]).catch(() => browser.dns.resolve(hostname)),
  fetchImpl: globalThis.fetch.bind(globalThis),
  storage: browser.storage.local,
  offlineDb: offlineGeoIpDb,
});

function updateTabBadge(tabId, state) {
  if (typeof tabId !== "number" || tabId < 0) return;
  const badge = formatBadgeForState(state, currentSettings);
  browser.browserAction.setBadgeText({ tabId, text: badge.text }).catch(() => {});
  browser.browserAction.setBadgeBackgroundColor({ tabId, color: badge.color }).catch(() => {});
  if (typeof browser.browserAction.setBadgeTextColor === "function") {
    browser.browserAction.setBadgeTextColor({ tabId, color: "#ffffff" }).catch(() => {});
  }
  browser.browserAction.setTitle({ tabId, title: badge.title }).catch(() => {});
}

const manager = new TabProxyManager({
  getSettings: () => currentSettings,
  resolveGeoIp: (hostname, settings) => geoIpResolver.lookupHost(hostname, settings),
  getTab: (tabId) => browser.tabs.get(tabId),
  onTabStateChanged: (tabId, state) => updateTabBadge(tabId, state),
});

// Intercept all requests across Firefox to enforce per-tab proxy routing.
browser.proxy.onRequest.addListener(
  async (requestDetails) => {
    await settingsReadyPromise;
    return manager.handleProxyRequest(requestDetails);
  },
  { urls: ["<all_urls>"] }
);

browser.proxy.onError.addListener((error) => {
  console.warn("[Per-Tab GeoIP Proxy] Proxy error:", error?.message || error);
});

// Catch cached / bfcache navigations or URL host transitions where proxy.onRequest
// might not fire for main_frame.
browser.webNavigation.onCommitted.addListener((details) => {
  if (details.frameId === 0 && details.tabId >= 0) {
    manager.handleTabUrlChanged(details.tabId, details.url).catch(() => {});
  }
});

browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (typeof changeInfo.url === "string") {
    manager.handleTabUrlChanged(tabId, changeInfo.url).catch(() => {});
  }
});

browser.tabs.onRemoved.addListener((tabId) => {
  manager.handleTabRemoved(tabId);
});

// React to settings saved from options page or popup
browser.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes[STORAGE_KEY]) return;
  currentSettings = normalizeSettings(changes[STORAGE_KEY].newValue);
  manager.reevaluateAllTrackedTabs().catch(() => {});
});

// Message API for popup and options page
browser.runtime.onMessage.addListener((message) => {
  if (!message || typeof message.type !== "string") return undefined;

  return (async () => {
    await settingsReadyPromise;
    switch (message.type) {
      case "GET_TAB_STATE": {
        const tabId = message.tabId;
        let state = manager.getTabState(tabId);
        if (!state && typeof tabId === "number" && tabId >= 0) {
          state = await manager.reevaluateTab(tabId);
        }
        return {
          settings: currentSettings,
          state,
        };
      }

      case "SET_ENABLED": {
        currentSettings = await saveSettings({
          ...currentSettings,
          enabled: Boolean(message.enabled),
        });
        await manager.reevaluateAllTrackedTabs();
        return { settings: currentSettings };
      }

      case "SET_TAB_OVERRIDE": {
        const state = await manager.setManualOverride(
          message.tabId,
          message.action,
          message.proxyId || ""
        );
        return { state };
      }

      case "CLEAR_TAB_OVERRIDE": {
        const state = await manager.clearManualOverride(message.tabId);
        return { state };
      }

      case "REEVALUATE_TAB": {
        const state = await manager.reevaluateTab(message.tabId);
        return { state };
      }

      case "GET_SETTINGS": {
        return {
          settings: currentSettings,
          cacheStats: geoIpResolver.getCacheStats(),
          dbStatus: offlineGeoIpDb.getStatus(),
        };
      }

      case "SAVE_SETTINGS": {
        currentSettings = await saveSettings(message.settings);
        await manager.reevaluateAllTrackedTabs();
        return {
          settings: currentSettings,
          cacheStats: geoIpResolver.getCacheStats(),
          dbStatus: offlineGeoIpDb.getStatus(),
        };
      }

      case "GET_OFFLINE_DB_STATUS": {
        return { dbStatus: offlineGeoIpDb.getStatus() };
      }

      case "DOWNLOAD_OFFLINE_DB": {
        try {
          let dbStatus;
          if (message.presetId) {
            dbStatus = await offlineGeoIpDb.downloadPreset(message.presetId, {
              includeIpv6: message.includeIpv6 !== false,
            });
          } else {
            dbStatus = await offlineGeoIpDb.downloadUrls({
              urls: message.urls,
              label: message.label || "Custom GeoIP Database",
            });
          }
          await geoIpResolver.clearCache();
          await manager.reevaluateAllTrackedTabs();
          return {
            dbStatus,
            cacheStats: geoIpResolver.getCacheStats(),
          };
        } catch (err) {
          return { error: err?.message || "Failed to download offline GeoIP database" };
        }
      }

      case "IMPORT_OFFLINE_DB": {
        try {
          const dbStatus = await offlineGeoIpDb.importCsvText(message.text, {
            label: message.label || "Imported GeoIP CSV",
          });
          await geoIpResolver.clearCache();
          await manager.reevaluateAllTrackedTabs();
          return {
            dbStatus,
            cacheStats: geoIpResolver.getCacheStats(),
          };
        } catch (err) {
          return { error: err?.message || "Failed to import GeoIP CSV" };
        }
      }

      case "CLEAR_OFFLINE_DB": {
        const dbStatus = await offlineGeoIpDb.clear();
        await manager.reevaluateAllTrackedTabs();
        return { dbStatus };
      }

      case "CLEAR_CACHE": {
        await geoIpResolver.clearCache();
        await manager.reevaluateAllTrackedTabs();
        return { cacheStats: geoIpResolver.getCacheStats() };
      }

      case "TEST_HOST": {
        const host = String(message.host || "").trim();
        if (!host) return { error: "Please enter a hostname or IP" };
        const { evaluateHostDecision } = await import("../shared/rules.js");
        const decision = await evaluateHostDecision({
          hostname: host,
          settings: message.settings ? normalizeSettings(message.settings) : currentSettings,
          resolveGeoIp: (h, s) => geoIpResolver.lookupHost(h, s),
        });
        return { decision };
      }

      default:
        return undefined;
    }
  })();
});

// Evaluate already-open tabs in the background once settings are loaded
settingsReadyPromise.then(async () => {
  try {
    const tabs = await browser.tabs.query({});
    await Promise.all(
      tabs
        .filter((tab) => typeof tab.id === "number" && tab.id >= 0 && tab.url)
        .map((tab) => manager.evaluateTabMainHost(tab.id, tab.url).catch(() => {}))
    );
  } catch {
    // ignore startup tab query errors
  }
});

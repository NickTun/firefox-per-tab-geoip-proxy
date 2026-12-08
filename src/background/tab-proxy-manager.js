import { RULE_ACTIONS } from "../shared/constants.js";
import { extractHostname } from "../shared/ip-utils.js";
import {
  DIRECT_PROXY_INFO,
  evaluateHostDecision,
  formatProxyLabel,
} from "../shared/rules.js";

export class TabProxyManager {
  constructor({
    getSettings,
    resolveGeoIp,
    getTab = null,
    onTabStateChanged = null,
  }) {
    this.getSettings = getSettings;
    this.resolveGeoIp = resolveGeoIp;
    this.getTab = getTab;
    this.onTabStateChanged = onTabStateChanged;

    // tabId -> { tabId, url, hostname, decision, stats: { proxiedRequests, directRequests } }
    this.tabStates = new Map();
    // tabId -> { generation, hostname, promise }
    this.pendingDecisions = new Map();
    // tabId -> { hostname, action, proxyId }
    this.manualOverrides = new Map();
    // tabId -> monotonic number to prevent stale async completions from overwriting newer navigations
    this.generations = new Map();
  }

  nextGeneration(tabId) {
    const next = (this.generations.get(tabId) || 0) + 1;
    this.generations.set(tabId, next);
    return next;
  }

  emitStateChange(tabId) {
    if (typeof this.onTabStateChanged === "function") {
      try {
        this.onTabStateChanged(tabId, this.getTabState(tabId));
      } catch {
        // Never allow UI/badge callbacks to break request proxying
      }
    }
  }

  getTabState(tabId) {
    const state = this.tabStates.get(tabId);
    if (!state) return null;
    return {
      tabId: state.tabId,
      url: state.url,
      hostname: state.hostname,
      decision: state.decision,
      stats: { ...state.stats },
    };
  }

  getAllTabStates() {
    const list = [];
    for (const tabId of this.tabStates.keys()) {
      const state = this.getTabState(tabId);
      if (state) list.push(state);
    }
    return list;
  }

  /**
   * Evaluates and stores the proxy decision for a tab's main host.
   * Deduplicates concurrent evaluations for the same tab + host unless `force` is true.
   */
  async evaluateTabMainHost(tabId, url, { force = false } = {}) {
    if (typeof tabId !== "number" || tabId < 0) {
      return null;
    }

    const hostname = extractHostname(url);
    const prevState = this.tabStates.get(tabId);
    const hostChanged = !prevState || prevState.hostname !== hostname;

    // If URL is non-proxyable (about:blank, moz-extension://, file://, etc.)
    if (!hostname) {
      this.nextGeneration(tabId);
      this.pendingDecisions.delete(tabId);
      this.manualOverrides.delete(tabId);
      this.tabStates.delete(tabId);
      this.emitStateChange(tabId);
      return null;
    }

    // Reuse an already in-flight evaluation for the exact same host unless forced
    const existingPending = this.pendingDecisions.get(tabId);
    if (!force && existingPending && existingPending.hostname === hostname) {
      return existingPending.promise;
    }

    // When the main host of the tab changes, clear any previous manual override
    // so the decision for the new host is evaluated fresh according to rules.
    if (hostChanged) {
      const existingOverride = this.manualOverrides.get(tabId);
      if (existingOverride && existingOverride.hostname !== hostname) {
        this.manualOverrides.delete(tabId);
      }
    }

    const generation = this.nextGeneration(tabId);
    const settings = this.getSettings();
    const override = this.manualOverrides.get(tabId);
    const activeOverride = override && override.hostname === hostname ? override : null;

    const promise = (async () => {
      const decision = await evaluateHostDecision({
        hostname,
        settings,
        resolveGeoIp: this.resolveGeoIp,
        manualOverride: activeOverride,
      });

      // Only commit if no newer navigation superseded this evaluation
      if (this.generations.get(tabId) === generation) {
        const stats = hostChanged
          ? { proxiedRequests: 0, directRequests: 0 }
          : { ...(prevState?.stats || { proxiedRequests: 0, directRequests: 0 }) };

        const state = {
          tabId,
          url,
          hostname,
          decision,
          stats,
        };
        this.tabStates.set(tabId, state);
        this.emitStateChange(tabId);
        return state;
      }

      return this.tabStates.get(tabId) || null;
    })();

    this.pendingDecisions.set(tabId, { generation, hostname, promise });

    try {
      return await promise;
    } finally {
      const currentPending = this.pendingDecisions.get(tabId);
      if (currentPending && currentPending.generation === generation) {
        this.pendingDecisions.delete(tabId);
      }
    }
  }

  recordRequestStat(tabId, proxyInfo) {
    const state = this.tabStates.get(tabId);
    if (!state) return;
    if (proxyInfo && proxyInfo.type !== "direct") {
      state.stats.proxiedRequests += 1;
    } else {
      state.stats.directRequests += 1;
    }
  }

  /**
   * Main handler for `browser.proxy.onRequest`.
   * Returns a Firefox ProxyInfo object (or Promise<ProxyInfo>).
   */
  async handleProxyRequest(requestDetails) {
    const tabId = requestDetails?.tabId;

    // Non-tab requests (e.g. background extension GeoIP fetches, browser internal traffic)
    // must always bypass the proxy to prevent loops and leave background traffic untouched.
    if (typeof tabId !== "number" || tabId < 0) {
      return DIRECT_PROXY_INFO;
    }

    const settings = this.getSettings();
    if (!settings?.enabled) {
      // Still track host transitions lazily if needed, but route everything direct immediately
      if (requestDetails.type === "main_frame") {
        await this.evaluateTabMainHost(tabId, requestDetails.url);
      }
      return DIRECT_PROXY_INFO;
    }

    // Main document navigation (including server-side redirects on main_frame):
    // Always re-evaluate the tab's main host before returning ProxyInfo so even the
    // very first main_frame request follows the decided proxy.
    if (requestDetails.type === "main_frame") {
      const state = await this.evaluateTabMainHost(tabId, requestDetails.url);
      const proxyInfo = state?.decision?.proxyInfo || DIRECT_PROXY_INFO;
      this.recordRequestStat(tabId, proxyInfo);
      return proxyInfo;
    }

    // Subresource request (script, XHR, fetch, image, sub_frame, websocket, etc.):
    // 1. If a main_frame decision for this tab is currently in-flight, wait for it so
    //    subresources never leak direct during GeoIP evaluation.
    const pending = this.pendingDecisions.get(tabId);
    if (pending) {
      await pending.promise;
    }

    // 2. Inherit the tab's active main-host decision (whole-tab proxying).
    let state = this.tabStates.get(tabId);

    // 3. If this tab wasn't seen yet (e.g. tab was already open before extension loaded),
    //    lazily query the tab's URL and evaluate its main host.
    if (!state && typeof this.getTab === "function") {
      try {
        const tab = await this.getTab(tabId);
        if (tab?.url) {
          state = await this.evaluateTabMainHost(tabId, tab.url);
        }
      } catch {
        // Tab may have closed or be inaccessible
      }
    }

    // 4. Fallback if getTab wasn't available or tab URL wasn't ready yet:
    //    use documentUrl / originUrl (top-level page that initiated the subresource).
    if (!state) {
      const initiatorUrl = requestDetails.documentUrl || requestDetails.originUrl;
      if (initiatorUrl && extractHostname(initiatorUrl)) {
        state = await this.evaluateTabMainHost(tabId, initiatorUrl);
      }
    }

    const proxyInfo = state?.decision?.proxyInfo || DIRECT_PROXY_INFO;
    this.recordRequestStat(tabId, proxyInfo);
    return proxyInfo;
  }

  /**
   * Handles `browser.webNavigation.onCommitted` (frameId === 0) and `browser.tabs.onUpdated`
   * to catch cached / bfcache / history navigations where `proxy.onRequest` may not fire for `main_frame`.
   */
  async handleTabUrlChanged(tabId, url) {
    if (typeof tabId !== "number" || tabId < 0 || typeof url !== "string") {
      return null;
    }

    const newHost = extractHostname(url);
    const current = this.tabStates.get(tabId);

    // Navigated to an internal/non-proxyable page (about:newtab, moz-extension://, etc.)
    if (!newHost) {
      if (current || this.pendingDecisions.has(tabId)) {
        return this.evaluateTabMainHost(tabId, url);
      }
      return null;
    }

    // If the main host changed (or tab has no state yet), re-evaluate immediately
    const pending = this.pendingDecisions.get(tabId);
    if (pending && pending.hostname === newHost) {
      return pending.promise;
    }

    if (!current || current.hostname !== newHost) {
      return this.evaluateTabMainHost(tabId, url);
    }

    // Same host, just update URL string
    current.url = url;
    return current;
  }

  handleTabRemoved(tabId) {
    this.generations.delete(tabId);
    this.pendingDecisions.delete(tabId);
    this.manualOverrides.delete(tabId);
    this.tabStates.delete(tabId);
  }

  async setManualOverride(tabId, action, proxyId = "") {
    let state = this.tabStates.get(tabId);
    let url = state?.url;

    if (!url && typeof this.getTab === "function") {
      try {
        const tab = await this.getTab(tabId);
        url = tab?.url;
      } catch {
        // ignore
      }
    }

    const hostname = extractHostname(url);
    if (!hostname) return null;

    if (action === RULE_ACTIONS.PROXY || action === RULE_ACTIONS.DIRECT) {
      this.manualOverrides.set(tabId, { hostname, action, proxyId });
    } else {
      this.manualOverrides.delete(tabId);
    }

    return this.evaluateTabMainHost(tabId, url, { force: true });
  }

  async clearManualOverride(tabId) {
    this.manualOverrides.delete(tabId);
    const state = this.tabStates.get(tabId);
    let url = state?.url;
    if (!url && typeof this.getTab === "function") {
      try {
        const tab = await this.getTab(tabId);
        url = tab?.url;
      } catch {
        // ignore
      }
    }
    if (!url) return null;
    return this.evaluateTabMainHost(tabId, url, { force: true });
  }

  async reevaluateTab(tabId, fallbackUrl = null) {
    let url = fallbackUrl;
    if (typeof this.getTab === "function") {
      try {
        const tab = await this.getTab(tabId);
        if (tab?.url) url = tab.url;
      } catch {
        // ignore
      }
    }
    if (!url) {
      url = this.tabStates.get(tabId)?.url;
    }
    if (!url) return null;
    return this.evaluateTabMainHost(tabId, url, { force: true });
  }

  async reevaluateAllTrackedTabs() {
    const entries = Array.from(this.tabStates.entries()).map(([tabId, state]) => ({
      tabId,
      url: state.url,
    }));
    await Promise.all(
      entries.map(({ tabId, url }) => this.evaluateTabMainHost(tabId, url, { force: true }))
    );
  }
}

export function formatBadgeForState(state, settings) {
  if (!settings?.enabled) {
    return {
      text: "OFF",
      color: "#64748b",
      title: "Per-Tab GeoIP Proxy (Paused)",
    };
  }

  if (!state || !state.decision) {
    return {
      text: "",
      color: "#64748b",
      title: "Per-Tab GeoIP Proxy — Direct (no active web host)",
    };
  }

  const { hostname, decision } = state;
  const cc = decision.geo?.countryCode;
  const ccValid = cc && /^[A-Z]{2}$/.test(cc);

  if (decision.action === RULE_ACTIONS.PROXY) {
    const label = formatProxyLabel(decision.proxyProfile);
    return {
      text: ccValid ? cc : "PX",
      color: decision.isManualOverride ? "#d97706" : "#059669",
      title: `PROXIED: ${hostname}${ccValid ? ` [${cc}]` : ""}\nVia: ${label}\nReason: ${decision.reason}`,
    };
  }

  return {
    text: "",
    color: "#475569",
    title: `DIRECT: ${hostname}${ccValid ? ` [${cc}]` : ""}\nReason: ${decision.reason}`,
  };
}

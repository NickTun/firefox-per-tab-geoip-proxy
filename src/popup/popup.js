import {
  GEOIP_MODES,
  RULE_ACTIONS,
  countryCodeToFlag,
  getCountryName,
} from "../shared/constants.js";
import { formatProxyLabel } from "../shared/rules.js";

const elements = {
  globalToggle: document.getElementById("globalToggle"),
  modeSummary: document.getElementById("modeSummary"),
  statusBanner: document.getElementById("statusBanner"),
  statusBadge: document.getElementById("statusBadge"),
  overrideTag: document.getElementById("overrideTag"),
  proxyEndpoint: document.getElementById("proxyEndpoint"),
  hostValue: document.getElementById("hostValue"),
  geoValue: document.getElementById("geoValue"),
  ipValue: document.getElementById("ipValue"),
  reasonValue: document.getElementById("reasonValue"),
  statsValue: document.getElementById("statsValue"),
  tabControls: document.getElementById("tabControls"),
  overrideProxySelect: document.getElementById("overrideProxySelect"),
  btnForceProxy: document.getElementById("btnForceProxy"),
  btnForceDirect: document.getElementById("btnForceDirect"),
  btnResetTab: document.getElementById("btnResetTab"),
  btnRuleProxy: document.getElementById("btnRuleProxy"),
  btnRuleDirect: document.getElementById("btnRuleDirect"),
  btnReloadTab: document.getElementById("btnReloadTab"),
  btnOpenOptions: document.getElementById("btnOpenOptions"),
};

let activeTab = null;
let currentSettings = null;
let currentState = null;

function formatModeSummary(settings) {
  if (!settings) return "";
  if (!settings.enabled) return "Paused globally";
  const count = settings.geoip?.countries?.length || 0;
  if (settings.geoip?.mode === GEOIP_MODES.INCLUDE) {
    return `GeoIP: Proxy ${count} countr${count === 1 ? "y" : "ies"}`;
  }
  if (settings.geoip?.mode === GEOIP_MODES.EXCLUDE) {
    return `GeoIP: Proxy all except ${count}`;
  }
  return `Domain rules only (${settings.domainRules?.length || 0})`;
}

function populateProxySelect(settings, selectedId) {
  const select = elements.overrideProxySelect;
  select.innerHTML = "";
  const proxies = settings?.proxies || [];
  for (const proxy of proxies) {
    const opt = document.createElement("option");
    opt.value = proxy.id;
    opt.textContent = `${proxy.name} (${proxy.protocol.toUpperCase()})`;
    if (proxy.id === selectedId || (!selectedId && proxy.id === settings.defaultProxyId)) {
      opt.selected = true;
    }
    select.appendChild(opt);
  }
}

function render() {
  if (!currentSettings) return;

  elements.globalToggle.checked = Boolean(currentSettings.enabled);
  elements.modeSummary.textContent = formatModeSummary(currentSettings);
  populateProxySelect(currentSettings, currentState?.decision?.proxyProfile?.id);

  const hasWebHost = Boolean(currentState?.hostname);
  const decision = currentState?.decision;

  elements.statusBanner.classList.remove("status-proxy", "status-direct", "status-paused");

  if (!currentSettings.enabled) {
    elements.statusBanner.classList.add("status-paused");
    elements.statusBadge.textContent = "PAUSED";
    elements.proxyEndpoint.textContent = "All tabs routed directly";
    elements.overrideTag.classList.add("hidden");
  } else if (!hasWebHost) {
    elements.statusBanner.classList.add("status-direct");
    elements.statusBadge.textContent = "INTERNAL";
    elements.proxyEndpoint.textContent = "Not a proxyable web page";
    elements.overrideTag.classList.add("hidden");
  } else if (decision?.action === RULE_ACTIONS.PROXY) {
    elements.statusBanner.classList.add("status-proxy");
    elements.statusBadge.textContent = "PROXIED";
    elements.proxyEndpoint.textContent = formatProxyLabel(decision.proxyProfile);
    elements.overrideTag.classList.toggle("hidden", !decision.isManualOverride);
  } else {
    elements.statusBanner.classList.add("status-direct");
    elements.statusBadge.textContent = "DIRECT";
    elements.proxyEndpoint.textContent = "Direct connection (no proxy)";
    elements.overrideTag.classList.toggle("hidden", !decision?.isManualOverride);
  }

  elements.hostValue.textContent = currentState?.hostname || "—";

  const geo = decision?.geo;
  if (geo?.countryCode && /^[A-Z]{2}$/.test(geo.countryCode)) {
    const flag = countryCodeToFlag(geo.countryCode);
    const name = geo.countryName || getCountryName(geo.countryCode);
    const citySuffix = geo.city ? ` · ${geo.city}` : "";
    elements.geoValue.textContent = `${flag} ${name} (${geo.countryCode})${citySuffix}`;
  } else if (geo?.countryCode === "LOCAL") {
    elements.geoValue.textContent = "Local / Private Network";
  } else if (decision?.matchedRule?.type === "domain") {
    elements.geoValue.textContent = "Skipped (matched domain rule)";
  } else if (geo?.error) {
    elements.geoValue.textContent = `Unavailable (${geo.error})`;
  } else {
    elements.geoValue.textContent = "—";
  }

  elements.ipValue.textContent = geo?.ip || "—";
  elements.reasonValue.textContent = decision?.reason || "—";

  const stats = currentState?.stats || { proxiedRequests: 0, directRequests: 0 };
  elements.statsValue.textContent = `${stats.proxiedRequests} proxied · ${stats.directRequests} direct`;

  const disableControls = !hasWebHost || !currentSettings.enabled;
  elements.btnForceProxy.disabled = disableControls;
  elements.btnForceDirect.disabled = disableControls;
  elements.btnResetTab.disabled = !hasWebHost;
  elements.overrideProxySelect.disabled = disableControls;
  elements.btnRuleProxy.disabled = !hasWebHost;
  elements.btnRuleDirect.disabled = !hasWebHost;
  elements.btnReloadTab.disabled = !activeTab;
}

async function refresh() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  activeTab = tab || null;
  if (!activeTab) return;

  const response = await browser.runtime.sendMessage({
    type: "GET_TAB_STATE",
    tabId: activeTab.id,
  });
  currentSettings = response.settings;
  currentState = response.state;
  render();
}

async function addQuickDomainRule(action) {
  if (!currentSettings || !currentState?.hostname) return;
  const host = currentState.hostname;
  const existing = (currentSettings.domainRules || []).filter(
    (r) => r.pattern.trim().toLowerCase() !== host.toLowerCase()
  );
  const newRule = {
    id: `rule-${Date.now()}`,
    pattern: host,
    action,
    proxyId: action === RULE_ACTIONS.PROXY ? elements.overrideProxySelect.value || "" : "",
    enabled: true,
  };
  const updated = {
    ...currentSettings,
    domainRules: [newRule, ...existing],
  };
  const res = await browser.runtime.sendMessage({
    type: "SAVE_SETTINGS",
    settings: updated,
  });
  currentSettings = res.settings;
  const tabRes = await browser.runtime.sendMessage({
    type: "CLEAR_TAB_OVERRIDE",
    tabId: activeTab.id,
  });
  currentState = tabRes.state;
  render();
}

elements.globalToggle.addEventListener("change", async () => {
  const res = await browser.runtime.sendMessage({
    type: "SET_ENABLED",
    enabled: elements.globalToggle.checked,
  });
  currentSettings = res.settings;
  if (activeTab) {
    const tabRes = await browser.runtime.sendMessage({
      type: "GET_TAB_STATE",
      tabId: activeTab.id,
    });
    currentState = tabRes.state;
  }
  render();
});

elements.btnForceProxy.addEventListener("click", async () => {
  if (!activeTab) return;
  const res = await browser.runtime.sendMessage({
    type: "SET_TAB_OVERRIDE",
    tabId: activeTab.id,
    action: RULE_ACTIONS.PROXY,
    proxyId: elements.overrideProxySelect.value || "",
  });
  currentState = res.state;
  render();
});

elements.btnForceDirect.addEventListener("click", async () => {
  if (!activeTab) return;
  const res = await browser.runtime.sendMessage({
    type: "SET_TAB_OVERRIDE",
    tabId: activeTab.id,
    action: RULE_ACTIONS.DIRECT,
  });
  currentState = res.state;
  render();
});

elements.btnResetTab.addEventListener("click", async () => {
  if (!activeTab) return;
  const res = await browser.runtime.sendMessage({
    type: "CLEAR_TAB_OVERRIDE",
    tabId: activeTab.id,
  });
  currentState = res.state;
  render();
});

elements.btnRuleProxy.addEventListener("click", () => addQuickDomainRule(RULE_ACTIONS.PROXY));
elements.btnRuleDirect.addEventListener("click", () => addQuickDomainRule(RULE_ACTIONS.DIRECT));

elements.btnReloadTab.addEventListener("click", async () => {
  if (!activeTab) return;
  await browser.tabs.reload(activeTab.id);
  window.close();
});

elements.btnOpenOptions.addEventListener("click", () => {
  browser.runtime.openOptionsPage();
  window.close();
});

refresh().catch((err) => {
  elements.modeSummary.textContent = `Error: ${err?.message || err}`;
});

import {
  COUNTRY_NAMES,
  DEFAULT_SETTINGS,
  GEOIP_MODES,
  GEOIP_PROVIDERS,
  PROXY_PROTOCOLS,
  RULE_ACTIONS,
  countryCodeToFlag,
  getCountryName,
} from "../shared/constants.js";
import { formatProxyLabel } from "../shared/rules.js";
import {
  exportSettingsJson,
  importSettingsJson,
  normalizeCountryCodes,
  normalizeSettings,
} from "../shared/storage.js";

const el = {
  enabledCheckbox: document.getElementById("enabledCheckbox"),
  toast: document.getElementById("toast"),
  proxyList: document.getElementById("proxyList"),
  btnAddProxy: document.getElementById("btnAddProxy"),
  geoMode: document.getElementById("geoMode"),
  geoProxySelect: document.getElementById("geoProxySelect"),
  geoCountriesContainer: document.getElementById("geoCountriesContainer"),
  countryInput: document.getElementById("countryInput"),
  countryPicker: document.getElementById("countryPicker"),
  btnAddCountry: document.getElementById("btnAddCountry"),
  countryChips: document.getElementById("countryChips"),
  failureFallback: document.getElementById("failureFallback"),
  bypassPrivateCheckbox: document.getElementById("bypassPrivateCheckbox"),
  domainRulesEmpty: document.getElementById("domainRulesEmpty"),
  domainRulesList: document.getElementById("domainRulesList"),
  btnAddDomainRule: document.getElementById("btnAddDomainRule"),
  geoProvider: document.getElementById("geoProvider"),
  cacheTtlMinutes: document.getElementById("cacheTtlMinutes"),
  lookupTimeoutMs: document.getElementById("lookupTimeoutMs"),
  customEndpointFields: document.getElementById("customEndpointFields"),
  customEndpoint: document.getElementById("customEndpoint"),
  customCountryField: document.getElementById("customCountryField"),
  offlineDbBadge: document.getElementById("offlineDbBadge"),
  offlineDbStatusText: document.getElementById("offlineDbStatusText"),
  offlineDbPreset: document.getElementById("offlineDbPreset"),
  offlineDbIncludeIpv6: document.getElementById("offlineDbIncludeIpv6"),
  offlineDbCustomUrlWrap: document.getElementById("offlineDbCustomUrlWrap"),
  offlineDbCustomUrl: document.getElementById("offlineDbCustomUrl"),
  btnDownloadDb: document.getElementById("btnDownloadDb"),
  importDbFileInput: document.getElementById("importDbFileInput"),
  btnDeleteDb: document.getElementById("btnDeleteDb"),
  cacheStatsText: document.getElementById("cacheStatsText"),
  btnClearCache: document.getElementById("btnClearCache"),
  cidrList: document.getElementById("cidrList"),
  btnAddCidr: document.getElementById("btnAddCidr"),
  testHostInput: document.getElementById("testHostInput"),
  btnTestHost: document.getElementById("btnTestHost"),
  testResult: document.getElementById("testResult"),
  btnExport: document.getElementById("btnExport"),
  importFileInput: document.getElementById("importFileInput"),
  btnResetDefaults: document.getElementById("btnResetDefaults"),
  btnSaveTop: document.getElementById("btnSaveTop"),
  btnSaveBottom: document.getElementById("btnSaveBottom"),
};

let draft = normalizeSettings(DEFAULT_SETTINGS);
let toastTimer = null;

function showToast(message, isError = false) {
  el.toast.textContent = message;
  el.toast.classList.remove("hidden", "toast-error");
  if (isError) el.toast.classList.add("toast-error");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.classList.add("hidden");
  }, 3500);
}

function populateCountryPicker() {
  el.countryPicker.innerHTML = "";
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Quick pick country...";
  el.countryPicker.appendChild(placeholder);

  const entries = Object.entries(COUNTRY_NAMES).sort((a, b) => a[1].localeCompare(b[1]));
  for (const [code, name] of entries) {
    const opt = document.createElement("option");
    opt.value = code;
    opt.textContent = `${countryCodeToFlag(code)} ${name} (${code})`;
    el.countryPicker.appendChild(opt);
  }
}

function buildProxyOptions(selectEl, selectedId, includeDefaultOption = true) {
  selectEl.innerHTML = "";
  if (includeDefaultOption) {
    const defOpt = document.createElement("option");
    defOpt.value = "";
    defOpt.textContent = "Use Default Proxy";
    if (!selectedId) defOpt.selected = true;
    selectEl.appendChild(defOpt);
  }
  for (const proxy of draft.proxies) {
    const opt = document.createElement("option");
    opt.value = proxy.id;
    opt.textContent = `${proxy.name} (${proxy.protocol.toUpperCase()} ${proxy.host}:${proxy.port})`;
    if (proxy.id === selectedId) opt.selected = true;
    selectEl.appendChild(opt);
  }
}

function renderProxies() {
  el.proxyList.innerHTML = "";
  draft.proxies.forEach((proxy, idx) => {
    const item = document.createElement("div");
    item.className = "proxy-item";

    const top = document.createElement("div");
    top.className = "proxy-item-top";

    // Default radio
    const radioLabel = document.createElement("label");
    radioLabel.className = "default-radio";
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "defaultProxy";
    radio.checked = draft.defaultProxyId === proxy.id;
    radio.addEventListener("change", () => {
      draft.defaultProxyId = proxy.id;
    });
    radioLabel.append(radio, document.createTextNode("Default"));

    // Name
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.value = proxy.name;
    nameInput.placeholder = "Profile name";
    nameInput.addEventListener("input", () => {
      proxy.name = nameInput.value;
      refreshProxyDropdowns();
    });

    // Protocol
    const protoSelect = document.createElement("select");
    for (const [val, label] of [
      [PROXY_PROTOCOLS.SOCKS5, "SOCKS5"],
      [PROXY_PROTOCOLS.HTTP, "HTTP"],
    ]) {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = label;
      if (proxy.protocol === val) opt.selected = true;
      protoSelect.appendChild(opt);
    }

    // Host
    const hostInput = document.createElement("input");
    hostInput.type = "text";
    hostInput.value = proxy.host;
    hostInput.placeholder = "127.0.0.1";
    hostInput.addEventListener("input", () => {
      proxy.host = hostInput.value;
      refreshProxyDropdowns();
    });

    // Port
    const portInput = document.createElement("input");
    portInput.type = "number";
    portInput.min = "1";
    portInput.max = "65535";
    portInput.value = proxy.port;
    portInput.placeholder = "1080";
    portInput.addEventListener("input", () => {
      proxy.port = Number(portInput.value) || 0;
      refreshProxyDropdowns();
    });

    // Remove button
    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "btn btn-danger-ghost btn-sm";
    removeBtn.textContent = "Remove";
    removeBtn.disabled = draft.proxies.length <= 1;
    removeBtn.addEventListener("click", () => {
      if (draft.proxies.length <= 1) return;
      draft.proxies.splice(idx, 1);
      if (draft.defaultProxyId === proxy.id) {
        draft.defaultProxyId = draft.proxies[0].id;
      }
      renderProxies();
      refreshProxyDropdowns();
      renderDomainRules();
    });

    top.append(radioLabel, nameInput, protoSelect, hostInput, portInput, removeBtn);

    // Bottom row: proxyDNS (for SOCKS5) + optional auth
    const bottom = document.createElement("div");
    bottom.className = "proxy-item-bottom";

    const dnsLabel = document.createElement("label");
    dnsLabel.className = "checkbox-label";
    const dnsCheck = document.createElement("input");
    dnsCheck.type = "checkbox";
    dnsCheck.checked = proxy.protocol === PROXY_PROTOCOLS.SOCKS5 ? proxy.proxyDNS !== false : false;
    dnsCheck.disabled = proxy.protocol !== PROXY_PROTOCOLS.SOCKS5;
    dnsCheck.addEventListener("change", () => {
      proxy.proxyDNS = dnsCheck.checked;
    });
    const dnsText = document.createElement("span");
    dnsText.textContent = "Proxy DNS (SOCKS5)";
    dnsLabel.append(dnsCheck, dnsText);

    protoSelect.addEventListener("change", () => {
      proxy.protocol = protoSelect.value;
      const isSocks = proxy.protocol === PROXY_PROTOCOLS.SOCKS5;
      dnsCheck.disabled = !isSocks;
      if (isSocks) {
        proxy.proxyDNS = true;
        dnsCheck.checked = true;
      } else {
        proxy.proxyDNS = false;
        dnsCheck.checked = false;
      }
      refreshProxyDropdowns();
    });

    const userInput = document.createElement("input");
    userInput.type = "text";
    userInput.value = proxy.username || "";
    userInput.placeholder = "Username (optional)";
    userInput.autocomplete = "off";
    userInput.addEventListener("input", () => {
      proxy.username = userInput.value;
    });

    const passInput = document.createElement("input");
    passInput.type = "password";
    passInput.value = proxy.password || "";
    passInput.placeholder = "Password (optional)";
    passInput.autocomplete = "new-password";
    passInput.addEventListener("input", () => {
      proxy.password = passInput.value;
    });

    bottom.append(dnsLabel, userInput, passInput);
    item.append(top, bottom);
    el.proxyList.appendChild(item);
  });
}

function refreshProxyDropdowns() {
  buildProxyOptions(el.geoProxySelect, draft.geoip.proxyId, true);
  // Also refresh any per-rule proxy selects
  const selects = el.domainRulesList.querySelectorAll("select[data-rule-proxy]");
  selects.forEach((select) => {
    const idx = Number(select.dataset.ruleIndex);
    const rule = draft.domainRules[idx];
    if (rule) buildProxyOptions(select, rule.proxyId, true);
  });
}

function renderCountryChips() {
  el.countryChips.innerHTML = "";
  if (draft.geoip.countries.length === 0) {
    const empty = document.createElement("span");
    empty.className = "hint";
    empty.textContent = "No countries selected yet.";
    el.countryChips.appendChild(empty);
    return;
  }

  for (const code of draft.geoip.countries) {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = `${countryCodeToFlag(code)} ${code} · ${getCountryName(code)}`;

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.textContent = "×";
    removeBtn.title = `Remove ${code}`;
    removeBtn.addEventListener("click", () => {
      draft.geoip.countries = draft.geoip.countries.filter((c) => c !== code);
      renderCountryChips();
    });

    chip.appendChild(removeBtn);
    el.countryChips.appendChild(chip);
  }
}

function addCountriesFromInputs() {
  const combined = [
    ...draft.geoip.countries,
    ...normalizeCountryCodes(el.countryInput.value),
    ...(el.countryPicker.value ? [el.countryPicker.value] : []),
  ];
  draft.geoip.countries = normalizeCountryCodes(combined);
  el.countryInput.value = "";
  el.countryPicker.value = "";
  renderCountryChips();
}

function renderDomainRules() {
  el.domainRulesList.innerHTML = "";
  el.domainRulesEmpty.classList.toggle("hidden", draft.domainRules.length > 0);

  draft.domainRules.forEach((rule, idx) => {
    const row = document.createElement("div");
    row.className = "rule-item";

    const enabledBox = document.createElement("input");
    enabledBox.type = "checkbox";
    enabledBox.checked = rule.enabled !== false;
    enabledBox.title = "Enable rule";
    enabledBox.addEventListener("change", () => {
      rule.enabled = enabledBox.checked;
    });

    const patternInput = document.createElement("input");
    patternInput.type = "text";
    patternInput.value = rule.pattern;
    patternInput.placeholder = "*.example.com, .ru, or /regex/";
    patternInput.addEventListener("input", () => {
      rule.pattern = patternInput.value;
    });

    const actionSelect = document.createElement("select");
    for (const [val, label] of [
      [RULE_ACTIONS.PROXY, "PROXY"],
      [RULE_ACTIONS.DIRECT, "DIRECT"],
    ]) {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = label;
      if (rule.action === val) opt.selected = true;
      actionSelect.appendChild(opt);
    }

    const proxySelect = document.createElement("select");
    proxySelect.dataset.ruleProxy = "true";
    proxySelect.dataset.ruleIndex = String(idx);
    buildProxyOptions(proxySelect, rule.proxyId, true);
    proxySelect.disabled = rule.action === RULE_ACTIONS.DIRECT;
    proxySelect.addEventListener("change", () => {
      rule.proxyId = proxySelect.value;
    });

    actionSelect.addEventListener("change", () => {
      rule.action = actionSelect.value;
      proxySelect.disabled = rule.action === RULE_ACTIONS.DIRECT;
    });

    const actions = document.createElement("div");
    actions.className = "row-actions";

    const upBtn = document.createElement("button");
    upBtn.type = "button";
    upBtn.className = "btn btn-secondary btn-sm";
    upBtn.textContent = "↑";
    upBtn.title = "Move up";
    upBtn.disabled = idx === 0;
    upBtn.addEventListener("click", () => {
      if (idx === 0) return;
      [draft.domainRules[idx - 1], draft.domainRules[idx]] = [
        draft.domainRules[idx],
        draft.domainRules[idx - 1],
      ];
      renderDomainRules();
    });

    const downBtn = document.createElement("button");
    downBtn.type = "button";
    downBtn.className = "btn btn-secondary btn-sm";
    downBtn.textContent = "↓";
    downBtn.title = "Move down";
    downBtn.disabled = idx === draft.domainRules.length - 1;
    downBtn.addEventListener("click", () => {
      if (idx >= draft.domainRules.length - 1) return;
      [draft.domainRules[idx + 1], draft.domainRules[idx]] = [
        draft.domainRules[idx],
        draft.domainRules[idx + 1],
      ];
      renderDomainRules();
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-danger-ghost btn-sm";
    delBtn.textContent = "×";
    delBtn.title = "Delete rule";
    delBtn.addEventListener("click", () => {
      draft.domainRules.splice(idx, 1);
      renderDomainRules();
    });

    actions.append(upBtn, downBtn, delBtn);
    row.append(enabledBox, patternInput, actionSelect, proxySelect, actions);
    el.domainRulesList.appendChild(row);
  });
}

function renderLocalCidrs() {
  el.cidrList.innerHTML = "";
  if (!draft.geoip.localCidrs.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "No local CIDR overrides configured.";
    el.cidrList.appendChild(empty);
    return;
  }

  draft.geoip.localCidrs.forEach((entry, idx) => {
    const row = document.createElement("div");
    row.className = "cidr-item";

    const cidrInput = document.createElement("input");
    cidrInput.type = "text";
    cidrInput.value = entry.cidr;
    cidrInput.placeholder = "e.g. 203.0.113.0/24 or 2001:db8::/32";
    cidrInput.addEventListener("input", () => {
      entry.cidr = cidrInput.value;
    });

    const codeInput = document.createElement("input");
    codeInput.type = "text";
    codeInput.maxLength = 2;
    codeInput.value = entry.countryCode;
    codeInput.placeholder = "US";
    codeInput.addEventListener("input", () => {
      entry.countryCode = codeInput.value.toUpperCase();
    });

    const noteInput = document.createElement("input");
    noteInput.type = "text";
    noteInput.value = entry.note || "";
    noteInput.placeholder = "Optional note";
    noteInput.addEventListener("input", () => {
      entry.note = noteInput.value;
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-danger-ghost btn-sm";
    delBtn.textContent = "×";
    delBtn.addEventListener("click", () => {
      draft.geoip.localCidrs.splice(idx, 1);
      renderLocalCidrs();
    });

    row.append(cidrInput, codeInput, noteInput, delBtn);
    el.cidrList.appendChild(row);
  });
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function updateOfflineDbStatus(status) {
  const installed = Boolean(status?.installed);
  el.offlineDbBadge.textContent = installed ? "Installed (Local)" : "Not Installed";
  el.offlineDbBadge.classList.toggle("db-badge-installed", installed);
  el.offlineDbBadge.classList.toggle("db-badge-empty", !installed);
  el.btnDeleteDb.disabled = !installed;

  if (!installed) {
    el.offlineDbStatusText.textContent =
      "No offline database downloaded yet. Download one below for instant, 100% local GeoIP lookups.";
    return;
  }

  const parts = [
    status.label || "Local GeoIP DB",
    `${(status.ipv4Count || 0).toLocaleString()} IPv4`,
    `${(status.ipv6Count || 0).toLocaleString()} IPv6 ranges`,
    formatBytes(status.byteSize),
  ];
  if (status.updatedAt) {
    parts.push(`Updated ${new Date(status.updatedAt).toLocaleString()}`);
  }
  el.offlineDbStatusText.textContent = parts.join(" · ");
}

function setDbBusy(busy, message = "") {
  el.btnDownloadDb.disabled = busy;
  el.offlineDbPreset.disabled = busy;
  el.offlineDbIncludeIpv6.disabled = busy;
  el.offlineDbCustomUrl.disabled = busy;
  el.importDbFileInput.disabled = busy;
  if (busy) {
    el.btnDeleteDb.disabled = true;
    el.btnDownloadDb.textContent = message || "Downloading...";
  } else {
    el.btnDownloadDb.textContent = "Download Database";
  }
}

function syncVisibility() {
  el.geoCountriesContainer.classList.toggle("hidden", draft.geoip.mode === GEOIP_MODES.DISABLED);
  el.customEndpointFields.classList.toggle(
    "hidden",
    draft.geoip.provider !== GEOIP_PROVIDERS.CUSTOM
  );
  const isCustomDb = el.offlineDbPreset.value === "custom";
  el.offlineDbCustomUrlWrap.classList.toggle("hidden", !isCustomDb);
  el.offlineDbIncludeIpv6.closest(".field").classList.toggle("hidden", isCustomDb);
}

function updateCacheStats(stats) {
  if (!stats) return;
  el.cacheStatsText.textContent = `Cache: ${stats.geoEntries || 0} GeoIP · ${stats.dnsEntries || 0} DNS entries`;
}

function renderAll() {
  el.enabledCheckbox.checked = Boolean(draft.enabled);
  el.geoMode.value = draft.geoip.mode;
  el.failureFallback.value = draft.lookupFailureAction;
  el.bypassPrivateCheckbox.checked = draft.bypassPrivateNetworks !== false;
  el.geoProvider.value = draft.geoip.provider;
  el.cacheTtlMinutes.value = draft.geoip.cacheTtlMinutes;
  el.lookupTimeoutMs.value = draft.geoip.lookupTimeoutMs;
  el.customEndpoint.value = draft.geoip.customEndpoint || "";
  el.customCountryField.value = draft.geoip.customCountryField || "country_code";

  renderProxies();
  buildProxyOptions(el.geoProxySelect, draft.geoip.proxyId, true);
  renderCountryChips();
  renderDomainRules();
  renderLocalCidrs();
  syncVisibility();
}

function collectScalarFields() {
  draft.enabled = el.enabledCheckbox.checked;
  draft.geoip.mode = el.geoMode.value;
  draft.geoip.proxyId = el.geoProxySelect.value;
  draft.lookupFailureAction = el.failureFallback.value;
  draft.bypassPrivateNetworks = el.bypassPrivateCheckbox.checked;
  draft.geoip.provider = el.geoProvider.value;
  draft.geoip.cacheTtlMinutes = Number(el.cacheTtlMinutes.value);
  draft.geoip.lookupTimeoutMs = Number(el.lookupTimeoutMs.value);
  draft.geoip.customEndpoint = el.customEndpoint.value.trim();
  draft.geoip.customCountryField = el.customCountryField.value.trim() || "country_code";
}

async function save() {
  collectScalarFields();
  if (el.countryInput.value.trim() || el.countryPicker.value) {
    addCountriesFromInputs();
  }
  const normalized = normalizeSettings(draft);
  const res = await browser.runtime.sendMessage({
    type: "SAVE_SETTINGS",
    settings: normalized,
  });
  draft = res.settings;
  renderAll();
  updateCacheStats(res.cacheStats);
  showToast("Settings saved and active tabs re-evaluated.");
}

// Event listeners
el.btnAddProxy.addEventListener("click", () => {
  const id = `proxy-${Date.now()}`;
  draft.proxies.push({
    id,
    name: `Proxy ${draft.proxies.length + 1}`,
    protocol: PROXY_PROTOCOLS.SOCKS5,
    host: "127.0.0.1",
    port: 1080,
    proxyDNS: true,
    username: "",
    password: "",
  });
  renderProxies();
  refreshProxyDropdowns();
});

el.geoMode.addEventListener("change", () => {
  draft.geoip.mode = el.geoMode.value;
  syncVisibility();
});

el.geoProxySelect.addEventListener("change", () => {
  draft.geoip.proxyId = el.geoProxySelect.value;
});

el.btnAddCountry.addEventListener("click", addCountriesFromInputs);
el.countryPicker.addEventListener("change", () => {
  if (el.countryPicker.value) addCountriesFromInputs();
});
el.countryInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    addCountriesFromInputs();
  }
});

el.btnAddDomainRule.addEventListener("click", () => {
  draft.domainRules.push({
    id: `rule-${Date.now()}`,
    pattern: "",
    action: RULE_ACTIONS.PROXY,
    proxyId: "",
    enabled: true,
  });
  renderDomainRules();
});

el.geoProvider.addEventListener("change", () => {
  draft.geoip.provider = el.geoProvider.value;
  syncVisibility();
});

el.offlineDbPreset.addEventListener("change", syncVisibility);

el.btnDownloadDb.addEventListener("click", async () => {
  const preset = el.offlineDbPreset.value;
  let message;
  if (preset === "custom") {
    const url = el.offlineDbCustomUrl.value.trim();
    if (!url) {
      showToast("Enter a custom CSV or .csv.gz URL to download.", true);
      return;
    }
    message = {
      type: "DOWNLOAD_OFFLINE_DB",
      urls: [url],
      label: "Custom Offline DB",
    };
  } else {
    message = {
      type: "DOWNLOAD_OFFLINE_DB",
      presetId: preset,
      includeIpv6: el.offlineDbIncludeIpv6.checked,
    };
  }

  setDbBusy(true, "Downloading & indexing...");
  try {
    const res = await browser.runtime.sendMessage(message);
    if (res.error) {
      showToast(`Download failed: ${res.error}`, true);
      return;
    }
    updateOfflineDbStatus(res.dbStatus);
    updateCacheStats(res.cacheStats);
    showToast(
      `Offline GeoIP DB ready: ${(res.dbStatus.ipv4Count || 0).toLocaleString()} IPv4 & ${(res.dbStatus.ipv6Count || 0).toLocaleString()} IPv6 ranges.`
    );
  } catch (err) {
    showToast(`Download failed: ${err?.message || err}`, true);
  } finally {
    setDbBusy(false);
    // Re-sync delete button enabled state from current badge
    el.btnDeleteDb.disabled = !el.offlineDbBadge.classList.contains("db-badge-installed");
  }
});

el.importDbFileInput.addEventListener("change", async () => {
  const file = el.importDbFileInput.files?.[0];
  if (!file) return;
  setDbBusy(true, "Importing...");
  try {
    let text;
    if (file.name.toLowerCase().endsWith(".gz") && typeof DecompressionStream === "function") {
      const stream = file.stream().pipeThrough(new DecompressionStream("gzip"));
      text = await new Response(stream).text();
    } else {
      text = await file.text();
    }
    const res = await browser.runtime.sendMessage({
      type: "IMPORT_OFFLINE_DB",
      text,
      label: file.name,
    });
    if (res.error) {
      showToast(`Import failed: ${res.error}`, true);
      return;
    }
    updateOfflineDbStatus(res.dbStatus);
    updateCacheStats(res.cacheStats);
    showToast(
      `Imported "${file.name}": ${(res.dbStatus.ipv4Count || 0).toLocaleString()} IPv4 & ${(res.dbStatus.ipv6Count || 0).toLocaleString()} IPv6 ranges.`
    );
  } catch (err) {
    showToast(`Import failed: ${err?.message || err}`, true);
  } finally {
    el.importDbFileInput.value = "";
    setDbBusy(false);
    el.btnDeleteDb.disabled = !el.offlineDbBadge.classList.contains("db-badge-installed");
  }
});

el.btnDeleteDb.addEventListener("click", async () => {
  setDbBusy(true, "Deleting...");
  try {
    const res = await browser.runtime.sendMessage({ type: "CLEAR_OFFLINE_DB" });
    updateOfflineDbStatus(res.dbStatus);
    showToast("Offline GeoIP database deleted.");
  } catch (err) {
    showToast(`Failed to delete database: ${err?.message || err}`, true);
  } finally {
    setDbBusy(false);
    el.btnDeleteDb.disabled = !el.offlineDbBadge.classList.contains("db-badge-installed");
  }
});

el.btnAddCidr.addEventListener("click", () => {
  draft.geoip.localCidrs.push({ cidr: "", countryCode: "", note: "" });
  renderLocalCidrs();
});

el.btnClearCache.addEventListener("click", async () => {
  const res = await browser.runtime.sendMessage({ type: "CLEAR_CACHE" });
  updateCacheStats(res.cacheStats);
  showToast("GeoIP & DNS cache cleared.");
});

el.btnTestHost.addEventListener("click", async () => {
  const host = el.testHostInput.value.trim();
  if (!host) {
    showToast("Enter a hostname or IP to test.", true);
    return;
  }
  collectScalarFields();
  el.testResult.classList.remove("hidden");
  el.testResult.textContent = `Evaluating "${host}"...`;

  const res = await browser.runtime.sendMessage({
    type: "TEST_HOST",
    host,
    settings: normalizeSettings(draft),
  });

  if (res.error) {
    el.testResult.textContent = `Error: ${res.error}`;
    return;
  }

  const d = res.decision;
  const lines = [
    `Host:      ${d.hostname}`,
    `Decision:  ${d.action.toUpperCase()}`,
    `Route:     ${d.action === RULE_ACTIONS.PROXY ? formatProxyLabel(d.proxyProfile) : "Direct"}`,
    `ProxyInfo: ${JSON.stringify(d.proxyInfo)}`,
    `Reason:    ${d.reason}`,
  ];
  if (d.geo) {
    const geoLabel = d.geo.countryCode
      ? `${countryCodeToFlag(d.geo.countryCode)} ${d.geo.countryCode} (${d.geo.countryName || ""})`
      : d.geo.error || "Unknown";
    lines.push(`GeoIP:     ${geoLabel}`);
    if (d.geo.ip) lines.push(`IP:        ${d.geo.ip}`);
    if (d.geo.source) lines.push(`Source:    ${d.geo.source}${d.geo.cached ? " (cached)" : ""}`);
  }
  el.testResult.textContent = lines.join("\n");
});

el.testHostInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    el.btnTestHost.click();
  }
});

el.btnExport.addEventListener("click", () => {
  collectScalarFields();
  const json = exportSettingsJson(draft);
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "per-tab-geoip-proxy-settings.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

el.importFileInput.addEventListener("change", async () => {
  const file = el.importFileInput.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    draft = importSettingsJson(text);
    renderAll();
    showToast("Imported settings into editor. Click Save Changes to apply.");
  } catch (err) {
    showToast(`Failed to import JSON: ${err?.message || err}`, true);
  } finally {
    el.importFileInput.value = "";
  }
});

el.btnResetDefaults.addEventListener("click", () => {
  draft = normalizeSettings(DEFAULT_SETTINGS);
  renderAll();
  showToast("Reset to default settings. Click Save Changes to apply.");
});

el.btnSaveTop.addEventListener("click", () => save().catch((e) => showToast(e.message, true)));
el.btnSaveBottom.addEventListener("click", () => save().catch((e) => showToast(e.message, true)));

async function init() {
  populateCountryPicker();
  const res = await browser.runtime.sendMessage({ type: "GET_SETTINGS" });
  draft = normalizeSettings(res.settings);
  renderAll();
  updateCacheStats(res.cacheStats);
  updateOfflineDbStatus(res.dbStatus);
}

init().catch((err) => showToast(`Failed to load settings: ${err?.message || err}`, true));

<img src="assets/icon.svg" width="64" height="64" alt="Per-Tab GeoIP Proxy">

# firefox-per-tab-geoip-proxy

A Firefox WebExtension that proxies **entire tabs** based on the **GeoIP country** and/or **domain rules** of each tab's main host.

## Features

- **Whole-Tab Proxying**: When a tab navigates to a website (`main_frame`), the extension evaluates the main host's domain rules and GeoIP country. If the decision is to proxy, **every request from that tab** (scripts, images, XHR/fetch, subframes, WebSockets — even third-party CDNs) follows the chosen proxy. Otherwise, the tab stays direct.
- **Automatic Re-Evaluation on Main Host Change**: Whenever the tab's main host changes (new navigation, server-side redirect, or cached/back-forward navigation), the routing decision is automatically re-evaluated for the new host and any previous per-tab manual override is cleared.
- **HTTP & SOCKS5 Proxy Profiles (Including Local Proxies)**:
  - Supports multiple named proxy profiles with a configurable default (pre-configured with `127.0.0.1:1080` SOCKS5 and `127.0.0.1:8080` HTTP templates).
  - **SOCKS5**: Supports `proxyDNS` (enabled by default to prevent DNS leaks) and optional username/password authentication.
  - **HTTP**: Supports optional Basic auth (`proxyAuthorizationHeader`).
- **Flexible Rule Engine**:
  - **Domain Rules (Priority 1)**: Exact host (`example.com`), subdomain wildcard (`*.example.com`), suffix (`.ru`), glob (`*cdn*.example.com`), or regex (`/^api\..*\.org$/`) → `PROXY` (with optional specific proxy profile) or `DIRECT`. Matching a domain rule skips GeoIP lookup.
  - **Private/Local Bypass**: Automatically bypasses `localhost`, `127.0.0.0/8`, RFC1918, `::1`, and `.local` hosts (configurable).
  - **GeoIP Country Rules (Priority 2)**:
    - *Include mode*: Proxy tabs whose main host is in selected countries.
    - *Exclude mode*: Proxy all tabs *except* those in selected countries.
    - *Disabled*: Domain rules only.
  - **Lookup Failure Fallback**: Choose fail-open (`Direct`) or fail-closed (`Proxy`) when DNS or GeoIP lookup fails.
- **Downloadable Offline GeoIP Database & Caching**:
  - Resolves hostnames via `browser.dns.resolve`.
  - **One-click offline GeoIP database download** inside Settings (`ASN Country`, `Geo-Whois-ASN Country`, `DB-IP Country Lite`, custom `.csv`/`.csv.gz` URL, or local CSV file import). Compiled into compact `TypedArray` binary-search tables in Firefox IndexedDB (`<1 ms` per lookup, zero external API calls once downloaded).
  - Supports **manual local CIDR/IP overrides** (IPv4 & IPv6, longest-prefix match, checked before the offline database and online APIs).
  - Online fallback providers (`ipwho.is`, `ipapi.co`, `ip-api.com`, or custom JSON endpoint) with persistent TTL caching (extension background lookups always go direct so they never loop through the proxy).
- **Toolbar Popup & Settings UI**:
  - Per-tab badge showing proxied status / country code.
  - Popup displays current tab's main host, resolved IP, GeoIP country, routing decision, request counters, per-tab Force Proxy / Force Direct / Reset controls, and one-click domain rules.
  - Full Settings page with a live **Test Host** dry-run tool and JSON export/import.

## Loading in Firefox (No Build Step Required)

1. Clone or download this repository.
2. Open Firefox and navigate to `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on...**.
4. Select [`manifest.json`](manifest.json) from the repository root.
5. Click the extension toolbar icon → **Settings** to configure your HTTP or SOCKS5 proxy (e.g. `127.0.0.1:1080`) and GeoIP/domain rules.

## Project Structure

```
├── manifest.json                         # Firefox Manifest V2 extension manifest
├── assets/icon.svg                       # Extension icon
├── src/
│   ├── shared/
│   │   ├── constants.js                  # Defaults, enums, country helpers
│   │   ├── ip-utils.js                   # IPv4/IPv6 parsing, private IP & CIDR matching
│   │   ├── rules.js                      # Domain/GeoIP evaluation & Firefox ProxyInfo builder
│   │   ├── geoip.js                      # DNS + local CIDR + offline DB + online GeoIP resolver
│   │   ├── offline-db.js                 # Downloadable CSV/.csv.gz parser, TypedArray binary search & IndexedDB store
│   │   └── storage.js                    # Settings normalization, persistence & JSON backup
│   ├── background/
│   │   ├── background.html               # Persistent MV2 background page (ES module loader)
│   │   ├── tab-proxy-manager.js          # Per-tab routing state machine & proxy.onRequest handler
│   │   └── background.js                 # Firefox API wiring (proxy, dns, tabs, webNavigation)
│   ├── popup/                            # Toolbar popup UI
│   └── options/                          # Full settings UI
└── tests/                                # Node.js unit test suite
```

## Building a `.xpi` Package

Build an unsigned `.xpi` locally (zero external dependencies, requires Node.js 18+):

```bash
npm run build
```

This outputs `dist/firefox-per-tab-geoip-proxy-<version>.xpi`.

GitHub Actions (`.github/workflows/build-xpi.yml`) also runs `npm test` and `npm run build` automatically on every push to `main` (uploading the `.xpi` as a workflow artifact) and attaches it to a GitHub Release whenever a `v*` tag is pushed.

## Running Tests

Requires Node.js 18+:

```bash
npm test
```

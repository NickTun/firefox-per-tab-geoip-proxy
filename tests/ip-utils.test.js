import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  extractHostname,
  findMatchingLocalCidr,
  getIpVersion,
  isLocalHostname,
  isPrivateIp,
  matchCidr,
  normalizeHostname,
  parseIPv4,
  parseIPv6,
} from "../src/shared/ip-utils.js";

describe("ip-utils", () => {
  it("normalizes hostnames and extracts proxyable URL hostnames", () => {
    assert.equal(normalizeHostname("  Example.COM. "), "example.com");
    assert.equal(normalizeHostname("[::1]"), "::1");

    assert.equal(extractHostname("https://Sub.Example.com:8443/path?q=1"), "sub.example.com");
    assert.equal(extractHostname("http://127.0.0.1:8080/test"), "127.0.0.1");
    assert.equal(extractHostname("wss://[::1]:9000/ws"), "::1");
    assert.equal(extractHostname("about:blank"), null);
    assert.equal(extractHostname("moz-extension://abc-123/options.html"), null);
    assert.equal(extractHostname("file:///tmp/test.html"), null);
    assert.equal(extractHostname("not a url"), null);
  });

  it("parses IPv4 and IPv6 addresses accurately", () => {
    assert.equal(parseIPv4("0.0.0.0"), 0);
    assert.equal(parseIPv4("255.255.255.255"), 0xffffffff);
    assert.equal(parseIPv4("192.168.1.1"), 3232235777);
    assert.equal(parseIPv4("256.0.0.1"), null);
    assert.equal(parseIPv4("01.2.3.4"), null);

    assert.equal(parseIPv6("::1"), 1n);
    assert.equal(parseIPv6("2001:db8::1"), (0x20010db8n << 96n) | 1n);
    assert.equal(parseIPv6("::ffff:192.168.1.1"), (0xffffn << 32n) | 3232235777n);
    assert.equal(parseIPv6("2001::db8::1"), null);

    assert.equal(getIpVersion("1.1.1.1"), 4);
    assert.equal(getIpVersion("2606:4700:4700::1111"), 6);
    assert.equal(getIpVersion("example.com"), 0);
  });

  it("identifies private/local IPs and local hostnames", () => {
    assert.equal(isPrivateIp("127.0.0.1"), true);
    assert.equal(isPrivateIp("10.20.30.40"), true);
    assert.equal(isPrivateIp("172.16.5.1"), true);
    assert.equal(isPrivateIp("172.31.255.254"), true);
    assert.equal(isPrivateIp("192.168.0.10"), true);
    assert.equal(isPrivateIp("169.254.1.2"), true);
    assert.equal(isPrivateIp("::1"), true);
    assert.equal(isPrivateIp("fc00::1"), true);
    assert.equal(isPrivateIp("fe80::abcd"), true);
    assert.equal(isPrivateIp("::ffff:192.168.1.5"), true);

    assert.equal(isPrivateIp("1.1.1.1"), false);
    assert.equal(isPrivateIp("8.8.8.8"), false);
    assert.equal(isPrivateIp("172.32.0.1"), false);
    assert.equal(isPrivateIp("2606:4700:4700::1111"), false);
    assert.equal(isPrivateIp("::ffff:8.8.8.8"), false);

    assert.equal(isLocalHostname("localhost"), true);
    assert.equal(isLocalHostname("app.localhost"), true);
    assert.equal(isLocalHostname("printer.local"), true);
    assert.equal(isLocalHostname("127.0.0.1"), true);
    assert.equal(isLocalHostname("example.com"), false);
  });

  it("matches IPv4/IPv6 CIDRs and picks longest-prefix local override", () => {
    assert.equal(matchCidr("203.0.113.42", "203.0.113.0/24"), true);
    assert.equal(matchCidr("203.0.114.1", "203.0.113.0/24"), false);
    assert.equal(matchCidr("1.1.1.1", "1.1.1.1"), true);
    assert.equal(matchCidr("2001:db8:abcd::1", "2001:db8::/32"), true);
    assert.equal(matchCidr("2001:db9::1", "2001:db8::/32"), false);

    const match = findMatchingLocalCidr("203.0.113.10", [
      { cidr: "203.0.0.0/16", countryCode: "US", note: "Broad" },
      { cidr: "203.0.113.0/24", countryCode: "DE", note: "Specific" },
    ]);
    assert.equal(match?.countryCode, "DE");
    assert.equal(match?.note, "Specific");
  });
});

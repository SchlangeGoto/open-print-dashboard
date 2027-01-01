import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parsePairingQr } from "../src/lib/pairing";

describe("parsePairingQr", () => {
  it("parses valid pairing codes, decodes params, strips fragments, and normalizes URLs", () => {
    const result = parsePairingQr(
      "  OPD-PAIR://V1/?url=https%3A%2F%2Fprint.example.com%2Fapi%2Fv1%2F&token=abc+123&url=https%3A%2F%2Fignored.example.com#frag  ",
    );
    assert.deepEqual(result, {
      serverUrl: "https://print.example.com",
      token: "abc 123",
    });
  });

  it("allows plain HTTP for private LAN and loopback addresses", () => {
    const result = parsePairingQr(
      "opd-pair://v1?url=http%3A%2F%2F192.168.1.25%3A8000&token=tok",
    );
    assert.deepEqual(result, {
      serverUrl: "http://192.168.1.25:8000",
      token: "tok",
    });

    const ipv6 = parsePairingQr(
      "opd-pair://v1?url=http%3A%2F%2F%5B%3A%3A1%5D%3A8000&token=tok",
    );
    assert.deepEqual(ipv6, {
      serverUrl: "http://[::1]:8000",
      token: "tok",
    });
  });

  it("rejects empty, non-pairing, incomplete, unsupported, and malformed codes", () => {
    assert.deepEqual(parsePairingQr("   "), {
      error: "That QR code is empty.",
    });
    assert.ok("error" in parsePairingQr("https://example.com"));
    assert.ok("error" in parsePairingQr("opd-pair://v1"));
    assert.ok("error" in parsePairingQr("opd-pair://v2?url=https://a.com&token=t"));
    assert.ok("error" in parsePairingQr("opd-pair://v1?url=%E0%A4%A&token=t"));
  });

  it("validates missing fields and token length bounds", () => {
    assert.ok("error" in parsePairingQr("opd-pair://v1?url=https://a.com"));
    assert.ok("error" in parsePairingQr("opd-pair://v1?token=abc"));

    const maxToken = "x".repeat(256);
    assert.deepEqual(
      parsePairingQr(`opd-pair://v1?url=https://a.com&token=${maxToken}`),
      { serverUrl: "https://a.com", token: maxToken },
    );
    assert.ok(
      "error" in
        parsePairingQr(`opd-pair://v1?url=https://a.com&token=${"x".repeat(257)}`),
    );
  });

  it("rejects non-HTTP(S), credentials, queries/fragments in url, and public HTTP", () => {
    for (const badUrl of [
      "a.com",
      "ftp://a.com",
      "https://user:pass@a.com",
      "https://a.com?x=1",
      "https://a.com#h",
      "http://print.example.com",
    ]) {
      const encoded = encodeURIComponent(badUrl);
      assert.ok(
        "error" in parsePairingQr(`opd-pair://v1?url=${encoded}&token=tok`),
        `expected error for ${badUrl}`,
      );
    }
  });
});

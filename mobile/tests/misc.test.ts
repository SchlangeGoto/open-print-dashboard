import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  COLOR_PRESETS,
  DEFAULT_COLOR_HEX,
  HEX_COLOR_EXAMPLE,
} from "../src/lib/color-presets";
import { HOSTED_SERVER_URL, isHostedServer } from "../src/lib/config";
import { normalizeHex } from "../src/lib/format";
import { newRequestId } from "../src/lib/id";
import { parseSuggestion } from "../src/lib/suggested-filament";

describe("config helpers", () => {
  it("matches HOSTED_SERVER_URL with or without trailing slashes", () => {
    assert.equal(isHostedServer(HOSTED_SERVER_URL), true);
    assert.equal(isHostedServer(`${HOSTED_SERVER_URL}///`), true);
    assert.equal(isHostedServer("https://selfhosted.example.com"), false);
    assert.equal(isHostedServer(null), false);
    assert.equal(isHostedServer(undefined), false);
  });
});

describe("color presets", () => {
  it("uses valid normalized 6-digit hex colors", () => {
    assert.ok(COLOR_PRESETS.length > 0);
    for (const preset of COLOR_PRESETS) {
      assert.ok(preset.name.trim().length > 0);
      assert.equal(normalizeHex(preset.hex), preset.hex);
    }
    assert.equal(normalizeHex(DEFAULT_COLOR_HEX), DEFAULT_COLOR_HEX);
    assert.equal(normalizeHex(HEX_COLOR_EXAMPLE), HEX_COLOR_EXAMPLE);
  });
});

describe("newRequestId", () => {
  it("generates unique three-part request identifiers", () => {
    const first = newRequestId();
    const second = newRequestId();
    assert.notEqual(first, second);
    assert.equal(first.split("-").filter(Boolean).length, 3);
  });
});

describe("parseSuggestion", () => {
  it("parses JSON objects and returns null for invalid or non-object values", () => {
    assert.equal(parseSuggestion(undefined), null);
    assert.equal(parseSuggestion(""), null);
    assert.equal(parseSuggestion("{bad"), null);
    assert.equal(parseSuggestion("null"), null);
    assert.equal(parseSuggestion('"PLA"'), null);
    assert.deepEqual(
      parseSuggestion(JSON.stringify({ sku: "A00-K0", refill: true })),
      { sku: "A00-K0", refill: true },
    );
  });
});

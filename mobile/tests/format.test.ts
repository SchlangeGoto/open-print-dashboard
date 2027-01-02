import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  formatDate,
  formatError,
  formatPrice,
  formatTraySlot,
  formatWeight,
  getInitials,
  isLightColor,
  normalizeHex,
  percent,
} from "../src/lib/format";

describe("format helpers", () => {
  it("formats weights in grams and kilograms", () => {
    assert.equal(formatWeight(null), "Not set");
    assert.equal(formatWeight(undefined), "Not set");
    assert.equal(formatWeight(Number.NaN), "Not set");
    assert.equal(formatWeight(249.6), "250 g");
    assert.equal(formatWeight(1000), "1 kg");
    assert.equal(formatWeight(1250), "1.3 kg");
  });

  it("computes clamped percentages", () => {
    assert.equal(percent(500, null), 0);
    assert.equal(percent(500, 0), 0);
    assert.equal(percent(-10, 100), 0);
    assert.equal(percent(150, 100), 100);
    assert.equal(percent(333, 1000), 33);
  });

  it("formats prices and AMS tray slots", () => {
    assert.equal(formatPrice(null), "Not set");
    assert.equal(formatPrice(20), "€20/kg");
    assert.equal(formatPrice(19.95), "€19.95/kg");

    assert.equal(formatTraySlot(null, 0), null);
    assert.equal(formatTraySlot(0, null), null);
    assert.equal(formatTraySlot(-1, 0), "External");
    assert.equal(formatTraySlot(0, 1), "AMS 1 · Slot 2");
  });

  it("formats dates safely", () => {
    assert.equal(formatDate(null), "Not set");
    assert.equal(formatDate("not-a-date"), "Not set");
    assert.match(formatDate("2026-05-15T12:00:00Z"), /2026/);
  });

  it("computes initials from names and emails", () => {
    assert.equal(getInitials(null, ""), "?");
    assert.equal(getInitials("", "alice@example.com"), "AL");
    assert.equal(getInitials("   ", "alice@example.com"), "?");
    assert.equal(getInitials("Jane"), "JA");
    assert.equal(getInitials("Ada Byron Lovelace"), "AL");
  });

  it("normalizes hex colors and detects light colors", () => {
    assert.equal(normalizeHex(" #f9a "), "#FF99AA");
    assert.equal(normalizeHex("0a2989"), "#0A2989");
    assert.equal(normalizeHex("#12345"), null);
    assert.equal(normalizeHex("#zzzzzz"), null);

    assert.equal(isLightColor("#FFFFFF"), true);
    assert.equal(isLightColor("#ff0"), true);
    assert.equal(isLightColor("#000000"), false);
    assert.equal(isLightColor("#0A2989"), false);
    assert.equal(isLightColor("invalid"), false);
  });

  it("formats network, generic, and unknown errors", () => {
    assert.match(
      formatError(new Error("Network request failed")),
      /Can't reach the server/,
    );
    assert.match(
      formatError(new Error("Failed to fetch")),
      /Can't reach the server/,
    );
    assert.equal(formatError(new Error("Boom")), "Boom");
    assert.equal(formatError("oops"), "Something went wrong. Try again.");
  });
});

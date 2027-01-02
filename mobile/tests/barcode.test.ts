import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { LINEAR_BARCODE_TYPES, normalizeBarcode } from "../src/lib/barcode";

describe("LINEAR_BARCODE_TYPES", () => {
  it("contains linear formats and excludes QR codes", () => {
    assert.ok(LINEAR_BARCODE_TYPES.includes("ean13"));
    assert.ok(LINEAR_BARCODE_TYPES.includes("code128"));
    assert.equal(LINEAR_BARCODE_TYPES.includes("qr"), false);
  });
});

describe("normalizeBarcode", () => {
  it("trims whitespace and normalizes ITF-14 and UPC-A GTIN payloads", () => {
    assert.equal(normalizeBarcode("  04006381333931  ", "itf14"), "4006381333931");
    assert.equal(normalizeBarcode("14006381333931", "itf14"), "14006381333931");
    assert.equal(normalizeBarcode("036000291452", "upc_a"), "0036000291452");
    assert.equal(normalizeBarcode("4006381333931", "ean13"), "4006381333931");
    assert.equal(normalizeBarcode("036000291452"), "0036000291452");
    assert.equal(normalizeBarcode("04006381333931"), "4006381333931");
  });

  it("does not rewrite non-GTIN barcode payloads", () => {
    assert.equal(normalizeBarcode("036000291452", "code128"), "036000291452");
    assert.equal(normalizeBarcode("04006381333931", "code39"), "04006381333931");
    assert.equal(normalizeBarcode("  ABC-123  ", "code128"), "ABC-123");
  });
});

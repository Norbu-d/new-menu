import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { byLabel } from "../src/owner/tables.js";
import { businessDate, businessDayStart } from "../src/lib/businessDay.js";
import { D, formatNu, lineGst, totals } from "../src/lib/money.js";
import { shortCodeFor } from "../src/orders/create.js";

describe("money", () => {
  it("GST per line, inclusive and exclusive, half-up to 2 dp", () => {
    assert.equal(lineGst(D("180"), 2, D("5"), true).toFixed(2), "17.14");
    assert.equal(lineGst(D("180"), 2, D("5"), false).toFixed(2), "18.00");
    assert.equal(lineGst(D("0.10"), 1, D("5"), false).toFixed(2), "0.01"); // 0.005 rounds up
    assert.equal(lineGst(D("180"), 2, D("0"), true).toFixed(2), "0.00");
  });

  it("sums line GST rather than taxing the total", () => {
    const lines = [1, 2, 3].map(() => ({ price_snapshot: D("10.10"), qty: 1, gst_amount: lineGst(D("10.10"), 1, D("5"), false) }));
    const t = totals(lines, false);
    assert.equal(t.gst.toFixed(2), "1.53"); // 3 x 0.51, not 30.30 x 5% = 1.515 -> 1.52
    assert.equal(t.total.toFixed(2), "31.83");
  });

  it("formats Nu without pointless decimals", () => {
    assert.equal(formatNu(D("180")), "Nu 180");
    assert.equal(formatNu(D("182.5")), "Nu 182.50");
  });
});

describe("business day (Asia/Thimphu, cutoff)", () => {
  it("01:30 local belongs to the previous business day with a 04:00 cutoff", () => {
    // 2026-12-11 01:30 Thimphu = 2026-12-10 19:30 UTC
    const t = new Date("2026-12-10T19:30:00Z");
    assert.equal(businessDate(t, 240), "2026-12-10");
    assert.equal(businessDayStart(t, 240).toISOString(), "2026-12-09T22:00:00.000Z"); // 04:00 local on the 10th
  });
  it("05:00 local is the same business day", () => {
    const t = new Date("2026-12-10T23:00:00Z"); // 2026-12-11 05:00 local
    assert.equal(businessDate(t, 240), "2026-12-11");
  });
  it("cutoff 0 is plain local midnight", () => {
    assert.equal(businessDayStart(new Date("2026-12-11T00:00:00Z"), 0).toISOString(), "2026-12-10T18:00:00.000Z");
  });
});

describe("short codes", () => {
  it("are sayable and roll letters every 99", () => {
    assert.deepEqual([1, 2, 99, 100, 198, 199].map(shortCodeFor), ["A1", "A2", "A99", "B1", "B99", "C1"]);
  });
});

describe("table labels", () => {
  it("sort the way people count: T2 before T10", () => {
    const labels = ["T10", "T1", "Bar", "T2"].map((label) => ({ label }));
    assert.deepEqual(labels.sort(byLabel).map((t) => t.label), ["Bar", "T1", "T2", "T10"]);
  });
});

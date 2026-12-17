import type { Tx } from "../db/tenant.js";

/**
 * Gapless per-shop serials (D-11). MUST be called inside the same transaction that issues the
 * invoice / credit note: the row lock (FOR UPDATE) serialises concurrent closes, and if that
 * transaction rolls back, the increment rolls back with it — no gap, unlike a Postgres sequence.
 */
export async function nextSerial(tx: Tx, shopId: string, series: "invoice" | "credit"): Promise<number> {
  await tx.$executeRaw`INSERT INTO invoice_counters (shop_id) VALUES (${shopId}::uuid) ON CONFLICT (shop_id) DO NOTHING`;
  const rows = await tx.$queryRaw<{ next_serial: number; next_credit_serial: number }[]>`
    SELECT next_serial, next_credit_serial FROM invoice_counters WHERE shop_id = ${shopId}::uuid FOR UPDATE`;
  const row = rows[0];
  if (!row) throw new Error("invoice counter missing");
  if (series === "invoice") {
    await tx.$executeRaw`UPDATE invoice_counters SET next_serial = next_serial + 1 WHERE shop_id = ${shopId}::uuid`;
    return row.next_serial;
  }
  await tx.$executeRaw`UPDATE invoice_counters SET next_credit_serial = next_credit_serial + 1 WHERE shop_id = ${shopId}::uuid`;
  return row.next_credit_serial;
}

/** "DK-000042". Credit notes: "DK-CN-000003". */
export function formatSerial(prefix: string, serial: number, series: "invoice" | "credit" = "invoice"): string {
  return `${prefix}${series === "credit" ? "-CN" : ""}-${String(serial).padStart(6, "0")}`;
}

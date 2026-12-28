import type { MenuItem } from "@prisma/client";
import type { Tx } from "../db/tenant.js";
import { AppError } from "../lib/errors.js";

/**
 * Optional stock counts (Phase 12). menu_items.stock_count null = not counted: nothing here touches it.
 * Always called inside the transaction that places or changes the order, so the count and the order
 * change together or not at all. Rows are updated in id order, so two orders cannot deadlock.
 */
type Taken = { item_id: string; qty: number };

function perItem(lines: Taken[]): [string, number][] {
  const m = new Map<string, number>();
  for (const l of lines) m.set(l.item_id, (m.get(l.item_id) ?? 0) + l.qty);
  return [...m].sort(([a], [b]) => (a < b ? -1 : 1));
}

/** Lower the counts for an order, or refuse the whole order. At zero the item is marked sold out. Returns the counted item ids. */
export async function takeStock(tx: Tx, lines: Taken[], byId: Map<string, MenuItem>): Promise<Set<string>> {
  const counted = new Set<string>();
  for (const [id, qty] of perItem(lines)) {
    if (byId.get(id)?.stock_count == null) continue;
    // The WHERE is the check: a second order for the last one waits for this row, then matches nothing.
    const [row] = await tx.$queryRaw<{ stock_count: number }[]>`
      UPDATE menu_items SET stock_count = stock_count - ${qty}::int, available = available AND stock_count > ${qty}::int, updated_at = now()
      WHERE id = ${id}::uuid AND stock_count >= ${qty}::int RETURNING stock_count`;
    if (!row) {
      const now = await tx.menuItem.findUnique({ where: { id }, select: { name: true, stock_count: true } });
      if (now && now.stock_count === null) continue; // the owner stopped counting it a moment ago
      const left = now?.stock_count ?? 0;
      throw new AppError("ITEM_UNAVAILABLE", 409, left > 0 ? `Only ${left} left: ${now!.name}. Please lower the quantity and try again.` : `Sold out: ${now?.name ?? "one item"}. Please remove and try again.`);
    }
    counted.add(id);
  }
  return counted;
}

/** Put back what a cancelled order or a removed dish had taken. An item that was at zero goes back on sale. */
export async function returnStock(tx: Tx, lines: (Taken & { stock_taken: boolean })[]): Promise<void> {
  for (const [id, qty] of perItem(lines.filter((l) => l.stock_taken && l.qty > 0))) {
    await tx.$executeRaw`
      UPDATE menu_items SET available = available OR (stock_count = 0 AND deleted_at IS NULL), stock_count = stock_count + ${qty}::int, updated_at = now()
      WHERE id = ${id}::uuid AND stock_count IS NOT NULL`;
  }
}

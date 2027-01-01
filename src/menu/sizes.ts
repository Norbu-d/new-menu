/** What a size looks like at the end of a dish's name: "(Small)", "(Bottle)", "(500 ml)", "(6 pcs)". */
const SIZE = /^(.+?)\s*\(\s*((?:extra\s+)?(?:small|medium|large|big|regular|mini|family)|half|full|quarter|single|double|can|bottle|glass|mug|pint|pitcher|jug|peg|shot|cup|pot|\d+(?:\.\d+)?\s*(?:ml|cl|l|ltr|litres?|pcs?|pieces?|inch|"))\s*\)$/i;

type Dish = { name: string; is_veg: boolean; description: string | null };

/**
 * Puts the sizes of one dish together, so "Cheese Pizza (Small)", "(Medium)" and "(Large)" are one
 * card with three rows. They stay separate menu items: price, stock and orders do not change.
 * Only a known size word counts. "(Chicken)" and "(Beef)" are different dishes, and so are two
 * items whose description or veg mark differs, because one card could only show one of them.
 */
export function groupSizes<T extends Dish>(items: T[]): { name: string; items: T[]; sizes: string[] }[] {
  const out: { name: string; items: T[]; sizes: string[] }[] = [];
  const open = new Map<string, { name: string; items: T[]; sizes: string[] }>();
  for (const it of items) {
    const m = SIZE.exec(it.name.trim());
    const key = m ? JSON.stringify([m[1]!.toLowerCase(), it.is_veg, it.description ?? ""]) : "";
    const had = m ? open.get(key) : undefined;
    if (m && had) {
      had.items.push(it);
      had.sizes.push(m[2]!);
      continue;
    }
    const d = { name: m ? m[1]! : it.name, items: [it], sizes: m ? [m[2]!] : [] };
    if (m) open.set(key, d);
    out.push(d);
  }
  return out;
}

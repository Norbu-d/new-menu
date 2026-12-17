/**
 * Spreadsheet input for onboarding. Owners fill these in Excel or Google Sheets and save as CSV,
 * so the reader tolerates what those programs write: a UTF-8 BOM, CRLF line ends, quoted cells,
 * and semicolon separators (Excel in some locales).
 */

/** RFC 4180 rows. Blank lines are dropped. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
  const sep = firstLine.includes(";") && !firstLine.includes(",") ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((v) => v.trim() !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((v) => v.trim() !== "")) rows.push(row);
  return rows;
}

/** Header names, matched case-insensitively, with the words people actually type. */
function columns(header: string[], want: Record<string, string[]>): { idx: Record<string, number>; missing: string[] } {
  const norm = header.map((h) => h.trim().toLowerCase().replace(/[^a-z]/g, ""));
  const idx: Record<string, number> = {};
  const missing: string[] = [];
  for (const [key, names] of Object.entries(want)) {
    const i = norm.findIndex((h) => names.includes(h));
    if (i >= 0) idx[key] = i; else missing.push(key);
  }
  return { idx, missing };
}

export type MenuRow = { name: string; name_dzongkha: string | null; price: string; category: string; is_veg: boolean };
export type MenuSheet = { items: MenuRow[]; errors: string[] };

const YES = new Set(["yes", "y", "veg", "v", "true", "1", "vegetarian"]);
const NO = new Set(["no", "n", "nonveg", "nv", "false", "0", "nonvegetarian"]);

/** "180", "180.00", "Nu 180", "Nu. 1,200", "1200/-" -> "1200.00". null if not a valid price. */
export function parsePrice(raw: string): string | null {
  const s = raw.trim().replace(/^nu\.?\s*/i, "").replace(/\/-$/, "").replace(/,/g, "").trim();
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(s)) return null;
  const [whole = "0", frac = ""] = s.split(".");
  const value = `${BigInt(whole)}.${frac.padEnd(2, "0")}`;
  return value === "0.00" ? null : value;
}

/**
 * Menu sheet: one dish per row. Required columns: section, dish, price, veg. Optional: dzongkha.
 * Every problem is reported with its spreadsheet row number, and nothing is imported if any exist.
 */
export function parseMenuCsv(text: string): MenuSheet {
  const rows = parseCsv(text);
  const errors: string[] = [];
  if (rows.length === 0) return { items: [], errors: ["The menu sheet is empty."] };
  const { idx, missing } = columns(rows[0] ?? [], {
    category: ["section", "category", "menusection", "type"],
    name: ["dish", "name", "item", "dishname", "itemname"],
    price: ["price", "pricenu", "nu", "rate", "amount"],
    veg: ["veg", "vegetarian", "isveg", "vegnonveg"],
    dzongkha: ["dzongkha", "namedzongkha", "dzongkhaname"],
  });
  const LABEL: Record<string, string> = { category: "section", name: "dish", price: "price", veg: "veg" };
  const required = missing.filter((m) => m !== "dzongkha").map((m) => LABEL[m] ?? m);
  if (required.length) return { items: [], errors: [`Missing column(s): ${required.join(", ")}. The first row must name the columns: section, dish, price, veg.`] };

  const items: MenuRow[] = [];
  const seen = new Map<string, number>();
  let lastCategory = "";
  for (let r = 1; r < rows.length; r++) {
    const line = r + 1; // spreadsheet row number, header is row 1
    const cells = rows[r] ?? [];
    const cell = (k: string) => { const i = idx[k]; return i === undefined ? "" : (cells[i] ?? "").trim(); };
    const name = cell("name").replace(/\s+/g, " ");
    // A blank section repeats the one above, the way people group rows in a sheet.
    const category = cell("category") || lastCategory;
    if (!name) { errors.push(`Row ${line}: the dish name is empty.`); continue; }
    if (name.length > 80) errors.push(`Row ${line}: "${name.slice(0, 30)}…" is longer than 80 characters.`);
    if (!category) errors.push(`Row ${line}: "${name}" has no section (for example Mains or Drinks).`);
    lastCategory = category;
    const price = parsePrice(cell("price"));
    if (!price) errors.push(`Row ${line}: "${name}" has price "${cell("price")}". Write a number such as 180 or 180.50.`);
    const v = cell("veg").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!YES.has(v) && !NO.has(v)) errors.push(`Row ${line}: "${name}" has veg "${cell("veg")}". Write yes or no.`);
    const key = name.toLowerCase();
    if (seen.has(key)) errors.push(`Row ${line}: "${name}" is already on row ${seen.get(key)}. Each dish name must be different.`);
    seen.set(key, line);
    items.push({ name, name_dzongkha: cell("dzongkha") || null, price: price ?? "0.00", category, is_veg: YES.has(v) });
  }
  if (rows.length === 1) errors.push("The menu sheet has a header row but no dishes.");
  return { items: errors.length ? [] : items, errors };
}

export type ShopRow = {
  line: number; name: string; slug: string; email: string; tables: string; menu: string;
  gst: string; tin: string; prefix: string; tier: string; pin: string;
};

/** Restaurant list for batch onboarding: one restaurant per row. */
export function parseShopsCsv(text: string): { shops: ShopRow[]; errors: string[] } {
  const rows = parseCsv(text);
  if (rows.length < 2) return { shops: [], errors: ["The restaurant list needs a header row and at least one restaurant."] };
  const { idx, missing } = columns(rows[0] ?? [], {
    name: ["name", "restaurant", "restaurantname", "shop", "shopname"],
    email: ["email", "owneremail", "login"],
    slug: ["slug", "link", "urlname"],
    tables: ["tables", "tablecount", "numberoftables"],
    menu: ["menu", "menufile", "menucsv"],
    gst: ["gst", "gstregistered"],
    tin: ["tin", "taxnumber"],
    prefix: ["prefix", "invoiceprefix"],
    tier: ["tier", "plan"],
    pin: ["pin", "staffpin"],
  });
  const required = missing.filter((m) => m === "name" || m === "email");
  if (required.length) return { shops: [], errors: [`Missing column(s): ${required.join(", ")}.`] };
  const shops = rows.slice(1).map((r, i) => {
    const cell = (k: string) => { const j = idx[k]; return j === undefined ? "" : (r[j] ?? "").trim(); };
    return { line: i + 2, name: cell("name"), slug: cell("slug"), email: cell("email"), tables: cell("tables"), menu: cell("menu"), gst: cell("gst"), tin: cell("tin"), prefix: cell("prefix"), tier: cell("tier"), pin: cell("pin") };
  });
  return { shops, errors: [] };
}

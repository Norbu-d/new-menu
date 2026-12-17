import type { Line } from "./render.js";

/**
 * Minimal PDF 1.4 writer for text-only A5 documents in Courier (a base-14 font: nothing embedded,
 * no dependency). Monospace keeps the 48-column receipt layout identical to the thermal print.
 */
const PAGE_W = 420; // A5 portrait, points
const PAGE_H = 595;
const SIZE = 9;
const TITLE_SIZE = 14;
const CHAR_W = 0.6; // Courier advance width per point of size
const LEADING = 12;
const TOP = PAGE_H - 50;
const BOTTOM = 50;
const LEFT = (PAGE_W - 48 * CHAR_W * SIZE) / 2;

const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

export function pdfFromLines(lines: Line[], title: string): Buffer {
  // Lay out into pages of content-stream text.
  const pages: string[] = [];
  let ops: string[] = [];
  let y = TOP;
  const flush = () => {
    pages.push(ops.join("\n"));
    ops = [];
    y = TOP;
  };
  for (const l of lines) {
    const size = l.style === "title" ? TITLE_SIZE : SIZE;
    const lead = l.style === "title" ? LEADING + 6 : LEADING;
    if (y - lead < BOTTOM) flush();
    y -= lead;
    if (!l.text) continue;
    const font = l.style === "normal" ? "F1" : "F2";
    const x = l.center ? (PAGE_W - l.text.length * CHAR_W * size) / 2 : LEFT;
    ops.push(`BT /${font} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td (${esc(l.text)}) Tj ET`);
  }
  flush();

  // Objects: 1 catalog, 2 pages, 3 Courier, 4 Courier-Bold, 5 info, then (page, content) pairs.
  const objs: string[] = [];
  const pageIds = pages.map((_, i) => 6 + i * 2);
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objs[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>";
  objs[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>";
  objs[5] = `<< /Title (${esc(title)}) /Producer (qr-menu) >>`;
  pages.forEach((content, i) => {
    const pid = pageIds[i]!;
    objs[pid] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
      `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pid + 1} 0 R >>`;
    objs[pid + 1] = `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`;
  });

  let out = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
  const offsets: number[] = [];
  for (let id = 1; id < objs.length; id++) {
    offsets[id] = Buffer.byteLength(out, "latin1");
    out += `${id} 0 obj\n${objs[id]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objs.length; id++) out += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

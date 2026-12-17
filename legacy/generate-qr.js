#!/usr/bin/env node
/**
 * generate-qr.js
 * Run: node generate-qr.js
 * Generates QR codes for tables 1–10 in the /qrcodes folder
 * Each QR code encodes: table=N
 */

import QRCode from 'qrcode';
import { mkdir } from 'fs/promises';
import { existsSync } from 'fs';

const TABLE_COUNT = 10;
const OUTPUT_DIR = './qrcodes';

async function main() {
  if (!existsSync(OUTPUT_DIR)) await mkdir(OUTPUT_DIR);

  for (let i = 1; i <= TABLE_COUNT; i++) {
    const data = `table=${i}`;
    const file = `${OUTPUT_DIR}/table-${i}.png`;
    await QRCode.toFile(file, data, {
      width: 400,
      margin: 2,
      color: { dark: '#1e4db7', light: '#ffffff' },
    });
    console.log(`✅ Generated ${file}`);
  }

  console.log(`\n🎉 Done! Print these QR codes and place them on your tables.`);
}

main().catch(console.error);

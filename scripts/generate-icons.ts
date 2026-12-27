import sharp from 'sharp';
import { readFile } from 'node:fs/promises';

const svg = await readFile(new URL('../packages/app/public/icons/icon.svg', import.meta.url));
const iconsDir = new URL('../packages/app/public/icons/', import.meta.url);
for (const size of [192, 512]) {
  await sharp(svg).resize(size, size).png().toFile(`${iconsDir.pathname}icon-${size}.png`);
}
await sharp(svg).resize(180, 180).png().toFile(`${iconsDir.pathname}apple-touch-icon.png`);
await sharp(svg).resize(400, 400)
  .extend({ top: 56, bottom: 56, left: 56, right: 56, background: '#4f46e5' })
  .flatten({ background: '#4f46e5' })
  .png().toFile(`${iconsDir.pathname}maskable-512.png`);

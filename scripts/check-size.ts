#!/usr/bin/env node
// Fails when the goaal program is over 3 MB. It has about 1 MB.
//
//   node scripts/check-size.ts target/release/goaal
import { statSync } from 'node:fs';

const LIMIT = 3_000_000;
const file = process.argv[2] ?? 'target/release/goaal';
const { size } = statSync(file);
console.log(`${file}: ${(size / 1e6).toFixed(1)} MB of ${LIMIT / 1e6} MB`);
if (size > LIMIT) {
  console.error('The program is too big. Look at new libraries and their features first.');
  process.exitCode = 1;
}

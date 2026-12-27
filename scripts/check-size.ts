#!/usr/bin/env node
// Fails when the goaal program is over 15 MB, the limit in docs/rust-migration.md.
//
//   node scripts/check-size.ts target/release/goaal
import { statSync } from 'node:fs';

const LIMIT = 15_000_000;
const file = process.argv[2] ?? 'target/release/goaal';
const { size } = statSync(file);
console.log(`${file}: ${(size / 1e6).toFixed(1)} MB of ${LIMIT / 1e6} MB`);
if (size > LIMIT) {
  console.error('The program is too big. Look at new libraries and their features first.');
  process.exitCode = 1;
}

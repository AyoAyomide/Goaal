#!/usr/bin/env node
// Prepares what the Rust program builds in, in packages/cli/generated/ (not saved in git):
//   rules.js     the shared rules (packages/server/src/shared) as one file for QuickJS
//   parity.js    the questions in scripts/rules/parity.ts, for the tests
//   parity.json  Node's answers to them
//   crypto.json  goals and names encrypted by the TypeScript version, for the tests
//   sharing.json  share codes, links and names, with the answers of the TypeScript version
//
//   node scripts/build-rules.ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { deriveRoomAuth, encryptGoal, generateKey, roomVerifier } from '../packages/server/src/local/share-crypto.ts';
import { parity } from './rules/parity.ts';
import { sharing } from './rules/sharing.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = fileURLToPath(new URL('../packages/cli/generated/', import.meta.url));
mkdirSync(out, { recursive: true });

for (const [name, entry] of [['rules', 'entry'], ['parity', 'parity']]) {
  await build({
    root,
    configFile: false,
    publicDir: false,
    logLevel: 'warn',
    build: {
      outDir: out,
      emptyOutDir: false,
      minify: false,
      target: 'es2023',
      lib: { entry: `${root}/scripts/rules/${entry}.ts`, formats: ['iife'], name: `goaal_${name}`, fileName: () => `${name}.js` },
    },
  });
}
// Straight from the source, so the bundle is checked as well as the engine.
writeFileSync(`${out}parity.json`, JSON.stringify(parity()));

const key = generateKey();
const shareId = 'share_0123456789abcdef';
const goal = { title: 'Zoë 👍 日本語', children: [{ id: 'node_1', notes: 'line\nbreak' }] };
const auth = await deriveRoomAuth(key, shareId);
writeFileSync(`${out}crypto.json`, JSON.stringify({
  key, shareId, goal: JSON.stringify(goal), payload: await encryptGoal(key, shareId, goal), auth, verifier: await roomVerifier(auth),
}));
writeFileSync(`${out}sharing.json`, JSON.stringify(await sharing()));

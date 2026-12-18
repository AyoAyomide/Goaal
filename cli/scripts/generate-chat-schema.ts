import { writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { databaseSchema } from '../server/chat-schema.ts';

const schema = z.toJSONSchema(databaseSchema, { target: 'draft-2020-12' });
schema.title = 'Goaal task chat database, version 1';
schema.description = 'Runtime storage structure. The repository also validates unique IDs, message ordering and references, ownership, and checkpoint state.';
// Thread records are an array schema; zod types `items` loosely, so name the shape used here.
const threads = schema.properties!.threads as { items: { allOf?: unknown[] } };
threads.items.allOf = [
  { if: { properties: { status: { const: 'in_progress' } } }, then: { properties: { lease: { type: 'object' } } }, else: { properties: { lease: { type: 'null' } } } },
  { if: { properties: { status: { enum: ['done', 'cancelled'] } } }, then: { properties: { checkpoint: { properties: { nextStep: { type: 'null' } } } } }, else: { properties: { checkpoint: { properties: { nextStep: { type: 'string', minLength: 1 } } } } } },
];
await writeFile(new URL('../protocol/chat.schema.json', import.meta.url), JSON.stringify(schema, null, 2) + '\n');

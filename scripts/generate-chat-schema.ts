import { writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { messageLineSchema, statusFileSchema } from '../packages/core/src/models/chat-schema.ts';
import { teamFileSchema } from '../packages/core/src/models/chat-team.ts';

const status = z.toJSONSchema(statusFileSchema, { target: 'draft-2020-12' });
// Task records are an array schema; zod types `items` loosely, so name the shape used here.
const tasks = status.properties!.tasks as { items: { allOf?: unknown[] } };
tasks.items.allOf = [
  { if: { properties: { status: { const: 'in_progress' } } }, then: { properties: { lease: { type: 'object' } } }, else: { properties: { lease: { type: 'null' } } } },
  { if: { properties: { status: { enum: ['done', 'cancelled'] } } }, then: { properties: { checkpoint: { properties: { nextStep: { type: 'null' } } } } }, else: { properties: { checkpoint: { properties: { nextStep: { type: 'string', minLength: 1 } } } } } },
];
delete status.$schema;
const line = z.toJSONSchema(messageLineSchema, { target: 'draft-2020-12' });
delete line.$schema;
const team = z.toJSONSchema(teamFileSchema, { target: 'draft-2020-12' });
delete team.$schema;
const schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'Goaal task chat files, version 1',
  description: 'The chat files in each goal folder. Goaal also validates unique IDs, message ordering and references, ownership, and checkpoint state.',
  $defs: { 'task-status.json': status, 'messages.jsonl line': line, 'team.json': team },
};
await writeFile(new URL('../packages/core/protocol/chat.schema.json', import.meta.url), JSON.stringify(schema, null, 2) + '\n');

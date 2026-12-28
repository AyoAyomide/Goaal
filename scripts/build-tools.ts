#!/usr/bin/env node
// Writes packages/cli/tools/src/tools.json from the TypeScript tools: what agents see, and how the Rust program
// checks what they send. JSON Schema can't say everything, so "goaal" on a value adds:
//   trim: true       cut spaces at both ends first
//   check: "person"  readPerson of the shared rules; "date": any date that JavaScript reads
//          "name"    cleanName; "agent": parseAgentId finds one; "safe": isSafeId
//   limits           every upper limit, when zod names more than the schema shows
//   message          what to say when `pattern` doesn't match
// packages/cli/store/src/chat-schemas.json says the same about saved chats, and about chats from other members.
// Also writes made-up input with zod's answers to packages/cli/generated/, for the tests.
//
//   node scripts/build-tools.ts [--check]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { ATTACHMENT_TOOLS } from '../packages/server/src/tools/attachment-tools.ts';
import { CHAT_TOOLS } from '../packages/server/src/tools/chat-tools.ts';
import { GOAL_TOOLS } from '../packages/server/src/tools/goal-tools.ts';
import { WORK_TOOLS } from '../packages/server/src/tools/work-tools.ts';
import { messageLineSchema, messageSchema, oldDatabaseSchema, statusFileSchema, taskStatusSchema } from '../packages/server/src/models/chat-schema.ts';
import { memberSchema, sharedFileSchema, wireChatSchema, wireMessageSchema } from '../packages/server/src/models/chat-shared.ts';
import { teamFileSchema } from '../packages/server/src/models/chat-team.ts';

type Json = Record<string, any>;
const TOOLS = { ...GOAL_TOOLS, ...WORK_TOOLS, ...CHAT_TOOLS, ...ATTACHMENT_TOOLS };
const STORED: Record<string, z.ZodType> = {
  task: taskStatusSchema, message: messageSchema, team: teamFileSchema, shared: sharedFileSchema,
  // Files of Goaal 1.4 or older.
  statusFile: statusFileSchema, messageLine: messageLineSchema, oldDatabase: oldDatabaseSchema,
  // From other members of a shared goal.
  member: memberSchema, wireMessage: wireMessageSchema, wireChat: wireChatSchema,
};
const FILE = fileURLToPath(new URL('../packages/cli/tools/src/tools.json', import.meta.url));
const STORED_FILE = fileURLToPath(new URL('../packages/cli/store/src/chat-schemas.json', import.meta.url));
const GENERATED = fileURLToPath(new URL('../packages/cli/generated/', import.meta.url));

// zod writes a nullable text as one value with two types, but not when it holds "goaal".
function joinTypes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(joinTypes);
  if (typeof value !== 'object' || !value) return value;
  const made = Object.fromEntries(Object.entries(value).map(([name, item]) => [name, joinTypes(item)])) as Json;
  const [first, second, ...more] = (made.anyOf ?? []) as Json[];
  if (!first?.goaal || more.length || JSON.stringify(second) !== '{"type":"null"}' || Object.keys(first).some(name => name !== 'type' && name !== 'goaal')) return made;
  return Object.fromEntries(Object.entries(made).flatMap(([name, item]) => name === 'anyOf' ? [['type', [first.type, 'null']], ['goaal', first.goaal]] : [[name, item]]));
}

function describe(schema: z.ZodType): Json {
  return joinTypes(z.toJSONSchema(schema, {
    target: 'draft-7', io: 'input',
    override({ zodSchema, jsonSchema }) {
      const def = zodSchema._zod.def as Json;
      const extra: Json = {};
      for (const check of def.checks ?? []) {
        const rule = check._zod.def;
        if (rule.check === 'overwrite') {
          if (rule.tx(' a ') !== 'a') throw new Error('Only trim() is known to the Rust checker.');
          extra.trim = true;
        } else if (rule.check === 'string_format' && rule.format === 'regex') { if (rule.error) extra.message = rule.error({}); }
        else if (rule.check === 'custom') {
          if (/Date\.parse/.test(String(rule.fn))) Object.assign(extra, { check: 'date', message: rule.error({}) });
          else if (/parseAgentId/.test(String(rule.fn))) extra.check = 'agent';
          else if (/^function isSafeId/.test(String(rule.fn))) extra.check = 'safe';
          else throw new Error('The Rust checker does not know this refine().');
        }
      }
      // JSON Schema has room for the smallest limit only, but zod names each one that is broken.
      const limits = (def.checks ?? []).map((check: Json) => check._zod.def).filter((rule: Json) => rule.check === 'max_length').map((rule: Json) => rule.maximum);
      if (limits.length > 1) extra.limits = limits;
      // The schema of any whole number says this too, but then zod names it once.
      if (def.checks?.some((check: Json) => check._zod.def.check === 'less_than' && check._zod.def.value === Number.MAX_SAFE_INTEGER)) extra.limits = [Number.MAX_SAFE_INTEGER];
      if (def.type === 'pipe') {
        const change = String(def.out._zod.def.transform);
        if (/readPerson/.test(change)) extra.check = 'person';
        else if (/^function cleanName/.test(change)) extra.check = 'name';
        else throw new Error('The Rust checker does not know this transform().');
      }
      // Inner values are described first, and optional() and describe() copy what they hold.
      if (Object.keys(extra).length) jsonSchema.goaal = { ...(jsonSchema.goaal as Json | undefined), ...extra };
    },
  })) as Json;
}

const tools = Object.entries(TOOLS).map(([name, tool]) => ({
  name, description: tool.description, inputSchema: describe(tool.schema),
  annotations: { readOnlyHint: tool.readOnly, destructiveHint: tool.destructive, openWorldHint: false }, execution: { taskSupport: 'forbidden' },
}));
const stored = Object.entries(STORED).map(([name, schema]) => ({ name, schema: describe(schema) }));
const files = [[FILE, `${JSON.stringify(tools, null, 2)}\n`], [STORED_FILE, `${JSON.stringify(Object.fromEntries(stored.map(({ name, schema }) => [name, schema])), null, 2)}\n`]];
if (process.argv.includes('--check')) {
  if (files.some(([file, text]) => readFileSync(file, 'utf8') !== text)) { console.error('packages/cli/tools/src/tools.json or packages/cli/store/src/chat-schemas.json is old. Run: npm run build:tools'); process.exit(1); }
} else for (const [file, text] of files) writeFileSync(file, text);

// Every field of every tool gets each odd value once, then random mixes.
let state = 7;
const below = (limit: number): number => { state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5 | 0; return ((state ^ (state >>> 12)) >>> 0) % limit; };
const AT = '2026-01-02T03:04:05.678Z';
const ODD: unknown[] = [null, true, 0, 1, -1, 1.5, 5, 721, 1e30, -1e30, '', ' ', ' a ', '\ufeffmax\u00a0', '\u0085', 'half \ud83d', '\udc00 ', 'x'.repeat(101), '👍'.repeat(150), 'x'.repeat(301), 'x'.repeat(20001), [], ['a'], ['', 3], Array(31).fill('a'), {}, { a: 1 },
  'agent:claude:max', ' person:Sam ', 'nobody', 'person:', '@max', 'Max 1', '-max', 'open', 'done', AT, '2026-02-30T00:00:00Z', '2026-01-02T03:04:05+01:00', '2026-01-02T03:04Z', '2026-01-02', 'soon', '5 May 2026', '2026-01-02T03:04'];
// Not for tool input: Node reads these agent IDs as dates in the year 2000, so it takes them as a deadline.
// The Rust version says that they are no date.
const ODD_SAVED = [...ODD, 'claude:max:1', 'member/a/claude:max:1', 'goaal-team'];
function good(schema: Json): unknown {
  if (schema.default !== undefined && below(2)) return schema.default;
  if (schema.anyOf) return good(schema.anyOf[below(schema.anyOf.length)]);
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[below(schema.enum.length)];
  if (schema.format === 'date-time') return AT;
  if (schema.goaal?.check === 'person') return 'agent:claude:max';
  if (schema.goaal?.check === 'date') return '2026-05-06';
  if (schema.goaal?.check === 'agent') return 'claude:max:1f9c04ab';
  if (schema.type === 'object') return Object.fromEntries(Object.entries(schema.properties ?? {}).filter(([name]) => schema.required?.includes(name) || below(2)).sort(() => below(3) - 1).map(([name, value]) => [name, good(value as Json)]));
  if (schema.type === 'array') return Array.from({ length: 1 + below(2) }, () => good(schema.items));
  if (schema.type === 'boolean') return below(2) === 1;
  if (schema.type === 'integer' || schema.type === 'number') return Math.max(schema.minimum ?? 1, 5);
  return Array.isArray(schema.type) && below(2) ? null : 'max';
}
function* places(value: unknown, path: (string | number)[] = []): Generator<(string | number)[]> {
  yield path;
  if (typeof value === 'object' && value) for (const [key, item] of Object.entries(value)) yield* places(item, [...path, Array.isArray(value) ? Number(key) : key]);
}
function put(value: any, path: (string | number)[], item: unknown): unknown {
  if (!path.length) return item;
  const copy = Array.isArray(value) ? [...value] : { ...value };
  copy[path[0]] = put(copy[path[0]], path.slice(1), item);
  return copy;
}
const toolCases: unknown[] = [];
const storedCases: unknown[] = [];
const all = [
  ...tools.map(({ name, inputSchema }) => ({ name, inputSchema, schema: TOOLS[name as keyof typeof TOOLS].schema as z.ZodType, cases: toolCases, odd: ODD })),
  ...stored.map(({ name, schema }) => ({ name, inputSchema: schema, schema: STORED[name], cases: storedCases, odd: ODD_SAVED })),
];
for (const { name, inputSchema, schema, cases, odd: values } of all) {
  const ask = (input: unknown): void => {
    const sent = JSON.parse(JSON.stringify(input)) as unknown;
    const result = schema.safeParse(sent);
    cases.push(result.success ? { name, input: sent, value: result.data } : { name, input: sent, issues: result.error.issues, message: result.error.message });
  };
  const fields = Object.keys(inputSchema.properties ?? {});
  for (const odd of values) ask(odd);
  for (let round = 0; round < 6; round++) ask(good(inputSchema));
  for (const field of fields) for (const odd of values) ask({ ...good(inputSchema) as Json, [field]: odd });
  for (let round = 0; round < 40; round++) {
    let input = good(inputSchema);
    for (let count = 1 + below(3); count > 0; count--) { const every = [...places(input)]; input = put(input, every[below(every.length)], values[below(values.length)]); }
    if (below(4) === 0 && typeof input === 'object' && input && !Array.isArray(input)) input = { ...input, zz: 1, ...(below(2) ? { '\ud83d"': 2 } : {}) };
    ask(input);
  }
}
mkdirSync(GENERATED, { recursive: true });
writeFileSync(`${GENERATED}/tool-input.json`, JSON.stringify(toolCases));
writeFileSync(`${GENERATED}/chat-input.json`, JSON.stringify(storedCases));
console.log(`${tools.length} tools, ${toolCases.length} examples of input, ${storedCases.length} of saved chats.`);

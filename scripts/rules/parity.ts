// The same questions, asked in Node and in QuickJS. packages/cli/rules/tests/parity.rs compares the
// answers, so a difference between the two engines can't change a goal unnoticed.
// Everything here is made up from a fixed seed. It reads no clock and no files.
import { agentSessionId, parseAgentId, parseMemberAuthor } from '../../packages/server/src/shared/agent-identity.ts';
import { attachmentBytes, attachmentFormat, cloneAttachments, createAttachment, imageMime, validAttachments, validateTreeAttachments } from '../../packages/server/src/shared/attachments.ts';
import { returnsStoredContent } from '../../packages/server/src/shared/content-notice.ts';
import { cleanName, memberProfile } from '../../packages/server/src/shared/member-profile.ts';
import { mergeWorkspace } from '../../packages/server/src/shared/merge.ts';
import { searchTasks, searchWords } from '../../packages/server/src/shared/search.ts';
import { adoptIds, assignShortIds, cleanWireIds, findClash, giveNewCode, hashPart, isShortId, movedIdNotes, needsIds, rememberIds, resolveNodeId, resolveTabId, settleSavedIds } from '../../packages/server/src/shared/short-ids.ts';
import { changeGoalCode, findBacklinks, linksToInternalIds, linksToShortIds, parseTaskLinks, relinkCopies, resolveTaskLink, rewriteTaskLinks } from '../../packages/server/src/shared/task-links.ts';
import { checklistStats, combinedProgress, editNotes, noteChecks, setAllChecks, setCheck } from '../../packages/server/src/shared/task-notes.ts';
import { cleanWirePeople, keptWorkers, parsePerson, peopleFromWire, peopleToWire, personLabel, readPerson, recordWorker, samePerson, validPeople } from '../../packages/server/src/shared/task-people.ts';
import { addRules, agreeToRule, answerRules, changeRule, checkArrivedRules, cleanRule, cleanWireRules, rulesView, validRules } from '../../packages/server/src/shared/task-rules.ts';
import { markSubtree, setReviewStep, setTaskState, settleReview, taskStates, workLeft } from '../../packages/server/src/shared/task-state.ts';
import { TEMPLATES, dropSampleGoal } from '../../packages/server/src/shared/templates.ts';
import type { GoalNode, Workspace } from '../../packages/server/src/shared/types.ts';

const AT = '2026-01-02T03:04:05.678Z';
// Random parts of new IDs: a whole UUID, or the 12 characters that new rules take from one.
const RANDOM = /(?<="rule_)[0-9a-f]{12}(?=")|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g;
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

// mulberry32: the same numbers on every engine.
let seed = 20261227;
function random(): number {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const below = (limit: number): number => Math.floor(random() * limit);
const pick = <T>(items: readonly T[]): T => items[below(items.length)];

// Text that engines, encoders and databases tend to get wrong.
const TEXTS = [
  'Buy milk', '', '  spaces  ', 'İstanbul ISTANBUL ıi', 'STRASSE straße ẞ', 'ΣΑΣ σας', 'e\u0301 é', '👩‍👩‍👧 family', 'half \ud83d emoji', '\udc00 other half',
  'line\r\nbreak\u2028\u2029', 'tab\tnul\u0000', '\ufeffBOM', 'עברית \u202eright\u202c', '日本語のタスク', 'Quote " and \\ back', '__proto__', '0', '1e21', 'ﬁ ligature', '\u00a0nbsp\u3000wide',
];
const NOTES = [
  '- [ ] one\n- [x] two\n  - [X] three\n* [ ] four', '```\n- [ ] in code\n```\n- [ ] out', '1. [ ] numbered\n2. [x] done',
  'See [a](#gl_bcd2) and [b](<#node_1>) and `[c](#gl_bcd3)`', '~~~\n[a](#gl_bcd2)\n~~~\n[b](#gl_bcd3 "Title")', '``a ` [x](#gl_bcd1)`` [y](#id_12)', '',
  '[old](#g7k2-4nx81p9j3m) [web](#anchor) [site](https://example.com/#gl_bcd1)', '- [ ] half \ud83d\n- [x] 👍', '#gl_bcd1 plain\r\n- [ ] windows line\r\n',
];
const PEOPLE = ['agent:claude:max', 'agent:codex:Max', 'person:Sam', 'person:user', 'person:Zoë Ünal', 'member/abc/claude:max:1', 'agent:bad', 'person:', 'nonsense', 'agent:gemini:a b.c-d_e'];

let nextNode = 0;
function node(depth: number): GoalNode {
  const made: GoalNode = { id: `node_${(nextNode++).toString(36)}_${below(1e6).toString(36)}`, title: pick(TEXTS) + ' ' + below(100) };
  if (random() < 0.4) made.completed = random() < 0.5;
  if (random() < 0.5) made.notes = pick(NOTES);
  if (random() < 0.3) made.assignee = pick(PEOPLE);
  if (random() < 0.2) made.review = pick(['waiting', 'sent-back'] as const);
  if (random() < 0.2) made.workers = [{ id: pick(PEOPLE), firstAt: AT, lastAt: AT }];
  if (random() < 0.2) made.formerIds = [{ id: `id_${below(99)}` }];
  if (random() < 0.2) made.rules = [{ id: `rule_${below(1e6)}`, text: pick(TEXTS), by: pick(PEOPLE) }];
  if (depth > 0) made.children = Array.from({ length: below(4) }, () => node(depth - 1));
  return made;
}
const workspace = (goals = 1 + below(3)): Workspace => ({ tabs: Array.from({ length: goals }, (_, index) => ({ id: `tab_${index}_${below(1e6)}`, tree: node(3) })) });
const all = (tree: GoalNode): GoalNode[] => [tree, ...(tree.children ?? []).flatMap(all)];

// Edits a copy the way two people would: rename, delete, add, move.
function edited<T extends Workspace>(before: T): T {
  const after = copy(before);
  for (let change = below(5); change > 0; change--) {
    const parents = after.tabs.flatMap(tab => all(tab.tree)).filter(item => item.children?.length);
    const parent = parents.length ? pick(parents) : after.tabs[0].tree;
    const children = parent.children ??= [];
    const at = below(children.length || 1);
    const kind = below(5);
    if (kind === 0) parent.title = pick(TEXTS);
    else if (kind === 1) children.splice(at, 1);
    else if (kind === 2) children.splice(at, 0, node(1));
    else if (kind === 3) children.reverse();
    else if (children[at]) children[at].notes = pick(NOTES);
  }
  return after;
}

type Answer = [name: string, answer: string];

export function parity(): Answer[] {
  const answers: Answer[] = [];
  // Runs one question. Its answer is the JSON of what it returns, or the message it throws.
  const ask = (name: string, question: () => unknown): void => {
    let answer: string;
    try { answer = JSON.stringify(question()) ?? 'undefined'; }
    catch (error) { answer = `throws ${JSON.stringify((error as Error).message)}`; }
    answers.push([`${answers.length} ${name}`, answer.replace(RANDOM, 'RANDOM')]);
  };
  // For rules that change what they are given: the answer is also what is left.
  const change = <T>(name: string, given: T, rule: (value: T) => unknown): void => ask(name, () => {
    const value = copy(given);
    const result = rule(value);
    return { result, value };
  });

  for (let round = 0; round < 250; round++) {
    const base = workspace();
    const [ours, theirs] = [edited(base), edited(base)];
    ask('mergeWorkspace', () => mergeWorkspace(base, ours, theirs));
  }
  ask('mergeWorkspace keeps key order', () => mergeWorkspace({ b: 1, a: 1, 2: 1, 1: 1 }, { a: 2, z: 1, b: 1 }, { b: 1, a: 1, c: 3, 10: 1, 9: 1 }));
  ask('mergeWorkspace drops __proto__', () => mergeWorkspace({}, JSON.parse('{"__proto__":{"a":1},"x":1}'), JSON.parse('{"constructor":1,"y":2}')));
  ask('mergeWorkspace numbers', () => mergeWorkspace({ a: 0 }, { a: 1e21, b: 0.1 + 0.2, c: -0, d: 5e-324 }, { a: 0, e: 123456789012345680000 }));
  ask('mergeWorkspace 100 levels', () => {
    const deep = (title: string) => { let tree: GoalNode = { id: 'n0', title }; for (let i = 1; i < 100; i++) tree = { id: `n${i}`, title: `${i}`, children: [tree] }; return [tree]; };
    return mergeWorkspace(deep('a'), deep('b'), [...deep('a'), { id: 'new', title: 'new' }]);
  });

  for (let round = 0; round < 60; round++) {
    const given = workspace();
    change('assignShortIds', given, assignShortIds);
    const ready = copy(given);
    assignShortIds(ready);
    const nodes = ready.tabs.flatMap(tab => all(tab.tree));
    const target = pick(nodes);
    const root = ready.tabs[0].tree;
    ask('needsIds', () => [needsIds(given.tabs[0].tree), needsIds(root)]);
    change('giveNewCode', ready, value => giveNewCode(value, value.tabs[0].tree));
    change('changeGoalCode', ready, value => changeGoalCode(value, value.tabs[0].id));
    ask('resolveNodeId', () => [target.id, target.shortId, target.shortId?.toUpperCase(), 'gl_zzz9'].map(id => { try { return resolveNodeId(ready, id); } catch (error) { return (error as Error).message; } }));
    ask('resolveTabId', () => resolveTabId(ready, root.shortId));
    ask('movedIdNotes', () => movedIdNotes(ready, ['id_1', 'id_2', target.shortId, 7]));
    ask('findClash', () => findClash({ tabs: [...ready.tabs, ...copy(ready.tabs)] }));
    change('adoptIds', given.tabs[0].tree, value => adoptIds(value, root));
    change('rememberIds', given.tabs[0].tree, value => rememberIds(value, root));
    change('settleSavedIds', ready, value => settleSavedIds(value, given, ready));
    change('cleanWireIds', root, cleanWireIds);
    change('linksToInternalIds', root, value => linksToInternalIds(value, ready));
    change('linksToShortIds', root, value => linksToShortIds(value, ready));
    change('relinkCopies', ready, value => relinkCopies(value, ready.tabs.map(tab => tab.tree), value.tabs.map(tab => tab.tree)));
    ask('findBacklinks', () => findBacklinks(ready, target.id));
    ask('resolveTaskLink', () => resolveTaskLink(ready, target.shortId ?? '', root.id));
    ask('searchTasks', () => [pick(TEXTS), 'milk', 'is:done', '@max', target.shortId ?? '', 'STRASSE', 'görev'].map(query => searchTasks(ready, query)));
    ask('searchTasks assignee', () => searchTasks(ready, '', { assignee: 'person:sam', state: 'open', limit: 3 }));
    ask('taskStates', () => [...taskStates(root)]);
    for (const state of ['open', 'review', 'complete'] as const) {
      change(`setTaskState ${state}`, root, value => setTaskState(value, pick(all(value)), state));
      change(`setTaskState ${state} with review`, { ...root, reviewStep: true }, value => setTaskState(value, pick(all(value)), state));
    }
    change('setReviewStep', root, value => [setReviewStep(value, true), settleReview(value)]);
    change('markSubtree', root, value => markSubtree(value, true));
    ask('workLeft', () => workLeft(root, target));
    change('peopleToWire', root, value => peopleToWire(value, 'member_1'));
    change('peopleFromWire', root, value => peopleFromWire(value, 'member_1', ['member_0']));
    change('cleanWirePeople', root, value => cleanWirePeople(value));
    change('cleanWireRules', root, value => cleanWireRules(value));
    change('checkArrivedRules', root, value => checkArrivedRules(value, given.tabs[0].tree));
    ask('rulesView', () => rulesView(root, target.id));
    change('answerRules', root, value => answerRules(value, target.id, [], { reviewOn: false }));
  }

  for (const notes of [...NOTES, ...TEXTS]) {
    ask('noteChecks', () => [noteChecks(notes), checklistStats(notes), parseTaskLinks(notes)]);
    ask('setCheck', () => setCheck(notes, 1, true));
    ask('setAllChecks', () => [setAllChecks(notes, true), setAllChecks(notes, false)]);
    ask('rewriteTaskLinks', () => rewriteTaskLinks(notes, target => target === 'node_1' ? null : `${target}x`));
    ask('combinedProgress', () => combinedProgress({ notes }, [0, 1 / 3, 1]));
    change('editNotes', { id: 'node_1', title: 'T', notes }, value => editNotes(value, 'add_note', { nodeId: 'node_1', text: 'More' } as never));
  }
  for (const text of [...TEXTS, ...PEOPLE]) {
    ask('names', () => [cleanName(text), searchWords(text), cleanRule(text), isShortId(text), hashPart(text), parseAgentId(text), parseMemberAuthor(text)]);
    ask('parsePerson', () => [parsePerson(text), personLabel(text), PEOPLE.map(other => samePerson(text, other)), validPeople({ assignee: text })]);
    ask('readPerson', () => readPerson(text));
    ask('memberProfile person', () => memberProfile({ kind: 'person', name: text }));
    ask('memberProfile agent', () => memberProfile({ kind: 'agent', name: text, providerHandle: '@claude' }));
    change('rules', { id: 'node_1', title: 'T' } as GoalNode, value => {
      const [rule] = addRules(value, [text, 'Second'], 'person:user');
      const changed = changeRule(value, rule.id, `${text}!`, 'person:Sam');
      return [changed, agreeToRule(value, rule.id), validRules(value)];
    });
    ask('createAttachment text', () => createAttachment({ name: 'note.md', content: text, id: 'attachment_1', createdAt: AT }));
    ask('attachmentBytes', () => [...attachmentBytes({ encoding: 'utf8', content: text })]);
    ask('attachmentFormat', () => attachmentFormat(text));
  }
  change('recordWorker', node(0), value => { recordWorker(value, 'agent:claude:max', AT); recordWorker(value, 'agent:claude:max', '2026-02-01T00:00:00.000Z', true); });
  ask('keptWorkers', () => keptWorkers([{ id: 'person:Sam', firstAt: AT, lastAt: AT }, { id: 'bad' }, null]));
  ask('agentSessionId', () => agentSessionId({ provider: 'claude', name: 'max' }, '1'));

  // One pixel, and base64 that must be refused.
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const image = { name: 'dot.png', content: png, encoding: 'base64' as const, id: 'attachment_2', createdAt: AT };
  ask('createAttachment image', () => createAttachment(image));
  for (const content of [png.slice(1), png.slice(0, -1), png + '=', 'AAAA', '', 'a b=', '!!!!', 'QQ==', 'QR==']) {
    ask('createAttachment bad image', () => createAttachment({ ...image, content }));
    ask('attachmentBytes base64', () => [...attachmentBytes({ encoding: 'base64', content })]);
  }
  // Straight to the browser features that packages/cli/rules supplies, past the checks in the rules.
  for (const text of ['a=b', 'QQ=A', 'Q===', '====', '=', 'Q', 'QQ', 'QQ=', 'QQ==', 'QR==', 'QUI=', 'QUI', ' Q Q\n=\t= ', 'QQ==QQ==', 'QQ-_', '/+8=', 'é', '\u00a0QQ==', '']) {
    ask('atob', () => { try { return [...atob(text)].map(character => character.charCodeAt(0)); } catch { return 'refused'; } });
  }
  ask('TextDecoder on part of the bytes', () => {
    const bytes = new TextEncoder().encode('xx\ufeffé👍yy');
    return [new TextDecoder().decode(bytes.subarray(2, -2)), new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(2, -2))];
  });
  ask('TextDecoder on broken bytes', () => [[0xff, 65], [0xe2, 0x82], [0xf0, 0x9f, 0x91, 65], [0xed, 0xa0, 0x80], [0xc0, 0x80]].map(bytes => new TextDecoder().decode(new Uint8Array(bytes))));
  ask('imageMime', () => imageMime(attachmentBytes({ encoding: 'base64', content: png })));
  for (const name of ['a.TS', 'a.jpeg', 'folder/a.txt', 'a', '.md', 'İ.PNG', 'a.İNİ', 'x'.repeat(256), 'a.constructor']) ask('attachmentFormat', () => attachmentFormat(name));
  ask('validAttachments', () => { const one = createAttachment(image); return [validAttachments([one]), validAttachments([one, one]), validAttachments([{ ...one, size: 1 }]), validAttachments({})]; });
  ask('cloneAttachments', () => cloneAttachments([createAttachment(image)]));
  ask('validateTreeAttachments', () => validateTreeAttachments({ children: [{ attachments: [{}] }] }));
  ask('returnsStoredContent', () => ['list_goals', 'get_goal_map', 'get_attachment', 'add_task', 'other'].map(name => returnsStoredContent(name, { notes: 'x' })));
  ask('templates', () => TEMPLATES);
  change('dropSampleGoal', { tabs: [{ id: 'tab_sample_1', tree: { id: 'n', title: 'S' } }, { id: 'tab_2', tree: { id: 'm', title: 'T' } }] }, value => dropSampleGoal(value));

  // The language itself, over all of Unicode. Search and names lean on these.
  const over = (test: (text: string, code: number) => string | boolean): string[] => {
    const found: string[] = [];
    for (let code = 0; code <= 0x10ffff; code++) {
      const text = String.fromCodePoint(code);
      const result = test(text, code);
      if (result !== false && result !== text) found.push(`${code.toString(16)}:${result === true ? '' : result}`);
    }
    return found;
  };
  ask('unicode toLowerCase', () => over(text => text.toLowerCase()));
  ask('unicode toUpperCase', () => over(text => text.toUpperCase()));
  ask('unicode white space', () => over(text => /^\s$/u.test(text)));
  ask('unicode control', () => over(text => /^\p{Cc}$/u.test(text)));
  ask('unicode trim', () => over(text => text.trim() === ''));
  ask('dates', () => [AT, '2026-02-30T00:00:00.000Z', '2026-01-02', 'nonsense', '2026-01-02T03:04:05+02:00', ''].map(text => { const time = Date.parse(text); return Number.isFinite(time) ? new Date(time).toISOString() : null; }));
  return answers;
}

(globalThis as { goaalParity?: () => string }).goaalParity = () => JSON.stringify(parity());

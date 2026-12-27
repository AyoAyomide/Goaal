// What the Rust program runs in QuickJS: every shared rule, called by name with JSON.
// scripts/build-rules.ts bundles this file, and crates/rules builds the bundle into the program.
import * as agentIdentity from '../../packages/core/src/shared/agent-identity.ts';
import * as attachments from '../../packages/core/src/shared/attachments.ts';
import * as contentNotice from '../../packages/core/src/shared/content-notice.ts';
import * as memberProfile from '../../packages/core/src/shared/member-profile.ts';
import * as merge from '../../packages/core/src/shared/merge.ts';
import * as search from '../../packages/core/src/shared/search.ts';
import * as shortIds from '../../packages/core/src/shared/short-ids.ts';
import * as taskLinks from '../../packages/core/src/shared/task-links.ts';
import * as taskNotes from '../../packages/core/src/shared/task-notes.ts';
import * as taskPeople from '../../packages/core/src/shared/task-people.ts';
import * as taskRules from '../../packages/core/src/shared/task-rules.ts';
import * as taskState from '../../packages/core/src/shared/task-state.ts';
import * as templates from '../../packages/core/src/shared/templates.ts';

// The parts of tasks that crates/store does not check itself.
type Details = Parameters<typeof taskPeople.validPeople>[0] & Parameters<typeof taskState.validReview>[0] & { rules?: unknown; attachments?: unknown };
const validDetails = (tasks: Details[]): boolean => tasks.every(task =>
  taskPeople.validPeople(task) && taskState.validReview(task) && taskRules.validRules(task) && (task.attachments === undefined || attachments.validAttachments(task.attachments)));
// Limits that the Rust program checks itself. A test there compares them.
const limits = () => ({ notes: taskNotes.MAX_NOTES_LENGTH, goalBytes: attachments.MAX_GOAL_BYTES, imageBytes: attachments.MAX_IMAGE_BYTES, textBytes: attachments.MAX_TEXT_BYTES });

// Dates that people type, such as "5 May 2026" or a time without a zone. crates/base reads plain ISO dates itself.
const parseDate = (text: string): number | null => { const time = Date.parse(text); return Number.isFinite(time) ? time : null; };

const rules: Record<string, unknown> = {
  validDetails, limits, parseDate,
  ...agentIdentity, ...attachments, ...contentNotice, ...memberProfile, ...merge, ...search, ...shortIds,
  ...taskLinks, ...taskNotes, ...taskPeople, ...taskRules, ...taskState, ...templates,
};

// `keep` also returns the arguments, because many rules change the goal they are given.
// Only values that JSON can hold cross over: a rule that returns a Map needs its own wrapper.
export function call(name: string, args: string, keep: boolean): string {
  const rule = Object.hasOwn(rules, name) ? rules[name] : undefined;
  if (typeof rule !== 'function') throw new Error(`Goaal has no rule named ${name}.`);
  const values = JSON.parse(args) as unknown[];
  const value: unknown = rule(...values);
  return JSON.stringify(keep ? [value === undefined ? null : value, values] : value) ?? 'null';
}

(globalThis as { goaalCall?: typeof call }).goaalCall = call;

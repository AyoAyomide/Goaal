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

const rules: Record<string, unknown> = {
  ...agentIdentity, ...attachments, ...contentNotice, ...memberProfile, ...merge, ...search, ...shortIds,
  ...taskLinks, ...taskNotes, ...taskPeople, ...taskRules, ...taskState, ...templates,
};

// Many rules change the tree they are given, so the arguments come back with the result.
// Only values that JSON can hold cross over: a rule that returns a Map needs its own wrapper.
export function call(name: string, args: string): string {
  const rule = Object.hasOwn(rules, name) ? rules[name] : undefined;
  if (typeof rule !== 'function') throw new Error(`Goaal has no rule named ${name}.`);
  const values = JSON.parse(args) as unknown[];
  const value: unknown = rule(...values);
  return JSON.stringify({ value: value === undefined ? null : value, args: values });
}

(globalThis as { goaalCall?: typeof call }).goaalCall = call;

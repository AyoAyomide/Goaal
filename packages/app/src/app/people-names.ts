// What the other people of the open workspace are called now. Goals and chats name them by an ID: member/<ID>/… The names
// written there can be older ones. workspace-people.ts fills this in.
import { reactive } from 'vue';
import { parsePerson, personLabel, personRef } from '../../../server/src/shared/task-people.ts';
import { ruleAuthor } from '../../../server/src/shared/task-rules.ts';
import type { TaskRule } from '../../../server/src/shared/types.ts';

export const names = reactive({ me: '', byId: {} as Record<string, string> });

export const nameOfMember = (memberId: string | undefined): string | null => (memberId && names.byId[memberId]) || null;

// Someone of this workspace, with the name they have now.
export function withNameNow(ref: string): string {
  const found = parsePerson(ref);
  const name = nameOfMember(found?.memberId);
  if (!found || found.kind !== 'person' || !name) return ref;
  const now = personRef({ ...found, name });
  return parsePerson(now) ? now : ref;
}

// "Sam", or "max (claude) · Sam" for an agent of someone else.
export function personText(ref: string): string {
  const found = parsePerson(ref);
  const name = nameOfMember(found?.memberId);
  if (!found || !name) return personLabel(ref);
  return found.kind === 'agent' ? `${personLabel(ref)} · ${name}` : name;
}

export function ruleWriter(rule: TaskRule): string {
  const memberId = parsePerson(rule.by)?.memberId;
  return !rule.unconfirmed && nameOfMember(memberId) ? personText(rule.by) : ruleAuthor(rule);
}

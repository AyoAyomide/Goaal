import { AGENT_NAME_PATTERN, PROVIDER_PATTERN } from './agent-identity.ts';

export type MemberProfile =
  | { kind: 'person'; name: string }
  | { kind: 'agent'; name: string; providerHandle: string };

export const MAX_NAME_LENGTH = 60;

// Trims a name, drops control characters, joins runs of spaces, and cuts it to 60 characters.
// Returns '' for no name.
export function cleanName(value: unknown): string {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
  return [...text].slice(0, MAX_NAME_LENGTH).join('').trim();
}

// Used by the join and edit forms, the CLI, and the local sharing API.
export function memberProfile(input: unknown): MemberProfile {
  const value = input as Record<string, unknown> | null;
  if (value?.kind !== 'person' && value?.kind !== 'agent') throw new Error('Choose Person or AI agent.');
  const name = cleanName(value.name);
  if (!name) throw new Error('Enter a display name.');
  if (value.kind === 'person') return { kind: 'person', name };
  if (!AGENT_NAME_PATTERN.test(name)) throw new Error('Use an agent name of up to 40 letters, numbers, spaces, dots, dashes or underscores. Start with a letter or number.');
  const providerHandle = typeof value.providerHandle === 'string' ? value.providerHandle.trim().replace(/^@/, '').toLowerCase() : '';
  if (!PROVIDER_PATTERN.test(providerHandle)) throw new Error('Enter a provider handle like codex or claude-code. Use up to 32 letters, numbers or dashes.');
  return { kind: 'agent', name, providerHandle };
}

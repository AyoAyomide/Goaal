// Invite links: https://goaal.app/#join=<share code>. The code goes after the #, which a browser
// never sends to the site: it holds the key to the goal.
//
// A goal that is shared online is also joined online. Goals shared from a computer go through another relay, so the
// hosted site only shows that invite (StartPage.vue), with a link to the same address in Goaal on this computer.
import { computed, ref } from 'vue';
import { HOSTED_RELAY_URL, parseCode } from '../../../server/src/shared/share-code.ts';
import { DEFAULT_LOCAL_PORT, inCloud } from '../local-api.ts';
import { guest } from './guest.ts';

const INVITE = '#join=';

const SITE = inCloud ? new URL(import.meta.env.BASE_URL, location.href).href : 'https://goaal.app/';
export const inviteLink = (code: string): string => `${SITE}${INVITE}${code}`;
export const localInviteLink = (code: string): string => `http://127.0.0.1:${DEFAULT_LOCAL_PORT}/${INVITE}${code}`;
// The code in an invite link; other text (a code, or an old share link) stays as it is.
export const inviteCode = (text: string): string => text.includes(INVITE) ? text.slice(text.indexOf(INVITE) + INVITE.length).trim() : text.trim();

const fromAddress = (): string => location.hash.startsWith(INVITE) ? inviteCode(location.hash) : '';

// On the hosted site: the invite that the card shows.
export const shownInvite = ref('');
export function showInvite(): void { shownInvite.value = fromAddress() || shownInvite.value; }
// Whether it goes through the relay of the server for goals online.
export const isOnlineInvite = computed(() => {
  if (!shownInvite.value || !guest.relay) return false;
  try { return parseCode(shownInvite.value, HOSTED_RELAY_URL).relay === guest.relay; } catch { return false; }
});

// The invite in the address, or ''. It is taken out of the address and the history.
export function takeInvite(): string {
  const code = fromAddress();
  if (code) history.replaceState(null, '', location.pathname + location.search);
  shownInvite.value = '';
  return code;
}

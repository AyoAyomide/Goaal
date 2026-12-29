// Invite links: https://goaal.app/#join=<share code>. The code goes after the #, which a browser
// never sends to the site: it holds the key to the goal.
//
// Shared goals open in Goaal on a computer. So the hosted site only shows the invite (StartPage.vue), with a link to
// the same address there. Goaal on the computer opens the join dialog.
import { ref } from 'vue';
import { DEFAULT_LOCAL_PORT } from '../local-api.ts';

const INVITE = '#join=';

export const inviteLink = (code: string): string => `https://goaal.app/${INVITE}${code}`;
export const localInviteLink = (code: string): string => `http://127.0.0.1:${DEFAULT_LOCAL_PORT}/${INVITE}${code}`;
// The code in an invite link; other text (a code, or an old share link) stays as it is.
export const inviteCode = (text: string): string => text.includes(INVITE) ? text.slice(text.indexOf(INVITE) + INVITE.length).trim() : text.trim();

const fromAddress = (): string => location.hash.startsWith(INVITE) ? inviteCode(location.hash) : '';

// On the hosted site: the invite that the card shows.
export const shownInvite = ref('');
export function showInvite(): void { shownInvite.value = fromAddress() || shownInvite.value; }

// The invite in the address, or ''. It is taken out of the address and the history.
export function takeInvite(): string {
  const code = fromAddress();
  if (code) history.replaceState(null, '', location.pathname + location.search);
  shownInvite.value = '';
  return code;
}

// A computer asks for access: someone ran the goaal command there, and it opened /auth/cli?code=ABCD-1234. The person
// sees which command asks, and approves it here. The code stays in this tab until then, also through a sign-in.
import { reactive } from 'vue';
import { person } from '../local-api.ts';
import { askService, readSession } from './session.ts';
import { next, setNext } from './sign-in-address.ts';
import { busy, FAILED, OFFLINE, show, signIn } from './sign-in.ts';

export const computer = reactive({
  // refused: they did not approve it. over: the code is wrong, old or used.
  step: 'loading' as 'loading' | 'ask' | 'connected' | 'refused' | 'over',
  label: '',
  place: '',
  startedAt: 0,
});

const CODE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;

function end(step: 'connected' | 'refused' | 'over'): void {
  setNext({ cli: undefined });
  computer.step = step;
  show('computer');
}

// Shows the request, or the sign-in first. Answers whether there is one.
export function showComputer(sent: string): boolean {
  const code = sent.trim().toUpperCase();
  if (!CODE.test(code)) { end('over'); return false; }
  setNext({ cli: code });
  const session = readSession();
  if (!person || session?.ended) show(session?.ended ? 'again' : 'in');
  else {
    show('computer');
    void lookUp();
  }
  return true;
}

export async function lookUp(): Promise<void> {
  computer.step = 'loading';
  signIn.problem = null;
  try {
    const { ok, status, data } = await askService<{ label: string; place: string; startedAt: number }>('/v1/cli/lookup', { body: { userCode: next().cli }, as: person!.id });
    if ([400, 404, 410].includes(status)) return end('over');
    if (!ok) return void (signIn.problem = FAILED);
    Object.assign(computer, { step: 'ask', label: data.label ?? '', place: data.place ?? '', startedAt: data.startedAt ?? 0 });
  } catch { signIn.problem = OFFLINE; }
}

async function approve(): Promise<void> {
  const { ok, status, data } = await askService<{ signInAgain: boolean }>('/v1/cli/approve', { body: { userCode: next().cli }, as: person!.id });
  if (ok) return end('connected');
  if (status === 403 && data.signInAgain) return show('prove');
  if ([400, 404, 410].includes(status)) return end('over');
  signIn.problem = status === 409 ? { key: 'computer.full' } : FAILED;
}
export const allowComputer = (): Promise<void> => busy(approve);

// They said yes, and showed who they are.
export async function approveComputer(): Promise<void> {
  show('computer');
  // After Google the page is new.
  if (computer.step !== 'ask') await lookUp();
  if (computer.step === 'ask') await approve();
}

// The service hears nothing of it: the request ends by itself after some minutes.
export const refuseComputer = (): void => end('refused');

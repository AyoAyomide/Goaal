// The places of someone's goals: Drafts, and the workspaces that they are in (GET /api/workspaces). The overview
// shows them (PlaceOverview.vue). One page shows one place, and its address says which: see local-api.ts. Opening another one
// saves first and then loads the page again, so the goals of two places are never in memory together.
import { computed, reactive, watch } from 'vue';
import { t } from '../i18n/index.ts';
import type { MessageKey } from '../i18n/index.ts';
import { apiFetch, askedPlace, inCloud, inDrafts, isGuest, isPlaceId, person, PLACE_PARAM, placeUrl } from '../local-api.ts';
import { access, keepPlaces, knownPlaces } from './access.ts';
import type { Place } from './access.ts';
import { followCopies, holdOpenCopy, moveUnsaved, readWaiting } from './copies.ts';
import { guest } from './guest.ts';
import { dropRefused, refused } from './refused.ts';
import { updateSession } from './session.ts';
import { areChangesKept, flushGoalChanges, openDialog, requestConfirm, showToast, state } from './store.ts';

export type { Place };

export const places = reactive({
  list: knownPlaces(),
  // How many workspaces someone can own here, as the server says.
  max: 0,
  // Whether the page shows the person's own Drafts, once the server said which place that is.
  isDrafts: inDrafts(),
  working: false,
});

const WAIT = 15_000;
const LIST_MS = 5 * 60_000;

export const isOwnDrafts = ({ kind, role }: Pick<Place, 'kind' | 'role'>): boolean => kind === 'drafts' && role === 'owner';
export const placeName = ({ kind, name, owner }: Pick<Place, 'kind' | 'name' | 'owner'>): string => kind !== 'drafts' ? name : owner ? t('places.draftsOf', { name: owner }) : t('places.drafts');
export const placeNameOf = (id: string | undefined): string | null => {
  const place = places.list.find(one => one.id === id);
  return place ? placeName(place) : null;
};

// Goaal on a computer without sign-in and older servers have one place, so there is nothing to choose.
export const hasPlaces = computed(() => inCloud && (guest.workspaces ?? (person !== null && places.list.length > 0)));
export const openPlace = computed<Place>(() => places.list.find(({ id }) => id === person?.workspace) ?? {
  id: person?.workspace ?? '', name: '', kind: places.isDrafts ? 'drafts' : 'workspace', role: access.owner ? 'owner' : 'member',
  read: access.read, write: access.write, people: 1, goals: null,
});
// Where the open goal can go. Only the owner can move goals out of a workspace.
export const moveTargets = computed(() => access.owner && person ? places.list.filter(({ id, write }) => write && id !== person!.workspace) : []);

// --- What the page says after it loaded again ---

const NOTICE_KEY = 'goaal.notice';
type Notice = { key: MessageKey; vars?: Record<string, string> };
export function sayNextTime(key: MessageKey, vars?: Record<string, string>): void {
  try { sessionStorage.setItem(NOTICE_KEY, JSON.stringify({ key, vars } satisfies Notice)); } catch { /* It is not said then. */ }
}
function sayNotice(): void {
  try {
    const notice = JSON.parse(sessionStorage.getItem(NOTICE_KEY) ?? 'null') as Notice | null;
    sessionStorage.removeItem(NOTICE_KEY);
    if (notice) state.ui.notice = t(notice.key, notice.vars);
  } catch { /* Nothing to say. */ }
}

// --- Asking the server ---

export class PlaceError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(message: string, status = 0, code = '') { super(message); this.status = status; this.code = code; }
}

// Throws a PlaceError with words for the person. The server's own words are in English, so a code that the app knows wins.
export async function askPlaces<T>(path: string, { method = 'GET', body }: { method?: string; body?: object } = {}): Promise<T> {
  let response: Response;
  try {
    response = await apiFetch(path, {
      method, cache: 'no-store', signal: AbortSignal.timeout(WAIT),
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
  } catch { throw new PlaceError(t('problem.offline')); }
  const data = await response.json().catch(() => ({})) as T & { error?: string; code?: string };
  if (response.ok) return data;
  const known: Partial<Record<string, MessageKey>> = {
    'no-write': 'access.look', 'owner-only': 'access.ownerOnly', 'no-workspace': 'places.gone', name: 'places.wrongName', shared: 'moveGoal.shared', taken: 'moveGoal.taken', both: 'moveGoal.both', 'too-many': 'people.full', invite: 'invite.over', already: 'invite.already', 'sign-in': 'places.signIn',
  };
  const key = known[data.code ?? ''];
  throw new PlaceError(key ? t(key) : data.error || t('problem.failed'), response.status, data.code);
}

function replaceAddress(id: string): void {
  history.replaceState(history.state, '', placeUrl(id) + location.hash);
}

// Reads the list. Also puts right which place Drafts is: until 3.0 the session could name another one.
export async function readPlaces(): Promise<void> {
  if (!person || guest.workspaces !== true) return;
  let found: { workspaces: Place[]; max?: number };
  try { found = await askPlaces('/api/workspaces'); } catch { return; }
  const drafts = Array.isArray(found.workspaces) ? found.workspaces.find(isOwnDrafts) : undefined;
  if (!drafts) return;
  Object.assign(places, { list: found.workspaces, max: found.max ?? 0 });
  keepPlaces(found.workspaces);
  const before = person.drafts;
  if (before !== drafts.id) {
    // Drafts that began again have another ID. What waits in the old copy belongs in the new one.
    const isGone = !found.workspaces.some(({ id }) => id === before);
    if (isGone && !moveUnsaved(before, drafts.id)) return;
    const wasOpen = person.workspace === before;
    if (!await updateSession(person.id, { workspace: drafts.id })) return;
    person.drafts = drafts.id;
    if (isGone && wasOpen) return location.assign(placeUrl(''));
  }
  places.isDrafts = inDrafts();
  // An empty workspace that this browser did not know yet can have folders too.
  if (found.workspaces.some(({ id, kind }) => id === person!.workspace && kind === 'workspace')) state.workspace.folders ??= [];
  // The address always names the open workspace, and never Drafts.
  if ((askedPlace || !places.isDrafts) && new URLSearchParams(location.search).get(PLACE_PARAM) !== (places.isDrafts ? null : person.workspace)) replaceAddress(person.workspace);
}

// --- Opening another place ---

async function saveAll(): Promise<boolean> {
  try { await flushGoalChanges(); return true; } catch { return false; }
}

function go(id: string): void { location.assign(placeUrl(id)); }

export async function openPlaceById(id: string): Promise<void> {
  if (places.working || id === person?.workspace) return;
  places.working = true;
  try {
    if (await saveAll()) return go(id);
    // Only when this browser really has them. Without its copy, they would be gone with the page.
    if (!areChangesKept()) { state.ui.notice = t('places.cannotKeep'); return; }
    // The copy keeps the name of its own workspace, so nothing gets in the other one.
    requestConfirm(t('places.leaveTitle'), t('places.leaveBody'), () => go(id), t('places.open'), false);
  } finally { places.working = false; }
}

// --- Workspaces ---

// What WorkspaceDialog.vue asks for.
export type PlaceQuestion = 'new' | 'rename' | 'delete';
export const placeDialog = reactive({ question: 'new' as PlaceQuestion });
export function askPlace(question: PlaceQuestion): void {
  placeDialog.question = question;
  openDialog('workspace');
}

export function askLeave(): void {
  const name = placeName(openPlace.value);
  requestConfirm(t('places.leaveConfirmTitle', { name }), t('places.leaveConfirmBody'), () => {
    void leavePlace().catch((error: Error) => { state.ui.notice = error.message; });
  }, t('places.leave', { name }));
}

export async function createPlace(name: string): Promise<void> {
  let workspace: Place;
  try { ({ workspace } = await askPlaces<{ workspace: Place }>('/api/workspaces', { method: 'POST', body: { name } })); } catch (error) {
    if ((error as PlaceError).status === 413) throw new PlaceError(places.max ? t('places.full', { max: places.max }) : (error as Error).message, 413);
    throw error;
  }
  places.list = [...places.list, workspace];
  keepPlaces(places.list);
  await openPlaceById(workspace.id);
}

export async function renamePlace(name: string): Promise<void> {
  const { workspace } = await askPlaces<{ workspace: Place }>(`/api/workspaces/${encodeURIComponent(person!.workspace)}`, { method: 'PUT', body: { name } });
  places.list = places.list.map(place => place.id === workspace.id ? workspace : place);
  keepPlaces(places.list);
}

// After this person left the open workspace, or deleted it. Nothing of it stays, also not what was not saved: they were
// asked. The page goes to Drafts.
function closeOpenPlace(key: MessageKey, name: string): void {
  isLeaving = true;
  const hadOther = refused.list.some(({ id }) => id === person!.workspace);
  access.gone = true;
  if (!hadOther) dropRefused({ id: person!.workspace });
  sayNextTime(key, { name });
  go('');
}
let isLeaving = false;

export async function deletePlace(name: string): Promise<void> {
  await askPlaces(`/api/workspaces/${encodeURIComponent(person!.workspace)}`, { method: 'DELETE', body: { name } });
  closeOpenPlace('places.deleted', name);
}

async function leavePlace(): Promise<void> {
  const name = placeName(openPlace.value);
  const { me } = await askPlaces<{ me: string }>(`/api/workspaces/${encodeURIComponent(person!.workspace)}/people`);
  // What was changed last still belongs to the workspace.
  if (!await saveAll()) throw new PlaceError(t('places.saveFirst'));
  await askPlaces(`/api/workspaces/${encodeURIComponent(person!.workspace)}/people/${encodeURIComponent(me)}`, { method: 'DELETE' });
  closeOpenPlace('places.left', name);
}

// MoveDialog.vue asks where to.
export function askMove(tabId: string): void {
  state.ui.movingTabId = tabId;
  openDialog('move-goal');
}

export async function moveGoal(tabId: string, to: Place): Promise<void> {
  const title = state.workspace.tabs.find(tab => tab.id === tabId)?.tree.title ?? '';
  // The server moves what it has.
  if (!await saveAll()) throw new PlaceError(t('moveGoal.saveFirst'));
  await askPlaces('/api/goals/move', { method: 'POST', body: { from: person!.workspace, to: to.id, goals: [tabId] } });
  // The next answer comes without the goal.
  await saveAll();
  showToast(t('moveGoal.done', { title, name: placeName(to) }));
  void readPlaces();
}

// --- Start ---

// Before the first sync.
export function preparePlaces(): void {
  holdOpenCopy();
  sayNotice();
  if (askedPlace && !person) state.ui.notice = t('places.signIn');
  else if (askedPlace && !isPlaceId(askedPlace)) { state.ui.notice = t('places.notIn'); replaceAddress(''); }
  // This person is not in the workspace anymore, or never was. Drafts opens, and says so there.
  watch(() => access.gone, gone => {
    if (!gone || isLeaving) return;
    // Changes that this browser can't store are only on this page. RefusedDialog.vue shows them first.
    if (!refused.isStored) return;
    leaveGone();
  }, { flush: 'post' });
  watch(() => access.draftsGone, gone => { if (gone) { access.draftsGone = false; void readPlaces(); } });
}

export function leaveGone(): void {
  const name = placeName(openPlace.value);
  sayNextTime(name ? 'places.notInAnymore' : 'places.notIn', { name });
  go('');
}

// After the first sync.
export function followPlaces(): void {
  if (!person || isGuest) return;
  readWaiting();
  followCopies();
  watch(() => guest.workspaces, () => void readPlaces(), { immediate: true });
  setInterval(() => { if (!document.hidden) void readPlaces(); }, LIST_MS);
}

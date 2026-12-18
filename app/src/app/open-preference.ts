// Which web app `goaal start` opens: the hosted site or this computer's copy. Stored by the
// local goaal app (settings.json, same as `goaal config set open hosted|local`), so the CLI,
// the hosted site and the local copy all show one setting. Hidden when the local app has no
// settings API (Vite's dev server, older goaal).
import { reactive } from 'vue';
import { apiFetch } from '../local-api.ts';
import { showToast } from './store.ts';

export type OpenPreference = 'local' | 'hosted';

export const openPreference = reactive({
  value: null as OpenPreference | null,
  hostedUrl: '',
});

export const OPEN_LABELS: Record<OpenPreference, string> = { hosted: 'Hosted site', local: 'This computer' };

export async function loadOpenPreference(): Promise<void> {
  try {
    const response = await apiFetch('/api/settings', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    if (!response.ok) return;
    const data = await response.json() as { open?: unknown; hostedUrl?: unknown };
    if (data.open !== 'local' && data.open !== 'hosted') return;
    openPreference.value = data.open;
    openPreference.hostedUrl = typeof data.hostedUrl === 'string' ? data.hostedUrl : '';
  } catch { /* leave the setting hidden */ }
}

export async function toggleOpenPreference(): Promise<void> {
  if (!openPreference.value) return;
  const open: OpenPreference = openPreference.value === 'hosted' ? 'local' : 'hosted';
  try {
    const response = await apiFetch('/api/settings', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ open }), signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(String(response.status));
    openPreference.value = open;
    showToast(open === 'hosted' ? 'goaal start now opens the hosted site' : 'goaal start now opens this computer’s copy');
  } catch {
    showToast('Could not change the setting. Is Goaal running?');
  }
}

export const SYNC_KEY = 'goal_organogram_file_sync_v1';
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Merge changes by ID. Independent edits survive; deletion wins over an edit to
// the deleted item, and the last writer wins when both change the same field.
export function mergeWorkspace(base, local, remote) {
  if (equal(local, base)) return remote;
  if (equal(remote, base) || equal(local, remote)) return local;
  if (Array.isArray(local) && Array.isArray(remote)) {
    const before = new Map((base || []).map(item => [item.id, item]));
    const ours = new Map(local.map(item => [item.id, item]));
    const theirs = new Map(remote.map(item => [item.id, item]));
    return [...new Set([...theirs.keys(), ...ours.keys()])].flatMap(id => {
      if (before.has(id) && (!ours.has(id) || !theirs.has(id))) return [];
      if (!ours.has(id)) return [theirs.get(id)];
      if (!theirs.has(id)) return [ours.get(id)];
      return [mergeWorkspace(before.get(id), ours.get(id), theirs.get(id))];
    });
  }
  if (local && remote && typeof local === 'object' && typeof remote === 'object') {
    return Object.fromEntries([...new Set([...Object.keys(remote), ...Object.keys(local)])]
      .filter(key => !['__proto__', 'constructor', 'prototype'].includes(key))
      .map(key => [key, mergeWorkspace(base?.[key], local[key], remote[key])]));
  }
  return local;
}

export function sharedWorkspace(workspace) {
  // Camera position, selected goal, and calculated progress remain local to each device.
  return JSON.parse(JSON.stringify({ tabs: workspace.tabs.map(({ id, tree }) => ({ id, tree })) },
    (key, value) => key.startsWith('_') ? undefined : value));
}

const isAttachment = value => typeof value?.id === 'string' && value.id.startsWith('attachment_');

function attachmentsById(workspace) {
  const found = new Map();
  JSON.stringify(workspace ?? null, function (key, value) {
    if (key === 'content' && typeof value === 'string' && isAttachment(this)) found.set(this.id, this);
    return value;
  });
  return found;
}

// localStorage holds about 5 MB, so the cache leaves out attachment bodies the file already
// has. Bodies not yet saved stay cached, so files attached offline survive a reload.
function withoutSavedContent(workspace, saved) {
  const files = attachmentsById(saved);
  return JSON.parse(JSON.stringify(workspace ?? null, function (key, value) {
    return key === 'content' && isAttachment(this) && files.get(this.id)?.content === value ? undefined : value;
  }));
}

// Puts back bodies that were left out of the cache, keeping the file's key order.
function withSavedContent(workspace, saved) {
  const files = attachmentsById(saved);
  return JSON.parse(JSON.stringify(workspace), (key, value) =>
    isAttachment(value) && typeof value.content !== 'string' && files.has(value.id) ? { ...files.get(value.id), ...value } : value);
}

export function readSyncCache() {
  try {
    const cached = JSON.parse(localStorage.getItem(SYNC_KEY));
    // When the cache matches the file, base is stored once, as local.
    return cached && { ...cached, base: cached.baseIsLocal ? cached.local : cached.base || null };
  }
  catch { return null; }
}

export function createWorkspaceSync({ getWorkspace, applyWorkspace, onStatus, isEditing, hasLocalData }) {
  const cached = readSyncCache();
  let base = cached?.base || null;
  let revision = cached?.revision || 0;
  let migrateLocal = Boolean(cached || hasLocalData);
  let running = false;
  let timer;

  function persist() {
    try {
      const local = getWorkspace();
      const value = JSON.stringify(equal(local, base)
        ? { revision, baseIsLocal: true, local: withoutSavedContent(local, base) }
        : { base: withoutSavedContent(base, base), revision, local: withoutSavedContent(local, base) });
      if (localStorage.getItem(SYNC_KEY) !== value) localStorage.setItem(SYNC_KEY, value);
    } catch {
      onStatus('Browser storage full — keep this tab open', 'error');
    }
  }

  async function request(options = {}) {
    const response = await fetch('/api/workspace', { cache: 'no-store', signal: AbortSignal.timeout(8000), ...options });
    if (!response.ok && response.status !== 409) throw new Error(`Storage returned ${response.status}`);
    const data = await response.json();
    if (!Number.isSafeInteger(data.revision) || (data.workspace && !Array.isArray(data.workspace.tabs))) {
      throw new Error('Invalid storage response');
    }
    return { data, conflict: response.status === 409 };
  }

  async function sync() {
    if (running || isEditing()) return;
    running = true;
    try {
      const { data: remote } = await request();
      // A first-time visitor adopts the server file. Existing browser goals migrate once.
      const current = getWorkspace();
      let merged = remote.workspace
        ? (!migrateLocal && !base ? remote.workspace : mergeWorkspace(base, current, remote.workspace))
        : current;
      // If concurrent deletions remove every goal, keep one valid goal.
      if (!merged.tabs.length) merged = { tabs: [remote.workspace?.tabs[0] || current.tabs[0]] };
      if (remote.workspace) merged = withSavedContent(merged, remote.workspace);
      if (isEditing()) return;
      base = remote.workspace;
      revision = remote.revision;
      migrateLocal = true;
      if (!equal(current, merged)) applyWorkspace(merged);
      persist();

      const snapshot = getWorkspace();
      if (!equal(snapshot, base)) {
        onStatus('Saving…', 'pending');
        const result = await request({
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ revision, workspace: snapshot }),
        });
        if (result.conflict) {
          schedule();
          return;
        }
        base = snapshot;
        revision = result.data.revision;
        persist();
      }
      if (equal(getWorkspace(), base)) onStatus('Saved to file', 'saved');
      else schedule();
    } catch (error) {
      migrateLocal = true;
      persist();
      onStatus(navigator.onLine ? 'File save pending — saved on this device' : 'Offline — saved on this device', 'pending');
      console.warn('Workspace sync pending:', error.message);
    } finally {
      running = false;
    }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(sync, 350);
  }

  return {
    changed() {
      migrateLocal = true;
      persist();
      if (!equal(getWorkspace(), base)) {
        onStatus('Saving…', 'pending');
        schedule();
      }
    },
    async start() {
      await sync();
      setInterval(sync, 2000);
      window.addEventListener('online', sync);
      window.addEventListener('focus', sync);
      window.addEventListener('storage', event => {
        if (event.key !== SYNC_KEY || !event.newValue) return;
        // Share queued changes with other open tabs even when the server is offline.
        try {
          const other = readSyncCache();
          if (other?.local && !isEditing()) {
            const merged = mergeWorkspace(other.base, getWorkspace(), other.local);
            if (merged.tabs.length && !equal(merged, getWorkspace())) {
              applyWorkspace(merged);
              persist();
            }
          }
        } catch { /* A later server poll can recover from an invalid cache entry. */ }
        schedule();
      });
    },
  };
}

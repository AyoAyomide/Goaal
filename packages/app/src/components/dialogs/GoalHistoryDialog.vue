<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import { CheckCircle2, Circle, Eye, History, RotateCcw } from '@lucide/vue';
import { activeTab, closeDialog, flushGoalChanges, requestConfirm, restoreGoal } from '../../app/store.ts';
import { activeShare } from '../../app/sharing.ts';
import { APP_OFFLINE, isConnectionProblem } from '../../app/connection-problem.ts';
import { goalChanges, loadHistory, treeRows } from '../../app/goal-history.ts';
import { taskStates } from '../../../../server/src/shared/task-state.ts';
import type { GoalPreview, GoalVersion } from '../../../../server/src/shared/types.ts';

const versions = shallowRef<GoalVersion[]>([]);
const selected = shallowRef<GoalVersion>();
const preview = shallowRef<GoalPreview>();
const loading = ref(false);
const saving = ref(false);
const error = ref('');
const showTree = ref(false);
const rows = computed(() => preview.value ? treeRows(preview.value.tree) : []);
const states = computed(() => preview.value ? taskStates(preview.value.tree) : new Map());
const changes = computed(() => preview.value ? goalChanges(activeTab.value.tree, preview.value.tree) : []);
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
const stamp = (v: GoalVersion) => date.format(new Date(v.savedAt)) + ' · ' + time.format(new Date(v.savedAt));
let request = 0;

async function load(id: string, version?: GoalVersion): Promise<void> {
    const ticket = ++request;
    loading.value = true;
    error.value = '';
    preview.value = undefined;
    selected.value = version;
    showTree.value = false;
    try {
        if (!version) {
            versions.value = [];
            await flushGoalChanges();
            const result = await loadHistory<{ versions: GoalVersion[] }>(id);
            if (request !== ticket) return;
            versions.value = result.versions;
            selected.value = result.versions[0];
        }
        if (!selected.value) return;
        const data = await loadHistory<GoalPreview>(id, selected.value.id);
        if (request === ticket) preview.value = data;
    } catch (e) {
        if (request === ticket) error.value = isConnectionProblem(e) ? `${APP_OFFLINE} Try again.` : (e as Error).message;
    } finally {
        if (request === ticket) loading.value = false;
    }
}

watch(() => activeTab.value.id, id => void load(id), { immediate: true });

function confirmRestore(): void {
    const id = activeTab.value.id;
    const target = preview.value;
    if (!target || !selected.value || !changes.value.length || saving.value) return;
    const shared = activeShare.value ? ' The restored goal will sync with everyone in this share.' : '';
    requestConfirm('Restore this goal?', 'Replace the whole goal and its tasks with the version from ' + stamp(selected.value) +
        '? Your current version will stay in history. Other goals and chats will stay as they are.' + shared, async () => {
        if (target !== preview.value || saving.value) return;
        saving.value = true;
        try {
            await restoreGoal(id, target);
        } catch (e) {
            error.value = isConnectionProblem(e) ? 'Connection lost. Refresh to check the saved goal.' : (e as Error).message;
        } finally {
            saving.value = false;
        }
    }, 'Restore goal');
}
</script>

<template>
  <Dialog
    :visible="true" modal :draggable="false" :closable="!saving" :dismissable-mask="!saving"
    aria-labelledby="goal-history-title" class="w-[calc(100vw-1.5rem)] max-w-3xl max-h-[92dvh]"
    :pt="{ content: { class: 'min-h-0' } }" :close-button-props="{ 'aria-label': 'Close goal history', text: true, rounded: true, severity: 'secondary' }"
    @update:visible="!saving && closeDialog()"
  >
    <template #header>
      <div class="flex items-center gap-3 min-w-0">
        <div class="rounded-xl p-2 bg-indigo-50 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-300">
          <History class="w-5 h-5" aria-hidden="true" />
        </div>
        <div class="min-w-0">
          <h2 id="goal-history-title" class="text-sm font-semibold">Goal history</h2>
          <p class="truncate text-xs text-slate-500 dark:text-neutral-400">{{ activeTab.tree.title }}</p>
        </div>
      </div>
    </template>

    <div v-if="error" role="alert" class="flex items-center justify-between gap-2 text-sm py-4">
      {{ error }}
      <Button label="Refresh" size="small" severity="secondary" @click="load(activeTab.id)" />
    </div>
    <div v-else-if="!versions.length" class="text-center px-3 py-10 text-sm" role="status">
      <template v-if="loading">Loading history…</template>
      <template v-else>
        <p class="font-semibold">No earlier versions yet</p>
        <p class="text-xs mt-2 text-slate-500 dark:text-neutral-400">When you save a change, the previous version of this goal will appear here.</p>
      </template>
    </div>
    <div v-else class="grid grid-cols-1 sm:grid-cols-[13rem_minmax(0,1fr)] border border-slate-200 dark:border-neutral-700 rounded-xl overflow-hidden text-xs">
      <nav aria-label="Earlier versions" class="flex sm:block gap-1 overflow-auto p-2 sm:h-[min(54dvh,28rem)] bg-slate-50 dark:bg-neutral-950 border-b sm:border-b-0 sm:border-r border-slate-200 dark:border-neutral-700">
        <button
          v-for="(v, i) in versions" :key="v.id" type="button" :aria-pressed="selected?.id === v.id"
          class="shrink-0 w-44 sm:w-full text-left p-2.5 rounded-lg focus-visible:outline-indigo-500"
          :class="selected?.id === v.id ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200' : 'hover:bg-slate-200 dark:hover:bg-neutral-800'"
          :disabled="saving" @click="load(activeTab.id, v)"
        >
          <span class="block font-semibold">{{ date.format(new Date(v.savedAt)) }}</span>
          <span class="block mt-0.5 text-[11px] opacity-80">{{ time.format(new Date(v.savedAt)) }} · {{ v.tasks }} {{ v.tasks === 1 ? 'task' : 'tasks' }}</span>
          <span class="block truncate mt-1" :title="v.title">{{ v.title }}</span>
          <span v-if="i === 0" class="sr-only">Most recent previous version</span>
        </button>
      </nav>
      <section class="min-w-0 flex flex-col h-[min(44dvh,28rem)] sm:h-[min(54dvh,28rem)]">
        <div v-if="loading" role="status" class="p-5">Loading preview…</div>
        <template v-else-if="preview">
          <div class="flex gap-4 px-4 border-b border-slate-200 dark:border-neutral-700">
            <button
              v-for="view in [false, true]" :key="String(view)" type="button" :aria-pressed="showTree === view"
              class="py-3 font-semibold border-b-2"
              :class="showTree === view ? 'text-indigo-600 dark:text-indigo-300 border-indigo-500' : 'border-transparent text-slate-500 dark:text-neutral-400'"
              @click="showTree = view"
            >{{ view ? 'Goal tree' : 'Changes (' + changes.length + ')' }}</button>
          </div>
          <div v-if="showTree" class="overflow-auto p-4 space-y-2">
            <div v-for="row in rows" :key="row.node.id" class="flex items-start gap-2" :style="{ marginLeft: Math.min(row.depth, 10) * 14 + 'px' }">
              <CheckCircle2 v-if="states.get(row.node.id) === 'complete'" aria-label="Done" class="w-4 h-4 shrink-0 text-emerald-600" />
              <Eye v-else-if="states.get(row.node.id) === 'review'" aria-label="In review" class="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <Circle v-else aria-label="Open" class="w-4 h-4 shrink-0 text-slate-400" />
              <div class="min-w-0 break-words">
                <div :class="{ 'font-semibold': !row.depth || row.node.children?.length }">{{ row.node.title }}</div>
                <p v-if="row.node.deadline" class="mt-1">{{ row.node.deadline }}</p>
                <details v-if="row.node.notes || row.node.attachments?.length" class="mt-1">
                  <summary class="cursor-pointer text-indigo-600 dark:text-indigo-300">Details</summary>
                  <p class="whitespace-pre-wrap">{{ row.node.notes }}</p>
                  <p v-for="file in row.node.attachments" :key="file.id">{{ file.name }}</p>
                </details>
              </div>
            </div>
          </div>
          <div v-else class="overflow-auto px-4 py-3">
            <p class="text-slate-500 dark:text-neutral-400">{{ changes.length ? 'What will change if you restore this version' : 'This matches your current goal.' }}</p>
            <div class="divide-y divide-slate-100 dark:divide-neutral-800">
              <div v-for="change in changes" :key="change.id" class="py-3 break-words">
                <div class="flex items-start gap-2">
                  <span
                    class="rounded px-1.5 py-0.5 font-semibold text-[10px] shrink-0"
                    :class="change.kind === 'Bring back' ? 'text-emerald-700 bg-emerald-50 dark:text-emerald-300 dark:bg-emerald-950' :
                      change.kind === 'Remove' ? 'text-rose-700 bg-rose-50 dark:text-rose-300 dark:bg-rose-950' :
                      'text-indigo-700 bg-indigo-50 dark:text-indigo-300 dark:bg-indigo-950'"
                  >{{ change.kind }}</span>
                  <strong class="min-w-0 font-semibold">{{ change.title }}</strong>
                </div>
                <div v-for="detail in change.details" :key="detail.label" class="mt-1.5 text-slate-600 dark:text-neutral-300 whitespace-pre-wrap">
                  <span class="mr-2 text-[11px] font-semibold text-slate-500 dark:text-neutral-400">{{ detail.label }}</span>
                  <span v-if="detail.before">{{ detail.before }}</span>
                  <span v-if="detail.before && detail.after" class="text-slate-400"> → </span>
                  <span>{{ detail.after }}</span>
                </div>
              </div>
            </div>
          </div>
        </template>
      </section>
    </div>
    <template #footer>
      <div class="w-full flex flex-wrap justify-between items-center gap-3">
        <span class="text-xs text-slate-500 dark:text-neutral-400">Up to 100 earlier versions on this computer</span>
        <Button v-if="!error && versions.length" label="Restore version" size="small" :loading="saving" :disabled="!changes.length || saving" @click="confirmRestore">
          <template #icon><RotateCcw class="w-4 h-4" aria-hidden="true" /></template>
        </Button>
      </div>
    </template>
  </Dialog>
</template>

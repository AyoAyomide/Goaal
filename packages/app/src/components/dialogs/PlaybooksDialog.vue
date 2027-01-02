<!--
  Playbooks Library & Picker dialog:
  - Two clean tabs: "My playbooks" (the user's own library + "New playbook" box) and
    "Popular" (curated playbooks fetched from Goaal's hosted server).
  - Modern 4:3 box-tile grid matching Attachments.
  - Clicking "New playbook" (or Edit on a saved playbook) opens the playbook directly on Goaal's
    native task map so creating and editing steps, notes, rules and attachments uses the exact same UI.
  - When opened from a task's "Add playbook" box, clicking any playbook tile (own or popular)
    immediately attaches it.
-->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import { Check, Pencil, Plus, RefreshCw, ShieldCheck, Sparkles, Trash2 } from '@lucide/vue';
import { attachedPlaybooks, playbookHasUpdate } from '../../../../server/src/shared/playbooks.ts';
import { parsePopularPlaybooks, popularTabId } from '../../../../server/src/shared/popular-playbooks.ts';
import type { PopularPlaybook } from '../../../../server/src/shared/popular-playbooks.ts';
import { canEdit, isOwner } from '../../app/access.ts';
import { popularPlaybooksUrl } from '../../local-api.ts';
import {
    attachPlaybookToTask, closeDialog, createAndEditPlaybook, deleteLibraryPlaybook, findNode,
    importPopularPlaybook, openPlaybookEditor, playbookLibrary, state, updateTaskPlaybook,
} from '../../app/store.ts';
import type { AppTab } from '../../app/model.ts';
import '../../styles/attachments.css';

type PlaybooksTab = 'mine' | 'popular';

let cachedPopular: { url: string; playbooks: PopularPlaybook[] } | null = null;

const activeTab = ref<PlaybooksTab>('mine');
const configuredPopularUrl = ref(popularPlaybooksUrl());
const popularPlaybooks = ref<PopularPlaybook[]>([]);
const popularLoading = ref(false);
const popularError = ref<string | null>(null);

// Adding one is a change.
const hasPopular = computed(() => Boolean(configuredPopularUrl.value) && canEdit.value);
const visible = computed(() => state.ui.dialog === 'playbooks');
const targetNodeId = computed(() => state.ui.playbookTargetNodeId);
const targetNode = computed(() => findNode(targetNodeId.value)?.node ?? null);
const attachedBySource = computed(() => new Map(
    attachedPlaybooks(targetNode.value).map(copy => [copy.playbookCopy?.sourceId ?? '', copy]),
));
const libraryIds = computed(() => new Set(playbookLibrary.value.map(tab => tab.id)));

async function fetchPopular(force = false): Promise<void> {
    const url = configuredPopularUrl.value;
    if (!url) return;
    if (!force && cachedPopular?.url === url) {
        popularPlaybooks.value = cachedPopular.playbooks;
        return;
    }
    if (popularLoading.value) return;
    popularLoading.value = true;
    popularError.value = null;
    try {
        const response = await fetch(url, { headers: { Accept: 'application/json' }, credentials: 'omit' });
        if (!response.ok) throw new Error('Could not load popular playbooks.');
        const data = await response.json() as { playbooks?: unknown };
        const parsed = parsePopularPlaybooks(data?.playbooks);
        if (!parsed) throw new Error('Popular playbooks catalog was unavailable.');
        cachedPopular = { url, playbooks: parsed };
        popularPlaybooks.value = parsed;
    } catch {
        popularError.value = 'Could not reach popular playbooks right now.';
    } finally {
        popularLoading.value = false;
    }
}

watch(visible, isOpen => {
    if (!isOpen) return;
    activeTab.value = 'mine';
    configuredPopularUrl.value = popularPlaybooksUrl();
    if (configuredPopularUrl.value) void fetchPopular();
}, { immediate: true });

function onTabKeydown(event: KeyboardEvent): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    activeTab.value = activeTab.value === 'mine' ? 'popular' : 'mine';
}

function onSelectPlaybook(tab: AppTab): void {
    const nodeId = targetNodeId.value;
    if (!nodeId) {
        openPlaybookEditor(tab.id);
        return;
    }
    const existing = attachedBySource.value.get(tab.id);
    if (existing) {
        if (playbookHasUpdate(existing, playbookLibrary.value)) {
            updateTaskPlaybook(nodeId, existing.id);
            closeDialog();
        }
        return;
    }
    if (attachPlaybookToTask(nodeId, tab.id)) {
        closeDialog();
    }
}

function onSelectPopular(pb: PopularPlaybook): void {
    importPopularPlaybook(pb, targetNodeId.value);
}

function ruleCount(tab: AppTab): number {
    return (tab.tree.rules?.length ?? 0) + (tab.tree.children ?? []).reduce((sum, step) => sum + (step.rules?.length ?? 0), 0);
}

function popularRuleCount(pb: PopularPlaybook): number {
    return (pb.rules?.length ?? 0) + pb.steps.reduce((sum, step) => sum + (step.rules?.length ?? 0), 0);
}

function onVisible(value: boolean): void {
    if (!value) closeDialog();
}
</script>

<template>
  <Dialog
    id="playbooks-modal-backdrop"
    aria-labelledby="playbooks-modal-title"
    :visible="visible"
    modal
    dismissable-mask
    :draggable="false"
    class="w-[calc(100vw-2rem)] max-w-xl"
    :close-button-props="{ id: 'playbooks-modal-close', 'aria-label': 'Close playbooks library', severity: 'secondary', text: true, rounded: true }"
    @update:visible="onVisible"
  >
    <template #header>
      <div class="flex items-center gap-3 min-w-0">
        <div class="w-9 h-9 rounded-xl bg-gradient-to-br from-emerald-500/20 to-teal-500/10 ring-1 ring-emerald-500/30 text-emerald-600 dark:text-emerald-300 flex items-center justify-center shrink-0">
          <span class="grid grid-cols-2 gap-[3px] w-4 h-4" aria-hidden="true">
            <span class="rounded-[2.5px] bg-current/35 border border-current" />
            <span class="rounded-[2.5px] border border-current/80" />
            <span class="rounded-[2.5px] border border-current/80" />
            <span class="rounded-[2.5px] border border-current/80" />
          </span>
        </div>
        <div class="min-w-0">
          <h3 id="playbooks-modal-title" class="text-[15px] font-semibold tracking-[-0.01em] text-ink">
            {{ targetNode ? 'Add playbook' : 'Playbooks' }}
          </h3>
          <p class="text-[11.5px] text-muted truncate max-w-[380px]">
            {{ targetNode
              ? `Choose a playbook for "${targetNode.title}"`
              : (hasPopular ? 'Reuse your own playbooks or start from popular ones.' : 'Build reusable playbooks on the map and attach them to any task.') }}
          </p>
        </div>
      </div>
    </template>

    <div class="space-y-3.5 pt-1">
      <!-- Segmented tabs: only shown when GOAAL_POPULAR_PLAYBOOKS_URL is configured -->
      <div
        v-if="hasPopular"
        role="tablist"
        aria-label="Playbook library"
        class="grid grid-cols-2 gap-1 p-1 rounded-xl bg-subtle/90 border border-line/80"
        @keydown="onTabKeydown"
      >
        <button
          id="tab-playbooks-mine"
          type="button"
          role="tab"
          data-playbooks-tab="mine"
          :aria-selected="activeTab === 'mine'"
          :tabindex="activeTab === 'mine' ? 0 : -1"
          class="h-8 px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all"
          :class="activeTab === 'mine'
            ? 'bg-card text-ink shadow-xs border border-line/80'
            : 'text-muted hover:text-ink border border-transparent'"
          @click="activeTab = 'mine'"
        >
          <span>My playbooks</span>
          <span
            v-if="playbookLibrary.length"
            class="rounded-full px-1.5 py-0.2 text-[10px] font-mono"
            :class="activeTab === 'mine' ? 'bg-subtle text-muted' : 'bg-card/60 text-muted'"
          >{{ playbookLibrary.length }}</span>
        </button>
        <button
          id="tab-playbooks-popular"
          type="button"
          role="tab"
          data-playbooks-tab="popular"
          :aria-selected="activeTab === 'popular'"
          :tabindex="activeTab === 'popular' ? 0 : -1"
          class="h-8 px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all"
          :class="activeTab === 'popular'
            ? 'bg-card text-ink shadow-xs border border-line/80'
            : 'text-muted hover:text-ink border border-transparent'"
          @click="activeTab = 'popular'; void fetchPopular()"
        >
          <Sparkles class="w-3.5 h-3.5 text-emerald-500" aria-hidden="true" />
          <span>Popular</span>
          <span
            v-if="popularPlaybooks.length"
            class="rounded-full px-1.5 py-0.2 text-[10px] font-mono"
            :class="activeTab === 'popular' ? 'bg-subtle text-muted' : 'bg-card/60 text-muted'"
          >{{ popularPlaybooks.length }}</span>
        </button>
      </div>

      <!-- Tab 1: User's own playbooks -->
      <div v-if="!hasPopular || activeTab === 'mine'" :role="hasPopular ? 'tabpanel' : undefined" :aria-labelledby="hasPopular ? 'tab-playbooks-mine' : undefined" class="space-y-3">
        <div class="attachment-grid max-h-[52vh] overflow-y-auto pr-1 pt-1 pb-1">
          <!-- "New playbook" dashed box first: opens the native task/map editor -->
          <button
            v-if="canEdit"
            id="btn-new-playbook"
            type="button"
            class="attachment-add group !rounded-2xl transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_12px_28px_-14px_rgba(16,185,129,0.35)]"
            aria-label="New playbook"
            @click="createAndEditPlaybook(targetNodeId)"
          >
            <span class="w-9 h-9 rounded-full bg-subtle border border-line flex items-center justify-center transition-all duration-200 group-hover:scale-105 group-hover:bg-emerald-500/15 group-hover:border-emerald-500/40 group-hover:text-emerald-600 dark:group-hover:text-emerald-400">
              <Plus class="size-4" aria-hidden="true" />
            </span>
            <span class="text-[12px] font-semibold">New playbook</span>
          </button>

          <!-- User's saved playbooks as selectable 4:3 bento box tiles -->
          <div
            v-for="pb in playbookLibrary"
            :key="pb.id"
            :data-library-playbook="pb.id"
            class="attachment-tile group"
          >
            <button
              type="button"
              class="attachment-open"
              :data-pick-playbook="pb.id"
              :title="targetNode ? `Attach ${pb.tree.title}` : `Edit ${pb.tree.title}`"
              @click="onSelectPlaybook(pb)"
            >
              <span
                class="attachment-thumb relative !rounded-2xl flex-col justify-center p-3 overflow-hidden transition-all duration-200 group-hover:-translate-y-0.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                :class="attachedBySource.has(pb.id)
                  ? '!border-emerald-500/70 ring-1 ring-emerald-500/20'
                  : 'group-hover:shadow-[0_14px_28px_-14px_rgba(16,185,129,0.35)]'"
              >
                <span
                  class="pointer-events-none absolute inset-0 opacity-75 transition-opacity duration-200 group-hover:opacity-100"
                  :class="attachedBySource.has(pb.id)
                    ? 'bg-[radial-gradient(ellipse_at_top,rgba(16,185,129,0.2),transparent_72%)]'
                    : 'bg-[radial-gradient(ellipse_at_top,rgba(16,185,129,0.12),transparent_72%)]'"
                  aria-hidden="true"
                />

                <span class="relative z-[1] w-[72px] rounded-xl border border-line/80 bg-card/90 p-1.5 shadow-sm backdrop-blur-xs" aria-hidden="true">
                  <span class="flex items-center gap-1 mb-1.5 px-0.5">
                    <span class="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    <span class="h-1 flex-1 rounded-full bg-muted/25" />
                  </span>
                  <span class="grid grid-cols-2 gap-1">
                    <span
                      v-for="idx in Math.min(4, Math.max(2, pb.tree.children?.length ?? 0))"
                      :key="idx"
                      class="h-4 rounded-[5px] border flex items-center justify-center"
                      :class="idx === 1
                        ? 'bg-emerald-500/15 border-emerald-500/45'
                        : 'bg-subtle/90 border-line/80'"
                    >
                      <span class="w-2.5 h-0.5 rounded-full" :class="idx === 1 ? 'bg-emerald-500/70' : 'bg-muted/35'" />
                    </span>
                  </span>
                </span>

                <span
                  v-if="attachedBySource.get(pb.id) && playbookHasUpdate(attachedBySource.get(pb.id)!, playbookLibrary)"
                  class="absolute top-2 left-2 z-[2] rounded-full bg-amber-500/15 border border-amber-500/40 text-amber-700 dark:text-amber-300 px-1.5 py-0.5 text-[9.5px] font-semibold backdrop-blur-xs inline-flex items-center gap-1 leading-none"
                >
                  <RefreshCw class="w-2.5 h-2.5" aria-hidden="true" />Update
                </span>
                <span
                  v-else-if="attachedBySource.has(pb.id)"
                  class="absolute top-2 left-2 z-[2] rounded-full bg-emerald-500/15 border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 px-1.5 py-0.5 text-[9.5px] font-semibold backdrop-blur-xs inline-flex items-center gap-0.5 leading-none"
                >
                  <Check class="w-2.5 h-2.5 stroke-[2.5]" aria-hidden="true" />Attached
                </span>
              </span>

              <span class="attachment-name mt-0.5">{{ pb.tree.title }}</span>
              <span class="flex items-center gap-1.5 mt-0.5">
                <span class="attachment-meta text-[10.5px]">
                  {{ pb.tree.children?.length ?? 0 }} step{{ (pb.tree.children?.length ?? 0) === 1 ? '' : 's' }}
                </span>
                <span
                  v-if="ruleCount(pb)"
                  class="inline-flex items-center gap-0.5 text-[10.5px] text-emerald-600 dark:text-emerald-400"
                >
                  <ShieldCheck class="w-3 h-3" aria-hidden="true" />{{ ruleCount(pb) }}
                </span>
              </span>
            </button>

            <div v-if="canEdit" class="attachment-actions">
              <button
                type="button"
                data-edit-playbook
                class="attachment-action backdrop-blur-md"
                title="Edit playbook on map"
                :aria-label="`Edit ${pb.tree.title}`"
                @click.stop="openPlaybookEditor(pb.id, targetNodeId)"
              >
                <Pencil class="size-3.5" aria-hidden="true" />
              </button>
              <button
                v-if="isOwner"
                type="button"
                data-delete-playbook
                class="attachment-action attachment-remove backdrop-blur-md"
                title="Delete playbook"
                :aria-label="`Delete ${pb.tree.title}`"
                @click.stop="deleteLibraryPlaybook(pb.id)"
              >
                <Trash2 class="size-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>

        <p v-if="!playbookLibrary.length" class="text-xs text-muted text-center pb-1">
          No playbooks yet.<template v-if="canEdit"> Click <strong>New playbook</strong><template v-if="hasPopular"> or pick one from <strong>Popular</strong></template>.</template>
        </p>
      </div>

      <!-- Tab 2: Popular playbooks from configured GOAAL_POPULAR_PLAYBOOKS_URL -->
      <div v-else-if="hasPopular" role="tabpanel" aria-labelledby="tab-playbooks-popular" class="space-y-2.5">
        <div v-if="popularLoading && !popularPlaybooks.length" class="attachment-grid max-h-[52vh] overflow-y-auto pr-1 pt-1 pb-1">
          <div v-for="n in 6" :key="n" class="flex flex-col gap-1.5">
            <div class="aspect-[4/3] rounded-2xl border border-line bg-subtle/70 animate-pulse" />
            <div class="h-3 w-2/3 rounded bg-subtle animate-pulse" />
            <div class="h-2.5 w-1/3 rounded bg-subtle/70 animate-pulse" />
          </div>
        </div>

        <div v-else-if="popularError && !popularPlaybooks.length" class="rounded-2xl border border-line bg-subtle/50 p-6 text-center space-y-2.5">
          <p class="text-xs text-muted">{{ popularError }}</p>
          <button
            id="btn-popular-retry"
            type="button"
            class="h-7 px-3 rounded-lg text-xs font-semibold border border-line bg-card text-ink hover:bg-subtle inline-flex items-center gap-1.5"
            @click="fetchPopular(true)"
          >
            <RefreshCw class="w-3.5 h-3.5" aria-hidden="true" />Try again
          </button>
        </div>

        <template v-else>
          <div class="attachment-grid max-h-[52vh] overflow-y-auto pr-1 pt-1 pb-1">
            <div
              v-for="pb in popularPlaybooks"
              :key="pb.id"
              :data-popular-playbook="pb.id"
              class="attachment-tile group"
            >
              <button
                type="button"
                class="attachment-open"
                :data-pick-popular="pb.id"
                :title="pb.summary"
                @click="onSelectPopular(pb)"
              >
                <span
                  class="attachment-thumb relative !rounded-2xl flex-col justify-center p-3 overflow-hidden transition-all duration-200 group-hover:-translate-y-0.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                  :class="attachedBySource.has(popularTabId(pb.id))
                    ? '!border-emerald-500/70 ring-1 ring-emerald-500/20'
                    : 'group-hover:shadow-[0_14px_28px_-14px_rgba(16,185,129,0.35)]'"
                >
                  <span
                    class="pointer-events-none absolute inset-0 opacity-75 transition-opacity duration-200 group-hover:opacity-100 bg-[radial-gradient(ellipse_at_top,rgba(16,185,129,0.14),transparent_72%)]"
                    aria-hidden="true"
                  />

                  <span class="relative z-[1] w-[72px] rounded-xl border border-line/80 bg-card/90 p-1.5 shadow-sm backdrop-blur-xs" aria-hidden="true">
                    <span class="flex items-center gap-1 mb-1.5 px-0.5">
                      <span class="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      <span class="h-1 flex-1 rounded-full bg-muted/25" />
                    </span>
                    <span class="grid grid-cols-2 gap-1">
                      <span
                        v-for="idx in Math.min(4, Math.max(2, pb.steps.length))"
                        :key="idx"
                        class="h-4 rounded-[5px] border flex items-center justify-center"
                        :class="idx === 1
                          ? 'bg-emerald-500/15 border-emerald-500/45'
                          : 'bg-subtle/90 border-line/80'"
                      >
                        <span class="w-2.5 h-0.5 rounded-full" :class="idx === 1 ? 'bg-emerald-500/70' : 'bg-muted/35'" />
                      </span>
                    </span>
                  </span>

                  <span
                    v-if="attachedBySource.has(popularTabId(pb.id))"
                    class="absolute top-2 left-2 z-[2] rounded-full bg-emerald-500/15 border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 px-1.5 py-0.5 text-[9.5px] font-semibold backdrop-blur-xs inline-flex items-center gap-0.5 leading-none"
                  >
                    <Check class="w-2.5 h-2.5 stroke-[2.5]" aria-hidden="true" />Attached
                  </span>
                  <span
                    v-else-if="libraryIds.has(popularTabId(pb.id))"
                    class="absolute top-2 left-2 z-[2] rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 px-1.5 py-0.5 text-[9.5px] font-semibold backdrop-blur-xs leading-none"
                  >
                    Saved
                  </span>
                  <span
                    v-else
                    class="absolute top-2 left-2 z-[2] rounded-full bg-card/85 border border-line/80 text-muted px-1.5 py-0.5 text-[9.5px] font-medium backdrop-blur-xs leading-none"
                  >
                    {{ pb.category }}
                  </span>
                </span>

                <span class="attachment-name mt-0.5">{{ pb.title }}</span>
                <span class="flex items-center gap-1.5 mt-0.5">
                  <span class="attachment-meta text-[10.5px]">
                    {{ pb.steps.length }} step{{ pb.steps.length === 1 ? '' : 's' }}
                  </span>
                  <span
                    v-if="popularRuleCount(pb)"
                    class="inline-flex items-center gap-0.5 text-[10.5px] text-emerald-600 dark:text-emerald-400"
                  >
                    <ShieldCheck class="w-3 h-3" aria-hidden="true" />{{ popularRuleCount(pb) }}
                  </span>
                </span>
              </button>
            </div>
          </div>

          <p class="text-[11px] text-muted text-center">
            Popular playbooks from Goaal · click any to {{ targetNode ? 'attach' : 'add to yours' }}
          </p>
        </template>
      </div>
    </div>
  </Dialog>
</template>

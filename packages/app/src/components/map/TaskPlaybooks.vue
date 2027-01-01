<!--
  The Playbooks tab of a task card: modern box-tile grid mirroring AttachmentList.
  "Add playbook" dashed box sits first and opens the Playbooks modal picker; attached playbooks
  follow as crafted 4:3 bento tiles with miniature multi-box workflow previews, live bottom progress
  bars, and frosted hover actions. Clicking an attached playbook tile opens its own visual graph on
  the Goaal canvas instead of a nested checklist.
-->
<script setup lang="ts">
import { computed } from 'vue';
import { canEdit } from '../../app/access.ts';
import { BookmarkPlus, Check, Plus, RefreshCw, ShieldCheck, Trash2 } from '@lucide/vue';
import { attachedPlaybooks, playbookHasUpdate, playbookProgress, regularChildren } from '../../../../server/src/shared/playbooks.ts';
import type { GoalNode } from '../../../../server/src/shared/types.ts';
import {
    findNode, openAttachedPlaybookGraph, openPlaybooksDialog, playbookLibrary, removePlaybookFromTask,
    saveSubtasksAsPlaybook, updateTaskPlaybook,
} from '../../app/store.ts';

const props = defineProps<{ nodeId: string }>();

const node = computed(() => findNode(props.nodeId)?.node ?? null);
const attached = computed(() => attachedPlaybooks(node.value));
const hasSubtasks = computed(() => regularChildren(node.value).length > 0);

// Up to 4 mini step-boxes inside the playbook tile thumbnail reflecting live completion state.
function previewBoxes(copy: GoalNode): boolean[] {
    const steps = copy.children ?? [];
    if (!steps.length) return [Boolean(copy.completed), false, false, false];
    return steps.slice(0, 4).map(step => Boolean(step.completed));
}

function progressPct(copy: GoalNode): number {
    const { done, total } = playbookProgress(copy);
    return total ? Math.round((done / total) * 100) : 0;
}

function ruleCount(copy: GoalNode): number {
    return (copy.rules?.length ?? 0) + (copy.children ?? []).reduce((sum, step) => sum + (step.rules?.length ?? 0), 0);
}
</script>

<template>
  <section data-task-playbooks class="attachment-section space-y-3" aria-label="Playbooks">
    <!-- Attached state: "Add playbook" dashed box first, followed by attached playbook box tiles -->
    <div v-if="attached.length" class="attachment-grid">
      <button
        v-if="canEdit"
        type="button"
        data-playbook-add-box
        class="attachment-add group !rounded-2xl transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_10px_24px_-12px_rgba(16,185,129,0.35)]"
        aria-label="Add playbook"
        @click="openPlaybooksDialog(nodeId)"
      >
        <span class="w-8 h-8 rounded-full bg-subtle border border-line flex items-center justify-center transition-all duration-200 group-hover:scale-105 group-hover:bg-emerald-500/15 group-hover:border-emerald-500/40 group-hover:text-emerald-600 dark:group-hover:text-emerald-400">
          <Plus class="size-4" aria-hidden="true" />
        </span>
        <span class="text-[12px] font-medium">Add playbook</span>
      </button>

      <div
        v-for="copy in attached"
        :key="copy.id"
        class="attachment-tile group"
        :data-attached-playbook="copy.id"
      >
        <button
          type="button"
          class="attachment-open"
          :data-playbook-tile="copy.id"
          :title="`Open ${copy.title} playbook graph`"
          @click="openAttachedPlaybookGraph(nodeId, copy.id)"
        >
          <span
            class="attachment-thumb relative !rounded-2xl flex-col justify-center p-3 overflow-hidden transition-all duration-200 group-hover:-translate-y-0.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] group-hover:shadow-[0_12px_26px_-14px_rgba(16,185,129,0.35)]"
          >
            <!-- Soft ambient top highlight -->
            <span
              class="pointer-events-none absolute inset-0 opacity-75 transition-opacity duration-200 group-hover:opacity-100"
              :class="progressPct(copy) === 100
                ? 'bg-[radial-gradient(ellipse_at_top,rgba(16,185,129,0.22),transparent_72%)]'
                : 'bg-[radial-gradient(ellipse_at_top,rgba(16,185,129,0.12),transparent_72%)]'"
              aria-hidden="true"
            />

            <!-- Miniature layered playbook bento icon -->
            <span class="relative z-[1] w-[68px] rounded-xl border border-line/80 bg-card/90 p-1.5 shadow-sm backdrop-blur-xs" aria-hidden="true">
              <span class="flex items-center gap-1 mb-1.5 px-0.5">
                <span class="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                <span class="h-1 flex-1 rounded-full bg-muted/25" />
              </span>
              <span class="grid grid-cols-2 gap-1">
                <span
                  v-for="(done, idx) in previewBoxes(copy)"
                  :key="idx"
                  class="h-4 rounded-[5px] border flex items-center justify-center transition-all duration-200"
                  :class="done
                    ? 'bg-emerald-500/20 border-emerald-500/60 text-emerald-600 dark:text-emerald-400'
                    : 'bg-subtle/90 border-line/80'"
                >
                  <Check v-if="done" class="w-2.5 h-2.5 stroke-[3]" />
                  <span v-else class="w-2 h-0.5 rounded-full bg-muted/35" />
                </span>
              </span>
            </span>

            <!-- Update pill when library copy changed -->
            <span
              v-if="playbookHasUpdate(copy, playbookLibrary)"
              class="absolute top-2 left-2 z-[2] rounded-full bg-amber-500/15 border border-amber-500/40 text-amber-700 dark:text-amber-300 px-1.5 py-0.5 text-[9px] font-semibold tracking-wide backdrop-blur-xs inline-flex items-center gap-1 leading-none"
            >
              <span class="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />Update
            </span>

            <!-- Live thin progress bar along bottom edge -->
            <span class="absolute inset-x-0 bottom-0 h-[3px] bg-line/60" aria-hidden="true">
              <span
                class="block h-full bg-gradient-to-r from-emerald-500 to-teal-400 transition-all duration-300"
                :style="{ width: `${progressPct(copy)}%` }"
              />
            </span>
          </span>

          <span class="attachment-name mt-0.5">{{ copy.title }}</span>
          <span class="flex items-center gap-1.5 mt-0.5">
            <span data-playbook-count class="attachment-meta font-mono text-[10.5px]">
              {{ playbookProgress(copy).done }} of {{ playbookProgress(copy).total }}
            </span>
            <span
              v-if="ruleCount(copy)"
              class="inline-flex items-center gap-0.5 text-[10px] text-emerald-600 dark:text-emerald-400"
              :title="`${ruleCount(copy)} enforced rule${ruleCount(copy) === 1 ? '' : 's'}`"
            >
              <ShieldCheck class="w-3 h-3" aria-hidden="true" />{{ ruleCount(copy) }}
            </span>
          </span>
        </button>

        <div v-if="canEdit" class="attachment-actions">
          <button
            v-if="playbookHasUpdate(copy, playbookLibrary)"
            type="button"
            data-playbook-update
            class="attachment-action backdrop-blur-md !text-amber-700 dark:!text-amber-300"
            title="Update from library (keeps ticks on unchanged steps)"
            :aria-label="`Update ${copy.title}`"
            @click.stop="updateTaskPlaybook(nodeId, copy.id)"
          >
            <RefreshCw class="size-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            data-playbook-remove
            class="attachment-action attachment-remove backdrop-blur-md"
            title="Remove playbook"
            :aria-label="`Remove playbook ${copy.title}`"
            @click.stop="removePlaybookFromTask(nodeId, copy.id)"
          >
            <Trash2 class="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>

    <!-- Empty state: sleek dashed dropzone-style box -->
    <button
      v-else-if="canEdit"
      type="button"
      data-playbook-add-box
      class="attachment-add attachment-empty group !rounded-2xl transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_12px_28px_-14px_rgba(16,185,129,0.3)]"
      aria-label="Add playbook"
      @click="openPlaybooksDialog(nodeId)"
    >
      <span class="w-11 h-10 rounded-xl border border-line bg-card/80 p-1.5 shadow-xs grid grid-cols-2 gap-1 mb-0.5 transition-all duration-200 group-hover:scale-105 group-hover:border-emerald-500/40" aria-hidden="true">
        <span class="rounded-[4px] bg-emerald-500/20 border border-emerald-500/40" />
        <span class="rounded-[4px] bg-subtle border border-line" />
        <span class="rounded-[4px] bg-subtle border border-line" />
        <span class="rounded-[4px] bg-subtle border border-line" />
      </span>
      <span class="text-[12.5px] font-semibold">Add playbook</span>
      <span class="attachment-meta">Attach a reusable checklist of steps and rules</span>
    </button>

    <p v-else class="text-xs text-muted">No playbooks attached.</p>

    <div v-if="hasSubtasks && canEdit" class="flex flex-wrap items-center gap-2 pt-1.5 border-t border-line">
      <button
        type="button"
        data-save-as-playbook
        class="h-7 px-2.5 rounded-lg text-[11px] font-medium text-muted hover:text-emerald-600 dark:hover:text-emerald-300 hover:bg-subtle inline-flex items-center gap-1.5 transition-colors"
        @click="saveSubtasksAsPlaybook(nodeId)"
      >
        <BookmarkPlus class="w-3.5 h-3.5" aria-hidden="true" />Save subtasks as playbook
      </button>
    </div>
  </section>
</template>

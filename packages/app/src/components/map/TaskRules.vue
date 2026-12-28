<!--
  The Rules tab of a task: what agents must follow on it. First the rules of the tasks above it, which
  are changed there, then its own. After an agent finished, each rule shows how the agent answered it.
-->
<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { Check, TriangleAlert, X } from '@lucide/vue';
import { addRules, agreeToRule, changeRule, MAX_RULE_LENGTH, removeRule, RULE_USER, ruleApplies, ruleAuthor, rulesFor } from '../../../../server/src/shared/task-rules.ts';
import { ruleAnswer } from '../../app/task-work.ts';
import { editRules, findNode, findTabOf } from '../../app/store.ts';

const props = defineProps<{ nodeId: string }>();

const list = ref<HTMLElement | null>(null);
const text = ref('');
const editing = ref<string | null>(null);
const draft = ref('');

const root = computed(() => findTabOf(props.nodeId)?.tree);
const isGoal = computed(() => root.value?.id === props.nodeId);
const rows = computed(() => (root.value ? rulesFor(root.value, props.nodeId) : []).map(({ rule, node }) => ({
    rule, own: node.id === props.nodeId, ownerId: node.id, applies: ruleApplies(rule), answer: ruleAnswer(props.nodeId, rule.id),
    source: node.id === props.nodeId ? `Added by ${ruleAuthor(rule)}` : `From ${node.title}`,
})));

function add(): void {
    if (!text.value.trim()) return;
    editRules(props.nodeId, node => { addRules(node, [text.value], RULE_USER); text.value = ''; });
}

async function edit(id: string, value: string): Promise<void> {
    editing.value = id;
    draft.value = value;
    await nextTick();
    list.value?.querySelector<HTMLInputElement>('[data-rule-edit]')?.focus();
}

function save(): void {
    const id = editing.value;
    editing.value = null;
    const rule = findNode(props.nodeId)?.node.rules?.find(item => item.id === id);
    // Unchanged text stays the rule of whoever wrote it.
    if (!id || !rule || !draft.value.trim() || draft.value.trim() === rule.text) return;
    editRules(props.nodeId, node => { changeRule(node, id, draft.value, RULE_USER); });
}
</script>

<template>
  <div ref="list" data-task-rules>
    <ul v-if="rows.length" class="space-y-1 mb-2.5">
      <li
        v-for="row in rows"
        :key="`${row.ownerId}/${row.rule.id}`"
        :data-rule="row.rule.id"
        class="group rounded-lg px-2 -mx-2 py-1.5"
        :class="row.applies ? 'hover:bg-slate-50 dark:hover:bg-neutral-800/60' : 'bg-amber-50 dark:bg-amber-950/30'"
      >
        <div class="flex items-start gap-2">
          <input
            v-if="row.own && editing === row.rule.id"
            v-model="draft"
            data-rule-edit
            aria-label="Rule"
            :maxlength="MAX_RULE_LENGTH"
            class="min-w-0 flex-1 bg-white dark:bg-neutral-900 text-[13px] leading-snug text-slate-800 dark:text-neutral-100 rounded-md px-1.5 -mx-1.5 border border-indigo-400 dark:border-indigo-500 focus:outline-none"
            @keydown.enter.prevent="save"
            @keydown.esc.stop.prevent="editing = null"
            @blur="save"
          >
          <button
            v-else-if="row.own"
            type="button"
            class="min-w-0 flex-1 text-left text-[13px] leading-snug text-slate-800 dark:text-neutral-100 [overflow-wrap:anywhere] cursor-text rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500"
            title="Click to edit"
            @click="edit(row.rule.id, row.rule.text)"
          >{{ row.rule.text }}</button>
          <span v-else class="min-w-0 flex-1 text-[13px] leading-snug text-slate-600 dark:text-neutral-300 [overflow-wrap:anywhere]">{{ row.rule.text }}</span>
          <button
            v-if="row.own"
            type="button"
            class="shrink-0 h-5 w-5 rounded inline-flex items-center justify-center text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500 transition-colors"
            title="Remove rule"
            :aria-label="`Remove rule: ${row.rule.text}`"
            @click="editRules(nodeId, node => removeRule(node, row.rule.id))"
          >
            <X class="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
        <p class="mt-0.5 text-[11px] text-slate-400 dark:text-neutral-500 [overflow-wrap:anywhere]">{{ row.source }}</p>
        <div v-if="!row.applies" class="mt-1 flex items-center gap-2 text-[11px] text-amber-800 dark:text-amber-300">
          <span>Agents do not follow this yet.</span>
          <button
            type="button"
            data-rule-agree
            class="ml-auto shrink-0 h-6 px-2 rounded-md font-semibold bg-amber-100 dark:bg-amber-900/60 hover:bg-amber-200 dark:hover:bg-amber-900 transition-colors"
            @click="editRules(row.ownerId, node => { agreeToRule(node, row.rule.id); })"
          >Use this rule</button>
        </div>
        <p
          v-if="row.answer"
          data-rule-answer
          class="mt-1 flex items-start gap-1 text-[11px] [overflow-wrap:anywhere]"
          :class="row.answer.followed ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'"
        >
          <component :is="row.answer.followed ? Check : TriangleAlert" class="mt-0.5 w-3 h-3 shrink-0" aria-hidden="true" />
          <span>{{ row.answer.followed ? 'Followed' : 'Not followed' }}: {{ row.answer.note }}</span>
        </p>
      </li>
    </ul>
    <form @submit.prevent="add">
      <input
        v-model="text"
        data-rule-input
        aria-label="Add a rule"
        placeholder="Add a rule, such as: Don't push to main"
        :maxlength="MAX_RULE_LENGTH"
        autocomplete="off"
        class="block w-full bg-slate-50/70 dark:bg-neutral-800/40 text-[13px] text-slate-800 dark:text-neutral-100 rounded-lg px-2.5 py-2 border border-slate-200/80 dark:border-neutral-700/80 focus:bg-white dark:focus:bg-neutral-900 focus:border-indigo-400 dark:focus:border-indigo-500 focus:outline-none placeholder:text-slate-400 dark:placeholder:text-neutral-500 transition-colors"
      >
    </form>
    <p class="mt-2 text-[11px] text-slate-400 dark:text-neutral-500">Agents must follow these rules on {{ isGoal ? 'every task in this goal' : 'this task and its subtasks' }}, and answer each one before they finish.</p>
  </div>
</template>

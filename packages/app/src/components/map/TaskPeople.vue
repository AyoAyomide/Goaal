<!--
  One small button in the task editor: who the task is for. It opens a menu to pick someone, or to
  type a name (Sam) or an AI agent (claude-code:max). The menu also says who worked on the task.
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue';
import { Check, UserPlus, X } from '@lucide/vue';
import { loadPeople, me as myself, peopleFor } from '../../app/people.ts';
import { assignNode, findNode, findTabOf } from '../../app/store.ts';
import { parsePerson, personLabel, readPerson, samePerson } from '../../../../server/src/shared/task-people.ts';
import PersonAvatar from './PersonAvatar.vue';

const props = defineProps<{ nodeId: string }>();

const button = ref<HTMLButtonElement | null>(null);
const menu = ref<HTMLElement | null>(null);
const field = ref<HTMLInputElement | null>(null);
const open = ref(false);
const text = ref('');
const wrong = ref('');

const node = computed(() => findNode(props.nodeId)?.node ?? null);
const goalId = computed(() => findTabOf(props.nodeId)?.id ?? '');
const assignee = computed(() => node.value?.assignee);
const title = computed(() => assignee.value ? `Assigned to ${personLabel(assignee.value)}` : 'Assign task');
const people = computed(() => open.value ? peopleFor(goalId.value).filter(person => label(person).toLowerCase().includes(text.value.trim().toLowerCase())) : []);
// Those listed with exactly the typed name; "Sam" never means Samantha.
const exact = computed(() => people.value.filter(person => parsePerson(person)?.name.toLowerCase() === text.value.trim().toLowerCase()));
const typed = computed(() => {
    const value = text.value.trim();
    try { return value ? readPerson(value.includes(':') ? `agent:${value.replace(/^@/, '')}` : `person:${value}`) : null; }
    catch { return null; }
});
// Offers the typed name itself, unless the list already has it.
const offerTyped = computed(() => Boolean(text.value.trim()) && exact.value.length !== 1 && !exact.value.some(person => samePerson(person, typed.value ?? undefined)));
const workers = computed(() => (node.value?.workers ?? []).map(worker => label(worker.id)).join(', '));

function label(person: string): string {
    const me = myself(goalId.value);
    if (me && samePerson(person, me)) return `${personLabel(person)} (me)`;
    // Tells two members' agents with one name apart.
    const member = parsePerson(person)?.memberId;
    return member ? `${personLabel(person)} · ${member.slice(0, 8)}` : personLabel(person);
}

// The menu is a native popover, so the card never cuts it off and a click elsewhere closes it.
function onToggle(event: Event): void {
    open.value = (event as ToggleEvent).newState === 'open';
    if (open.value) window.addEventListener('wheel', onWheel, { capture: true, passive: true });
    else window.removeEventListener('wheel', onWheel, { capture: true });
}

// The map moves under an open menu.
function onWheel(event: Event): void {
    if (!menu.value?.contains(event.target as Node)) menu.value?.hidePopover();
}

async function show(): Promise<void> {
    text.value = '';
    wrong.value = '';
    void loadPeople(goalId.value);
    menu.value!.showPopover();
    open.value = true;
    await nextTick();
    const at = button.value!.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = menu.value!;
    menu.value!.style.left = `${Math.max(8, Math.min(at.right - width, window.innerWidth - width - 8))}px`;
    menu.value!.style.top = `${Math.max(8, Math.min(at.bottom + 6, window.innerHeight - height - 8))}px`;
    field.value?.focus({ preventScroll: true });
}

function close(): void {
    menu.value?.hidePopover();
    button.value?.focus({ preventScroll: true });
}

function assign(person: string | null): void {
    assignNode(props.nodeId, person);
    close();
}

function submit(): void {
    if (!text.value.trim()) return;
    if (exact.value.length > 1) wrong.value = 'More than one match. Pick one below.';
    else if (exact.value.length) assign(exact.value[0]);
    else assignTyped();
}

function assignTyped(): void {
    if (typed.value) assign(typed.value);
    else wrong.value = 'Try Sam, or claude-code:max for an agent.';
}

onBeforeUnmount(() => window.removeEventListener('wheel', onWheel, { capture: true }));

const row = 'w-full flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] text-slate-700 dark:text-neutral-200 hover:bg-slate-100 dark:hover:bg-neutral-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500 transition-colors';
</script>

<template>
  <button
    ref="button"
    type="button"
    data-assign
    class="h-6 w-6 rounded-md text-slate-400 dark:text-neutral-500 hover:text-indigo-600 dark:hover:text-indigo-300 hover:bg-slate-100 dark:hover:bg-neutral-800 transition-colors inline-flex items-center justify-center"
    :title="title"
    :aria-label="title"
    aria-haspopup="dialog"
    :aria-expanded="open"
    @click="show"
  >
    <PersonAvatar v-if="assignee" :person="assignee" />
    <UserPlus v-else class="w-3.5 h-3.5" aria-hidden="true" />
  </button>
  <div
    ref="menu"
    popover="auto"
    role="dialog"
    aria-label="Assign task"
    data-assign-menu
    class="fixed inset-auto m-0 w-56 rounded-xl border border-slate-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 p-1.5 shadow-lg"
    @toggle="onToggle"
    @keydown.esc.stop.prevent="close"
  >
    <form @submit.prevent="submit">
      <input
        ref="field"
        v-model="text"
        aria-label="Name or agent"
        placeholder="Name or claude-code:max"
        maxlength="80"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        class="w-full bg-transparent px-2 py-1.5 text-[12px] text-slate-800 dark:text-neutral-100 placeholder:text-slate-400 dark:placeholder:text-neutral-500 focus:outline-none"
        @input="wrong = ''"
      >
    </form>
    <p v-if="wrong" role="alert" class="px-2 pb-1 text-[11px] text-rose-600 dark:text-rose-400">{{ wrong }}</p>
    <ul v-if="people.length" class="max-h-44 overflow-y-auto">
      <li v-for="person in people" :key="person">
        <button type="button" :class="row" :data-assign-to="person" @click="assign(person)">
          <PersonAvatar :person="person" />
          <span class="min-w-0 truncate">{{ label(person) }}</span>
          <Check v-if="samePerson(person, assignee)" class="ml-auto w-3.5 h-3.5 shrink-0 text-indigo-500" aria-label="Assigned" />
        </button>
      </li>
    </ul>
    <button v-if="offerTyped" type="button" :class="row" @click="assignTyped">Assign to “{{ text.trim() }}”</button>
    <button v-if="assignee && !text.trim()" type="button" :class="row" @click="assign(null)">
      <X class="w-5 h-3.5 shrink-0 text-slate-400" aria-hidden="true" />Unassign
    </button>
    <p v-if="workers" data-task-workers class="mt-1 border-t border-slate-100 dark:border-neutral-800 px-2 pt-2 pb-1 text-[11px] text-slate-500 dark:text-neutral-400">Worked on by {{ workers }}</p>
  </div>
</template>

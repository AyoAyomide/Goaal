<!-- For someone who may add to a workspace, but not read it: a form for a goal, or for a task by the ID of what it belongs
     to. The server only answers with IDs, so this page lists what was added since it opened. -->
<script setup lang="ts">
import { nextTick, ref } from 'vue';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import { askPlaces } from '../../app/places.ts';
import { t } from '../../i18n/index.ts';

const kind = ref<'goal' | 'task'>('goal');
const title = ref('');
const parentId = ref('');
const busy = ref(false);
const problem = ref('');
const added = ref<string[]>([]);
const field = ref<HTMLElement | null>(null);

// The answer names the new goal or task with one of these.
function newId(result: Record<string, unknown>): string {
    const own = result.added as Record<string, unknown> | undefined;
    const found = kind.value === 'goal' ? [result.shortId, result.rootId, result.tabId] : [own?.shortId, own?.id, result.shortId, result.nodeId, result.id];
    return String(found.find(id => typeof id === 'string' && id) ?? '');
}

async function submit(): Promise<void> {
    const text = title.value.trim();
    const parent = parentId.value.trim().replace(/^#/, '');
    if (busy.value || !text || (kind.value === 'task' && !parent)) return;
    busy.value = true;
    problem.value = '';
    try {
        const body = kind.value === 'goal' ? { name: 'create_goal', input: { title: text } } : { name: 'add_task', input: { parentId: parent, title: text } };
        const answer = await askPlaces<Record<string, unknown> & { result?: Record<string, unknown>; error?: string }>('/api/call', { method: 'POST', body });
        const result = answer.result ?? (answer.ok ? answer : undefined);
        // A tool that failed answers with { error }.
        if (answer.error || !result) throw new Error(answer.error || t('problem.failed'));
        added.value.unshift(t(kind.value === 'goal' ? 'add.madeGoal' : 'add.madeTask', { title: text, id: newId(result) }));
        title.value = '';
        await nextTick();
        field.value?.querySelector('input')?.focus();
    } catch (error) { problem.value = (error as Error).message; } finally { busy.value = false; }
}
</script>

<template>
  <main id="add-only" class="fixed inset-0 overflow-y-auto bg-canvas px-4 pb-10 pt-36">
    <div class="mx-auto max-w-md">
      <h2 class="text-base font-semibold text-ink">{{ t('add.title') }}</h2>
      <p class="mt-1.5 text-xs leading-relaxed text-muted">{{ t('add.body') }}</p>
      <form class="mt-5 space-y-4 rounded-2xl border border-line bg-card p-4 text-xs" @submit.prevent="submit">
        <fieldset :disabled="busy">
          <legend class="font-medium text-ink">{{ t('add.kind') }}</legend>
          <div class="mt-1.5 flex gap-5 text-ink">
            <label class="inline-flex min-h-7 items-center gap-1.5"><input v-model="kind" type="radio" name="add-kind" value="goal" class="accent-emerald-600">{{ t('add.goal') }}</label>
            <label class="inline-flex min-h-7 items-center gap-1.5"><input v-model="kind" type="radio" name="add-kind" value="task" class="accent-emerald-600">{{ t('add.task') }}</label>
          </div>
        </fieldset>
        <div v-if="kind === 'task'">
          <label for="add-parent" class="mb-1 block font-medium text-ink">{{ t('add.parent') }}</label>
          <InputText id="add-parent" v-model="parentId" autocomplete="off" autocapitalize="off" spellcheck="false" class="w-full" size="small" aria-describedby="add-parent-hint" />
          <p id="add-parent-hint" class="mt-1 text-[11px] text-muted">{{ t('add.parentHint') }}</p>
        </div>
        <div ref="field">
          <label for="add-title" class="mb-1 block font-medium text-ink">{{ t('add.name') }}</label>
          <InputText id="add-title" v-model="title" maxlength="10000" autocomplete="off" class="w-full" size="small" />
        </div>
        <p v-if="problem" role="alert" class="text-red-600 dark:text-red-400">{{ problem }}</p>
        <Button id="add-submit" type="submit" size="small" :label="t('add.now')" :disabled="!title.trim() || (kind === 'task' && !parentId.trim())" :loading="busy" />
      </form>
      <ul id="added" role="status" class="mt-4 space-y-1.5 text-xs text-ink">
        <li v-for="(line, index) in added" :key="added.length - index" class="break-words rounded-xl border border-line bg-card px-3 py-2">{{ line }}</li>
      </ul>
    </div>
  </main>
</template>

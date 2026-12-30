<!-- "Create New Goal Tab" dialog: starter template picker + optional initial deadline (legacy #template-modal-backdrop). -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Component } from 'vue';
import Dialog from 'primevue/dialog';
import { Activity, BookOpen, Bot, CalendarClock, FilePlus2, GraduationCap, Home, Rocket, Sparkles, Users } from '@lucide/vue';
import { closeDialog, createGoalFromTemplate, state } from '../../app/store.ts';
import { TEMPLATE_KEYS } from '../../app/model.ts';
import type { TemplateKey } from '../../app/model.ts';

interface TemplateCard {
    title: string;
    description: string;
    icon: Component;
    iconClass: string;
}

const CARDS: Record<TemplateKey, TemplateCard> = {
    blank: {
        title: 'Blank Goal',
        description: 'Just the goal, with no tasks. Add your own.',
        icon: FilePlus2,
        iconClass: 'bg-slate-100 dark:bg-neutral-800 text-slate-600 dark:text-neutral-300 group-hover:bg-indigo-100 group-hover:text-indigo-600 dark:group-hover:bg-indigo-500/20 dark:group-hover:text-indigo-300',
    },
    webapp: {
        title: 'Launch a Web App',
        description: 'Design, engineering, and go-to-market launch roadmap.',
        icon: Rocket,
        iconClass: 'bg-indigo-100 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300',
    },
    skill: {
        title: 'Learn a New Skill',
        description: 'Foundations, hands-on practice projects, and mastery review.',
        icon: BookOpen,
        iconClass: 'bg-indigo-100 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300',
    },
    fitness: {
        title: 'Fitness & Marathon',
        description: 'Base aerobic conditioning, speed endurance, and race taper.',
        icon: Activity,
        iconClass: 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300',
    },
    school: {
        title: 'School Project Breakdown',
        description: 'Topic, supplies, poster, and practice steps for students.',
        icon: GraduationCap,
        iconClass: 'bg-indigo-100 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300',
    },
    family: {
        title: 'Family Week & Routines',
        description: 'Meals, school checklists, and weekend family plans.',
        icon: Home,
        iconClass: 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300',
    },
    agents: {
        title: 'Ship with AI Agents',
        description: 'Specs, task rules, agent execution, and human review.',
        icon: Bot,
        iconClass: 'bg-indigo-100 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300',
    },
    sprint: {
        title: 'Team Sprint',
        description: 'Shared priorities, clear owners, and review demo.',
        icon: Users,
        iconClass: 'bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300',
    },
};

const templates = TEMPLATE_KEYS.map(key => ({ key, ...CARDS[key] }));

const visible = computed(() => state.ui.dialog === 'templates');
const deadline = ref('');

function onVisible(value: boolean): void {
    if (!value) closeDialog();
}

function choose(key: TemplateKey): void {
    const value = deadline.value;
    deadline.value = '';
    createGoalFromTemplate(key, value);
}
</script>

<template>
  <Dialog
    aria-labelledby="template-modal-title"
    id="template-modal-backdrop"
    :visible="visible"
    modal
    dismissable-mask
    :draggable="false"
    class="w-[calc(100vw-2rem)] max-w-lg"
    :close-button-props="{ id: 'template-modal-close', 'aria-label': 'Close template picker', severity: 'secondary', text: true, rounded: true }"
    @update:visible="onVisible"
  >
    <template #header>
      <div class="flex items-center gap-2.5">
        <div class="w-8 h-8 rounded-xl bg-indigo-100 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 flex items-center justify-center shrink-0">
          <Sparkles class="w-4 h-4" aria-hidden="true" />
        </div>
        <div>
          <h3 id="template-modal-title" class="text-sm font-semibold text-slate-900 dark:text-neutral-100">Create New Goal Tab</h3>
          <p class="text-xs text-slate-500 dark:text-neutral-400">Choose a starter template or start from a blank goal</p>
        </div>
      </div>
    </template>

    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
      <button
        v-for="template in templates"
        :key="template.key"
        type="button"
        :data-template="template.key"
        class="template-choice text-left p-3.5 rounded-xl border border-slate-200 dark:border-neutral-700 hover:border-indigo-400 dark:hover:border-indigo-500 hover:bg-indigo-50/40 dark:hover:bg-indigo-950/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 transition-all group"
        @click="choose(template.key)"
      >
        <div class="flex items-center gap-2 mb-1">
          <span class="w-6 h-6 rounded-lg flex items-center justify-center transition-colors" :class="template.iconClass">
            <component :is="template.icon" class="w-3.5 h-3.5" aria-hidden="true" />
          </span>
          <span class="text-xs font-semibold text-slate-800 dark:text-neutral-100">{{ template.title }}</span>
        </div>
        <p class="text-[11px] text-slate-500 dark:text-neutral-400 leading-relaxed">{{ template.description }}</p>
      </button>
    </div>

    <div class="mt-4 pt-3 border-t border-slate-100 dark:border-neutral-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
      <label for="new-goal-deadline" class="text-xs font-medium text-slate-600 dark:text-neutral-300 flex items-center gap-1.5">
        <CalendarClock class="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-300" aria-hidden="true" />
        <span>Optional Target Deadline</span>
      </label>
      <input
        id="new-goal-deadline"
        v-model="deadline"
        type="datetime-local"
        class="text-xs bg-slate-50 dark:bg-neutral-800 border border-slate-200 dark:border-neutral-700 rounded-xl px-2.5 py-1.5 text-slate-700 dark:text-neutral-200 focus:outline-none focus:border-indigo-400 dark:focus:border-indigo-500 dark:[color-scheme:dark]"
      >
    </div>
  </Dialog>
</template>

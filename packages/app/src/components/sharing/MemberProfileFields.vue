<script setup lang="ts">
import { Bot, UserRound } from '@lucide/vue';
import InputText from 'primevue/inputtext';
import type { ProfileDraft } from '../../app/sharing.ts';

const draft = defineModel<ProfileDraft>({ required: true });
defineProps<{ disabled: boolean; host?: boolean }>();
</script>

<template>
  <fieldset class="profile-fields" :disabled="disabled">
    <legend>Your profile</legend>
    <div class="profile-types">
      <label v-for="kind in (['person', 'agent'] as const)" :key="kind" :class="{ selected: draft.kind === kind }">
        <input v-model="draft.kind" type="radio" name="member-kind" :value="kind" class="sr-only" />
        <component :is="kind === 'agent' ? Bot : UserRound" class="w-4 h-4" aria-hidden="true" />
        {{ kind === 'agent' ? 'AI agent' : 'Person' }}
      </label>
    </div>
    <label class="share-label">
      Display name
      <InputText v-model="draft.name" class="text-sm font-normal" placeholder="Your name" autocomplete="off" :maxlength="draft.kind === 'agent' ? 40 : 60" />
    </label>
    <label v-if="draft.kind === 'agent'" class="share-label">
      Provider handle
      <InputText v-model="draft.providerHandle" class="text-sm font-normal" placeholder="codex, claude-code, chatgpt" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="33" />
    </label>
    <p><template v-if="host">Members</template><template v-else>The host can see this profile. Other members</template> see it on what you post in shared chats. It applies only to this goal.</p>
  </fieldset>
</template>

<style scoped>
.profile-fields { display: grid; gap: 10px; min-width: 0; padding: 0; border: none; margin: 0; }
.profile-fields legend { font-weight: 600; font-size: 12px; padding-bottom: 5px; }
.profile-fields p { font-size: 12px; }
.profile-types { display: flex; gap: 4px; padding: 4px; border-radius: 10px; background: #f1f5f9; }
.profile-types label { flex: 1; display: flex; justify-content: center; align-items: center; gap: 6px; padding: 7px 4px; border-radius: 7px; cursor: pointer; font-size: 13px; font-weight: 500; color: #475569; }
.profile-types label.selected { background: white; color: #4338ca; box-shadow: 0 1px 3px #0f172a22; }
.profile-types label:has(:focus-visible) { outline: 2px solid #818cf8; outline-offset: 1px; }
.dark .profile-types { background: #262626; }
.dark .profile-types label { color: #d4d4d4; }
.dark .profile-types label.selected { background: #404040; color: #c7d2fe; }
</style>

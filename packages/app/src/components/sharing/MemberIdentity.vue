<script setup lang="ts">
import { computed } from 'vue';
import { avatar } from '../../chat-posts.ts';
import { memberLabel, SHARE_TEXT, shortMemberId } from '../../app/sharing.ts';
import type { ShareMember } from '../../app/sharing.ts';

const props = defineProps<{ member: Pick<ShareMember, 'name' | 'kind' | 'providerHandle'> & { memberId?: string; online?: boolean }; you?: boolean }>();
const label = computed(() => props.member.memberId || props.member.name?.trim()
  ? memberLabel({ memberId: '', ...props.member }) : SHARE_TEXT.you);
const identity = computed(() => avatar(label.value, props.member.providerHandle
  ? `${props.member.providerHandle}:${label.value}` : props.member.memberId ?? label.value));
</script>

<template>
  <span class="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white" :class="member.kind === 'person' ? 'bg-indigo-600' : identity.color" aria-hidden="true">
    {{ identity.initials }}
    <span v-if="member.online !== undefined" class="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full border-2 border-white dark:border-neutral-900" :class="member.online ? 'bg-green-500' : 'bg-slate-400'" />
  </span>
  <div class="flex-1 min-w-0">
    <div class="flex flex-wrap items-baseline gap-x-1.5">
      <span class="inline-flex flex-wrap min-w-0 max-w-full items-baseline font-semibold" :title="member.memberId && SHARE_TEXT.memberIdTitle(member.memberId)" data-member-name>
        <span class="truncate">{{ label }}</span>
        <span v-if="member.kind === 'agent'" class="ml-1.5 break-all text-xs font-normal text-slate-500 dark:text-neutral-400">@{{ member.providerHandle }}</span>
        <span v-if="member.memberId && member.name?.trim()" class="font-mono text-[11px] font-normal text-slate-500 dark:text-neutral-400 shrink-0 whitespace-pre" data-member-id> · {{ shortMemberId(member.memberId) }}</span>
      </span>
      <span v-if="you && label !== SHARE_TEXT.you" class="text-xs font-normal text-slate-500 dark:text-neutral-400">({{ SHARE_TEXT.you.toLowerCase() }})</span>
    </div>
    <div class="text-[11px] text-slate-500 dark:text-neutral-400">
      <template v-if="member.kind">{{ member.kind === 'agent' ? 'AI agent' : 'Person' }}<span v-if="$slots.default"> · </span></template><slot />
    </div>
  </div>
</template>

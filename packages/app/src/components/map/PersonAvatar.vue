<!-- A person (round) or AI agent (square) as initials. Decorative: say the name next to it. -->
<script setup lang="ts">
import { computed } from 'vue';
import { personAvatar } from '../../app/people.ts';
import { parsePerson } from '../../../../server/src/shared/task-people.ts';

const props = defineProps<{ person: string }>();
const look = computed(() => personAvatar(props.person));
const isAgent = computed(() => parsePerson(props.person)?.kind === 'agent');
</script>

<template>
  <span class="inline-flex w-5 h-5 shrink-0 items-center justify-center text-[9px] font-semibold leading-none text-white" :class="[look.color, isAgent ? 'rounded-md' : 'rounded-full']" aria-hidden="true">{{ look.initials }}</span>
</template>

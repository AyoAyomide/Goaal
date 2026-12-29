<!-- The picture of one attachment tile: the image itself, the first lines of a text file, or a kind icon. -->
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { File, FileArchive, FileCode, FileText, Film, Image, Music } from '@lucide/vue';
import { attachmentMediaUrl, attachmentLoaded } from '../../app/attachments-view.ts';
import type { Attachment } from '../../../../server/src/shared/types.ts';

const props = defineProps<{ file: Attachment }>();

const url = ref<string | null>(null);
let release: (() => void) | null = null;

// A sync can replace the record with an equal one, so watch what identifies the picture.
watch(() => [props.file.id, props.file.sha256, attachmentLoaded(props.file)], async (_now, _before, onCleanup) => {
  let isCurrent = true;
  onCleanup(() => { isCurrent = false; });
  release?.();
  release = null;
  url.value = null;
  if (props.file.kind !== 'image' || !attachmentLoaded(props.file)) return;
  const image = await attachmentMediaUrl(props.file).catch(() => null);
  if (!image) return;
  if (!isCurrent) { image.revoke(); return; }
  url.value = image.url;
  release = image.revoke;
}, { immediate: true });
onBeforeUnmount(() => release?.());

const lines = computed(() => (props.file.kind === 'markdown' || props.file.kind === 'script') ? (props.file.content ?? '').slice(0, 600).trim() : '');
const icon = computed(() => {
  switch (props.file.kind) {
    case 'image': return Image;
    case 'video': return Film;
    case 'audio': return Music;
    case 'markdown':
    case 'pdf': return FileText;
    case 'script': return FileCode;
    default:
      return /\.(zip|tar|gz|tgz|7z|rar)$/i.test(props.file.name) ? FileArchive : File;
  }
});
</script>

<template>
  <img v-if="url" class="attachment-thumb-image" :src="url" alt="" loading="lazy" draggable="false" @error="url = null">
  <span v-else-if="lines" class="attachment-thumb-text" aria-hidden="true">{{ lines }}</span>
  <component :is="icon" v-else class="size-6 opacity-50" aria-hidden="true" />
</template>

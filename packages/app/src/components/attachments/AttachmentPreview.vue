<!--
  Attachment preview dialog (accessible name "Preview <name>"). Shows Markdown rendered by
  renderMarkdown(), scripts highlighted by highlightCode(), images/video/audio/PDF from
  attachmentMediaUrl(), and a safe download-only card for ZIP and other files.
  With several `files`, arrows and the Left and Right keys go to the next one, round and round.
  The only v-html here is that sanitized/escaped output; names and labels are text bindings.
-->
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import { ChevronLeft, ChevronRight, Copy, Download, File, FileArchive, Music, X } from '@lucide/vue';
import { attachmentAddedBy, attachmentMediaUrl, attachmentPreview, downloadAttachment, IMAGE_DECODE_ERROR } from '../../app/attachments-view.ts';
import type { AttachmentPreview } from '../../app/attachments-view.ts';
import { copyText, showToast } from '../../app/store.ts';
import type { Attachment } from '../../../../server/src/shared/types.ts';

const props = defineProps<{ file: Attachment | null; files: Attachment[] }>();
const emit = defineEmits<{ close: []; show: [file: Attachment] }>();

const preview = ref<AttachmentPreview | null>(null);
const mediaUrl = ref<string | null>(null);
const mediaFailed = ref(false);
let revokeMedia: (() => void) | null = null;

function releaseMedia(): void {
  revokeMedia?.();
  revokeMedia = null;
  mediaUrl.value = null;
}

const isMedia = (kind: AttachmentPreview['kind']): boolean =>
  kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'pdf';

watch(() => props.file, async file => {
  if (!file) {
    preview.value = null;
    releaseMedia();
    return;
  }
  let next: AttachmentPreview;
  try {
    next = await attachmentPreview(file);
  } catch (error) {
    showToast((error as Error).message);
    emit('close');
    return;
  }
  if (props.file !== file) return; // another file was opened meanwhile
  // Until here the file before it stays in view, so the viewer does not blink.
  releaseMedia();
  mediaFailed.value = false;
  preview.value = next;
  if (isMedia(next.kind)) {
    try {
      const media = await attachmentMediaUrl(file);
      if (props.file !== file) { media.revoke(); return; }
      mediaUrl.value = media.url;
      revokeMedia = media.revoke;
    } catch { mediaFailed.value = props.file === file; }
  }
}, { immediate: true });

onBeforeUnmount(releaseMedia);

const visible = computed(() => preview.value !== null);
const name = computed(() => preview.value?.file.name ?? '');
const addedBy = computed(() => preview.value ? attachmentAddedBy(preview.value.file) : null);
const index = computed(() => props.files.findIndex(file => file.id === props.file?.id));
const several = computed(() => props.files.length > 1);
const isArchive = computed(() => /\.(zip|tar|gz|tgz|7z|rar)$/i.test(name.value));
const canCopy = computed(() => preview.value?.kind === 'markdown' || preview.value?.kind === 'script');

function step(by: number): void {
  const count = props.files.length;
  // From a file that was removed meanwhile, start at the first.
  if (several.value) emit('show', props.files[index.value < 0 ? 0 : (index.value + by + count) % count]);
}

function close(): void {
  emit('close');
}

// On the window, so the keys work wherever the focus is in the viewer, and never reach the map.
function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
  if (by && several.value) {
    // Wide code scrolls with these keys.
    if (event.target instanceof Element && event.target.closest('pre')) return;
    step(by);
  } else if (event.key === 'Escape') close();
  else return;
  event.preventDefault();
  event.stopPropagation();
}
watch(visible, open => {
  if (open) window.addEventListener('keydown', onKeydown, { capture: true });
  else window.removeEventListener('keydown', onKeydown, { capture: true });
});
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown, { capture: true }));

function copy(): void {
  if (preview.value && (preview.value.kind === 'markdown' || preview.value.kind === 'script')) {
    void copyText(preview.value.text);
  }
}

function download(): void {
  if (preview.value) downloadAttachment(preview.value.file).catch(error => showToast((error as Error).message));
}
</script>

<template>
  <Dialog
    :visible="visible"
    modal
    dismissable-mask
    :draggable="false"
    :closable="false"
    :close-on-escape="false"
    :aria-label="`Preview ${name}`"
    :aria-labelledby="null"
    class="attachment-dialog"
    :pt="{ header: { class: 'attachment-dialog-header' }, content: { class: 'attachment-dialog-content' } }"
    @update:visible="value => { if (!value) close(); }"
  >
    <template #header>
      <div class="attachment-heading">
        <h2 :title="name">{{ name }}</h2>
        <p class="attachment-meta" aria-live="polite">
          {{ preview?.label }}<template v-if="addedBy"> · Added by {{ addedBy }}</template><template v-if="several && index >= 0"> · {{ index + 1 }} of {{ files.length }}</template>
        </p>
      </div>
      <div class="flex shrink-0 items-center gap-0.5">
        <Button v-if="canCopy" size="small" severity="secondary" variant="text" aria-label="Copy" title="Copy" @click="copy">
          <Copy class="size-4" aria-hidden="true" />
        </Button>
        <Button size="small" severity="secondary" variant="text" aria-label="Download" title="Download" @click="download">
          <Download class="size-4" aria-hidden="true" />
        </Button>
        <Button size="small" severity="secondary" variant="text" aria-label="Close preview" title="Close" autofocus @click="close">
          <X class="size-4" aria-hidden="true" />
        </Button>
      </div>
    </template>
    <template v-if="preview">
      <!-- The key starts each file at its top. -->
      <div
        :key="preview.file.id"
        class="attachment-stage"
        :class="{
          'attachment-stage-image': preview.kind === 'image' || preview.kind === 'video' || preview.kind === 'audio' || preview.kind === 'file',
          'attachment-stage-pdf': preview.kind === 'pdf',
          'attachment-stage-several': several,
        }"
      >
        <!-- eslint-disable-next-line vue/no-v-html -- renderMarkdown output is sanitized by DOMPurify. -->
        <div v-if="preview.kind === 'markdown'" class="attachment-preview attachment-markdown" v-html="preview.html" />
        <div v-else-if="preview.kind === 'script'" class="attachment-preview">
          <!-- eslint-disable-next-line vue/no-v-html -- highlightCode output is escaped by highlight.js. -->
          <pre class="attachment-code"><code class="hljs" v-html="preview.html" /></pre>
        </div>
        <div v-else-if="preview.kind === 'file'" class="attachment-file-card">
          <component :is="isArchive ? FileArchive : File" class="size-12 opacity-60" aria-hidden="true" />
          <p class="attachment-file-title">{{ preview.file.name }}</p>
          <p class="attachment-meta">{{ preview.label }}<template v-if="addedBy"> · Added by {{ addedBy }}</template></p>
          <p class="attachment-meta">Download to open this file on your computer.</p>
          <Button size="small" label="Download" @click="download">
            <template #icon><Download class="size-4 mr-1.5" aria-hidden="true" /></template>
          </Button>
        </div>
        <p v-else-if="mediaFailed" class="attachment-preview">{{ IMAGE_DECODE_ERROR }}</p>
        <img v-else-if="preview.kind === 'image' && mediaUrl" class="attachment-image" :src="mediaUrl" :alt="preview.file.name" @error="mediaFailed = true">
        <video v-else-if="preview.kind === 'video' && mediaUrl" class="attachment-video" :src="mediaUrl" controls preload="metadata" @error="mediaFailed = true" />
        <div v-else-if="preview.kind === 'audio' && mediaUrl" class="attachment-file-card">
          <Music class="size-12 opacity-60" aria-hidden="true" />
          <p class="attachment-file-title">{{ preview.file.name }}</p>
          <audio class="attachment-audio" :src="mediaUrl" controls preload="metadata" @error="mediaFailed = true" />
        </div>
        <iframe v-else-if="preview.kind === 'pdf' && mediaUrl" class="attachment-pdf" :src="mediaUrl" :title="preview.file.name" />
      </div>
      <template v-if="several">
        <button type="button" class="attachment-arrow left-3" aria-label="Previous attachment" title="Previous (Left arrow)" @click="step(-1)">
          <ChevronLeft class="size-5" aria-hidden="true" />
        </button>
        <button type="button" class="attachment-arrow right-3" aria-label="Next attachment" title="Next (Right arrow)" @click="step(1)">
          <ChevronRight class="size-5" aria-hidden="true" />
        </button>
      </template>
    </template>
  </Dialog>
</template>

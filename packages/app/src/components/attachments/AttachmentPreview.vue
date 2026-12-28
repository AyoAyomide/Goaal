<!--
  Attachment preview dialog (accessible name "Preview <name>"). Shows Markdown rendered by
  renderMarkdown(), scripts highlighted by highlightCode(), and images from attachmentImageUrl().
  With several `files`, arrows and the Left and Right keys go to the next one, round and round.
  The only v-html here is that sanitized/escaped output; names and labels are text bindings.
-->
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import { ChevronLeft, ChevronRight, Copy, Download, X } from '@lucide/vue';
import { attachmentImageUrl, attachmentPreview, downloadAttachment, IMAGE_DECODE_ERROR } from '../../app/attachments-view.ts';
import type { AttachmentPreview } from '../../app/attachments-view.ts';
import { copyText, showToast } from '../../app/store.ts';
import type { Attachment } from '../../../../server/src/shared/types.ts';

const props = defineProps<{ file: Attachment | null; files: Attachment[] }>();
const emit = defineEmits<{ close: []; show: [file: Attachment] }>();

const preview = ref<AttachmentPreview | null>(null);
const imageUrl = ref<string | null>(null);
const imageFailed = ref(false);
let revokeImage: (() => void) | null = null;

function releaseImage(): void {
  revokeImage?.();
  revokeImage = null;
  imageUrl.value = null;
}

watch(() => props.file, async file => {
  if (!file) {
    preview.value = null;
    releaseImage();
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
  releaseImage();
  imageFailed.value = false;
  preview.value = next;
  if (next.kind === 'image') {
    try {
      const image = await attachmentImageUrl(file);
      if (props.file !== file) { image.revoke(); return; }
      imageUrl.value = image.url;
      revokeImage = image.revoke;
    } catch { imageFailed.value = props.file === file; }
  }
}, { immediate: true });

onBeforeUnmount(releaseImage);

const visible = computed(() => preview.value !== null);
const name = computed(() => preview.value?.file.name ?? '');
const index = computed(() => props.files.findIndex(file => file.id === props.file?.id));
const several = computed(() => props.files.length > 1);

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
  const file = preview.value?.file;
  if (file?.content !== undefined) void copyText(file.content);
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
        <p class="attachment-meta" aria-live="polite">{{ preview?.label }}<template v-if="several && index >= 0"> · {{ index + 1 }} of {{ files.length }}</template></p>
      </div>
      <div class="flex shrink-0 items-center gap-0.5">
        <Button v-if="preview && preview.kind !== 'image'" size="small" severity="secondary" variant="text" aria-label="Copy" title="Copy" @click="copy">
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
      <div :key="preview.file.id" class="attachment-stage" :class="{ 'attachment-stage-image': preview.kind === 'image', 'attachment-stage-several': several }">
        <!-- eslint-disable-next-line vue/no-v-html -- renderMarkdown output is sanitized by DOMPurify. -->
        <div v-if="preview.kind === 'markdown'" class="attachment-preview attachment-markdown" v-html="preview.html" />
        <div v-else-if="preview.kind === 'script'" class="attachment-preview">
          <!-- eslint-disable-next-line vue/no-v-html -- highlightCode output is escaped by highlight.js. -->
          <pre class="attachment-code"><code class="hljs" v-html="preview.html" /></pre>
        </div>
        <p v-else-if="imageFailed" class="attachment-preview">{{ IMAGE_DECODE_ERROR }}</p>
        <img v-else-if="imageUrl" class="attachment-image" :src="imageUrl" :alt="preview.file.name" @error="imageFailed = true">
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

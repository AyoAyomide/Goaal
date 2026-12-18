<!--
  Attachment preview dialog (accessible name "Preview <name>"). Shows Markdown rendered by
  renderMarkdown(), scripts highlighted by highlightCode(), and images from attachmentImageUrl().
  The only v-html here is that sanitized/escaped output; names and labels are text bindings.
-->
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import { Copy, Download, X } from '@lucide/vue';
import { attachmentImageUrl, attachmentPreview, downloadAttachment, IMAGE_DECODE_ERROR } from '../../app/attachments-view.ts';
import type { AttachmentPreview } from '../../app/attachments-view.ts';
import { copyText, showToast } from '../../app/store.ts';
import type { Attachment } from '../../types.ts';

const props = defineProps<{ file: Attachment | null }>();
const emit = defineEmits<{ close: [] }>();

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
  releaseImage();
  imageFailed.value = false;
  preview.value = null;
  if (!file) return;
  let next: AttachmentPreview;
  try {
    next = await attachmentPreview(file);
  } catch (error) {
    showToast((error as Error).message);
    emit('close');
    return;
  }
  if (props.file !== file) return; // another file was opened meanwhile
  preview.value = next;
  if (next.kind === 'image') {
    const image = attachmentImageUrl(file);
    imageUrl.value = image.url;
    revokeImage = image.revoke;
  }
}, { immediate: true });

onBeforeUnmount(releaseImage);

const visible = computed(() => preview.value !== null);
const name = computed(() => preview.value?.file.name ?? '');

function close(): void {
  emit('close');
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.isComposing) return;
  // Keep the global Escape handler from also closing the task editors behind the preview.
  event.stopPropagation();
  close();
}

function copy(): void {
  const file = preview.value?.file;
  if (file?.content !== undefined) void copyText(file.content);
}

function download(): void {
  if (preview.value) downloadAttachment(preview.value.file);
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
    @keydown="onKeydown"
  >
    <template #header>
      <div class="attachment-heading">
        <h2>{{ name }}</h2>
        <p class="attachment-meta">{{ preview?.label }}</p>
      </div>
      <div class="flex shrink-0 items-center gap-1.5">
        <Button v-if="preview && preview.kind !== 'image'" size="small" severity="secondary" variant="outlined" aria-label="Copy" @click="copy">
          <Copy class="size-3.5" aria-hidden="true" />
          <span>Copy</span>
        </Button>
        <Button size="small" severity="secondary" variant="outlined" aria-label="Download" @click="download">
          <Download class="size-3.5" aria-hidden="true" />
          <span>Download</span>
        </Button>
        <Button size="small" severity="secondary" variant="text" aria-label="Close preview" autofocus @click="close">
          <X class="size-4" aria-hidden="true" />
        </Button>
      </div>
    </template>
    <template v-if="preview">
      <!-- eslint-disable-next-line vue/no-v-html -- renderMarkdown output is sanitized by DOMPurify. -->
      <div v-if="preview.kind === 'markdown'" class="attachment-preview attachment-markdown" v-html="preview.html" />
      <div v-else-if="preview.kind === 'script'" class="attachment-preview">
        <!-- eslint-disable-next-line vue/no-v-html -- highlightCode output is escaped by highlight.js. -->
        <pre class="attachment-code"><code class="hljs" v-html="preview.html" /></pre>
      </div>
      <div v-else class="attachment-preview">
        <p v-if="imageFailed">{{ IMAGE_DECODE_ERROR }}</p>
        <img v-else-if="imageUrl" class="attachment-image" :src="imageUrl" :alt="preview.file.name" @error="imageFailed = true">
      </div>
    </template>
  </Dialog>
</template>

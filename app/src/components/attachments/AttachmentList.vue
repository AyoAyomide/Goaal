<!--
  Attachments of one task or goal, shown in the Attachments tab of its task window. Lists files
  (data-attachment-id), opens previews, downloads, removes, and attaches new files from the
  hidden file input (clicked automatically after requestAttach) or by drag and drop.
  Error messages (e.g. "Unsupported file. …") are shown by attachFiles() as the app toast.
-->
<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import Button from 'primevue/button';
import { Download, Paperclip, Trash2 } from '@lucide/vue';
import { ATTACHMENT_ACCEPT, attachmentLabel, attachmentLoaded, downloadAttachment, EMPTY_ATTACHMENTS_NOTE, UNLOADED_ATTACHMENT_NOTE, validAttachments } from '../../app/attachments-view.ts';
import { attachFiles, clearAttachRequest, findNode, removeAttachment, state } from '../../app/store.ts';
import type { Attachment } from '../../types.ts';
import AttachmentPreview from './AttachmentPreview.vue';

const props = defineProps<{ nodeId: string }>();

const input = ref<HTMLInputElement | null>(null);
const previewFile = ref<Attachment | null>(null);
const dragging = ref(false);
let dragDepth = 0;

interface Row { file: Attachment; loaded: boolean }

const rows = computed<Row[]>(() => (findNode(props.nodeId)?.node.attachments || []).flatMap((file): Row[] => {
  if (!attachmentLoaded(file)) return [{ file, loaded: false }];
  return validAttachments([file]) ? [{ file, loaded: true }] : [];
}));
const attaching = computed(() => state.ui.attachingNodeIds.includes(props.nodeId));

function pickFiles(): void {
  input.value?.click();
}

// The card's "Attach files" button opens this editor and asks for the file picker.
watch(() => state.ui.attachRequestNodeId === props.nodeId, async requested => {
  if (!requested) return;
  await nextTick();
  pickFiles();
  clearAttachRequest();
}, { immediate: true });

async function onChange(): Promise<void> {
  const element = input.value;
  if (!element?.files?.length) return;
  const files = [...element.files];
  element.value = '';
  await attachFiles(props.nodeId, files);
}

const hasFiles = (event: DragEvent): boolean => !!event.dataTransfer?.types.includes('Files');

function onDragEnter(event: DragEvent): void {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dragDepth += 1;
  dragging.value = true;
}

function onDragOver(event: DragEvent): void {
  if (!hasFiles(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
}

function onDragLeave(event: DragEvent): void {
  if (!hasFiles(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) dragging.value = false;
}

function onDrop(event: DragEvent): void {
  if (!hasFiles(event)) return;
  event.preventDefault();
  dragDepth = 0;
  dragging.value = false;
  const files = [...(event.dataTransfer?.files || [])];
  if (files.length) void attachFiles(props.nodeId, files);
}
</script>

<template>
  <section
    class="attachment-section"
    :class="{ 'attachment-dropping': dragging }"
    aria-label="Attachments"
    @dragenter="onDragEnter"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <div class="attachment-section-header">
      <p class="attachment-meta">{{ dragging ? 'Drop files to attach' : EMPTY_ATTACHMENTS_NOTE }}</p>
      <Button
        v-tooltip.top="'Attach files'"
        size="small"
        severity="secondary"
        variant="text"
        class="attachment-button"
        :disabled="attaching"
        :aria-label="attaching ? 'Attaching…' : 'Attach files'"
        @click="pickFiles"
      >
        <Paperclip class="size-3.5" :class="{ 'animate-pulse': attaching }" aria-hidden="true" />
      </Button>
    </div>
    <input ref="input" type="file" multiple :accept="ATTACHMENT_ACCEPT" hidden aria-label="Attach files" @change="onChange">
    <div v-for="row in rows" :key="row.file.id" class="attachment-row" :data-attachment-id="row.file.id">
      <div class="attachment-heading">
        <template v-if="row.loaded">
          <button type="button" class="attachment-name" :aria-label="`Preview ${row.file.name}`" @click="previewFile = row.file">{{ row.file.name }}</button>
          <span class="attachment-meta">{{ attachmentLabel(row.file) }}</span>
        </template>
        <template v-else>
          <span class="attachment-name">{{ String(row.file.name) }}</span>
          <span class="attachment-meta">{{ UNLOADED_ATTACHMENT_NOTE }}</span>
        </template>
      </div>
      <Button
        v-if="row.loaded"
        v-tooltip.top="'Save'"
        size="small"
        severity="secondary"
        variant="text"
        class="attachment-button"
        :aria-label="`Download ${row.file.name}`"
        @click="downloadAttachment(row.file)"
      >
        <Download class="size-3.5" aria-hidden="true" />
      </Button>
      <Button
        v-tooltip.top="'Remove'"
        size="small"
        severity="danger"
        variant="text"
        class="attachment-button"
        :aria-label="`Remove ${row.file.name}`"
        @click="removeAttachment(nodeId, row.file.id)"
      >
        <Trash2 class="size-3.5" aria-hidden="true" />
      </Button>
    </div>
    <AttachmentPreview :file="previewFile" @close="previewFile = null" />
  </section>
</template>

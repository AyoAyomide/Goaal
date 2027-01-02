<!--
  Attachments of one task or goal, shown in the Attachments tab of its task window. Shows files as
  tiles (data-attachment-id), opens the viewer, downloads, removes, and attaches new files from the
  hidden file input (clicked automatically after requestAttach) or by drag and drop.
  Error messages (e.g. "Unsupported file. …") are shown by attachFiles() as the app toast.
-->
<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { Download, Plus, Trash2, Upload } from '@lucide/vue';
import { ATTACHMENT_ACCEPT, attachmentAddedBy, attachmentLabel, attachmentLoaded, downloadAttachment, EMPTY_ATTACHMENTS_NOTE, UNLOADED_ATTACHMENT_NOTE, validAttachments } from '../../app/attachments-view.ts';
import { canEdit } from '../../app/access.ts';
import { attachFiles, clearAttachRequest, findNode, removeAttachment, state } from '../../app/store.ts';
import type { Attachment } from '../../../../server/src/shared/types.ts';
import AttachmentPreview from './AttachmentPreview.vue';
import AttachmentThumb from './AttachmentThumb.vue';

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
const files = computed(() => rows.value.filter(row => row.loaded).map(row => row.file));
const attaching = computed(() => state.ui.attachingNodeIds.includes(props.nodeId));
const addLabel = computed(() => attaching.value ? 'Attaching…' : 'Attach files');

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

const hasFiles = (event: DragEvent): boolean => canEdit.value && !!event.dataTransfer?.types.includes('Files');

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
    <input ref="input" type="file" multiple :accept="ATTACHMENT_ACCEPT || undefined" hidden aria-label="Attach files" @change="onChange">
    <div v-if="rows.length" class="attachment-grid">
      <div v-for="row in rows" :key="row.file.id" class="attachment-tile" :data-attachment-id="row.file.id">
        <button v-if="row.loaded" type="button" class="attachment-open" :title="row.file.name" :aria-label="`Preview ${row.file.name}`" @click="previewFile = row.file">
          <span class="attachment-thumb"><AttachmentThumb :file="row.file" /></span>
          <span class="attachment-name">{{ row.file.name }}</span>
          <span class="attachment-meta">{{ attachmentLabel(row.file) }}</span>
          <span v-if="attachmentAddedBy(row.file)" class="attachment-by">{{ attachmentAddedBy(row.file) }}</span>
        </button>
        <div v-else class="attachment-open">
          <span class="attachment-thumb"><AttachmentThumb :file="row.file" /></span>
          <span class="attachment-name">{{ String(row.file.name) }}</span>
          <span class="attachment-meta">{{ UNLOADED_ATTACHMENT_NOTE }}</span>
        </div>
        <div class="attachment-actions">
          <button v-if="row.loaded" type="button" class="attachment-action" title="Save" :aria-label="`Download ${row.file.name}`" @click="downloadAttachment(row.file)">
            <Download class="size-3.5" aria-hidden="true" />
          </button>
          <button v-if="canEdit" type="button" class="attachment-action attachment-remove" title="Remove" :aria-label="`Remove ${row.file.name}`" @click="removeAttachment(nodeId, row.file.id)">
            <Trash2 class="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
      <button v-if="canEdit" type="button" class="attachment-add" :disabled="attaching" :aria-label="addLabel" @click="pickFiles">
        <Plus class="size-5" :class="{ 'animate-pulse': attaching }" aria-hidden="true" />
        <span>{{ dragging ? 'Drop to attach' : attaching ? 'Attaching…' : 'Add files' }}</span>
      </button>
    </div>
    <button v-else-if="canEdit" type="button" class="attachment-add attachment-empty" :disabled="attaching" :aria-label="addLabel" @click="pickFiles">
      <Upload class="size-6" :class="{ 'animate-pulse': attaching }" aria-hidden="true" />
      <span>{{ dragging ? 'Drop to attach' : attaching ? 'Attaching…' : 'Drop files here, or click to choose' }}</span>
      <span class="attachment-meta">{{ EMPTY_ATTACHMENTS_NOTE }}</span>
    </button>
    <AttachmentPreview :file="previewFile" :files="files" @show="file => previewFile = file" @close="previewFile = null" />
  </section>
</template>

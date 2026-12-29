<!-- "Agent Bridge — MCP & CLI Console" dialog (legacy #agent-modal-backdrop): CLI runner, MCP JSON-RPC
     requests and the MCP server spec, sharing one console output (#bridge-output). -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import Dialog from 'primevue/dialog';
import Button from 'primevue/button';
import InputText from 'primevue/inputtext';
import Textarea from 'primevue/textarea';
import { Copy, Cpu } from '@lucide/vue';
import { closeDialog, state } from '../../app/store.ts';
import { pwaBadge } from '../../app/pwa.ts';
import {
    CLI_PRESETS, CONSOLE_READY_TEXT, DEFAULT_MCP_INPUT, MCP_PRESET_BUTTONS, MCP_SCHEMA_PREVIEW,
    copyConsoleOutput, runCliCommand, runMcpJson, runMcpPreset,
} from '../../app/agent.ts';
import type { ConsoleTab } from '../../app/agent.ts';
import { inCloud } from '../../local-api.ts';
import AgentAccess from './AgentAccess.vue';

const visible = computed(() => state.ui.dialog === 'agent');

type Tab = ConsoleTab | 'connect';
const TABS: { id: string; mode: Tab; label: string }[] = [
    // On a computer, agents connect with `goaal mcp`.
    ...(inCloud ? [{ id: 'bridge-tab-connect', mode: 'connect' as const, label: 'Connect agents' }] : []),
    { id: 'bridge-tab-cli', mode: 'cli', label: 'CLI Runner' },
    { id: 'bridge-tab-mcp', mode: 'mcp', label: 'MCP JSON-RPC' },
    { id: 'bridge-tab-manifest', mode: 'manifest', label: 'MCP Server Spec' },
];

// Kept while the dialog is closed, like the legacy console.
const mode = ref<Tab>(inCloud ? 'connect' : 'cli');
const cliInput = ref('goaal list');
const mcpInput = ref(DEFAULT_MCP_INPUT);
const output = ref(CONSOLE_READY_TEXT);

function errorText(error: unknown): string {
    return `Error: ${error instanceof Error ? error.message : String(error)}`;
}

function runCli(command: string): void {
    try {
        output.value = runCliCommand(command);
    } catch (error) {
        output.value = errorText(error);
    }
}

function runCliPreset(command: string): void {
    cliInput.value = command;
    runCli(command);
}

function runMcp(): void {
    output.value = runMcpJson(mcpInput.value);
}

function runPreset(key: string): void {
    try {
        const result = runMcpPreset(key);
        if (!result) return;
        mcpInput.value = result.input;
        output.value = result.output;
    } catch (error) {
        output.value = errorText(error);
    }
}

function onVisible(value: boolean): void {
    if (!value) closeDialog();
}
</script>

<template>
  <!-- While the console is closed, App.vue keeps a hidden copy of the status badge. -->
  <Dialog
    aria-labelledby="agent-modal-title"
    id="agent-modal-backdrop"
    :visible="visible"
    modal
    dismissable-mask
    :draggable="false"
    class="w-[calc(100vw-1.5rem)] max-w-3xl max-h-[88vh]"
    :pt="{ content: { class: 'flex-1 min-h-0 overflow-y-auto' } }"
    :close-button-props="{ id: 'agent-modal-close', 'aria-label': 'Close agent console', severity: 'secondary', text: true, rounded: true }"
    @update:visible="onVisible"
  >
    <template #header>
      <div class="flex items-center gap-2.5 min-w-0">
        <div class="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-xs shrink-0">
          <Cpu class="w-4 h-4" aria-hidden="true" />
        </div>
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <h3 id="agent-modal-title" class="text-sm font-semibold text-slate-900 dark:text-neutral-100">Agent Bridge — MCP &amp; CLI Console</h3>
            <span id="pwa-status-badge" :class="pwaBadge.className" :title="pwaBadge.title">{{ pwaBadge.text }}</span>
          </div>
          <p class="text-[11px] text-slate-500 dark:text-neutral-400">Execute MCP JSON-RPC 2.0 tool calls or CLI commands directly against live goal tabs</p>
        </div>
      </div>
    </template>

    <div class="space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-100 dark:border-neutral-800">
        <div class="flex items-center gap-1.5" role="group" aria-label="Console mode">
          <Button
            v-for="tab in TABS"
            :id="tab.id"
            :key="tab.mode"
            type="button"
            size="small"
            :label="tab.label"
            :severity="mode === tab.mode ? 'contrast' : 'secondary'"
            :text="mode !== tab.mode"
            :aria-pressed="mode === tab.mode"
            class="!text-xs !font-semibold !rounded-xl"
            @click="mode = tab.mode"
          />
        </div>
        <Button
          v-if="mode !== 'connect'"
          id="btn-copy-bridge-output"
          type="button"
          size="small"
          severity="secondary"
          class="!text-[11px] !rounded-lg"
          @click="copyConsoleOutput(output)"
        >
          <Copy class="w-3 h-3" aria-hidden="true" />
          <span>Copy Output</span>
        </Button>
      </div>

      <AgentAccess v-if="mode === 'connect'" />

      <!-- CLI Panel -->
      <div v-show="mode === 'cli'" id="bridge-panel-cli" class="space-y-3">
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="preset in CLI_PRESETS"
            :key="preset.command"
            type="button"
            :data-cli="preset.command"
            class="cli-preset text-[11px] font-mono px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-neutral-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/80 text-slate-700 dark:text-neutral-200 hover:text-indigo-700 dark:hover:text-indigo-300 border border-slate-200 dark:border-neutral-700 transition-colors"
            @click="runCliPreset(preset.command)"
          >
            {{ preset.label }}
          </button>
        </div>
        <form id="cli-form" class="flex items-center gap-2" @submit.prevent="runCli(cliInput)">
          <div class="flex-1 flex items-center bg-slate-900 font-mono text-xs rounded-xl px-3 py-2 border border-slate-800">
            <span class="text-slate-500 mr-2 select-none" aria-hidden="true">$</span>
            <InputText
              id="cli-input"
              v-model="cliInput"
              unstyled
              type="text"
              aria-label="CLI command"
              autocomplete="off"
              spellcheck="false"
              placeholder="e.g. goaal task add &quot;Audit security&quot; --done"
              class="w-full bg-transparent text-indigo-300 placeholder:text-slate-500 focus:outline-none"
            />
          </div>
          <Button type="submit" label="Run CLI" size="small" class="!text-xs !font-semibold !rounded-xl shrink-0" />
        </form>
      </div>

      <!-- MCP JSON-RPC Panel -->
      <div v-show="mode === 'mcp'" id="bridge-panel-mcp" class="space-y-3">
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="preset in MCP_PRESET_BUTTONS"
            :key="preset.key"
            type="button"
            :data-mcp-preset="preset.key"
            class="mcp-preset text-[11px] font-mono px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-neutral-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/80 text-slate-700 dark:text-neutral-200 hover:text-indigo-700 dark:hover:text-indigo-300 border border-slate-200 dark:border-neutral-700 transition-colors"
            @click="runPreset(preset.key)"
          >
            {{ preset.label }}
          </button>
        </div>
        <Textarea
          id="mcp-json-input"
          v-model="mcpInput"
          unstyled
          rows="6"
          aria-label="MCP JSON-RPC request"
          spellcheck="false"
          class="w-full font-mono text-xs bg-slate-900 text-indigo-300 rounded-xl p-3 border border-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
        />
        <div class="flex justify-end">
          <Button id="btn-run-mcp" type="button" label="Send JSON-RPC Request" size="small" class="!text-xs !font-semibold !rounded-xl" @click="runMcp" />
        </div>
      </div>

      <!-- MCP Server Spec / Agent Usage Panel -->
      <div v-show="mode === 'manifest'" id="bridge-panel-manifest" class="space-y-2">
        <p class="text-xs text-slate-600 dark:text-neutral-300 leading-relaxed">
          External or in-page AI agents can call
          <code class="font-mono bg-slate-100 dark:bg-neutral-800 px-1.5 py-0.5 rounded">window.GoalOrganogramAgent.handleMCP(rpcRequest)</code>
          or
          <code class="font-mono bg-slate-100 dark:bg-neutral-800 px-1.5 py-0.5 rounded">window.GoalOrganogramAgent.execCLI(commandString)</code>
          directly. Below is the MCP tool schema:
        </p>
        <pre id="mcp-schema-preview" class="font-mono text-[11px] bg-slate-900 text-slate-200 rounded-xl p-3.5 overflow-x-auto leading-relaxed">{{ MCP_SCHEMA_PREVIEW }}</pre>
      </div>

      <!-- Shared Output Console -->
      <div v-if="mode !== 'connect'">
        <div class="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">Console Output</div>
        <pre id="bridge-output" role="log" aria-live="polite" class="font-mono text-xs bg-slate-950 text-indigo-300 rounded-xl p-3.5 max-h-60 overflow-auto leading-relaxed whitespace-pre">{{ output }}</pre>
      </div>
    </div>
  </Dialog>
</template>

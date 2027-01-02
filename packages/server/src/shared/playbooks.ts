// Reusable playbooks that attach to tasks. Shared by the web app, local server, MCP server, and CLI.
//
// A playbook in the library is a saved goal tab whose root has `playbook: true`.
// Attaching a playbook copies its steps, notes, files and rules onto the target task as a marked
// child subtree (`playbookCopy`), so:
//   - each attached playbook counts as one part of the task's progress (via task-state.ts)
//   - its steps stay off the visual map (via childrenShown in model.ts)
//   - older Goaal versions show library playbooks as normal goals and steps as normal subtasks
//   - shared-goal merges and rule-agreement checks work automatically
import { cloneAttachments, clonePlaybookFiles, isPlaybookFile, MAX_ATTACHMENTS } from './attachments.ts';
import { isSafeId } from './short-ids.ts';
import { setAllChecks } from './task-notes.ts';
import { keepOwnWork, measure, settleEmptied } from './task-state.ts';
import type { Attachment, GoalNode, PlaybookCopy, Tab, TaskRule } from './types.ts';

const VERSION_ID = /^[A-Za-z0-9_-]{1,128}$/;

export const isPlaybook = (node: Pick<GoalNode, 'playbook'> | null | undefined): boolean => node?.playbook === true;
export const isPlaybookTab = (tab: Pick<Tab, 'tree'> | null | undefined): boolean => isPlaybook(tab?.tree);
export const isAttachedPlaybook = (node: Pick<GoalNode, 'playbookCopy'> | null | undefined): boolean => Boolean(node?.playbookCopy);

export const regularTabs = <T extends Pick<Tab, 'tree'>>(tabs: T[]): T[] => tabs.filter(tab => !isPlaybookTab(tab));
export const playbookTabs = <T extends Pick<Tab, 'tree'>>(tabs: T[]): T[] => tabs.filter(tab => isPlaybookTab(tab));

export const attachedPlaybooks = <N extends GoalNode>(node: N | null | undefined): N[] =>
  ((node?.children ?? []) as N[]).filter(isAttachedPlaybook);

export const regularChildren = <N extends GoalNode>(node: N | null | undefined): N[] =>
  ((node?.children ?? []) as N[]).filter(child => !isAttachedPlaybook(child));

// Checked before a workspace or backup is saved.
export function validPlaybook(node: { playbook?: unknown; playbookCopy?: unknown; playbookStep?: unknown }): boolean {
  if (node.playbook !== undefined && typeof node.playbook !== 'boolean') return false;
  if (node.playbookStep !== undefined && !isSafeId(node.playbookStep)) return false;
  if (node.playbookCopy !== undefined) {
    if (!node.playbookCopy || typeof node.playbookCopy !== 'object') return false;
    const copy = node.playbookCopy as Record<string, unknown>;
    const keys = Object.keys(copy);
    if (keys.some(key => key !== 'sourceId' && key !== 'version')) return false;
    if (!isSafeId(copy.sourceId) || typeof copy.version !== 'string' || !VERSION_ID.test(copy.version)) return false;
  }
  return true;
}

// Preserves valid playbook markers when cloning or importing a node.
export function keptPlaybookMarks(node: { playbook?: unknown; playbookCopy?: unknown; playbookStep?: unknown }): Partial<Pick<GoalNode, 'playbook' | 'playbookCopy' | 'playbookStep'>> {
  const out: Partial<Pick<GoalNode, 'playbook' | 'playbookCopy' | 'playbookStep'>> = {};
  if (node.playbook === true) out.playbook = true;
  if (node.playbookCopy && validPlaybook({ playbookCopy: node.playbookCopy })) {
    const copy = node.playbookCopy as PlaybookCopy;
    out.playbookCopy = { sourceId: copy.sourceId, version: copy.version };
  }
  if (typeof node.playbookStep === 'string' && isSafeId(node.playbookStep)) out.playbookStep = node.playbookStep;
  return out;
}

// Deterministic 64-bit hex fingerprint of a playbook's content (title, notes, rules, attachments, and steps).
// Pure JS so browser, Node, and Cloudflare Workers always compute the exact same version string.
export function playbookFingerprint(tree: GoalNode): string {
  const canonical = (node: GoalNode): unknown => ({
    t: node.title,
    n: node.notes ?? '',
    r: (node.rules ?? []).map(rule => rule.text),
    a: (node.attachments ?? []).map(file => [file.name, file.size, file.sha256 ?? '']),
    c: (node.children ?? []).map(canonical),
  });
  const text = JSON.stringify(canonical(tree));
  let h1 = 0xdeadbeef ^ text.length;
  let h2 = 0x41c6ce57 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `v_${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}

// A step with checkboxes or subtasks is done when all of those are: only the web app also writes that in `completed`. One
// that was sent back is open. Waiting in Review doesn't matter: the steps count the same with Review on and off.
export const isStepDone = (step: GoalNode): boolean => step.review !== 'sent-back' && measure(step, false).state === 'complete';

// Whether `nodeId` is an attached playbook wrapper or a step inside one.
export function isInsideAttachedPlaybook(root: GoalNode, nodeId: string): boolean {
  const walk = (node: GoalNode, inside: boolean): boolean => {
    const here = inside || isAttachedPlaybook(node);
    if (node.id === nodeId) return here;
    return (node.children ?? []).some(child => walk(child, here));
  };
  return walk(root, false);
}

// The task that owns the attached playbook containing `nodeId`, or null if `nodeId` is not inside one.
export function playbookOwner(root: GoalNode, nodeId: string): GoalNode | null {
  const walk = (node: GoalNode, owner: GoalNode | null): GoalNode | null => {
    if (node.id === nodeId) return owner;
    for (const child of node.children ?? []) {
      const nextOwner = owner ?? (isAttachedPlaybook(child) ? node : null);
      const found = walk(child, nextOwner);
      if (found) return found;
    }
    return null;
  };
  return walk(root, null);
}

// Clones rules from a library playbook onto an attached copy (preserving local agreement or marking imported).
function cloneRules(rules: TaskRule[] | undefined, existingAgreed?: Map<string, string>): TaskRule[] | undefined {
  if (!rules?.length) return undefined;
  return rules.map(rule => {
    const copy: TaskRule = { id: rule.id, text: rule.text, by: rule.by };
    if (rule.agreed === rule.text) copy.agreed = rule.agreed;
    else if (existingAgreed?.get(rule.text) === rule.text) copy.agreed = rule.text;
    if (rule.unconfirmed) copy.unconfirmed = true;
    return copy;
  });
}

// What is in an attached copy, but did not come from the playbook: someone added it there. An update keeps it.
const isAdded = (node: GoalNode): boolean => node.playbookStep === undefined;

// The earlier steps, each for one new step: by the step it was made from, and in copies without that by its title.
// `rest`: what was added to the copy, also under a step that the playbook does not have anymore.
function earlierSteps(steps: GoalNode[], previous?: GoalNode): { of: Map<GoalNode, GoalNode>; rest: GoalNode[] } {
  const left = [...previous?.children ?? []];
  const of = new Map<GoalNode, GoalNode>();
  const take = (step: GoalNode, isSame: (child: GoalNode) => boolean): void => {
    const index = of.has(step) ? -1 : left.findIndex(isSame);
    if (index >= 0) of.set(step, left.splice(index, 1)[0]!);
  };
  for (const step of steps) take(step, child => child.playbookStep === step.id);
  for (const step of steps) take(step, child => child.title === step.title);
  const added = (node: GoalNode): GoalNode[] => isAdded(node) ? [node] : (node.children ?? []).flatMap(added);
  return { of, rest: left.flatMap(added) };
}

// The IDs that people and agents know it by, who it is for, and who worked on it.
const keptOfCopy = ({ number, shortId, formerIds, localId, assignee, workers }: GoalNode): Partial<GoalNode> => ({
  ...(number !== undefined ? { number } : {}), ...(shortId !== undefined ? { shortId } : {}), ...(formerIds ? { formerIds } : {}),
  ...(localId !== undefined ? { localId } : {}), ...(assignee ? { assignee } : {}), ...(workers ? { workers } : {}),
});

// Ticks are not a change: finishing a step ticks its checkboxes.
const hasSameNotes = (one: GoalNode, other: GoalNode): boolean =>
  setAllChecks(one.notes ?? '', false) === setAllChecks(other.notes ?? '', false);

const isSameFile = (one: Attachment, other: Attachment): boolean =>
  one.name === other.name && one.size === other.size && one.sha256 === other.sha256 && one.content === other.content;

// The files of the playbook now, and then those that someone added to the copy. One that was taken out of the playbook
// goes: its ID says that it came from there.
function updatedFiles(files: Attachment[] = [], previous: Attachment[] = [], maxFileBytes?: number): Attachment[] | undefined {
  const left = [...previous];
  const own = files.map(file => {
    const index = left.findIndex(other => isSameFile(file, other));
    return index < 0 ? clonePlaybookFiles([file], maxFileBytes)[0]! : left.splice(index, 1)[0]!;
  });
  const all = [...own, ...left.filter(file => !isPlaybookFile(file))];
  if (all.length > MAX_ATTACHMENTS) throw new Error(`A task or goal can have up to ${MAX_ATTACHMENTS} attachments. Remove some from the attached playbook first.`);
  return all.length ? all : undefined;
}

function cloneStep(step: GoalNode, freshId: () => string, previous?: GoalNode, maxFileBytes?: number): GoalNode {
  const unchanged = Boolean(previous && previous.title === step.title && hasSameNotes(previous, step));
  const agreed = new Map((previous?.rules ?? []).filter(r => r.agreed === r.text).map(r => [r.text, r.agreed!]));
  const notes = unchanged && previous?.notes !== undefined ? previous.notes : step.notes ? setAllChecks(step.notes, false) : undefined;
  const rules = cloneRules(step.rules, agreed);
  const attachments = updatedFiles(step.attachments, previous?.attachments, maxFileBytes);
  const earlier = earlierSteps(step.children ?? [], previous);
  return {
    ...(unchanged ? keptOfCopy(previous!) : {}),
    id: unchanged && previous ? previous.id : freshId(),
    title: step.title,
    completed: unchanged ? Boolean(previous?.completed) : false,
    playbookStep: step.id,
    ...(notes ? { notes } : {}),
    ...(rules ? { rules } : {}),
    ...(attachments ? { attachments } : {}),
    collapsed: false,
    deadline: null,
    children: [...(step.children ?? []).map(child => cloneStep(child, freshId, earlier.of.get(child), maxFileBytes)), ...earlier.rest],
  };
}

// Builds a fresh attached playbook subtree from a library playbook tab.
export function buildPlaybookCopy(playbookTab: Tab, freshId: () => string, previous?: GoalNode, maxFileBytes?: number): GoalNode {
  const root = playbookTab.tree;
  const agreed = new Map((previous?.rules ?? []).filter(r => r.agreed === r.text).map(r => [r.text, r.agreed!]));
  const earlier = earlierSteps(root.children ?? [], previous);
  const notes = previous?.notes !== undefined && hasSameNotes(previous, root) ? previous.notes : root.notes ? setAllChecks(root.notes, false) : undefined;
  const rules = cloneRules(root.rules, agreed);
  const attachments = updatedFiles(root.attachments, previous?.attachments, maxFileBytes);
  const steps = [...(root.children ?? []).map(step => cloneStep(step, freshId, earlier.of.get(step), maxFileBytes)), ...earlier.rest];
  return {
    ...(previous ? keptOfCopy(previous) : {}),
    id: previous?.id ?? freshId(),
    title: root.title,
    completed: steps.length > 0 && steps.every(isStepDone),
    playbookCopy: { sourceId: playbookTab.id, version: playbookFingerprint(root) },
    ...(notes ? { notes } : {}),
    ...(rules ? { rules } : {}),
    ...(attachments ? { attachments } : {}),
    collapsed: false,
    deadline: null,
    children: steps,
  };
}

// Attaches a fixed copy of `playbookTab` to `targetNode` (or updates it when `update` is true).
export function attachPlaybook(
  targetNode: GoalNode,
  playbookTab: Tab,
  freshId: () => string,
  options: { update?: boolean; maxFileBytes?: number } = {},
): { copy: GoalNode; updated: boolean } {
  targetNode.children ??= [];
  const existingIndex = targetNode.children.findIndex(child => child.playbookCopy?.sourceId === playbookTab.id);
  if (existingIndex >= 0) {
    if (!options.update) throw new Error(`Playbook "${playbookTab.tree.title}" is already attached to this task. Pass update: true to update it.`);
    const previous = targetNode.children[existingIndex]!;
    const copy = buildPlaybookCopy(playbookTab, freshId, previous, options.maxFileBytes);
    targetNode.children[existingIndex] = copy;
    return { copy, updated: true };
  }
  keepOwnWork(targetNode);
  const copy = buildPlaybookCopy(playbookTab, freshId, undefined, options.maxFileBytes);
  targetNode.children.push(copy);
  return { copy, updated: false };
}

// Updates an already-attached playbook copy on `targetNode`, keeping ticks on unchanged steps.
export function updateAttachedPlaybook(targetNode: GoalNode, copyNodeId: string, playbookTab: Tab, freshId: () => string, maxFileBytes?: number): GoalNode {
  const index = (targetNode.children ?? []).findIndex(child => child.id === copyNodeId && isAttachedPlaybook(child));
  if (index < 0) throw new Error('Attached playbook not found on this task.');
  const copy = buildPlaybookCopy(playbookTab, freshId, targetNode.children![index], maxFileBytes);
  targetNode.children![index] = copy;
  return copy;
}

// Removes an attached playbook copy from `targetNode` by copy node ID or library source ID.
export function removeAttachedPlaybook(targetNode: GoalNode, refId: string): GoalNode {
  const list = targetNode.children ?? [];
  const found = list.find(child => isAttachedPlaybook(child) && (child.id === refId || child.shortId === refId || child.playbookCopy?.sourceId === refId));
  if (!found) throw new Error(`Attached playbook not found on this task: ${refId}.`);
  targetNode.children = list.filter(child => child !== found);
  settleEmptied(targetNode);
  return found;
}

// Whether an attached playbook copy differs from its current library playbook.
export function playbookHasUpdate(copy: GoalNode, library: Tab[]): boolean {
  if (!copy.playbookCopy) return false;
  const source = library.find(tab => tab.id === copy.playbookCopy!.sourceId && isPlaybookTab(tab));
  if (!source) return false;
  return playbookFingerprint(source.tree) !== copy.playbookCopy.version;
}

// Turns a task's regular (non-playbook) subtasks into a fresh library playbook tree.
export function buildPlaybookFromTask(taskNode: GoalNode, freshId: () => string, title?: string, maxFileBytes?: number): GoalNode {
  const sourceSteps = regularChildren(taskNode);
  if (!sourceSteps.length) throw new Error('This task has no subtasks to save as a playbook.');
  const cloneClean = (node: GoalNode): GoalNode => ({
    id: freshId(),
    title: node.title,
    completed: false,
    ...(node.notes ? { notes: setAllChecks(node.notes, false) } : {}),
    ...(node.rules?.length ? { rules: cloneRules(node.rules) } : {}),
    ...(node.attachments?.length ? { attachments: cloneAttachments(node.attachments, maxFileBytes) } : {}),
    collapsed: false,
    deadline: null,
    children: regularChildren(node).map(cloneClean),
  });
  return {
    id: freshId(),
    title: (title?.trim() || taskNode.title).slice(0, 10000),
    completed: false,
    playbook: true,
    ...(taskNode.notes ? { notes: setAllChecks(taskNode.notes, false) } : {}),
    ...(taskNode.rules?.length ? { rules: cloneRules(taskNode.rules) } : {}),
    ...(taskNode.attachments?.length ? { attachments: cloneAttachments(taskNode.attachments, maxFileBytes) } : {}),
    collapsed: false,
    deadline: null,
    children: sourceSteps.map(cloneClean),
  };
}

// Counts completed vs total steps in an attached playbook copy.
export function playbookProgress(copy: GoalNode): { done: number; total: number } {
  const steps = copy.children ?? [];
  if (!steps.length) return { done: isStepDone(copy) ? 1 : 0, total: 1 };
  return { done: steps.filter(isStepDone).length, total: steps.length };
}

// Open playbook steps on `node` (used to block finish_task regardless of Review step).
export function openPlaybookSteps(node: GoalNode): string[] {
  const open: string[] = [];
  for (const copy of attachedPlaybooks(node)) {
    const steps = copy.children ?? [];
    if (!steps.length) {
      if (!isStepDone(copy)) open.push(`"${copy.title}"`);
      continue;
    }
    for (const step of steps) {
      if (!isStepDone(step)) open.push(`${copy.title}: "${step.title}"${step.shortId ? ` (${step.shortId})` : ''}`);
    }
  }
  return open;
}

// Compact playbook step list returned to agents from claim_task and get_task_work.
export function playbooksView(node: GoalNode) {
  const copies = attachedPlaybooks(node);
  if (!copies.length) return undefined;
  return copies.map(copy => {
    const { done, total } = playbookProgress(copy);
    return {
      playbookId: copy.id,
      shortId: copy.shortId ?? null,
      sourceId: copy.playbookCopy!.sourceId,
      title: copy.title,
      done,
      total,
      steps: (copy.children ?? []).map(step => ({
        taskId: step.id,
        shortId: step.shortId ?? null,
        title: step.title,
        completed: isStepDone(step),
        ...(step.notes ? { notes: step.notes } : {}),
      })),
    };
  });
}

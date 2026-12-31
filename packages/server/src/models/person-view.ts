// A workspace with more than one person, as one of them sees it.
//
// Everywhere in Goaal, a person or agent without a member ID is "you": see shared/task-people.ts. A workspace is saved as its
// owner sees it, so nothing changes when the first other person comes. Everyone else is saved as member/<their ID>/….
// For someone who is not the owner, this turns that around when they read, and back when they save.
//
// It also sees to it that nobody can speak for someone else. Agents follow rules, so:
//   - a rule counts for the agents of whoever wrote it, and for others only once they agreed to it themselves
//   - a rule that says it is from another person, but was not there before, counts for nobody until they agree
//   - who worked on a task, and who added a file, can only be said for yourself. What it says about others stays as it was
// This also counts while someone is alone, and in Drafts: other people can come later, and goals can move.
// And someone who is not the owner deletes no goals and no folders, in whatever way they save.
import { ownerOnly } from '../tools/rights.ts';
import { isPersonId, MEMBER_PREFIX, parseMemberAuthor } from '../shared/agent-identity.ts';
import { cleanName } from '../shared/member-profile.ts';
import { assignShortIds } from '../shared/short-ids.ts';
import { eachPerson, parsePerson } from '../shared/task-people.ts';
import type { Attachment, GoalNode, Tab, TaskRule, TaskWorker, Workspace } from '../shared/types.ts';
import type { ChatContext, ChatMessage, ChatThread } from './chat-schema.ts';
import RefusedError from '../errors/refusedError.ts';
import { validWorkspace } from './goal-rules.ts';
import { hasChat, isTerminal } from './chat-schema.ts';
import type { ChatRepository } from './chat-repository.ts';
import { saidToStart, startedByMember } from './chat-shared.ts';
import type { SharedChats } from './chat-shared.ts';
import { tidyTeam } from './chat-team.ts';
import type { Team } from './chat-team.ts';
import type { GoalRepository } from './goal-rules.ts';
import type { Everyone } from './sqlite/people-tables.ts';

// Whose words are saved, and who looks.
export interface Viewer { me: string; owner: string }
// Someone in Drafts, or in a workspace where nobody else ever was. There are no other names then.
export const ALONE: Viewer = { me: '', owner: '' };
const isPersonRef = (ref: string): boolean => isPersonId(parseMemberAuthor(ref)?.memberId ?? '');

const prefixOf = (id: string): string => `${MEMBER_PREFIX}${id}/`;

// Changes a saved ID of a person or agent to what the viewer sees, and back.
export function idsOf({ me, owner }: Viewer): { seen(id: string): string; saved(id: string): string } {
  const [own, owners] = [prefixOf(me), prefixOf(owner)];
  if (me === owner) return { seen: id => id, saved: id => id.startsWith(own) ? id.slice(own.length) : id };
  return {
    seen: id => id.startsWith(own) ? id.slice(own.length) : id.startsWith(MEMBER_PREFIX) ? id : owners + id,
    saved: id => id.startsWith(owners) ? id.slice(owners.length) : id.startsWith(MEMBER_PREFIX) ? id : own + id,
  };
}

function eachRule(tree: GoalNode, visit: (rule: TaskRule, key: string) => void): void {
  for (const rule of tree.rules ?? []) visit(rule, `${tree.id}/${rule.id}`);
  for (const child of tree.children ?? []) eachRule(child, visit);
}

function eachNode(tree: GoalNode, visit: (node: GoalNode) => void): void {
  visit(tree);
  for (const child of tree.children ?? []) eachNode(child, visit);
}

// What was saved about who did what: rules and workers by their task, and files by their ID.
interface Before { rules: Map<string, TaskRule>; workers: Map<string, TaskWorker[]>; files: Map<string, Attachment> }
function beforeOf(tabs: Tab[]): Before {
  const before: Before = { rules: new Map(), workers: new Map(), files: new Map() };
  for (const { tree } of tabs) {
    eachNode(tree, ({ id, rules, workers, attachments }) => {
      for (const rule of rules ?? []) before.rules.set(`${id}/${rule.id}`, { ...rule });
      if (workers?.length) before.workers.set(id, workers.map(worker => ({ ...worker })));
      for (const file of attachments ?? []) before.files.set(file.id, { ...file });
    });
  }
  return before;
}

// `addedBy` of a file is free text. With the ID of a person in front it must have the form that people are shown in.
function personForm(name: string): string {
  const ref = parsePerson(name) ? name : `person:${cleanName(name)}`;
  return parsePerson(ref) ? ref : 'person:Unknown';
}
function fileSeen(file: Attachment, { me, owner }: Viewer): void {
  if (file.addedBy === undefined || me === owner) return;
  if (file.addedBy.startsWith(prefixOf(me))) file.addedBy = file.addedBy.slice(prefixOf(me).length);
  else if (!file.addedBy.startsWith(MEMBER_PREFIX)) file.addedBy = prefixOf(owner) + personForm(file.addedBy);
}
// `old`: the same file as it was. Without `before`, the goal comes from another place, which checked this.
function fileSaved(file: Attachment, viewer: Viewer, before: Before | null): void {
  const { me, owner } = viewer;
  const old = before?.files.get(file.id);
  const by = file.addedBy;
  if (old && old.sha256 === file.sha256 && old.content === file.content) file.addedBy = old.addedBy;
  else if (by !== undefined && by.startsWith(MEMBER_PREFIX)) {
    if (!before) file.addedBy = idsOf(viewer).saved(by);
    else if (me || isPersonRef(by)) file.addedBy = undefined;
  } else if (by !== undefined && me !== owner) file.addedBy = prefixOf(me) + personForm(by);
  if (file.addedBy === undefined) delete file.addedBy;
}

// To agree is for each person: `agreed` of the owner, and `agreedBy` of the others.
function setAgreements(rule: TaskRule, agreed: string | undefined, agreedBy: Record<string, string>): void {
  delete rule.agreed;
  delete rule.agreedBy;
  if (agreed !== undefined) rule.agreed = agreed;
  if (Object.keys(agreedBy).length) rule.agreedBy = agreedBy;
}

function treeSeen(tree: GoalNode, viewer: Viewer): GoalNode {
  eachRule(tree, rule => setAgreements(rule, viewer.me === viewer.owner ? rule.agreed : rule.agreedBy?.[viewer.me], {}));
  if (viewer.me !== viewer.owner) {
    eachPerson(tree, idsOf(viewer).seen);
    eachNode(tree, node => node.attachments?.forEach(file => fileSeen(file, viewer)));
  }
  return tree;
}

// `before`: as it was saved. Null: the goal comes from another workspace, or from Drafts. Then what it says about work and
// files is right, because it was checked there. But nobody agreed to its rules here.
export function treeSaved(tree: GoalNode, viewer: Viewer, before: Before | null): GoalNode {
  const { me, owner } = viewer;
  const isAlone = !me;
  if (!isAlone) eachPerson(tree, idsOf(viewer).saved);
  // The members of a goal shared by code have other IDs, and come and go in Drafts too.
  const isOthers = (ref: string): boolean => isAlone ? isPersonRef(ref) : me === owner ? ref.startsWith(MEMBER_PREFIX) : !ref.startsWith(prefixOf(me));
  eachNode(tree, node => {
    node.attachments?.forEach(file => fileSaved(file, viewer, before));
    if (!before || !node.workers?.some(({ id }) => isOthers(id))) return;
    const known = before.workers.get(node.id) ?? [];
    node.workers = node.workers.flatMap(worker => isOthers(worker.id) ? known.filter(({ id }) => id === worker.id) : [worker]);
    if (!node.workers.length) delete node.workers;
  });
  eachRule(tree, (rule, key) => {
    const old = before?.rules.get(key);
    const sameText = old?.text === rule.text;
    if (isAlone) {
      setAgreements(rule, rule.agreed, sameText ? old!.agreedBy ?? {} : {});
      if (isOthers(rule.by) && !(sameText && old!.by === rule.by && !old!.unconfirmed)) rule.unconfirmed = true;
      return;
    }
    const isOwn = me === owner ? !rule.by.startsWith(MEMBER_PREFIX) : rule.by.startsWith(prefixOf(me));
    if (sameText && old!.by === rule.by) {
      delete rule.unconfirmed;
      if (old!.unconfirmed) rule.unconfirmed = true;
    } else if (!isOwn) rule.unconfirmed = true;
    const { [me]: _, ...others } = sameText ? old!.agreedBy ?? {} : {};
    const mine = rule.agreed;
    if (me === owner) setAgreements(rule, mine, others);
    else setAgreements(rule, sameText ? old!.agreed : undefined, mine === undefined ? others : { ...others, [me]: mine });
  });
  return tree;
}

// A goal as it was earlier. What someone brings back is new to the others.
function treeRestored(tree: GoalNode, before: Before): void {
  eachRule(tree, (rule, key) => {
    const old = before.rules.get(key);
    if (old && old.text === rule.text && old.by === rule.by) {
      setAgreements(rule, old.agreed, old.agreedBy ?? {});
      delete rule.unconfirmed;
      if (old.unconfirmed) rule.unconfirmed = true;
    } else {
      setAgreements(rule, undefined, {});
      rule.unconfirmed = true;
    }
  });
}

// Puts back what is missing, where it was.
function putBack<T extends { id: string }>(list: T[], before: T[]): T[] {
  const kept = new Set(list.map(item => item.id));
  const result = [...list];
  before.forEach((item, index) => {
    if (kept.has(item.id)) return;
    const next = before.slice(index + 1).find(other => kept.has(other.id));
    result.splice(next ? result.findIndex(other => other.id === next.id) : result.length, 0, item);
    kept.add(item.id);
  });
  return result;
}

export function viewGoals(repository: GoalRepository, viewer: Viewer): GoalRepository {
  const isOwner = viewer.me === viewer.owner;
  const seen = <T extends Workspace | null>(workspace: T): T => {
    workspace?.tabs.forEach(tab => treeSeen(tab.tree, viewer));
    return workspace;
  };
  return {
    ...repository,
    async read() {
      const { revision, workspace } = await repository.read();
      return { revision, workspace: seen(workspace) };
    },
    async readSince(since) {
      const delta = await repository.readSince(since);
      delta?.changed.forEach(tab => treeSeen(tab.tree, viewer));
      return delta;
    },
    update: (mutator, options) => repository.update(async workspace => {
      const before = beforeOf(workspace.tabs);
      const [goals, folders] = [workspace.tabs.map(tab => tab.id), (workspace.folders ?? []).map(folder => folder.id)];
      const result = await mutator(seen(workspace));
      if (!isOwner) {
        const [goalsNow, foldersNow] = [new Set(workspace.tabs.map(tab => tab.id)), new Set(workspace.folders?.map(folder => folder.id))];
        if (goals.some(id => !goalsNow.has(id))) throw ownerOnly('delete goals');
        if (folders.some(id => !foldersNow.has(id))) throw ownerOnly('delete folders');
      }
      // The answer can hold parts of the goals, and those are changed back now. New tasks get their short IDs before that.
      assignShortIds(workspace);
      const answer = structuredClone(result);
      for (const { tree } of workspace.tabs) treeSaved(tree, viewer, before);
      return answer;
    }, options),
    async compareAndSwap(revision, workspace, changes) {
      const { conflict, saved } = await repository.compareAndSwap(revision, workspace, changes, (sent, current) => {
        const before = beforeOf(current?.tabs ?? []);
        for (const { tree } of sent.tabs) treeSaved(tree, viewer, before);
        if (isOwner || !current) return;
        sent.tabs = putBack(sent.tabs, structuredClone(current.tabs));
        if (sent.folders) sent.folders = putBack(sent.folders, current.folders ?? []);
        if (!validWorkspace(sent)) throw new RefusedError(400, 'Invalid workspace.');
      });
      return conflict ? { conflict, saved: { ...saved, workspace: seen(saved.workspace) } } : { conflict, saved: { ...saved, workspace: seen(saved.workspace!) } };
    },
    async goalHistory(id, version) {
      const found = await repository.goalHistory(id, version);
      if (found && 'tree' in found) treeSeen(found.tree, viewer);
      return found;
    },
    async restoreGoal(id, version, revision) {
      const saved = await repository.restoreGoal(id, version, revision, (tree, current) => treeRestored(tree, beforeOf(current.tabs)));
      return saved && { ...saved, workspace: seen(saved.workspace) };
    },
  };
}

// The skills and the on-call list of the agents of someone who is not the owner, for one goal.
export interface PersonTeams { read(goalId: string, personId: string): Team; save(goalId: string, personId: string, team: Team): void }

// Whoever has the ID of a claim can finish that work.
const HIDDEN_CLAIM = 'lease_hidden';
const NO_CONTEXT: ChatContext = { projectRoot: null, branch: null, baseCommit: null, workingTreeSummary: null, relatedFiles: [] };

export function viewChats(chats: ChatRepository, workspace: GoalRepository, viewer: Viewer & Pick<Everyone, 'names'>, teams: PersonTeams): ChatRepository {
  const { me, owner, names } = viewer;
  const ids = idsOf(viewer);
  const messageSeen = (message: ChatMessage): ChatMessage => ({ ...message, author: { ...message.author, id: ids.seen(message.author.id) } });
  const isOwn = (id: string): boolean => parseMemberAuthor(id) === null;

  function leaseSeen(lease: NonNullable<ChatThread['lease']>): NonNullable<ChatThread['lease']> {
    const agentId = ids.seen(lease.agentId);
    return { ...lease, agentId, id: isOwn(agentId) ? lease.id : HIDDEN_CLAIM };
  }

  // Only your own agents are joined for you. Where a project is on someone's computer is not for the others.
  function threadSeen<T extends ChatThread>(thread: T): T {
    const agents = thread.agents.map(agent => ({ ...agent, id: ids.seen(agent.id) })).filter(agent => isOwn(agent.id));
    return {
      ...thread, agents, messages: thread.messages.map(messageSeen),
      context: agents.length ? thread.context : { ...NO_CONTEXT },
      lease: thread.lease && leaseSeen(thread.lease),
    };
  }

  // What another person began must not start your agents. You agree to it when you resume it, until you stop it again. Without a chat, claim_task
  // asks for your agreement.
  const asksOf = (threads: ChatThread[]): string[] => threads.filter(thread => !isTerminal(thread.status)
    && (hasChat(thread) ? startedByMember(thread) !== null && !saidToStart(thread.messages) : !thread.agents.length)).map(thread => thread.taskId);
  const sharedSeen = (shared: SharedChats, asks: string[]): SharedChats => ({
    ...shared, asks,
    members: [...shared.members.filter(({ id }) => !isPersonId(id)), ...Object.entries(names).filter(([id]) => id !== me).map(([id, name]) => ({ id, name: name || null, kind: 'person' as const }))],
  });
  const teamOf = (goalId: string, team: Team): Team => me === owner ? team : teams.read(goalId, me);

  return {
    ...chats, workspace,
    mayHoldOthersTasks: async () => true,
    readGoal: async goalId => (await chats.readGoal(goalId)).map(threadSeen),
    readGoalTeam: async goalId => me === owner ? chats.readGoalTeam(goalId) : teams.read(goalId, me),
    readGoalShared: async goalId => sharedSeen(await chats.readGoalShared(goalId), asksOf((await chats.readGoal(goalId)).map(threadSeen))),
    async readPage(goalId, page) {
      const found = await chats.readPage(goalId, page);
      if (!found) return null;
      const threads = found.threads.map(threadSeen);
      // A page has only some messages. The others can say who began it, and whether you agreed.
      const asks: string[] = [];
      for (const { taskId, status } of threads) if (!isTerminal(status) && asksOf([threadSeen(await chats.readThread({ goalId, taskId, deleted: false }))]).length) asks.push(taskId);
      return { ...found, threads, team: teamOf(goalId, found.team), shared: sharedSeen(found.shared, asks) };
    },
    readAll: async () => (await chats.readAll()).map(thread => {
      const { deleted, team, shared } = thread;
      const view = threadSeen(thread);
      return { ...view, deleted, team: teamOf(thread.goalId, team), shared: sharedSeen(shared, asksOf([view])) };
    }),
    readThread: async place => threadSeen(await chats.readThread(place)),
    search: async (text, limit, goalId) => (await chats.search(text, limit, goalId)).map(found => ({ ...found, message: messageSeen(found.message) })),

    change: (goalId, action) => chats.change(goalId, async (threads, earlier, team, shared) => {
      const before = new Map(threads.map(thread => [thread.id, thread]));
      const views = threads.map(threadSeen);
      const seenContexts = new Map(views.map(view => [view.id, JSON.stringify(view.context)]));
      const ownTeam = teamOf(goalId, team);
      const teamBefore = JSON.stringify(ownTeam);
      const result = structuredClone(await action(views, taskId => earlier(taskId).map(messageSeen), ownTeam, sharedSeen(shared, asksOf(views))));

      threads.length = 0;
      for (const view of views) {
        const old = before.get(view.id);
        const mine = view.agents.map(agent => ({ ...agent, id: ids.saved(agent.id) }));
        const known = new Set(old?.agents.map(agent => agent.id));
        const kept = old?.agents.filter(agent => !isOwn(ids.seen(agent.id)) || mine.some(({ id }) => id === agent.id)) ?? [];
        threads.push({
          ...view, agents: [...kept, ...mine.filter(agent => !known.has(agent.id))],
          // Messages that were there stay exactly as they are.
          messages: view.messages.map((message, index) => old?.messages[index] ?? { ...message, author: { ...message.author, id: ids.saved(message.author.id) } }),
          context: old && JSON.stringify(view.context) === seenContexts.get(view.id) ? old.context : view.context,
          lease: view.lease?.id === HIDDEN_CLAIM ? old?.lease ?? null : view.lease && { ...view.lease, agentId: ids.saved(view.lease.agentId) },
        });
      }
      if (me !== owner && JSON.stringify(ownTeam) !== teamBefore) {
        tidyTeam(ownTeam, views, chats.now());
        ownTeam.revision++;
        teams.save(goalId, me, ownTeam);
      }
      return result;
    }),
  };
}

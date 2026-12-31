import type { GoalNode, Workspace } from './types.ts';

export const TEMPLATES = {
    blank: {
        id: 'goal_blank',
        title: 'New Goal',
        completed: false,
        collapsed: false,
        children: []
    },
    webapp: {
        id: 'goal_webapp',
        title: 'Launch a Web App',
        completed: false,
        collapsed: false,
        children: [
            {
                id: 'ms_wa_1',
                title: 'Product & UX Design',
                completed: false,
                collapsed: false,
                children: [
                    { id: 't_wa_1', title: 'Map core user flows', completed: true, collapsed: false, children: [] },
                    { id: 't_wa_2', title: 'Design UI component kit', completed: false, collapsed: false, children: [] }
                ]
            },
            {
                id: 'ms_wa_2',
                title: 'Core Engineering',
                completed: false,
                collapsed: false,
                children: [
                    { id: 't_wa_3', title: 'Set up data model & API', completed: false, collapsed: false, children: [] },
                    { id: 't_wa_4', title: 'Implement key workflows', completed: false, collapsed: false, children: [] }
                ]
            },
            {
                id: 'ms_wa_3',
                title: 'Launch & Feedback',
                completed: false,
                collapsed: false,
                children: [
                    { id: 't_wa_5', title: 'Deploy production build', completed: false, collapsed: false, children: [] }
                ]
            }
        ]
    },
    skill: {
        id: 'goal_skill',
        title: 'Learn a New Skill',
        completed: false,
        collapsed: false,
        children: [
            {
                id: 'ms_sk_1',
                title: 'Core Foundations',
                completed: false,
                collapsed: false,
                children: [
                    { id: 't_sk_1', title: 'Complete introductory guide', completed: false, collapsed: false, children: [] }
                ]
            },
            {
                id: 'ms_sk_2',
                title: 'Deliberate Practice',
                completed: false,
                collapsed: false,
                children: [
                    { id: 't_sk_2', title: 'Build two mini-projects', completed: false, collapsed: false, children: [] }
                ]
            }
        ]
    },
    fitness: {
        id: 'goal_fitness',
        title: 'Fitness & Marathon',
        completed: false,
        collapsed: false,
        children: [
            {
                id: 'ms_ft_1',
                title: 'Base Conditioning',
                completed: false,
                collapsed: false,
                children: [
                    { id: 't_ft_1', title: '3x weekly easy runs', completed: true, collapsed: false, children: [] },
                    { id: 't_ft_2', title: 'Mobility & strength routine', completed: false, collapsed: false, children: [] }
                ]
            },
            {
                id: 'ms_ft_2',
                title: 'Long Run & Taper',
                completed: false,
                collapsed: false,
                children: [
                    { id: 't_ft_3', title: 'Peak long run simulation', completed: false, collapsed: false, children: [] }
                ]
            }
        ]
    }
};

// The goal the app adds by itself the first time it opens, so a new user has something to look
// at. Its tab ID tells it apart from a goal someone made from the same template.
export const SAMPLE_TAB_PREFIX = 'tab_sample_';

function untouched(node: GoalNode, template: GoalNode): boolean {
    const children = node.children ?? [];
    const expected = template.children ?? [];
    return node.title === template.title && Boolean(node.completed) === Boolean(template.completed)
        && !node.notes && !node.deadline && !node.attachments?.length
        && !node.assignee && !node.workers?.length && !node.rules?.length && !node.review && !node.reviewStep && !node.sharedIds
        && children.length === expected.length && children.every((child, i) => untouched(child, expected[i]));
}

// Whether a goal is that sample, and nobody has changed it.
export const isSampleGoal = (id: string, tree: GoalNode): boolean => id.startsWith(SAMPLE_TAB_PREFIX) && untouched(tree, TEMPLATES.webapp);

// Removes that sample goal once real goals are being made, unless someone has changed it.
export function dropSampleGoal(workspace: Pick<Workspace, 'tabs'>): void {
    const index = workspace.tabs.findIndex(tab => isSampleGoal(tab.id, tab.tree));
    if (index >= 0) workspace.tabs.splice(index, 1);
}

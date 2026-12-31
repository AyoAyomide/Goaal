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
    },
    school: {
        id: 'goal_school',
        title: 'School Project Breakdown',
        completed: false,
        collapsed: false,
        children: [
            {
                id: 'ms_sc_1',
                title: 'Plan & Gather Supplies',
                completed: false,
                collapsed: false,
                children: [
                    { id: 't_sc_1', title: 'Pick topic & write 3 key questions', completed: true, collapsed: false, children: [] },
                    { id: 't_sc_2', title: 'Collect materials & sources', completed: false, collapsed: false, children: [] }
                ]
            },
            {
                id: 'ms_sc_2',
                title: 'Build & Present',
                completed: false,
                collapsed: false,
                children: [
                    { id: 't_sc_3', title: 'Draft poster & visual examples', completed: false, collapsed: false, children: [] },
                    { id: 't_sc_4', title: 'Practice 2-minute presentation', completed: false, collapsed: false, children: [] }
                ]
            }
        ]
    },
    family: {
        id: 'goal_family',
        title: 'Family Week & Routines',
        completed: false,
        collapsed: false,
        children: [
            {
                id: 'ms_fm_1',
                title: 'Meals & Groceries',
                completed: false,
                collapsed: false,
                children: [
                    { id: 't_fm_1', title: 'Plan 5 weekday dinners', completed: true, collapsed: false, children: [] },
                    { id: 't_fm_2', title: 'Grocery run & lunchbox prep', completed: false, collapsed: false, children: [] }
                ]
            },
            {
                id: 'ms_fm_2',
                title: 'Routines & Weekend',
                completed: false,
                collapsed: false,
                children: [
                    { id: 't_fm_3', title: 'School & homework checklist', completed: false, collapsed: false, children: [] },
                    { id: 't_fm_4', title: 'Plan Saturday family outing', completed: false, collapsed: false, children: [] }
                ]
            }
        ]
    },
    agents: {
        id: 'goal_agents',
        title: 'Ship with AI Agents',
        completed: false,
        collapsed: false,
        children: [
            {
                id: 'ms_ag_1',
                title: 'Spec & Guardrails',
                completed: false,
                collapsed: false,
                children: [
                    { id: 't_ag_1', title: 'Define scope & add task rules', completed: true, collapsed: false, children: [] },
                    { id: 't_ag_2', title: 'Connect Claude, Cursor, or Codex', completed: false, collapsed: false, children: [] }
                ]
            },
            {
                id: 'ms_ag_2',
                title: 'Build, Verify & Review',
                completed: false,
                collapsed: false,
                children: [
                    { id: 't_ag_3', title: 'Implement changes & run test suite', completed: false, collapsed: false, children: [] },
                    { id: 't_ag_4', title: 'Human Review & release', completed: false, collapsed: false, children: [] }
                ]
            }
        ]
    },
    sprint: {
        id: 'goal_sprint',
        title: 'Team Sprint',
        completed: false,
        collapsed: false,
        children: [
            {
                id: 'ms_sp_1',
                title: 'Sprint Priorities',
                completed: false,
                collapsed: false,
                children: [
                    { id: 't_sp_1', title: 'Assign owners & clear blockers', completed: true, collapsed: false, children: [] },
                    { id: 't_sp_2', title: 'Ship core milestone tasks', completed: false, collapsed: false, children: [] }
                ]
            },
            {
                id: 'ms_sp_2',
                title: 'Review & Demo',
                completed: false,
                collapsed: false,
                children: [
                    { id: 't_sp_3', title: 'QA check & stakeholder demo', completed: false, collapsed: false, children: [] }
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

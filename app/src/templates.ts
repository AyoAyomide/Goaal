export const TEMPLATES = {
    blank: {
        id: 'goal_blank',
        title: 'New Goal',
        completed: false,
        collapsed: false,
        children: [
            {
                id: 'ms_blank_1',
                title: 'Milestone 1: Plan & Scope',
                completed: false,
                collapsed: false,
                children: [
                    { id: 't_blank_1', title: 'Define success criteria', completed: false, collapsed: false, children: [] }
                ]
            },
            {
                id: 'ms_blank_2',
                title: 'Milestone 2: Execute & Review',
                completed: false,
                collapsed: false,
                children: []
            }
        ]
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

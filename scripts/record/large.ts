// A very large workspace, the same every time: 40 goals with 490 tasks each. Goaal
// takes 20,000 tasks at most, goals included.
import type { Json } from './scenario.ts';

export function largeWorkspace(goals = 40, tasks = 490): Json {
  const words = ['call', 'write', 'boxes', 'plan', 'test', 'blue', 'release', 'é', '日本語', 'review'];
  let state = 7;
  const random = (below: number): number => (state = (state * 1103515245 + 12345) % 2147483648) % below;
  const title = (): string => Array.from({ length: 3 + random(6) }, () => words[random(words.length)]).join(' ');
  return {
    version: 1,
    workspace: {
      tabs: Array.from({ length: goals }, (_, goal) => {
        const nodes = Array.from({ length: tasks }, (_, index) => ({
          id: `node_${goal}_${index}`, title: `${title()} ${index}`, completed: random(3) === 0, collapsed: random(9) === 0, deadline: null as string | null, children: [] as Json[],
          ...(random(2) ? { notes: `${title()}\n- [${random(2) ? 'x' : ' '}] ${title()}\n\n${title().repeat(8)}` } : {}),
        }));
        const root = { id: `node_${goal}_root`, title: `Goal ${goal}: ${title()}`, completed: false, collapsed: false, deadline: null, children: [] as Json[] };
        nodes.forEach((node, index) => (index < 5 ? root : nodes[Math.floor((index - 5) / 4)]).children.push(node));
        return { id: `tab_${goal}`, tree: root };
      }),
    },
  };
}

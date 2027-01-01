// A small picture of a goal map, for the overview: the first levels of the tree, with a few tasks each. It is not the
// real layout, which would be slow for many large goals and too small to see.
import type { AppNode } from './model.ts';

const MOST = [1, 4, 3];
const [WIDTH, HEIGHT, GAP_X, GAP_Y] = [44, 26, 10, 22];
// A goal with few tasks keeps its cards small, with space around them.
const [MIN_WIDTH, MIN_HEIGHT, EDGE] = [236, 148, 20];

export interface PreviewCard { x: number; y: number; progress: number }
export interface GoalPreview { viewBox: string; cards: PreviewCard[]; lines: { path: string; isDone: boolean }[]; width: number; height: number }

export function goalPreview(tree: AppNode): GoalPreview {
  const cards: PreviewCard[] = [];
  const lines: GoalPreview['lines'] = [];
  let next = 0;
  let depth = 0;
  const place = (node: AppNode, level: number): PreviewCard => {
    depth = Math.max(depth, level);
    const below = (node.children ?? []).slice(0, MOST[level + 1] ?? 0).map(child => place(child, level + 1));
    const x = below.length ? (below[0]!.x + below.at(-1)!.x) / 2 : next;
    if (!below.length) next += WIDTH + GAP_X;
    const card = { x, y: level * (HEIGHT + GAP_Y), progress: node._progress ?? 0 };
    for (const child of below) {
      const [fromX, fromY, toX, toY] = [x + WIDTH / 2, card.y + HEIGHT, child.x + WIDTH / 2, child.y];
      const half = (fromY + toY) / 2;
      lines.push({ path: `M${fromX} ${fromY}C${fromX} ${half} ${toX} ${half} ${toX} ${toY}`, isDone: child.progress === 100 });
    }
    cards.push(card);
    return card;
  };
  place(tree, 0);
  const inner = { width: next - GAP_X, height: depth * (HEIGHT + GAP_Y) + HEIGHT };
  const width = Math.max(MIN_WIDTH, inner.width + 2 * EDGE);
  const height = Math.max(MIN_HEIGHT, inner.height + 2 * EDGE);
  return { viewBox: `${(inner.width - width) / 2} ${(inner.height - height) / 2} ${width} ${height}`, cards, lines, width: WIDTH, height: HEIGHT };
}

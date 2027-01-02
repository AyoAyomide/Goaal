// Curated popular playbooks served by Goaal's hosted server (https://api.goaal.app/api/playbooks/popular)
// and kept as an offline fallback in @goaal/server.
export const HOSTED_POPULAR_PLAYBOOKS_URL = 'https://api.goaal.app/api/playbooks/popular';
export const POPULAR_TAB_PREFIX = 'tab_popular_';

const SLUG = /^[a-z0-9][a-z0-9-]{0,47}$/;
const MAX_PLAYBOOKS = 100;
const MAX_STEPS = 50;
const MAX_RULES = 20;
const MAX_TITLE = 120;
const MAX_SUMMARY = 240;
const MAX_NOTES = 4000;
const MAX_RULE_TEXT = 500;

export interface PopularPlaybookStep {
  title: string;
  notes?: string;
  rules?: string[];
}

export interface PopularPlaybook {
  id: string;
  title: string;
  category: string;
  summary: string;
  notes?: string;
  rules?: string[];
  steps: PopularPlaybookStep[];
}

export const popularTabId = (id: string): string => `${POPULAR_TAB_PREFIX}${id}`;

const trimText = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
};

const parseRules = (value: unknown): string[] | undefined | null => {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_RULES) return null;
  const out: string[] = [];
  for (const item of value) {
    const text = trimText(item, MAX_RULE_TEXT);
    if (!text) return null;
    out.push(text);
  }
  return out.length ? out : undefined;
};

// Strictly validates a catalog fetched from a remote server before passing it to the app.
export function parsePopularPlaybooks(value: unknown): PopularPlaybook[] | null {
  if (!Array.isArray(value) || !value.length || value.length > MAX_PLAYBOOKS) return null;
  const seen = new Set<string>();
  const out: PopularPlaybook[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') return null;
    const item = raw as Record<string, unknown>;
    const id = typeof item.id === 'string' && SLUG.test(item.id) ? item.id : null;
    const title = trimText(item.title, MAX_TITLE);
    const category = trimText(item.category, 40);
    const summary = trimText(item.summary, MAX_SUMMARY);
    const notes = item.notes === undefined ? undefined : trimText(item.notes, MAX_NOTES);
    const rules = parseRules(item.rules);
    if (!id || seen.has(id) || !title || !category || !summary || notes === null || rules === null) return null;
    if (!Array.isArray(item.steps) || !item.steps.length || item.steps.length > MAX_STEPS) return null;

    const steps: PopularPlaybookStep[] = [];
    for (const rawStep of item.steps) {
      if (!rawStep || typeof rawStep !== 'object') return null;
      const step = rawStep as Record<string, unknown>;
      const stepTitle = trimText(step.title, MAX_TITLE);
      const stepNotes = step.notes === undefined ? undefined : trimText(step.notes, MAX_NOTES);
      const stepRules = parseRules(step.rules);
      if (!stepTitle || stepNotes === null || stepRules === null) return null;
      steps.push({
        title: stepTitle,
        ...(stepNotes ? { notes: stepNotes } : {}),
        ...(stepRules ? { rules: stepRules } : {}),
      });
    }

    seen.add(id);
    out.push({
      id,
      title,
      category,
      summary,
      ...(notes ? { notes } : {}),
      ...(rules ? { rules } : {}),
      steps,
    });
  }
  return out;
}

export const POPULAR_PLAYBOOKS: PopularPlaybook[] = [
  {
    id: 'bug-fix',
    title: 'Bug Fix',
    category: 'Engineering',
    summary: 'Reproduce the failure, add a regression test, fix the root cause, and verify.',
    rules: ['Reproduce the bug before editing and verify with a regression test'],
    steps: [
      { title: 'Reproduce and capture logs', notes: 'Confirm exact reproduction steps, inputs, and error output.' },
      { title: 'Write failing regression test', notes: 'Lock in the failure so it cannot come back silently.' },
      { title: 'Fix root cause', notes: 'Address the underlying bug rather than patching symptoms.' },
      { title: 'Run full test suite', notes: 'Confirm regression test and existing tests all pass.' },
    ],
  },
  {
    id: 'code-review',
    title: 'Code Review',
    category: 'Engineering',
    summary: 'Check correctness, edge cases, tests, and diff hygiene before merging.',
    rules: ['No debug logs, dead code, or unrelated edits left in the diff'],
    steps: [
      { title: 'Check edge cases and errors', notes: 'Verify empty states, boundaries, and failure paths.' },
      { title: 'Verify test coverage', notes: 'Confirm new and changed behavior is exercised by tests.' },
      { title: 'Inspect security and perf', notes: 'Look for injection risks, leaks, and unnecessary work.' },
      { title: 'Confirm clean minimal diff', notes: 'Make sure every changed line belongs to the task.' },
    ],
  },
  {
    id: 'release-ship',
    title: 'Release Checklist',
    category: 'Release',
    summary: 'Verify builds, tests, changelog, and a live smoke check before shipping.',
    rules: ['All checks, typecheck, and build artifacts must pass before publishing'],
    steps: [
      { title: 'Update version and changelog', notes: 'Document user-facing changes and breaking notes.' },
      { title: 'Run typecheck and tests', notes: 'Run unit, integration, and end-to-end suites.' },
      { title: 'Verify production build', notes: 'Confirm clean bundle output with no warnings.' },
      { title: 'Smoke-test live deploy', notes: 'Verify the critical path right after deployment.' },
    ],
  },
  {
    id: 'feature-spec',
    title: 'Feature Spec',
    category: 'Product',
    summary: 'Align on user problem, scope, acceptance criteria, and edge cases before building.',
    rules: ['Every acceptance criterion must be concrete and testable'],
    steps: [
      { title: 'Define user problem', notes: 'Write one clear paragraph on who benefits and why now.' },
      { title: 'List acceptance criteria', notes: 'Specify exact expected behaviors and non-goals.' },
      { title: 'Map edge cases and risks', notes: 'Cover offline, empty, permission, and migration paths.' },
      { title: 'Confirm scope sign-off', notes: 'Keep v1 focused before starting implementation.' },
    ],
  },
  {
    id: 'security-check',
    title: 'Security Check',
    category: 'Quality',
    summary: 'Audit input validation, auth boundaries, secrets, and dependencies.',
    rules: ['No hardcoded secrets, unsafe queries, or unvalidated user input'],
    steps: [
      { title: 'Validate inputs and outputs', notes: 'Check schema bounds, encoding, and injection surfaces.' },
      { title: 'Verify auth and permissions', notes: 'Ensure every route enforces identity and ownership.' },
      { title: 'Scan for leaked secrets', notes: 'Check code, git diff, env templates, and logs.' },
      { title: 'Check dependency advisories', notes: 'Review new packages and known vulnerability alerts.' },
    ],
  },
  {
    id: 'ui-polish',
    title: 'UI Polish',
    category: 'Design',
    summary: 'Check layout responsiveness, light/dark contrast, keyboard navigation, and states.',
    rules: ['Verify layout in both light and dark themes on mobile and desktop'],
    steps: [
      { title: 'Check mobile and desktop', notes: 'Test narrow viewports for overflow, wrapping, and spacing.' },
      { title: 'Verify dark and light mode', notes: 'Check borders, muted text, and focus ring contrast.' },
      { title: 'Test keyboard and focus', notes: 'Confirm Tab order, Escape handling, and ARIA labels.' },
      { title: 'Review loading and empty states', notes: 'Ensure smooth transitions and clear error feedback.' },
    ],
  },
  {
    id: 'seo-launch',
    title: 'SEO & Launch',
    category: 'Growth',
    summary: 'Verify metadata, OpenGraph tags, structured data, sitemap, and page speed.',
    rules: ['Every public page must have a unique title, description, and canonical URL'],
    steps: [
      { title: 'Check title and meta tags', notes: 'Confirm title, description, and OpenGraph social card.' },
      { title: 'Verify canonical and sitemap', notes: 'Ensure clean URLs, robots.txt, and sitemap entries.' },
      { title: 'Validate structured data', notes: 'Check JSON-LD schema matches visible page content.' },
      { title: 'Check performance vitals', notes: 'Review LCP, CLS, image sizes, and mobile usability.' },
    ],
  },
  {
    id: '3d-export',
    title: '3D Asset Export',
    category: 'Creative',
    summary: 'Verify scale, pivot, UVs, materials, and clean export for game or web engines.',
    rules: ['Use real-world meters and apply all transforms before exporting'],
    steps: [
      { title: 'Check scale and units', notes: 'Verify real-world dimensions in meters and applied scale.' },
      { title: 'Verify pivot and origin', notes: 'Place object origin cleanly and freeze rotation/location.' },
      { title: 'Inspect UVs and textures', notes: 'Check seam placement, texel density, and packed textures.' },
      { title: 'Test exported asset', notes: 'Re-import GLB/FBX in target engine to verify normals and materials.' },
    ],
  },
];

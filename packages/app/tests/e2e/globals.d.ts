// Globals the browser tests read inside page.evaluate(). The app declares
// window.GoalOrganogramAgent itself in packages/app/src/app/agent.ts; importing it here brings that
// declaration into the test type-check.
import type {} from '../../src/app/agent.ts';

declare global {
  interface Window {
    // Set by a Markdown/script attachment only if it were wrongly executed.
    executed?: boolean;
    // preview.spec.ts: the /api/events stream and the ticks it delivered.
    goaalEvents: EventSource;
    goaalTicks: { file: string; change: 'created' | 'updated' | 'deleted' }[];
  }
}

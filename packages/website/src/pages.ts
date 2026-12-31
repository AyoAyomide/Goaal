// The website's pages, as HTML. The text is English; public/brand/lang/ has the translations. build.ts writes them to dist/.
import { AGENT_LOGOS } from './agent-icons.ts';

// The website, and the app that it opens.
export const SITE = 'https://www.goaal.app';
export const APP = 'https://goaal.app';
const VERSION = '2.3.0';
const REPO = 'https://github.com/AyoAyomide/Goaal';

const LOGO_SVG = `<svg width="28" height="28" viewBox="0 0 512 512" aria-hidden="true"><rect width="512" height="512" rx="116" fill="#059669"/><path d="M256 196 L256 226 C256 268 156 260 156 322 M256 226 C256 268 356 260 356 322" fill="none" stroke="#ffffff" stroke-width="24" stroke-linecap="round" stroke-linejoin="round"/><circle cx="256" cy="150" r="46" fill="#ffffff"/><circle cx="156" cy="360" r="42" fill="#fcd34d"/><circle cx="356" cy="360" r="42" fill="#6ee7b7"/></svg>`;

const GITHUB_SVG = `<svg class="ui-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5a12 12 0 0 0-3.79 23.39c.6.11.82-.26.82-.58v-2.03c-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.09-.75.08-.74.08-.74 1.2.09 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.5.99.11-.78.42-1.3.76-1.6-2.66-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.17 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.65.24 2.87.12 3.17.77.84 1.24 1.91 1.24 3.22 0 4.61-2.81 5.63-5.49 5.92.43.37.82 1.1.82 2.22v3.29c0 .32.22.7.83.58A12 12 0 0 0 12 .5z"/></svg>`;

const THEME_SVG = `<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`;

const GLOBE_SVG = `<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`;

export const SITE_LOCALES = [
  { code: 'en', label: 'English', og: 'en_US' },
  { code: 'es', label: 'Español', og: 'es_ES' },
  { code: 'zh-CN', label: '简体中文', og: 'zh_CN' },
  { code: 'de', label: 'Deutsch', og: 'de_DE' },
  { code: 'fr', label: 'Français', og: 'fr_FR' },
  { code: 'pt-BR', label: 'Português (Brasil)', og: 'pt_BR' },
  { code: 'ja', label: '日本語', og: 'ja_JP' },
  { code: 'ko', label: '한국어', og: 'ko_KR' },
  { code: 'hi', label: 'हिन्दी', og: 'hi_IN' },
  { code: 'ar', label: 'العربية', og: 'ar_AR' },
  { code: 'id', label: 'Bahasa Indonesia', og: 'id_ID' },
  { code: 'ru', label: 'Русский', og: 'ru_RU' },
  { code: 'it', label: 'Italiano', og: 'it_IT' },
  { code: 'tr', label: 'Türkçe', og: 'tr_TR' },
] as const;

const MENU_SVG = `<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>`;

const CHECK_ICON = `<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;

const ALERT_ICON = `<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>`;

const LOCK_ICON = `<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;

const LIST_ICON = `<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="m9 12 2 2 4-4"/></svg>`;

const miniTreeSvg = (accent: string) => `<svg class="tpl-card-svg" viewBox="0 0 100 68" fill="none" aria-hidden="true"><path d="M50 18 C50 30 22 24 22 38 M50 18 C50 30 78 24 78 38 M22 50 L22 56 M78 50 L78 56" stroke="var(--connector-color)" stroke-width="1.5" stroke-linecap="round"/><rect x="34" y="4" width="32" height="14" rx="4" fill="${accent}" fill-opacity="0.22" stroke="${accent}" stroke-opacity="0.65"/><rect x="6" y="38" width="32" height="12" rx="4" fill="var(--surface-elevated)" stroke="var(--border-strong)"/><rect x="62" y="38" width="32" height="12" rx="4" fill="var(--surface-elevated)" stroke="var(--border-strong)"/><rect x="6" y="54" width="14" height="8" rx="3" fill="var(--surface-elevated)" stroke="var(--border-subtle)"/><rect x="24" y="54" width="14" height="8" rx="3" fill="var(--surface-elevated)" stroke="var(--border-subtle)"/><rect x="62" y="54" width="14" height="8" rx="3" fill="var(--surface-elevated)" stroke="var(--border-subtle)"/><rect x="80" y="54" width="14" height="8" rx="3" fill="var(--surface-elevated)" stroke="var(--border-subtle)"/></svg>`;

const NC_CHECK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;
const NC_EYE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`;
const NC_PLUS = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`;
const NC_CLIP = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>`;
const NC_CAL = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>`;
const NC_CHECKS = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 17 2 2 4-4M3 7l2 2 4-4M13 6h8M13 12h8M13 18h8"/></svg>`;
const DOCK_MINUS = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3M8 11h6"/></svg>`;
const DOCK_PLUS = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3M11 8v6M8 11h6"/></svg>`;
const DOCK_FIT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>`;
const DOCK_CHAT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/></svg>`;

let agentIconSeq = 0;
function getAgentAvatarSvg(agentName: string, wrapperClass = 'gcard-agent'): string {
  const found = AGENT_LOGOS.find((item) => item.name === agentName);
  if (!found) return '';
  const uid = `ag${++agentIconSeq}`;
  let svg = found.svg.replace('class="stack-logo"', '');
  const ids = [...new Set([...svg.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]))];
  for (const id of ids) {
    svg = svg.replaceAll(`id="${id}"`, `id="${uid}-${id}"`).replaceAll(`url(#${id})`, `url(#${uid}-${id})`);
  }
  return `<span class="${wrapperClass}" title="${agentName}" aria-label="${agentName}" translate="no">${svg}</span>`;
}

interface BoardNodeSpec {
  title: string;
  shortId: string;
  pct: number;
  done?: boolean;
  review?: boolean;
  agent?: string;
  checks?: string;
  files?: number;
  workText?: string;
}

interface BoardSpec {
  root: { title: string; shortId: string; pct: number };
  children: [BoardNodeSpec, BoardNodeSpec, BoardNodeSpec];
  interactive?: boolean;
  showDock?: boolean;
  connectorAccent?: string;
}

function renderGoaalBoard(spec: BoardSpec): string {
  const accent = spec.connectorAccent ?? 'var(--accent-primary)';
  const rootDone = spec.root.pct === 100;
  const rootHtml = `
    <div class="gcard gcard--root"${spec.interactive ? ' data-root-card' : ''} data-done="${rootDone}">
      <div class="gcard-top">
        <span class="gcard-badge">MAIN GOAL</span>
        <div class="gcard-actions" aria-hidden="true">
          <span class="gcard-act">${NC_CAL}</span>
          <span class="gcard-act${rootDone ? ' is-done' : ''}"${spec.interactive ? ' data-root-check' : ''}>${NC_CHECK}</span>
          <span class="gcard-act">${NC_PLUS}</span>
          <span class="gcard-act">${NC_CLIP}</span>
        </div>
      </div>
      <div class="gcard-title">${spec.root.title}</div>
      <div class="gcard-bottom">
        <div class="gcard-meta">
          <span class="gcard-id" translate="no">${spec.root.shortId}</span>
          <span class="gcard-right">
            <span class="gcard-pct"${spec.interactive ? ' data-map-progress' : ''}>${spec.root.pct}%</span>
          </span>
        </div>
        <div class="gcard-bar"><span class="gcard-bar-fill"${spec.interactive ? ' data-map-bar' : ''} style="width: ${spec.root.pct}%;"></span></div>
      </div>
    </div>`;

  const stateOf = (child: BoardNodeSpec): 'done' | 'working' | 'pending' =>
    child.done || child.pct === 100 ? 'done' : child.review || child.workText || child.pct > 0 ? 'working' : 'pending';
  const branchStates = spec.children.map(stateOf);

  const connectorsHtml = `
    <svg class="board-connectors" viewBox="0 0 600 44" preserveAspectRatio="none" aria-hidden="true">
      <path d="M300 0 C300 24 100 14 100 44" fill="none" stroke="var(--board-connector)" stroke-width="2" stroke-linecap="round" data-branch-state="${branchStates[0]}"${spec.interactive ? ' pathLength="100" data-branch="0"' : ''}/>
      <path d="M300 0 L300 44" fill="none" stroke="var(--board-connector)" stroke-width="2" stroke-linecap="round" data-branch-state="${branchStates[1]}"${spec.interactive ? ' pathLength="100" data-branch="1"' : ''}/>
      <path d="M300 0 C300 24 500 14 500 44" fill="none" stroke="var(--board-connector)" stroke-width="2" stroke-linecap="round" data-branch-state="${branchStates[2]}"${spec.interactive ? ' pathLength="100" data-branch="2"' : ''}/>
    </svg>`;

  const childCardsHtml = spec.children
    .map((child, idx) => {
      const st = branchStates[idx];
      const tag = spec.interactive ? 'button' : 'div';
      const attrs = spec.interactive
        ? `type="button" class="gcard gcard--milestone tree-node-btn" data-node-idx="${idx}" data-state="${st}" data-done="${Boolean(child.done)}" aria-pressed="${Boolean(child.done)}"`
        : `class="gcard gcard--milestone" data-state="${st}" data-done="${Boolean(child.done)}"`;
      const checkCls = child.done ? ' is-done' : child.review ? ' is-review' : '';
      const checkGlyph = child.review ? NC_EYE : NC_CHECK;
      const agentHtml = child.agent ? getAgentAvatarSvg(child.agent) : '';
      const totalChecks = child.checks ? child.checks.split('/')[1] || '' : '';
      const checksHtml = child.checks
        ? `<span class="gcard-checks">${NC_CHECKS}<span${spec.interactive ? ` data-card-checks data-total="${totalChecks}"` : ''}>${child.checks}</span></span>`
        : '';
      const filesHtml = child.files ? `<span>${child.files} file${child.files === 1 ? '' : 's'}</span>` : '';
      const workHtml = spec.interactive || child.workText
        ? `<div class="gcard-work"${spec.interactive ? ' data-card-work' : ''}${child.workText ? '' : ' hidden'}><span class="gcard-work-dot${child.review ? ' is-review' : ''}" aria-hidden="true"></span><span${spec.interactive ? ' data-card-work-text' : ''}>${child.workText ?? ''}</span></div>`
        : '';

      return `
        <${tag} ${attrs}>
          <div class="gcard-top">
            <span class="gcard-badge">MILESTONE</span>
            <div class="gcard-actions" aria-hidden="true">
              <span class="gcard-act${checkCls}"${spec.interactive ? ' data-card-check' : ''}>${checkGlyph}</span>
              <span class="gcard-act">${NC_PLUS}</span>
              <span class="gcard-act">${NC_CLIP}</span>
            </div>
          </div>
          <div class="gcard-title">${child.title}</div>
          ${workHtml}
          <div class="gcard-bottom">
            <div class="gcard-meta">
              <span class="gcard-id" translate="no">${child.shortId}</span>
              <span class="gcard-right">
                ${agentHtml}
                ${filesHtml}
                ${checksHtml}
                <span class="gcard-pct"${spec.interactive ? ' data-card-pct' : ''}>${child.pct}%</span>
              </span>
            </div>
            <div class="gcard-bar"><span class="gcard-bar-fill"${spec.interactive ? ' data-card-bar' : ''} style="width: ${child.pct}%;"></span></div>
          </div>
        </${tag}>`;
    })
    .join('');

  const dockHtml = spec.showDock
    ? `
    <div class="gmap-dock-row"${spec.interactive ? ' data-dock' : ''} aria-hidden="true">
      <div class="gmap-dock">
        ${DOCK_MINUS}
        <span>100%</span>
        ${DOCK_PLUS}
        <span class="gmap-dock-sep"></span>
        ${DOCK_FIT}
        <span class="gmap-dock-sep"></span>
        ${DOCK_CHAT}
      </div>
    </div>`
    : '';

  return `${rootHtml}${connectorsHtml}<div class="board-children">${childCardsHtml}</div>${dockHtml}`;
}

interface PageOptions {
  path: string;
  title: string;
  description: string;
  activeNav?: 'overview' | 'templates' | 'agents' | 'install';
  jsonLd?: string;
  body: string;
}

function layout(opts: PageOptions): string {
  const canonical = `${SITE}${opts.path}`;
  const hreflangs = [
    `<link rel="alternate" hreflang="x-default" href="${canonical}">`,
    ...SITE_LOCALES.map((loc) => {
      const href = loc.code === 'en' ? canonical : `${SITE}/${loc.code}${opts.path}`;
      return `<link rel="alternate" hreflang="${loc.code}" href="${href}">`;
    }),
  ].join('\n    ');
  const navItem = (href: string, label: string, key: PageOptions['activeNav']) =>
    `<a href="${href}"${opts.activeNav === key ? ' aria-current="page"' : ''}>${label}</a>`;

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${opts.title}</title>
    <meta name="description" content="${opts.description}">
    <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1">
    <link rel="canonical" href="${canonical}">
    ${hreflangs}
    <meta name="theme-color" content="#059669">
    <meta property="og:type" content="website">
    <meta property="og:site_name" content="Goaal">
    <meta property="og:locale" content="en_US">
    <meta property="og:url" content="${canonical}">
    <meta property="og:title" content="${opts.title}">
    <meta property="og:description" content="${opts.description}">
    <meta property="og:image" content="${SITE}/social-card.png">
    <meta property="og:image:width" content="1280">
    <meta property="og:image:height" content="640">
    <meta property="og:image:alt" content="Goaal visual goal and task board for you, your team, and your AI agents">
    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:title" content="${opts.title}">
    <meta name="twitter:description" content="${opts.description}">
    <meta name="twitter:image" content="${SITE}/social-card.png">
    <meta name="twitter:image:alt" content="Goaal visual goal and task board for you, your team, and your AI agents">
    <link rel="icon" type="image/svg+xml" href="/icons/icon.svg">
    <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
    <link rel="alternate" type="text/plain" title="Goaal for AI agents" href="/llms.txt">
    <link rel="preload" href="/brand/fonts/plus-jakarta-sans-latin-700-normal.woff2" as="font" type="font/woff2" crossorigin>
    <link rel="preload" href="/brand/fonts/inter-latin-400-normal.woff2" as="font" type="font/woff2" crossorigin>
    <script src="/theme.js"></script>
    <link rel="stylesheet" href="/brand/tokens.css">
    <link rel="stylesheet" href="/brand/site.css">
    ${opts.jsonLd ? `<script type="application/ld+json">\n${opts.jsonLd}\n    </script>` : ''}
  </head>
  <body>
    <a class="skip-link" href="#main-content">Skip to main content</a>

    <header class="site-nav">
      <div class="container site-nav-inner">
        <a class="brand-link" href="/">
          ${LOGO_SVG}
          <span translate="no">Goaal</span>
        </a>

        <div class="nav-actions">
          <a class="icon-btn" href="${REPO}" target="_blank" rel="noopener noreferrer" aria-label="GitHub" title="GitHub" translate="no">
            ${GITHUB_SVG}
          </a>
          <button type="button" class="icon-btn" data-theme-toggle aria-label="Toggle color theme" title="Toggle color theme" aria-pressed="false">
            ${THEME_SVG}
          </button>
          <div class="locale-picker" data-locale-picker>
            <button type="button" class="icon-btn" data-locale-toggle aria-label="Language" title="Language" aria-haspopup="menu" aria-expanded="false">
              ${GLOBE_SVG}
            </button>
            <div class="locale-menu" data-locale-menu role="menu" aria-label="Choose language" hidden>
              ${SITE_LOCALES.map((loc) => `<button type="button" class="locale-option" role="menuitemradio" aria-checked="false" data-locale-code="${loc.code}" lang="${loc.code}" translate="no">${loc.label}</button>`).join('\n              ')}
            </div>
          </div>
          <span data-account-slot hidden></span>
          <a class="btn btn-ink btn-sm" href="${APP}/">Open App</a>
        </div>
      </div>
    </header>

    <main id="main-content">
${opts.body}
    </main>

    <footer class="site-footer">
      <div class="container">
        <div class="footer-top">
          <a class="brand-link" href="/">
            ${LOGO_SVG}
            <span translate="no">Goaal</span>
          </a>
          <nav class="footer-links" aria-label="Footer navigation">
            <a href="/templates/">Templates</a>
            <a href="/agents/">AI Agents</a>
            <a href="/install/">Install</a>
            <a href="/privacy/">Privacy</a>
            <a href="/terms/">Terms</a>
            <button type="button" data-open-cookies>Cookie Preferences</button>
          </nav>
        </div>

        <div class="footer-bottom">
          <span>&copy; 2026 Goaal &middot; Open source under MIT</span>
          <div class="footer-meta">
            <a href="${REPO}/blob/main/CHANGELOG.md" target="_blank" rel="noopener noreferrer">v${VERSION}</a>
            <a href="/llms.txt" translate="no">llms.txt</a>
          </div>
        </div>
      </div>
    </footer>

    <div id="cookie-modal" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="cookie-modal-title" hidden>
      <div class="modal-card">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 16px;">
          <h2 id="cookie-modal-title" style="font-size: 18px;">Cookie &amp; storage preferences</h2>
          <button type="button" class="icon-btn" data-cookie-close aria-label="Close cookie preferences">&times;</button>
        </div>
        <p style="margin-top: 12px; font-size: 14px;">
          Goaal sets zero advertising or tracking cookies. We only use strictly necessary browser storage so your workspace, theme, and language work reliably.
        </p>

        <div class="cookie-row" style="margin-top: 16px;">
          <div>
            <strong>Strictly necessary storage</strong>
            <p style="font-size: 13px; margin-top: 4px;">Theme preference (<code>goal_organogram_theme</code>), language (<code>goaal_locale</code>), and your guest workspace token if you use online mode.</p>
          </div>
          <span class="tag tag-mint">Active</span>
        </div>

        <div class="cookie-row">
          <div>
            <label for="cookie-analytics-toggle"><strong>Optional product analytics</strong></label>
            <p style="font-size: 13px; margin-top: 4px;">Off by default. If privacy-respecting aggregate analytics are ever added, they remain opt-in.</p>
          </div>
          <input id="cookie-analytics-toggle" type="checkbox" style="width: 18px; height: 18px; accent-color: var(--goaal-indigo);">
        </div>

        <div class="modal-actions">
          <button type="button" class="btn btn-secondary btn-sm" data-cookie-reject>Reject non-essential</button>
          <button type="button" class="btn btn-secondary btn-sm" data-cookie-save>Save preferences</button>
          <button type="button" class="btn btn-primary btn-sm" data-cookie-accept>Accept all</button>
        </div>
      </div>
    </div>

    <script src="/brand/lang.js" defer></script>
    <script src="/brand/site.js" defer></script>
  </body>
</html>
`;
}

/* --------------------------------------------------------------------------
   1. The landing page
   -------------------------------------------------------------------------- */
const breadcrumbJsonLd = (name: string, path: string) => ({
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'Goaal', item: `${SITE}/` },
    { '@type': 'ListItem', position: 2, name, item: `${SITE}${path}` },
  ],
});

const overviewJsonLd = JSON.stringify([
  {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    '@id': `${SITE}/#organization`,
    name: 'Goaal',
    url: `${SITE}/`,
    logo: `${SITE}/icons/icon-512.png`,
    sameAs: [REPO],
  },
  {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${SITE}/#website`,
    name: 'Goaal',
    url: `${SITE}/`,
    publisher: { '@id': `${SITE}/#organization` },
  },
  {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    '@id': `${SITE}/#app`,
    name: 'Goaal',
    description: 'Turn big goals into visual task maps for you, your team, and AI agents like Claude, ChatGPT, Gemini, and Codex. Free, open-source, local-first or online.',
    url: `${SITE}/`,
    downloadUrl: `${SITE}/install/`,
    image: `${SITE}/social-card.png`,
    screenshot: `${SITE}/social-card.png`,
    applicationCategory: 'ProductivityApplication',
    applicationSubCategory: 'ProjectManagementApplication',
    operatingSystem: 'Web, macOS, Windows, Linux',
    softwareVersion: VERSION,
    featureList: [
      'Visual goal and task maps with automatic progress tracking',
      'Model Context Protocol (MCP) server for ChatGPT, Claude, Gemini, Grok, and Codex',
      'Task rules, checklists, notes, file attachments, and multi-agent task chats',
      'Local-first storage in ~/.goaal/ with automatic backups',
      'End-to-end encrypted goal sharing with private share codes',
    ],
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    license: 'https://opensource.org/licenses/MIT',
    codeRepository: REPO,
    sameAs: [REPO],
    publisher: { '@id': `${SITE}/#organization` },
  },
  {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: [
      {
        '@type': 'Question',
        name: 'Do I need an account to use Goaal?',
        acceptedAnswer: {
          '@type': 'Answer',
          text: 'No. You can start right away in your browser without signing up, or install Goaal on your own computer. Optional accounts are planned later if you want automatic cloud backup and sync across devices.',
        },
      },
      {
        '@type': 'Question',
        name: 'Where are my goals saved, and can I delete them?',
        acceptedAnswer: {
          '@type': 'Answer',
          text: 'If you install Goaal on your computer, your goals stay privately on your device unless you choose to share them. Online guest goals let you start in seconds, clear automatically after 30 days of inactivity, and can be deleted anytime from Guest -> Delete my goals now.',
        },
      },
      {
        '@type': 'Question',
        name: 'Which AI assistants work with Goaal?',
        acceptedAnswer: {
          '@type': 'Answer',
          text: 'Claude, ChatGPT, Gemini, Grok, Kimi, Mistral, Perplexity, Manus, Muse, Claude Code, Codex, Grok Build, Windsurf, GitHub Copilot, Hermes, OpenClaw, and any other AI assistant that supports connecting to external tools.',
        },
      },
      {
        '@type': 'Question',
        name: 'How does private sharing work?',
        acceptedAnswer: {
          '@type': 'Answer',
          text: 'When you share a goal from your computer, Goaal locks your tasks, notes, files, and messages on your device before sending them. The unlock code stays inside your private share link, so only people you invite can read it.',
        },
      },
      {
        '@type': 'Question',
        name: 'Is Goaal free, and what is Goaal+?',
        acceptedAnswer: {
          '@type': 'Answer',
          text: 'Goaal is free to start, and its core app is open source. Later, we plan to offer optional accounts and a paid Goaal+ plan for extra cloud storage, automatic cloud backups, and effortless syncing across all your devices.',
        },
      },
    ],
  },
], null, 2);

const templatesJsonLd = JSON.stringify([
  breadcrumbJsonLd('Templates', '/templates/'),
  {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: 'Goal & Task Board Templates for Teams & AI',
    url: `${SITE}/templates/`,
    description: 'Open free 1-click goal map templates for families, school projects, 90-day fitness, side projects, team sprints, and AI coding agents.',
    mainEntity: {
      '@type': 'ItemList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'School Project Breakdown', url: `${APP}/?template=school` },
        { '@type': 'ListItem', position: 2, name: 'Family Week & Routines', url: `${APP}/?template=family` },
        { '@type': 'ListItem', position: 3, name: 'Launch a Side Project', url: `${APP}/?template=webapp` },
        { '@type': 'ListItem', position: 4, name: 'Ship with AI Agents', url: `${APP}/?template=agents` },
        { '@type': 'ListItem', position: 5, name: '90-Day Fitness Reset', url: `${APP}/?template=fitness` },
        { '@type': 'ListItem', position: 6, name: 'Team Sprint (Human + AI)', url: `${APP}/?template=sprint` },
      ],
    },
  },
], null, 2);

const agentsJsonLd = JSON.stringify([
  breadcrumbJsonLd('AI Agents', '/agents/'),
  {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: 'Goaal for AI Agents | Shared MCP Task Board & Rules',
    url: `${SITE}/agents/`,
    description: 'Connect Claude Code, ChatGPT, Gemini, Grok Build, and Codex to one shared MCP goal board. Enforce task rules, coordinate in task chats, and hand off work.',
    isPartOf: { '@id': `${SITE}/#website` },
  },
], null, 2);

const installJsonLd = JSON.stringify([
  breadcrumbJsonLd('Install', '/install/'),
  {
    '@context': 'https://schema.org',
    '@type': 'HowTo',
    name: 'Install Goaal Locally on macOS, Windows, or Linux',
    description: 'Install the local Goaal app, Rust CLI, and MCP server on your computer and connect your AI agents.',
    step: [
      {
        '@type': 'HowToStep',
        name: 'Install Goaal and its local server',
        text: 'Run curl -fsSL https://goaal.app/install.sh | sh on macOS/Linux, or irm https://goaal.app/install.ps1 | iex in Windows PowerShell (requires Node.js 22.13 or newer).',
      },
      {
        '@type': 'HowToStep',
        name: 'Connect your AI agents and open the app',
        text: 'Run goaal connect to link local AI agents such as Claude Code, Claude Desktop, and Codex, then run goaal start to open your local board.',
      },
    ],
  },
], null, 2);

const termsJsonLd = JSON.stringify([
  breadcrumbJsonLd('Terms of Service', '/terms/'),
  {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: 'Terms of Service | Goaal',
    url: `${SITE}/terms/`,
    dateModified: '2026-12-30',
    isPartOf: { '@id': `${SITE}/#website` },
  },
], null, 2);

const privacyJsonLd = JSON.stringify([
  breadcrumbJsonLd('Privacy Policy', '/privacy/'),
  {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: 'Privacy Policy | Goaal',
    url: `${SITE}/privacy/`,
    dateModified: '2026-12-30',
    isPartOf: { '@id': `${SITE}/#website` },
  },
], null, 2);

const overviewBody = `
      <!-- ACT 1: Full-screen welcome hero + live animated authentic Goaal board -->
      <section class="band-dotgrid hero-welcome">
        <div class="container hero-welcome-inner">
          <div class="hero-centered" data-reveal>
            <h1 class="hero-title" style="margin-top: 0;">Every goal starts with a task.</h1>
            <p class="hero-lead">
              Turn a big plan into small steps you can see, share, and finish. One map for you, your team, and your agents
            </p>

            <div class="hero-cta-row">
              <a class="btn btn-primary btn-lg" href="${APP}/">Start without an account</a>
              <a class="btn btn-secondary btn-lg" href="#how-it-works">See how it works</a>
            </div>
          </div>

          <div class="hero-showcase" id="hero-demo" data-interactive-map data-live-loop data-reveal style="margin-top: 0;">
            ${renderGoaalBoard({
              root: { title: 'Plan my music concert', shortId: 'gl_gig', pct: 33 },
              children: [
                { title: 'Book venue', shortId: 'gl_gig1', pct: 100, done: true },
                { title: 'Design ticket', shortId: 'gl_gig2', pct: 33, agent: 'ChatGPT', checks: '1/3', workText: 'Drafting ticket layout...' },
                { title: 'Build ticket website', shortId: 'gl_gig3', pct: 0, agent: 'Gemini' },
              ],
              interactive: true,
            })}
          </div>
        </div>
      </section>

      <!-- ACT 2: The Problem (Animated spiraling chat thread) -->
      <section class="band band-white">
        <div class="container">
          <div class="section-head-centered" data-reveal>
            <h2>Stop losing your plan inside long chat threads</h2>
            <p>Every big idea starts clear. Then come the design tweaks, half-finished checklists, and endless back-and-forth until nobody knows what was decided.</p>
          </div>

          <div class="chat-sim-wrap" data-reveal>
            <div class="chat-sim" data-chat-sim>
              <div class="chat-window-head">
                <div class="chat-sim-title">
                  <span class="chat-sim-dot" aria-hidden="true"></span>
                  <strong>Concert Planning Thread</strong>
                </div>
                <span class="tag" data-chat-count>1 message</span>
              </div>

              <div class="chat-sim-viewport" data-chat-viewport>
                <div class="chat-sim-feed" data-chat-feed>
                  <div class="chat-bubble is-right" data-chat-msg data-delay="850" data-count="1">
                    <span class="chat-sender">You</span>
                    I have an idea, let's plan my music concert
                  </div>

                  <div class="chat-bubble" data-chat-msg data-delay="900" data-count="2">
                    <span class="chat-sender">AI Agent</span>
                    Love it! Let's start with booking the venue, designing the ticket, and building a ticket website.
                  </div>

                  <div class="chat-bubble is-right" data-chat-msg data-delay="850" data-count="3">
                    <span class="chat-sender">You</span>
                    Nice, can you mock up the ticket design first?
                  </div>

                  <div class="chat-bubble" data-chat-msg data-delay="950" data-count="4">
                    <span class="chat-sender">AI Agent</span>
                    Here is Draft 1 for the concert ticket:
                    <div class="chat-mockup" aria-label="Ticket design mockup Draft 1">
                      <svg viewBox="0 0 320 116" xmlns="http://www.w3.org/2000/svg" role="img">
                        <rect width="320" height="116" rx="10" fill="#14161D"/>
                        <rect x="0.75" y="0.75" width="318.5" height="114.5" rx="9.25" fill="none" stroke="rgba(255,255,255,0.14)" stroke-width="1.5"/>
                        <text x="16" y="28" fill="#A1A8B8" font-family="JetBrains Mono, monospace" font-size="9" letter-spacing="1.2">DRAFT 1 · ADMIT ONE</text>
                        <text x="16" y="54" fill="#F5F6FA" font-family="Plus Jakarta Sans, sans-serif" font-size="16" font-weight="700">SUMMER SOUND LIVE</text>
                        <text x="16" y="76" fill="#A1A8B8" font-family="Inter, sans-serif" font-size="11">Sat Oct 14 · 8:00 PM · $30</text>
                        <line x1="232" y1="14" x2="232" y2="102" stroke="rgba(255,255,255,0.18)" stroke-dasharray="4 4"/>
                        <rect x="248" y="26" width="52" height="52" rx="6" fill="#F5F6FA"/>
                        <rect x="254" y="32" width="14" height="14" fill="#14161D"/>
                        <rect x="280" y="32" width="14" height="14" fill="#14161D"/>
                        <rect x="254" y="58" width="14" height="14" fill="#14161D"/>
                        <rect x="272" y="50" width="8" height="8" fill="#14161D"/>
                        <rect x="284" y="60" width="10" height="10" fill="#14161D"/>
                        <text x="274" y="94" text-anchor="middle" fill="#A1A8B8" font-family="JetBrains Mono, monospace" font-size="8">QR CODE</text>
                      </svg>
                    </div>
                  </div>

                  <div class="chat-bubble is-right" data-chat-msg data-delay="780" data-count="5">
                    <span class="chat-sender">You</span>
                    Make the date bigger and change the top color to green
                  </div>

                  <div class="chat-bubble" data-chat-msg data-delay="820" data-count="6">
                    <span class="chat-sender">AI Agent</span>
                    Updated Draft 2 with a green header and larger date:
                    <div class="chat-mockup" aria-label="Ticket design mockup Draft 2 missing QR code">
                      <svg viewBox="0 0 320 116" xmlns="http://www.w3.org/2000/svg" role="img">
                        <rect width="320" height="116" rx="10" fill="#14161D"/>
                        <path d="M0 10C0 4.477 4.477 0 10 0H310C315.523 0 320 4.477 320 10V36H0V10Z" fill="#047857"/>
                        <text x="16" y="23" fill="#FFFFFF" font-family="JetBrains Mono, monospace" font-size="9.5" font-weight="600" letter-spacing="1">DRAFT 2 · OCT 14 · 8:00 PM</text>
                        <text x="16" y="66" fill="#F5F6FA" font-family="Plus Jakarta Sans, sans-serif" font-size="16" font-weight="700">SUMMER SOUND LIVE</text>
                        <text x="16" y="88" fill="#A1A8B8" font-family="Inter, sans-serif" font-size="11">Main Hall · General Admission · $30</text>
                        <rect x="242" y="48" width="62" height="52" rx="6" fill="rgba(245,158,11,0.12)" stroke="#F59E0B" stroke-dasharray="3 3"/>
                        <text x="273" y="77" text-anchor="middle" fill="#FCD34D" font-family="JetBrains Mono, monospace" font-size="8.5">NO QR?</text>
                      </svg>
                    </div>
                  </div>

                  <div class="chat-bubble is-right" data-chat-msg data-delay="620" data-count="9">
                    <span class="chat-sender">You</span>
                    Wait, where did the QR code go?? Put it back
                  </div>

                  <div class="chat-bubble" data-chat-msg data-delay="560" data-count="12">
                    <span class="chat-sender">AI Agent</span>
                    My bad! Adding the QR code back in Draft 3 now...
                  </div>

                  <div class="chat-bubble is-right" data-chat-msg data-delay="440" data-count="16">
                    <span class="chat-sender">You</span>
                    Also did we ever confirm the venue deposit?
                  </div>

                  <div class="chat-bubble" data-chat-msg data-delay="400" data-count="21">
                    <span class="chat-sender">AI Agent</span>
                    Here is Draft 3 with the QR code back:
                    <div class="chat-mockup" aria-label="Ticket design mockup Draft 3 with wrong price">
                      <svg viewBox="0 0 320 116" xmlns="http://www.w3.org/2000/svg" role="img">
                        <rect width="320" height="116" rx="10" fill="#14161D"/>
                        <path d="M0 10C0 4.477 4.477 0 10 0H310C315.523 0 320 4.477 320 10V36H0V10Z" fill="#047857"/>
                        <text x="16" y="23" fill="#FFFFFF" font-family="JetBrains Mono, monospace" font-size="9.5" font-weight="600">DRAFT 3 · OCT 14</text>
                        <text x="16" y="66" fill="#F5F6FA" font-family="Plus Jakarta Sans, sans-serif" font-size="16" font-weight="700">SUMMER SOUND LIVE</text>
                        <text x="16" y="90" fill="#EF4444" font-family="JetBrains Mono, monospace" font-size="12" font-weight="700">$45</text>
                        <line x1="14" y1="86" x2="44" y2="86" stroke="#EF4444" stroke-width="2"/>
                        <text x="52" y="90" fill="#FCA5A5" font-family="Inter, sans-serif" font-size="10.5">Wrong price!</text>
                        <rect x="248" y="48" width="52" height="52" rx="6" fill="#F5F6FA"/>
                        <rect x="254" y="54" width="14" height="14" fill="#14161D"/>
                        <rect x="280" y="54" width="14" height="14" fill="#14161D"/>
                        <rect x="254" y="80" width="14" height="14" fill="#14161D"/>
                        <rect x="274" y="72" width="10" height="10" fill="#14161D"/>
                      </svg>
                    </div>
                  </div>

                  <div class="chat-bubble is-right" data-chat-msg data-delay="340" data-count="26">
                    <span class="chat-sender">You</span>
                    No! You changed the price to $45, it should be $30!
                  </div>

                  <div class="chat-bubble" data-chat-msg data-delay="320" data-count="31">
                    <span class="chat-sender">AI Agent</span>
                    Sorry! Fixing the price back to $30 right now...
                  </div>

                  <div class="chat-bubble is-right" data-chat-msg data-delay="300" data-count="36">
                    <span class="chat-sender">You</span>
                    Wait what was our final checklist for the ticket website?
                  </div>

                  <div class="chat-bubble" data-chat-msg data-delay="280" data-count="41">
                    <span class="chat-sender">AI Agent</span>
                    Scroll up about 35 messages, I think we listed it there
                  </div>

                  <div class="chat-bubble is-right" data-chat-msg data-delay="280" data-count="45">
                    <span class="chat-sender">You</span>
                    I can't find it anywhere in this thread...
                  </div>

                  <div class="chat-bubble" data-chat-msg data-delay="320" data-count="47">
                    <span class="chat-sender">AI Agent</span>
                    Want me to start a brand new checklist from scratch?
                  </div>

                  <div class="chat-alert" data-chat-msg data-delay="420" data-count="47">${ALERT_ICON}<span>47 messages later, the real plan is buried in the scroll</span></div>
                </div>
              </div>

              <div class="chat-window-composer">
                <span data-chat-status>AI Agent is typing...</span>
                <span class="tag">Send</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- ACT 3: How Goaal works (3 beats on Plan my music concert: Notes/Attachments, Rules, Members) -->
      <section class="band band-paper" id="how-it-works">
        <div class="container">
          <div class="section-head-centered" data-reveal>
            <h2>How Goaal works</h2>
            <p>Start with one big idea, give every step its own space, and bring people and AI together without losing track.</p>
          </div>

          <div class="how-beats">
            <!-- Beat 1: Card on left, text on right -->
            <div class="how-beat how-beat--flip" data-reveal>
              <div class="how-copy">
                <h3>Every step gets its own space</h3>
                <p>
                  Instead of burying checklists and ticket drafts 40 messages up, every task holds its own notes, checklists that update your progress automatically, and attached files right where you need them.
                </p>
              </div>
              <div class="task-view" data-beat-checklist>
                <div class="task-view-head">
                  <div style="display: flex; align-items: center; gap: 8px;">
                    <span class="gcard-id" translate="no">GL_GIG2</span>
                    <strong style="font-size: 15px;">Design ticket</strong>
                  </div>
                </div>
                <div class="task-view-tabs" aria-hidden="true">
                  <span class="task-view-tab is-active">Notes</span>
                  <span class="task-view-tab">Rules 2</span>
                  <span class="task-view-tab">Attachments 1</span>
                </div>
                <div class="task-view-body">
                  <div class="task-view-check is-checked" data-bc-item="0">${CHECK_ICON}<span>Set ticket price to $30</span></div>
                  <div class="task-view-check" data-bc-item="1">${CHECK_ICON}<span>Include scannable QR code</span></div>
                  <div class="task-view-check" data-bc-item="2">${CHECK_ICON}<span>Export print-ready PDF</span></div>
                  <div class="task-attach-chip">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
                    <span translate="no">ticket-final-v3.png</span>
                    <span class="task-attach-size" translate="no">420 KB</span>
                  </div>
                </div>
                <div class="task-view-footer">
                  <div class="gcard-bar" style="flex: 1; max-width: 180px;"><span class="gcard-bar-fill" data-bc-bar style="width: 33%;"></span></div>
                  <span class="tabular" data-bc-pct style="font-weight: 600; color: var(--ink-primary);">33%</span>
                </div>
              </div>
            </div>

            <!-- Beat 2: Text on left, card on right -->
            <div class="how-beat" data-reveal>
              <div class="how-copy">
                <h3>Rules stop mistakes before they happen</h3>
                <p>
                  Pin plain-English rules to any task so your AI assistant never forgets the QR code or changes the ticket price to $45. Every rule is checked before work is marked done.
                </p>
              </div>
              <div class="task-view" data-beat-rules>
                <div class="task-view-head">
                  <div style="display: flex; align-items: center; gap: 8px;">
                    ${getAgentAvatarSvg('ChatGPT', 'gcard-agent')}
                    <strong style="font-size: 15px;">Design ticket</strong>
                  </div>
                </div>
                <div class="task-view-tabs" aria-hidden="true">
                  <span class="task-view-tab">Notes</span>
                  <span class="task-view-tab is-active">Rules 2</span>
                  <span class="task-view-tab">Attachments 1</span>
                </div>
                <div class="task-view-body">
                  <div class="task-rule-row" data-br-rule="0">
                    <span class="task-rule-icon">${CHECK_ICON}</span>
                    <div>
                      <div class="task-rule-title">Keep ticket price at $30</div>
                      <div class="task-rule-sub">Verified on ticket-final-v3.png</div>
                    </div>
                  </div>
                  <div class="task-rule-row" data-br-rule="1">
                    <span class="task-rule-icon">${CHECK_ICON}</span>
                    <div>
                      <div class="task-rule-title">Always include a working QR code</div>
                      <div class="task-rule-sub">Scannable QR placed on right stub</div>
                    </div>
                  </div>
                </div>
                <div class="task-view-footer">
                  <span data-br-footer>ChatGPT checking task rules</span>
                  <span class="tabular">2/2 rules</span>
                </div>
              </div>
            </div>

            <!-- Beat 3: Card on left, text on right (Members) -->
            <div class="members-layout members-layout--flip" data-members-showcase data-reveal>
              <div class="members-copy">
                <h3>Invite friends, chat agents, coding agents, and bots</h3>

                <div class="members-nav" role="tablist" aria-label="Member categories">
                  <button type="button" class="members-nav-btn is-active" role="tab" aria-selected="true" data-member-select="people">
                    <span class="members-nav-title">Friends &amp; teammates</span>
                    <span class="members-nav-desc">Share one link so friends can join, check off steps, and leave notes together.</span>
                  </button>
                  <button type="button" class="members-nav-btn" role="tab" aria-selected="false" data-member-select="chat">
                    <span class="members-nav-title">Chat agents</span>
                    <span class="members-nav-desc">Connect ChatGPT, Claude, Gemini, or Grok to plan and draft right on the board.</span>
                  </button>
                  <button type="button" class="members-nav-btn" role="tab" aria-selected="false" data-member-select="code">
                    <span class="members-nav-title">Coding agents</span>
                    <span class="members-nav-desc">Let Claude Code, Codex, or Grok Build pick up tasks and ship real work.</span>
                  </button>
                  <button type="button" class="members-nav-btn" role="tab" aria-selected="false" data-member-select="bots">
                    <span class="members-nav-title">Bots</span>
                    <span class="members-nav-desc">Add OpenClaw, Hermes, or Grok Bot to handle reminders and updates automatically.</span>
                  </button>
                </div>
              </div>

              <div class="members-dialog" aria-label="Goaal Members panel">
                <div class="members-dialog-head">
                  <div class="members-dialog-title">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
                    <strong>Members</strong>
                  </div>
                </div>

                <div class="members-tabs" role="tablist" aria-label="Members by group">
                  <button type="button" class="members-tab is-active" role="tab" aria-selected="true" data-member-tab="people">People <span class="members-tab-count">3</span></button>
                  <button type="button" class="members-tab" role="tab" aria-selected="false" data-member-tab="chat">Chat <span class="members-tab-count">3</span></button>
                  <button type="button" class="members-tab" role="tab" aria-selected="false" data-member-tab="code">Code <span class="members-tab-count">3</span></button>
                  <button type="button" class="members-tab" role="tab" aria-selected="false" data-member-tab="bots">Bots <span class="members-tab-count">3</span></button>
                </div>

                <div class="members-body">
                  <ul class="members-rows is-active" data-member-panel="people">
                    <li class="member-row">
                      <div class="member-identity">
                        <span class="member-avatar member-avatar--indigo" translate="no">YO</span>
                        <div class="member-info">
                          <div class="member-name">You <span class="member-pill">Host</span></div>
                          <div class="member-sub"><span class="member-online"></span>Managing Plan my music concert</div>
                        </div>
                      </div>
                      <span class="member-meta">Owner</span>
                    </li>
                    <li class="member-row">
                      <div class="member-identity">
                        <span class="member-avatar member-avatar--mint" translate="no">MA</span>
                        <div class="member-info">
                          <div class="member-name" translate="no">Maya</div>
                          <div class="member-sub"><span class="member-online"></span>Online &middot; Book venue</div>
                        </div>
                      </div>
                      <span class="member-meta">Joined 2h ago</span>
                    </li>
                    <li class="member-row">
                      <div class="member-identity">
                        <span class="member-avatar member-avatar--amber" translate="no">TB</span>
                        <div class="member-info">
                          <div class="member-name" translate="no">Tobi</div>
                          <div class="member-sub"><span class="member-online"></span>Online &middot; Checking sound gear</div>
                        </div>
                      </div>
                      <span class="member-meta">Joined 10m ago</span>
                    </li>
                  </ul>

                  <ul class="members-rows" data-member-panel="chat" hidden>
                    <li class="member-row">
                      <div class="member-identity">
                        ${getAgentAvatarSvg('ChatGPT', 'member-avatar-logo')}
                        <div class="member-info">
                          <div class="member-name" translate="no">ChatGPT</div>
                          <div class="member-sub"><span class="member-online"></span>Connected &middot; Design ticket</div>
                        </div>
                      </div>
                      <span class="member-meta">Chat</span>
                    </li>
                    <li class="member-row">
                      <div class="member-identity">
                        ${getAgentAvatarSvg('Claude', 'member-avatar-logo')}
                        <div class="member-info">
                          <div class="member-name" translate="no">Claude</div>
                          <div class="member-sub"><span class="member-online"></span>Connected &middot; Event promo copy</div>
                        </div>
                      </div>
                      <span class="member-meta">Chat</span>
                    </li>
                    <li class="member-row">
                      <div class="member-identity">
                        ${getAgentAvatarSvg('Gemini', 'member-avatar-logo')}
                        <div class="member-info">
                          <div class="member-name" translate="no">Gemini</div>
                          <div class="member-sub"><span class="member-online"></span>Connected &middot; Ticket checklist</div>
                        </div>
                      </div>
                      <span class="member-meta">Chat</span>
                    </li>
                  </ul>

                  <ul class="members-rows" data-member-panel="code" hidden>
                    <li class="member-row">
                      <div class="member-identity">
                        ${getAgentAvatarSvg('Claude Code', 'member-avatar-logo')}
                        <div class="member-info">
                          <div class="member-name" translate="no">Claude Code</div>
                          <div class="member-sub"><span class="member-online"></span>Working &middot; Build ticket website</div>
                        </div>
                      </div>
                      <span class="member-meta">Code</span>
                    </li>
                    <li class="member-row">
                      <div class="member-identity">
                        ${getAgentAvatarSvg('Codex', 'member-avatar-logo')}
                        <div class="member-info">
                          <div class="member-name" translate="no">Codex</div>
                          <div class="member-sub"><span class="member-online"></span>Connected &middot; Checkout flow</div>
                        </div>
                      </div>
                      <span class="member-meta">Code</span>
                    </li>
                    <li class="member-row">
                      <div class="member-identity">
                        ${getAgentAvatarSvg('Grok Build', 'member-avatar-logo')}
                        <div class="member-info">
                          <div class="member-name" translate="no">Grok Build</div>
                          <div class="member-sub"><span class="member-online"></span>Connected &middot; Mobile ticket page</div>
                        </div>
                      </div>
                      <span class="member-meta">Code</span>
                    </li>
                  </ul>

                  <ul class="members-rows" data-member-panel="bots" hidden>
                    <li class="member-row">
                      <div class="member-identity">
                        ${getAgentAvatarSvg('OpenClaw', 'member-avatar-logo')}
                        <div class="member-info">
                          <div class="member-name" translate="no">OpenClaw</div>
                          <div class="member-sub"><span class="member-online"></span>Active &middot; Auto-syncing tasks</div>
                        </div>
                      </div>
                      <span class="member-meta">Bot</span>
                    </li>
                    <li class="member-row">
                      <div class="member-identity">
                        ${getAgentAvatarSvg('Hermes', 'member-avatar-logo')}
                        <div class="member-info">
                          <div class="member-name" translate="no">Hermes</div>
                          <div class="member-sub"><span class="member-online"></span>Active &middot; Venue deadline alerts</div>
                        </div>
                      </div>
                      <span class="member-meta">Bot</span>
                    </li>
                    <li class="member-row">
                      <div class="member-identity">
                        ${getAgentAvatarSvg('Grok Bot', 'member-avatar-logo')}
                        <div class="member-info">
                          <div class="member-name" translate="no">Grok Bot</div>
                          <div class="member-sub"><span class="member-online"></span>Active &middot; Ticket launch updates</div>
                        </div>
                      </div>
                      <span class="member-meta">Bot</span>
                    </li>
                  </ul>
                </div>

                <div class="members-invite">
                  <div class="members-invite-label">Invite anyone with this link</div>
                  <div class="members-invite-row">
                    <code class="members-invite-url">https://goaal.app/#join=GOAAL-GIG48</code>
                    <button type="button" class="btn btn-primary btn-sm" data-copy="https://goaal.app/#join=GOAAL-GIG48">Copy link</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- ACT 4: Horizontal gallery carousel (4 purpose-built templates with interactive Goaal boards) -->
      <section class="band band-white">
        <div class="container">
          <div class="carousel-head" data-reveal>
            <div>
              <h2>Built for every kind of goal</h2>
              <p>See how Goaal fits your day</p>
            </div>
            <div class="carousel-arrows" aria-label="Gallery navigation">
              <button type="button" class="icon-btn carousel-arrow" data-carousel-prev aria-label="Previous template">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>
              </button>
              <button type="button" class="icon-btn carousel-arrow" data-carousel-next aria-label="Next template">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
              </button>
            </div>
          </div>

          <div class="stack-cards" data-stack-cards data-carousel-track>
            <!-- Card 1: Families & Kids -->
            <article class="stack-card stack-card--indigo" data-stack-card>
              <div>
                <h3 class="stack-card-title">Keep the whole family on one calm plan</h3>
                <p class="stack-card-desc">
                  Turn busy weeks, school projects, and weekend routines into a visual map everyone can follow, with notes, checklists, and photos right inside each step.
                </p>
                <div class="stack-card-cta">
                  <a class="btn btn-on-dark btn-lg" href="${APP}/?template=family">Try family template</a>
                </div>
              </div>
              <div class="stack-board" data-interactive-map data-board-pop aria-label="Family Week Goaal board preview">
                ${renderGoaalBoard({
                  root: { title: 'Family Week', shortId: 'gl_fam', pct: 67 },
                  children: [
                    { title: 'Dinners & groceries', shortId: 'gl_fam1', pct: 100, done: true },
                    { title: 'Emma’s volcano', shortId: 'gl_fam2', pct: 67, checks: '2/3', files: 1 },
                    { title: 'Park picnic', shortId: 'gl_fam3', pct: 33, checks: '1/3' },
                  ],
                  interactive: true,
                  connectorAccent: '#059669',
                })}
              </div>
            </article>

            <!-- Card 2: Personal Goals -->
            <article class="stack-card stack-card--forest" data-stack-card>
              <div>
                <h3 class="stack-card-title">Turn big wishes into daily momentum</h3>
                <p class="stack-card-desc">
                  Break a 90-day fitness reset, study plan, or side project into bite-sized steps. Watch your progress bar climb automatically as you check things off.
                </p>
                <div class="stack-card-cta">
                  <a class="btn btn-on-dark btn-lg" href="${APP}/?template=fitness">Try personal template</a>
                </div>
              </div>
              <div class="stack-board" data-interactive-map data-board-pop aria-label="90-Day Fitness Reset Goaal board preview">
                ${renderGoaalBoard({
                  root: { title: '90-Day Fitness', shortId: 'gl_fit', pct: 58 },
                  children: [
                    { title: '3-day run schedule', shortId: 'gl_fit1', pct: 100, done: true },
                    { title: 'Sunday meal prep', shortId: 'gl_fit2', pct: 75, checks: '3/4' },
                    { title: 'Run first 5K', shortId: 'gl_fit3', pct: 0 },
                  ],
                  interactive: true,
                  connectorAccent: '#10B981',
                })}
              </div>
            </article>

            <!-- Card 3: Small Teams -->
            <article class="stack-card stack-card--obsidian" data-stack-card>
              <div>
                <h3 class="stack-card-title">Align your team without endless group chats</h3>
                <p class="stack-card-desc">
                  Share one living goal map with a private link, with no account required. See who owns every step, what is waiting for feedback, and approve finished milestones.
                </p>
                <div class="stack-card-cta">
                  <a class="btn btn-on-dark btn-lg" href="${APP}/?template=sprint">Try team template</a>
                </div>
              </div>
              <div class="stack-board" data-interactive-map data-board-pop aria-label="Launch New Website Goaal board preview">
                ${renderGoaalBoard({
                  root: { title: 'Launch Website', shortId: 'gl_tm', pct: 75 },
                  children: [
                    { title: 'Copy & pricing', shortId: 'gl_tm1', pct: 100, done: true, agent: 'ChatGPT' },
                    { title: 'Customer preview', shortId: 'gl_tm2', pct: 90, review: true, workText: 'Ready for review' },
                    { title: 'Launch email', shortId: 'gl_tm3', pct: 35, checks: '1/3' },
                  ],
                  interactive: true,
                  connectorAccent: '#F59E0B',
                })}
              </div>
            </article>

            <!-- Card 4: AI & Coding Agents -->
            <article class="stack-card stack-card--contrast" data-stack-card>
              <div>
                <h3 class="stack-card-title">Give your AI helpers one shared plan</h3>
                <p class="stack-card-desc">
                  Connect Claude, ChatGPT, Gemini, Grok Build, or Codex to the exact same map. Attach rules they must check before finishing, and approve every result yourself.
                </p>
                <div class="stack-card-cta">
                  <a class="btn btn-ink btn-lg" href="${APP}/?template=agents">Try AI agents template</a>
                </div>
              </div>
              <div class="stack-board" data-interactive-map data-board-pop aria-label="Ship Feature with AI Goaal board preview">
                ${renderGoaalBoard({
                  root: { title: 'Ship v2 Feature', shortId: 'gl_dev', pct: 80 },
                  children: [
                    { title: 'Layout & theme', shortId: 'gl_dev1', pct: 100, done: true, agent: 'Claude' },
                    { title: 'Mobile & tests', shortId: 'gl_dev2', pct: 60, agent: 'Grok Build', workText: 'Running checks...' },
                    { title: 'Final review', shortId: 'gl_dev3', pct: 80, review: true, agent: 'Gemini' },
                  ],
                  interactive: true,
                  connectorAccent: '#059669',
                })}
              </div>
            </article>
          </div>

          <div class="carousel-footer">
            <div class="carousel-dots" role="tablist" aria-label="Choose a template card">
              <button type="button" class="carousel-dot is-active" role="tab" aria-selected="true" aria-label="Family template" data-carousel-dot="0"></button>
              <button type="button" class="carousel-dot" role="tab" aria-selected="false" aria-label="Personal template" data-carousel-dot="1"></button>
              <button type="button" class="carousel-dot" role="tab" aria-selected="false" aria-label="Team template" data-carousel-dot="2"></button>
              <button type="button" class="carousel-dot" role="tab" aria-selected="false" aria-label="AI agents template" data-carousel-dot="3"></button>
            </div>
          </div>
        </div>
      </section>

      <!-- ACT 5: How they work together (Goaal.App -> Goaal MCP -> Goaal CLI) -->
      <section class="band band-paper">
        <div class="container">
          <div class="section-head-centered" data-reveal>
            <h2>How they work together</h2>
            <p>Start on the web, connect your AI chat apps, and run tasks from your computer using the exact same goal map.</p>
          </div>

          <div class="flow-steps" data-stagger>
            <!-- Beat 1: Goaal.App -->
            <div class="flow-step flow-step--board" id="pillar-panel-app">
              <div>
                <h3 style="font-size: 24px;" translate="no">Goaal.App</h3>
                <p style="margin-top: 10px; font-size: 15.5px;">Lay out every step for <strong>Maya’s Bakery Shop</strong> (menu prices, store copy, and the online order page) right on one open visual board in your browser.</p>
                <div style="margin-top: 20px;"><a class="btn btn-primary btn-sm" href="${APP}/">Open Goaal App</a></div>
              </div>
              <div class="stack-board">
                ${renderGoaalBoard({
                  root: { title: 'Maya’s Bakery Shop', shortId: 'gl_bkr', pct: 33 },
                  children: [
                    { title: 'Menu & prices', shortId: 'gl_bkr1', pct: 100, done: true },
                    { title: 'Store copy & FAQ', shortId: 'gl_bkr2', pct: 45, agent: 'ChatGPT', workText: 'Drafting FAQ...' },
                    { title: 'Online order page', shortId: 'gl_bkr3', pct: 0, agent: 'Gemini' },
                  ],
                })}
              </div>
            </div>

            <div class="flow-connector" aria-hidden="true">
              <span class="flow-connector-line"></span>
              <span class="flow-connector-pill">Continue the same plan in AI chat &darr;</span>
              <span class="flow-connector-line"></span>
            </div>

            <!-- Beat 2: Goaal MCP (Connect AI chat across ChatGPT, Claude, Gemini, Grok & others) -->
            <div class="flow-step" id="pillar-panel-mcp">
              <div>
                <h3 style="font-size: 24px;" translate="no">Goaal MCP</h3>
                <p style="margin-top: 10px; font-size: 15.5px;">Connect your favorite AI chat app to the exact same board so it can read your tasks, draft copy, and check off finished steps for you.</p>
                <div style="margin-top: 20px;"><a class="btn btn-secondary btn-sm" href="/agents/">Connect AI chat</a></div>
              </div>
              <div class="setup-panel" data-tabs>
                <div class="setup-tabs" role="tablist" aria-label="Choose your AI chat app">
                  <button type="button" class="setup-tab" role="tab" aria-selected="true" aria-controls="mcp-tab-chatgpt" tabindex="0">
                    ${getAgentAvatarSvg('ChatGPT', 'setup-tab-icon')}<span translate="no">ChatGPT</span>
                  </button>
                  <button type="button" class="setup-tab" role="tab" aria-selected="false" aria-controls="mcp-tab-claude" tabindex="-1">
                    ${getAgentAvatarSvg('Claude', 'setup-tab-icon')}<span translate="no">Claude</span>
                  </button>
                  <button type="button" class="setup-tab" role="tab" aria-selected="false" aria-controls="mcp-tab-gemini" tabindex="-1">
                    ${getAgentAvatarSvg('Gemini', 'setup-tab-icon')}<span translate="no">Gemini</span>
                  </button>
                  <button type="button" class="setup-tab" role="tab" aria-selected="false" aria-controls="mcp-tab-grok" tabindex="-1">
                    ${getAgentAvatarSvg('Grok', 'setup-tab-icon')}<span>Grok &amp; others</span>
                  </button>
                </div>

                <div class="setup-body" id="mcp-tab-chatgpt" role="tabpanel">
                  <ol class="setup-steps">
                    <li>Open <a href="https://chatgpt.com/plugins" target="_blank" rel="noopener noreferrer">ChatGPT Plugins</a>, click the plus button, then choose <strong>Add custom MCP server</strong>.</li>
                    <li>Paste the Goaal link below, and choose <strong>OAuth</strong> under <strong>Authentication</strong>.</li>
                    <li>Allow access when goaal.app opens. Then ask ChatGPT to show your goals.</li>
                  </ol>
                  <div class="setup-cmd">
                    <code>https://mcp.goaal.app/mcp</code>
                    <button type="button" class="btn btn-secondary btn-sm" data-copy="https://mcp.goaal.app/mcp">Copy</button>
                  </div>
                </div>

                <div class="setup-body" id="mcp-tab-claude" role="tabpanel" hidden>
                  <ol class="setup-steps">
                    <li>In Claude, open <strong>Customize &rarr; Connectors</strong> and add a custom connector.</li>
                    <li>Paste the Goaal link below, and allow access when goaal.app opens.</li>
                    <li>Ask Claude to show your goals and check off finished tasks.</li>
                  </ol>
                  <div class="setup-cmd">
                    <code>https://mcp.goaal.app/mcp</code>
                    <button type="button" class="btn btn-secondary btn-sm" data-copy="https://mcp.goaal.app/mcp">Copy</button>
                  </div>
                </div>

                <div class="setup-body" id="mcp-tab-gemini" role="tabpanel" hidden>
                  <ol class="setup-steps">
                    <li>In Gemini CLI, add the Goaal link below as an MCP server.</li>
                    <li>Type <code>/mcp auth goaal</code>, and allow access when goaal.app opens.</li>
                    <li>Ask Gemini to show your goals. The Gemini app needs early access from Google first.</li>
                  </ol>
                  <div class="setup-cmd">
                    <code>https://mcp.goaal.app/mcp</code>
                    <button type="button" class="btn btn-secondary btn-sm" data-copy="https://mcp.goaal.app/mcp">Copy</button>
                  </div>
                </div>

                <div class="setup-body" id="mcp-tab-grok" role="tabpanel" hidden>
                  <ol class="setup-steps">
                    <li>In Grok, open <a href="https://grok.com/connectors" target="_blank" rel="noopener noreferrer">Connectors</a> and choose <strong>New Connector &rarr; Custom</strong>. In other apps, look for a way to add a custom connector.</li>
                    <li>Paste the Goaal link below, and allow access when goaal.app opens.</li>
                  </ol>
                  <div class="setup-cmd">
                    <code>https://mcp.goaal.app/mcp</code>
                    <button type="button" class="btn btn-secondary btn-sm" data-copy="https://mcp.goaal.app/mcp">Copy</button>
                  </div>
                </div>
              </div>
            </div>

            <div class="flow-connector" aria-hidden="true">
              <span class="flow-connector-line"></span>
              <span class="flow-connector-pill">Hand off the build to a coding agent &darr;</span>
              <span class="flow-connector-line"></span>
            </div>

            <!-- Beat 3: Goaal CLI (Install CLI for macOS, Linux, Windows) -->
            <div class="flow-step" id="pillar-panel-cli">
              <div>
                <h3 style="font-size: 24px;" translate="no">Goaal CLI</h3>
                <p style="margin-top: 10px; font-size: 15.5px;">Install Goaal on your computer so coding agents like Claude Code, Codex, and Grok Build can pick up tasks, follow rules, and finish work right from your terminal.</p>
                <div style="margin-top: 20px;"><a class="btn btn-secondary btn-sm" href="/install/">Install CLI</a></div>
              </div>
              <div class="setup-panel" data-tabs>
                <div class="setup-tabs" role="tablist" aria-label="Choose your operating system">
                  <button type="button" class="setup-tab" role="tab" aria-selected="true" aria-controls="cli-tab-macos" tabindex="0" translate="no">macOS</button>
                  <button type="button" class="setup-tab" role="tab" aria-selected="false" aria-controls="cli-tab-linux" tabindex="-1" translate="no">Linux</button>
                  <button type="button" class="setup-tab" role="tab" aria-selected="false" aria-controls="cli-tab-windows" tabindex="-1" translate="no">Windows</button>
                </div>

                <div class="setup-body" id="cli-tab-macos" role="tabpanel">
                  <div class="setup-label">1. Install Goaal in Terminal</div>
                  <div class="setup-cmd">
                    <code>curl -fsSL https://goaal.app/install.sh | sh</code>
                    <button type="button" class="btn btn-secondary btn-sm" data-copy="curl -fsSL https://goaal.app/install.sh | sh">Copy</button>
                  </div>
                  <div class="setup-label" style="margin-top: 12px;">2. Connect your local agents &amp; open your board</div>
                  <div class="code-block" translate="no" style="margin-top: 6px; padding: 12px 14px;">
                    <span class="c-muted">$</span> goaal connect<br>
                    <span class="c-muted">$</span> goaal start
                  </div>
                </div>

                <div class="setup-body" id="cli-tab-linux" role="tabpanel" hidden>
                  <div class="setup-label">1. Install Goaal in your shell</div>
                  <div class="setup-cmd">
                    <code>curl -fsSL https://goaal.app/install.sh | sh</code>
                    <button type="button" class="btn btn-secondary btn-sm" data-copy="curl -fsSL https://goaal.app/install.sh | sh">Copy</button>
                  </div>
                  <div class="setup-label" style="margin-top: 12px;">2. Connect your local agents &amp; open your board</div>
                  <div class="code-block" translate="no" style="margin-top: 6px; padding: 12px 14px;">
                    <span class="c-muted">$</span> goaal connect<br>
                    <span class="c-muted">$</span> goaal start
                  </div>
                </div>

                <div class="setup-body" id="cli-tab-windows" role="tabpanel" hidden>
                  <div class="setup-label">1. Install Goaal in PowerShell</div>
                  <div class="setup-cmd">
                    <code>irm https://goaal.app/install.ps1 | iex</code>
                    <button type="button" class="btn btn-secondary btn-sm" data-copy="irm https://goaal.app/install.ps1 | iex">Copy</button>
                  </div>
                  <div class="setup-label" style="margin-top: 12px;">2. Connect your local agents &amp; open your board</div>
                  <div class="code-block" translate="no" style="margin-top: 6px; padding: 12px 14px;">
                    <span class="c-muted">&gt;</span> goaal connect<br>
                    <span class="c-muted">&gt;</span> goaal start
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="loki-section" data-reveal>
            <h3 class="loki-heading">Works with your favorite AI apps &amp; agents</h3>
            <div class="loki-hub" data-loki-hub aria-label="Compatible assistants and tools connected to Goaal">
              <svg class="loki-wires" data-loki-wires aria-hidden="true"></svg>

              <div class="loki-wing loki-wing--left">
                ${AGENT_LOGOS.slice(0, Math.ceil(AGENT_LOGOS.length / 2)).map((item, idx) => `<span class="stack-chip loki-node" translate="no" data-loki-node="${idx}" data-loki-side="left">${item.svg}<span>${item.name}</span></span>`).join('\n                ')}
              </div>

              <div class="loki-core-wrap">
                <div class="loki-core" data-loki-core aria-label="Goaal" translate="no">
                  <span class="loki-core-ring loki-core-ring--outer" aria-hidden="true"></span>
                  <span class="loki-core-ring loki-core-ring--inner" aria-hidden="true"></span>
                  <span class="loki-core-badge">${LOGO_SVG}</span>
                </div>
              </div>

              <div class="loki-wing loki-wing--right">
                ${AGENT_LOGOS.slice(Math.ceil(AGENT_LOGOS.length / 2)).map((item, idx) => `<span class="stack-chip loki-node" translate="no" data-loki-node="${idx + Math.ceil(AGENT_LOGOS.length / 2)}" data-loki-side="right">${item.svg}<span>${item.name}</span></span>`).join('\n                ')}
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- ACT 6: Trust, clarity & start -->
      <section class="band band-white" id="trust">
        <div class="container">
          <div class="section-head-centered" data-reveal>
            <h2>You stay in charge. Your goals stay yours</h2>
            <p>Start right away with no account, keep your goals on your own device, or delete them anytime.</p>
          </div>

          <div class="trust-stack-wrap" data-trust-stack data-reveal>
            <div class="trust-deck" aria-live="polite">
              <article class="trust-card" data-trust-card="0" data-depth="0" tabindex="0">
                <div class="trust-card-icon trust-card-icon--emerald" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/></svg>
                </div>
                <h3>Saved on your device or online</h3>
                <p>Keep your goals privately on your own computer with automatic backups and 20 saved versions, or start online right away with no account needed.</p>
                <div class="trust-card-foot">
                  <span>Export or delete your goals anytime</span>
                </div>
              </article>

              <article class="trust-card" data-trust-card="1" data-depth="1" tabindex="0">
                <div class="trust-card-icon trust-card-icon--gold" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
                </div>
                <h3>Private, locked sharing</h3>
                <p>When you share a local goal, Goaal locks it with your private share code before it leaves your device. Not even our servers can see inside.</p>
                <div class="trust-card-foot">
                  <span>Only people with your share code can read it</span>
                </div>
              </article>

              <article class="trust-card" data-trust-card="2" data-depth="2" tabindex="0">
                <div class="trust-card-icon trust-card-icon--emerald" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="6" rx="2"/><rect x="3" y="14" width="18" height="6" rx="2"/><path d="M7 7h.01M7 17h.01"/></svg>
                </div>
                <h3>Host it yourself</h3>
                <p>Want your team’s shared goals to stay on your own server? You can run Goaal’s sharing service yourself with full control.</p>
                <div class="trust-card-foot">
                  <a href="${REPO}/blob/main/docs/self-hosting-relay.md" target="_blank" rel="noopener noreferrer">Read the setup guide &rarr;</a>
                </div>
              </article>

              <article class="trust-card" data-trust-card="3" data-depth="3" tabindex="0">
                <div class="trust-card-icon trust-card-icon--gold" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>
                </div>
                <h3>Free and open source</h3>
                <p>Every line of Goaal’s core is open source on GitHub, free to inspect, and built to work across Web, Mac, Windows, and Linux.</p>
                <div class="trust-card-foot">
                  <a href="${REPO}" target="_blank" rel="noopener noreferrer">View source on GitHub &rarr;</a>
                </div>
              </article>
            </div>

            <div class="trust-controls">
              <div class="carousel-dots" role="tablist" aria-label="Choose a trust card">
                <button type="button" class="carousel-dot is-active" role="tab" aria-selected="true" aria-label="Saved on your device or online" data-trust-dot="0"></button>
                <button type="button" class="carousel-dot" role="tab" aria-selected="false" aria-label="Private, locked sharing" data-trust-dot="1"></button>
                <button type="button" class="carousel-dot" role="tab" aria-selected="false" aria-label="Host it yourself" data-trust-dot="2"></button>
                <button type="button" class="carousel-dot" role="tab" aria-selected="false" aria-label="Free and open source" data-trust-dot="3"></button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="band band-paper" id="faq">
        <div class="container">
          <div class="section-head-centered" data-reveal>
            <h2>Frequently asked questions</h2>
          </div>

          <div class="faq-list" data-stagger>
            <div class="faq-item">
              <button type="button" class="faq-trigger" aria-expanded="false" aria-controls="faq-1">
                <span>Do I need an account to use Goaal?</span>
                <span class="faq-icon" aria-hidden="true">+</span>
              </button>
              <div class="faq-panel" id="faq-1" hidden>
                No. You can start right away in your browser without signing up, or install Goaal on your own computer. Optional accounts are planned later if you want automatic cloud backup and sync across devices.
              </div>
            </div>

            <div class="faq-item">
              <button type="button" class="faq-trigger" aria-expanded="false" aria-controls="faq-2">
                <span>Where are my goals saved, and can I delete them?</span>
                <span class="faq-icon" aria-hidden="true">+</span>
              </button>
              <div class="faq-panel" id="faq-2" hidden>
                If you install Goaal on your computer, your goals stay privately on your device unless you choose to share them. Online guest goals let you start in seconds, clear automatically after 30 days of inactivity, and can be deleted anytime from <strong>Guest &rarr; Delete my goals now</strong>. See our <a href="/privacy/">Privacy Policy</a>.
              </div>
            </div>

            <div class="faq-item">
              <button type="button" class="faq-trigger" aria-expanded="false" aria-controls="faq-3">
                <span>Which AI assistants work with Goaal?</span>
                <span class="faq-icon" aria-hidden="true">+</span>
              </button>
              <div class="faq-panel" id="faq-3" hidden>
                Claude, ChatGPT, Gemini, Grok, Kimi, Mistral, Perplexity, Manus, Muse, Claude Code, Codex, Grok Build, Windsurf, GitHub Copilot, Hermes, OpenClaw, and any other AI assistant that supports connecting to external tools.
              </div>
            </div>

            <div class="faq-item">
              <button type="button" class="faq-trigger" aria-expanded="false" aria-controls="faq-4">
                <span>How does private sharing work?</span>
                <span class="faq-icon" aria-hidden="true">+</span>
              </button>
              <div class="faq-panel" id="faq-4" hidden>
                When you share a goal from your computer, Goaal locks your tasks, notes, files, and messages on your device before sending them. The unlock code stays inside your private share link, so only people you invite can read it.
              </div>
            </div>

            <div class="faq-item">
              <button type="button" class="faq-trigger" aria-expanded="false" aria-controls="faq-5">
                <span>Is Goaal free, and what is Goaal+?</span>
                <span class="faq-icon" aria-hidden="true">+</span>
              </button>
              <div class="faq-panel" id="faq-5" hidden>
                Goaal is free to start, and its core app is open source. Later, we plan to offer optional accounts and a paid <strong>Goaal+</strong> plan for extra cloud storage, automatic cloud backups, and effortless syncing across all your devices.
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="band band-white closing-cta">
        <div class="container hero-centered" data-reveal>
          <h2 style="font-size: clamp(28px, 3.8vw, 42px); line-height: 1.08;">Every goal starts with a task.</h2>
          <p class="hero-lead">Map your first goal in seconds. No account needed.</p>
          <div class="hero-cta-row">
            <a class="btn btn-primary btn-lg" href="${APP}/">Open Goaal</a>
            <a class="btn btn-secondary btn-lg" href="/install/">Install CLI</a>
          </div>
        </div>
      </section>
`;

/* --------------------------------------------------------------------------
   2. /templates/
   -------------------------------------------------------------------------- */
const templatesBody = `
      <section class="band band-dotgrid">
        <div class="container">
          <div class="section-head-centered" data-reveal>
            <h1 style="font-size: clamp(28px, 4vw, 44px); line-height: 1.08;">Start from a template in one click</h1>
            <p>Click any template to open it right away in Goaal. Edit, share, or hand it to your AI assistant without creating an account.</p>
          </div>

          <div class="grid-2" data-stagger>
            <a class="tpl-card" href="${APP}/?template=school">
              <div>
                <h2 style="font-size: 19px;">School Project Breakdown</h2>
                <p style="margin-top: 6px; font-size: 14px;">Break a science fair, essay, or class presentation into bite-sized steps.</p>
              </div>
              ${miniTreeSvg('#059669')}
            </a>

            <a class="tpl-card" href="${APP}/?template=family">
              <div>
                <h2 style="font-size: 19px;">Family Week &amp; Routines</h2>
                <p style="margin-top: 6px; font-size: 14px;">Coordinate meals, school schedules, chores, and weekend outings on one board.</p>
              </div>
              ${miniTreeSvg('#10B981')}
            </a>

            <a class="tpl-card" href="${APP}/?template=webapp">
              <div>
                <h2 style="font-size: 19px;">Launch a Side Project</h2>
                <p style="margin-top: 6px; font-size: 14px;">Move cleanly from UX flows and core engineering to production launch.</p>
              </div>
              ${miniTreeSvg('#059669')}
            </a>

            <a class="tpl-card" href="${APP}/?template=agents">
              <div>
                <h2 style="font-size: 19px;">Ship with AI Agents</h2>
                <p style="margin-top: 6px; font-size: 14px;">Structure specs, agent tasks, rules, and human Review gates for Claude Code, Grok Build, and Codex.</p>
              </div>
              ${miniTreeSvg('#10B981')}
            </a>

            <a class="tpl-card" href="${APP}/?template=fitness">
              <div>
                <h2 style="font-size: 19px;">90-Day Fitness Reset</h2>
                <p style="margin-top: 6px; font-size: 14px;">Build steady weekly habits with base conditioning, mobility, and milestone checklists.</p>
              </div>
              ${miniTreeSvg('#F59E0B')}
            </a>

            <a class="tpl-card" href="${APP}/?template=sprint">
              <div>
                <h2 style="font-size: 19px;">Team Sprint (Human + AI)</h2>
                <p style="margin-top: 6px; font-size: 14px;">Align a small team on sprint goals, clear owners, and a lightweight review column.</p>
              </div>
              ${miniTreeSvg('#059669')}
            </a>
          </div>
        </div>
      </section>

      <section class="band band-white">
        <div class="container">
          <div class="section-head-centered" data-reveal>
            <h2>How starter templates work</h2>
            <p>Every template opens as a live, editable goal map in your browser. Customize it for your project or connect your AI tools right away.</p>
          </div>

          <div class="grid-3" data-stagger>
            <div class="card">
              <h3 style="font-size: 17px;">Open in one click</h3>
              <p style="margin-top: 8px; font-size: 14px;">Start immediately in online guest mode with no sign-up, or export your map anytime to keep on your own computer.</p>
            </div>
            <div class="card">
              <h3 style="font-size: 17px;">Track progress automatically</h3>
              <p style="margin-top: 8px; font-size: 14px;">Add subtasks, Markdown notes, checklists, and file attachments to any step and watch the main goal update as you check items off.</p>
            </div>
            <div class="card">
              <h3 style="font-size: 17px;">Share or hand off to AI</h3>
              <p style="margin-top: 8px; font-size: 14px;">Invite teammates with a private link, or <a href="/agents/">connect AI agents</a> via MCP to help plan, draft, and finish tasks.</p>
            </div>
          </div>
        </div>
      </section>
`;

/* --------------------------------------------------------------------------
   3. /agents/
   -------------------------------------------------------------------------- */
const agentsBody = `
      <section class="band band-dotgrid">
        <div class="container handoff-grid" data-stagger>
          <div>
            <h1 style="font-size: clamp(28px, 4vw, 44px); line-height: 1.08;">One shared map for Claude, ChatGPT, Grok Build, and Codex</h1>
            <p style="margin-top: 16px; font-size: 16px;">
              Give every AI assistant the same plan, the same rules, and the story of what was done before. Use it on your computer, or online at goaal.app.
            </p>
            <div style="margin-top: 24px; display: flex; flex-wrap: wrap; gap: 12px;">
              <a class="btn btn-primary btn-lg" href="/install/">Connect agents on your computer</a>
              <a class="btn btn-secondary btn-lg" href="/llms.txt">Guide for AI agents</a>
            </div>
          </div>

          <div class="handoff-card">
            <div class="handoff-card-head">gl_gig3 &middot; <strong>Build ticket website</strong></div>
            <div class="handoff-entry">
              <strong style="font-size: 14px;" translate="no">@claude-code</strong>
              <p style="margin-top: 4px; font-size: 14px;">I finished the main page. It is easy to read on a phone too.</p>
              <div style="margin-top: 12px;"><span class="tag tag-mint">${CHECK_ICON} Rules checked</span></div>
            </div>
            <div class="handoff-entry">
              <strong style="font-size: 14px;" translate="no">@grok-build</strong>
              <p style="margin-top: 4px; font-size: 14px;">I am taking the next step: the page where people pay.</p>
            </div>
          </div>
        </div>
      </section>

      <section class="band band-white">
        <div class="container">
          <div class="section-head-centered" data-reveal>
            <h2>Works with the AI tools you already use</h2>
          </div>

          <div class="grid-3" data-stagger>
            <div class="card">
              <h3 style="font-size: 17px;">Claude &amp; Codex on your computer</h3>
              <p style="margin-top: 8px; font-size: 14px;">One command finds Claude Code, Claude Desktop, and Codex on your computer, and connects them to Goaal.</p>
              <div class="code-block" translate="no">goaal connect</div>
            </div>
            <div class="card">
              <h3 style="font-size: 17px;">ChatGPT, Claude &amp; Grok online</h3>
              <p style="margin-top: 8px; font-size: 14px;">Add this link as a connector in the app, then allow access at goaal.app. Grok Build takes the same link.</p>
              <div class="code-block" translate="no">https://mcp.goaal.app/mcp</div>
            </div>
            <div class="card">
              <h3 style="font-size: 17px;">Goaal in your terminal</h3>
              <p style="margin-top: 8px; font-size: 14px;">Type short commands to see a goal or start a task. To use your goals online, sign in first with <code>goaal auth login</code>.</p>
              <div class="code-block" translate="no">goaal tree gl_gig<br>goaal task start gl_gig3</div>
            </div>
          </div>
        </div>
      </section>

      <section class="band band-paper">
        <div class="container">
          <div class="section-head-centered" data-reveal>
            <h2>Built for Model Context Protocol (MCP) and multi-agent workflows</h2>
            <p>Stop repeating context across different chat windows. Goaal gives every human and AI assistant one shared source of truth.</p>
          </div>

          <div class="grid-3" data-stagger>
            <div class="card">
              <h3 style="font-size: 17px;">Shared task rules &amp; review</h3>
              <p style="margin-top: 8px; font-size: 14px;">Attach plain-English rules to any task so agents check requirements before marking work done, and review finished milestones yourself.</p>
            </div>
            <div class="card">
              <h3 style="font-size: 17px;">Task chats &amp; clean handoffs</h3>
              <p style="margin-top: 8px; font-size: 14px;">Agents claim tasks so they never duplicate work, coordinate in per-task chats, and save checkpoints so the next agent picks up cleanly.</p>
            </div>
            <div class="card">
              <h3 style="font-size: 17px;">Local stdio or online OAuth MCP</h3>
              <p style="margin-top: 8px; font-size: 14px;">Run <code>goaal mcp</code> privately on your own computer, or connect remote apps to <code>https://mcp.goaal.app/mcp</code>. <a href="/templates/">Try a starter template</a>.</p>
            </div>
          </div>
        </div>
      </section>
`;

/* --------------------------------------------------------------------------
   4. /install/
   -------------------------------------------------------------------------- */
const installBody = `
      <section class="band band-dotgrid">
        <div class="container container-narrow">
          <div class="section-head-centered" data-reveal>
            <h1 style="font-size: clamp(28px, 4vw, 44px); line-height: 1.08;">Run Goaal on your own computer</h1>
            <p>Your goals live in <code>~/.goaal/</code> on your own disk, with 7 daily backups and zero cloud dependency. Requires <a href="https://nodejs.org" target="_blank" rel="noopener noreferrer">Node.js</a> 22.13 or newer.</p>
          </div>

          <div data-tabs data-reveal>
            <div class="tablist-wrap">
              <div class="tablist" role="tablist" aria-label="Choose your platform">
                <button type="button" class="tab-btn" role="tab" id="os-unix" aria-selected="true" aria-controls="os-panel-unix" tabindex="0">macOS &amp; Linux</button>
                <button type="button" class="tab-btn" role="tab" id="os-win" aria-selected="false" aria-controls="os-panel-win" tabindex="-1">Windows (PowerShell)</button>
                <button type="button" class="tab-btn" role="tab" id="os-ai" aria-selected="false" aria-controls="os-panel-ai" tabindex="-1">Ask your AI assistant</button>
              </div>
            </div>

            <div class="tabpanel" role="tabpanel" id="os-panel-unix" aria-labelledby="os-unix">
              <div class="card">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;">
                  <strong>1. Install Goaal &amp; its local server</strong>
                  <button type="button" class="btn btn-secondary btn-sm" data-copy="curl -fsSL https://goaal.app/install.sh | sh">Copy command</button>
                </div>
                <div class="code-block" translate="no">curl -fsSL https://goaal.app/install.sh | sh</div>
                <p style="margin-top: 16px;"><strong>2. Connect your AI agents &amp; open the app</strong></p>
                <div class="code-block" translate="no">goaal connect<br>goaal start</div>
              </div>
            </div>

            <div class="tabpanel" role="tabpanel" id="os-panel-win" aria-labelledby="os-win" hidden>
              <div class="card">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;">
                  <strong>1. Install Goaal in PowerShell</strong>
                  <button type="button" class="btn btn-secondary btn-sm" data-copy="irm https://goaal.app/install.ps1 | iex">Copy command</button>
                </div>
                <div class="code-block" translate="no">irm https://goaal.app/install.ps1 | iex</div>
                <p style="margin-top: 16px;"><strong>2. Connect your AI agents &amp; open the app</strong></p>
                <div class="code-block" translate="no">goaal connect<br>goaal start</div>
              </div>
            </div>

            <div class="tabpanel" role="tabpanel" id="os-panel-ai" aria-labelledby="os-ai" hidden>
              <div class="card">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;">
                  <strong>Paste this into Claude Code, Grok Build, or Codex</strong>
                  <button type="button" class="btn btn-secondary btn-sm" data-copy="Install Goaal for me by following https://goaal.app/install.md">Copy prompt</button>
                </div>
                <div class="code-block" translate="no">Install Goaal for me by following https://goaal.app/install.md</div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="band band-white">
        <div class="container">
          <div class="section-head-centered" data-reveal>
            <h2>What gets installed on your computer</h2>
            <p>Everything runs locally with zero cloud requirement. You stay in complete control of your files, backups, and connected AI agents.</p>
          </div>

          <div class="grid-3" data-stagger>
            <div class="card">
              <h3 style="font-size: 17px;">Local workspace &amp; backups</h3>
              <p style="margin-top: 8px; font-size: 14px;">Goals, tasks, notes, chats, and attachments stay in <code>~/.goaal/</code> with 7 daily backups and 20 saved versions.</p>
            </div>
            <div class="card">
              <h3 style="font-size: 17px;">Local web app &amp; Rust CLI</h3>
              <p style="margin-top: 8px; font-size: 14px;">Run <code>goaal start</code> to open your visual goal board at <code>http://127.0.0.1:4317</code>, or manage tasks directly from your shell.</p>
            </div>
            <div class="card">
              <h3 style="font-size: 17px;">Built-in MCP server</h3>
              <p style="margin-top: 8px; font-size: 14px;"><code>goaal connect</code> links Claude Code, Claude Desktop, Cursor, and Codex automatically. <a href="/agents/">Learn more about AI agents</a>.</p>
            </div>
          </div>
        </div>
      </section>
`;

/* --------------------------------------------------------------------------
   5. /terms/
   -------------------------------------------------------------------------- */
const termsBody = `
      <section class="band band-paper legal-hero">
        <div class="container" data-reveal>
          <a class="legal-back" href="/">&larr; Back to overview</a>
          <h1>Terms of Service</h1>
          <p class="legal-lead">Simple, plain-English terms for using Goaal online at <code>goaal.app</code> and our open-source software.</p>
          <div class="legal-meta-row">
            <span class="legal-updated">Last updated December 30, 2026</span>
            <nav class="legal-switcher" aria-label="Legal pages">
              <a href="/privacy/">Privacy</a>
              <a href="/terms/" aria-current="page">Terms of Service</a>
            </nav>
          </div>
        </div>
      </section>

      <section class="band band-paper" style="padding-top: 8px;">
        <div class="container">
          <div class="legal-summary" data-stagger>
            <div class="legal-summary-card">
              <div class="trust-card-icon trust-card-icon--emerald" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
              </div>
              <h2>You own your work</h2>
              <p>Every goal, task, note, chat, and file you create in Goaal stays completely yours.</p>
            </div>

            <div class="legal-summary-card">
              <div class="trust-card-icon trust-card-icon--gold" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>
              </div>
              <h2>Open source under MIT</h2>
              <p>Goaal’s code is free to inspect, run privately on your own computer, or host yourself.</p>
            </div>

            <div class="legal-summary-card">
              <div class="trust-card-icon trust-card-icon--emerald" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
              </div>
              <h2>Guest mode auto-cleans</h2>
              <p>Start without an account anytime. Inactive online guest spaces clear automatically after 30 days.</p>
            </div>
          </div>

          <div class="legal-layout">
            <nav class="legal-toc" aria-label="On this page">
              <a href="#software">Open source &amp; online service</a>
              <a href="#ownership">Your content &amp; ownership</a>
              <a href="#guest-mode">Guest mode &amp; expiry</a>
              <a href="#acceptable-use">Acceptable use</a>
              <a href="#ai-tools">Connected AI apps</a>
              <a href="#liability">Disclaimers &amp; liability</a>
              <a href="#contact">Contact</a>
            </nav>

            <div class="legal-body">
              <div class="prose-section" id="software">
                <h2>Open-source software &amp; online service</h2>
                <p>Goaal’s source code (the web app, local server, command-line tool, and sharing service) is licensed under the <a href="${REPO}/blob/main/LICENSE" target="_blank" rel="noopener noreferrer">MIT License</a>. These terms cover your use of the online web app and hosted services at <strong>goaal.app</strong>, <strong>api.goaal.app</strong>, and <strong>mcp.goaal.app</strong>.</p>
              </div>

              <div class="prose-section" id="ownership">
                <h2>Your content &amp; ownership</h2>
                <p>You keep full ownership of all goals, tasks, notes, chats, and files you create in Goaal. You only give us the limited technical permission needed to save, display, sync, and back up your workspace at your direction while you use the online service.</p>
              </div>

              <div class="prose-section" id="guest-mode">
                <h2>Online guest mode &amp; auto-expiry</h2>
                <p>You can start without an account using online guest mode. Guest spaces are temporary: if a guest space is inactive for <strong>30 days</strong>, it is automatically deleted along with its tasks, chats, and files. You can export your goals or delete them immediately at any time inside the app.</p>
                <p>Optional user accounts (for cloud backup and multi-device sync) and an optional paid <strong>Goaal+</strong> plan may be offered in the future. If introduced, we will share any billing or account terms clearly before you choose to sign up.</p>
              </div>

              <div class="prose-section" id="acceptable-use">
                <h2>Acceptable use</h2>
                <ul>
                  <li>Do not break applicable laws, infringe other people’s rights, or upload malware or abusive content.</li>
                  <li>Do not try to overload, disrupt, scrape, or bypass security limits on our servers or sharing service.</li>
                  <li>Do not store highly sensitive secrets (such as raw passwords or payment card numbers) in online guest spaces.</li>
                </ul>
              </div>

              <div class="prose-section" id="ai-tools">
                <h2>Connected AI apps &amp; assistants</h2>
                <p>When you connect external AI assistants (such as Claude, ChatGPT, Gemini, Grok, Grok Build, or Codex) to Goaal, those providers handle the data you let them read or edit under their own terms and privacy policies.</p>
              </div>

              <div class="prose-section" id="liability">
                <h2>Disclaimers &amp; limitation of liability</h2>
                <p>Consistent with the MIT License, Goaal and its online services are provided <strong>“as is”</strong> without warranties of any kind. To the maximum extent allowed by law, Goaal and its contributors are not liable for indirect, incidental, special, or consequential damages, or loss of data from using the service.</p>
              </div>

              <div class="prose-section" id="contact">
                <h2>Contact</h2>
                <p>Have questions about these terms? Reach us on <a href="${REPO}/issues" target="_blank" rel="noopener noreferrer">GitHub Issues</a> or email <a href="mailto:privacy@goaal.app">privacy@goaal.app</a>.</p>
              </div>
            </div>
          </div>
        </div>
      </section>
`;

/* --------------------------------------------------------------------------
   6. /privacy/
   -------------------------------------------------------------------------- */
const privacyBody = `
      <section class="band band-paper legal-hero">
        <div class="container" data-reveal>
          <a class="legal-back" href="/">&larr; Back to overview</a>
          <h1>Privacy</h1>
          <p class="legal-lead">Goaal is built to respect your work. Here is a clear look at what is saved on your device or online, how it is protected, and how to delete it anytime.</p>
          <div class="legal-meta-row">
            <span class="legal-updated">Last updated December 30, 2026</span>
            <nav class="legal-switcher" aria-label="Legal pages">
              <a href="/privacy/" aria-current="page">Privacy</a>
              <a href="/terms/">Terms of Service</a>
            </nav>
          </div>
        </div>
      </section>

      <section class="band band-paper" style="padding-top: 8px;">
        <div class="container">
          <div class="legal-summary" data-stagger>
            <div class="legal-summary-card">
              <div class="trust-card-icon trust-card-icon--emerald" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/></svg>
              </div>
              <h2>Saved on your device first</h2>
              <p>When you run Goaal on your own computer, your goals stay on your device and are never uploaded to our servers.</p>
            </div>

            <div class="legal-summary-card">
              <div class="trust-card-icon trust-card-icon--gold" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
              </div>
              <h2>No ads, no selling, no AI training</h2>
              <p>We never sell your data, run third-party ad trackers, or use your goals or chats to train AI models.</p>
            </div>

            <div class="legal-summary-card">
              <div class="trust-card-icon trust-card-icon--emerald" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>
              </div>
              <h2>Delete in one click</h2>
              <p>Remove your online guest workspace immediately inside the app, or let inactive spaces clear after 30 days.</p>
            </div>
          </div>

          <div class="legal-layout">
            <nav class="legal-toc" aria-label="On this page">
              <a href="#local">On your computer</a>
              <a href="#online">Online guest mode</a>
              <a href="#infrastructure">Hosting &amp; connected AI</a>
              <a href="#delete">Delete &amp; your rights</a>
              <a href="#contact">Contact &amp; updates</a>
            </nav>

            <div class="legal-body">
              <div class="prose-section" id="local">
                <h2>Using Goaal on your computer</h2>
                <p>When you run Goaal locally, your goals, tasks, notes, files, and chats are saved directly in a folder on your own computer (<code>~/.goaal/</code>). The app opens your local workspace without sending its contents to Goaal’s servers.</p>
                <p><strong>Private, locked shared goals:</strong> If you choose to share a local goal, Goaal locks your tasks, notes, chats, and member names on your device before sending them through the sharing service. The server cannot read what is inside and automatically clears inactive shared goals after 90 days or when you stop sharing.</p>
              </div>

              <div class="prose-section" id="online">
                <h2>Using Goaal online as a guest</h2>
                <p>You can start without an account in online guest mode, so we do not ask for your name or email address. Optional accounts (for cloud backup and syncing across devices) are planned later. To run your guest workspace, we store:</p>
                <ul>
                  <li><strong>Your workspace content:</strong> The goals, tasks, notes, dates, files, chats, and saved versions you create in guest mode.</li>
                  <li><strong>Session details:</strong> A random session ID and expiry date used to keep your guest space working.</li>
                  <li><strong>Essential browser storage:</strong> Your guest access key, display theme (<code>goal_organogram_theme</code>), and language choice (<code>goaal_locale</code>) stay in your browser’s local storage.</li>
                </ul>
                <p>Online guest workspaces are protected while traveling over the network and while saved on our servers, but unlike local shared goals, they are <strong>not end-to-end encrypted</strong>. Please avoid storing passwords or sensitive credentials in guest workspaces.</p>
              </div>

              <div class="prose-section" id="infrastructure">
                <h2>Hosting, cookies &amp; connected AI</h2>
                <p><strong>Cloudflare (hosting partner):</strong> Goaal’s online service runs on <strong>Cloudflare</strong>, which handles standard network details like IP addresses to deliver pages quickly and block abuse. See <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noopener noreferrer">Cloudflare’s Privacy Policy</a>.</p>
                <p><strong>Connected AI apps:</strong> If you connect external AI assistants (such as Claude, ChatGPT, Gemini, Grok, Grok Build, or Codex) to your local or online workspace, those providers receive the goal data you choose to share with them under their own privacy policies.</p>
                <p><strong>Cookies &amp; browser storage:</strong> Goaal sets zero advertising or tracking cookies by default. You can check or change your storage preferences anytime in <button type="button" class="btn btn-secondary btn-sm" data-open-cookies style="margin-left: 6px;">Cookie Preferences</button>.</p>
              </div>

              <div class="prose-section" id="delete">
                <h2>Deletion, retention &amp; your rights</h2>
                <p>Online guest workspaces expire automatically after <strong>30 days of inactivity</strong>. You can also delete your online guest workspace immediately anytime inside the app:</p>
                <div class="legal-callout">
                  <strong class="legal-callout-title">Open Goaal &rarr; Guest &rarr; Delete my goals now</strong>
                  <p>This immediately removes your goals, files, chats, and history from our active servers and clears the copy in your browser. Automated recovery backups are overwritten within 30 days.</p>
                </div>
                <p>Depending on where you live (including under the <strong>EU/UK GDPR</strong>, <strong>California CCPA/CPRA</strong>, and <strong>Nigeria Data Protection Act (NDPA)</strong>), you have the right to access, export, correct, or delete your data, and to object to or limit processing. We never sell or share personal information for advertising.</p>
                <p><strong>Children’s privacy:</strong> Goaal’s online service is not directed to children under 13 (or the minimum digital consent age where you live) without a parent or guardian. Families and parents are welcome to use Goaal locally or together with children to plan school projects and daily routines.</p>
              </div>

              <div class="prose-section" id="contact">
                <h2>Contact &amp; updates</h2>
                <p>For privacy questions, data-rights requests, or security reports, email <a href="mailto:privacy@goaal.app">privacy@goaal.app</a>, open a <a href="${REPO}/issues" target="_blank" rel="noopener noreferrer">GitHub Issue</a>, or submit a private report through <a href="${REPO}/security/advisories/new" target="_blank" rel="noopener noreferrer">GitHub Security Advisories</a>.</p>
              </div>
            </div>
          </div>
        </div>
      </section>
`;

const pages: PageOptions[] = [
  {
    path: '/',
    title: 'Goaal | Visual Goal & Task Board for Teams and AI Agents',
    description: 'Turn big goals into visual task maps for you, your team, and AI agents like Claude, ChatGPT, Gemini, and Codex. Free, open-source, local-first or online.',
    activeNav: 'overview',
    jsonLd: overviewJsonLd,
    body: overviewBody,
  },
  {
    path: '/templates/',
    title: 'Goal & Task Board Templates for Teams & AI | Goaal',
    description: 'Open free 1-click goal map templates for families, school projects, 90-day fitness, side projects, team sprints, and AI coding agents. No account needed.',
    activeNav: 'templates',
    jsonLd: templatesJsonLd,
    body: templatesBody,
  },
  {
    path: '/agents/',
    title: 'Goaal for AI Agents | Shared MCP Task Board & Rules',
    description: 'Connect Claude Code, ChatGPT, Gemini, Grok Build, and Codex to one shared MCP goal board. Enforce task rules, coordinate in task chats, and hand off work.',
    activeNav: 'agents',
    jsonLd: agentsJsonLd,
    body: agentsBody,
  },
  {
    path: '/install/',
    title: 'Install Goaal | Local Goal Board, CLI & MCP Server',
    description: 'Install Goaal locally with the Rust CLI and MCP server on macOS, Windows, or Linux. Keep goals in ~/.goaal/ and connect your AI agents in seconds.',
    activeNav: 'install',
    jsonLd: installJsonLd,
    body: installBody,
  },
  {
    path: '/terms/',
    title: 'Terms of Service | Goaal',
    description: 'Plain-English Terms of Service for Goaal: MIT open-source license, full ownership of your goals and files, online guest mode expiry, and acceptable use.',
    jsonLd: termsJsonLd,
    body: termsBody,
  },
  {
    path: '/privacy/',
    title: 'Privacy Policy | Goaal',
    description: 'How Goaal protects your goals locally and online: end-to-end encrypted local sharing, zero ad trackers, 30-day guest retention, and one-click deletion.',
    jsonLd: privacyJsonLd,
    body: privacyBody,
  },
];

// Address -> HTML.
export const renderPages = (): Map<string, string> => new Map(pages.map(page => [page.path, layout(page)]));

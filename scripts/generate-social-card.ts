#!/usr/bin/env node
// Generates packages/app/public/social-card.png (1280x640) matching Goaal's Brand tokens.
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';

const out = fileURLToPath(new URL('../packages/app/public/social-card.png', import.meta.url));

const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="640" viewBox="0 0 1280 640">
  <defs>
    <pattern id="dots" width="24" height="24" patternUnits="userSpaceOnUse">
      <circle cx="12" cy="12" r="1.35" fill="#D5D2C9"/>
    </pattern>
    <linearGradient id="indigoGlow" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#4F46E5" stop-opacity="0.12"/>
      <stop offset="100%" stop-color="#10B981" stop-opacity="0.06"/>
    </linearGradient>
    <filter id="cardShadow" x="-10%" y="-10%" width="125%" height="130%">
      <feDropShadow dx="0" dy="14" stdDeviation="18" flood-color="#11131A" flood-opacity="0.10"/>
    </filter>
  </defs>

  <!-- Warm drafting-paper canvas + 24px dot-grid -->
  <rect width="1280" height="640" fill="#F7F6F2"/>
  <rect width="1280" height="640" fill="url(#dots)"/>
  <ellipse cx="980" cy="300" rx="340" ry="260" fill="url(#indigoGlow)"/>

  <!-- Left column: Brand mark + Slogan -->
  <g transform="translate(76, 86)">
    <rect width="54" height="54" rx="13" fill="#4F46E5"/>
    <path d="M27 21 C27 29.5 16 27.5 16 35.5 M27 21 C27 29.5 38 27.5 38 35.5" fill="none" stroke="#FFFFFF" stroke-width="2.6" stroke-linecap="round"/>
    <circle cx="27" cy="16.5" r="4.5" fill="#FFFFFF"/>
    <circle cx="16" cy="38.5" r="4.1" fill="#A5B4FC"/>
    <circle cx="38" cy="38.5" r="4.1" fill="#6EE7B7"/>
    <text x="70" y="38" fill="#11131A" font-family="sans-serif" font-size="34" font-weight="700" letter-spacing="-0.8">Goaal</text>
  </g>

  <text x="76" y="218" fill="#4F46E5" font-family="monospace" font-size="16" font-weight="700" letter-spacing="2">SPATIAL GOAL MAP</text>

  <text x="76" y="294" fill="#11131A" font-family="sans-serif" font-size="60" font-weight="700" letter-spacing="-1.6">Every goal starts</text>
  <text x="76" y="362" fill="#11131A" font-family="sans-serif" font-size="60" font-weight="700" letter-spacing="-1.6">with a task.</text>

  <text x="76" y="424" fill="#525866" font-family="sans-serif" font-size="25" font-weight="400">One calm map for you, your family,</text>
  <text x="76" y="458" fill="#525866" font-family="sans-serif" font-size="25" font-weight="400">your team, and your AI.</text>

  <!-- Bottom pills -->
  <g transform="translate(76, 514)">
    <rect width="194" height="44" rx="22" fill="#11131A"/>
    <text x="97" y="28" text-anchor="middle" fill="#F5F6FA" font-family="sans-serif" font-size="17" font-weight="600">goaal.app</text>
    <rect x="210" width="234" height="44" rx="22" fill="#FFFFFF" stroke="#E4E2DC" stroke-width="1.5"/>
    <circle cx="234" cy="22" r="5" fill="#10B981"/>
    <text x="250" y="28" fill="#11131A" font-family="sans-serif" font-size="16" font-weight="600">Start without an account</text>
  </g>

  <!-- Right column: Realistic Goaal mini-map preview card -->
  <g transform="translate(694, 72)" filter="url(#cardShadow)">
    <rect width="510" height="496" rx="24" fill="#11131A" stroke="#272B38" stroke-width="2"/>
    <!-- Subtle inner dot grid -->
    <rect x="16" y="64" width="478" height="416" rx="16" fill="#181B24" stroke="#272B38" stroke-width="1"/>

    <!-- Window chrome -->
    <circle cx="38" cy="34" r="6" fill="#272B38"/>
    <circle cx="58" cy="34" r="6" fill="#272B38"/>
    <circle cx="78" cy="34" r="6" fill="#272B38"/>
    <rect x="108" y="20" width="166" height="28" rx="14" fill="#181B24" stroke="#272B38" stroke-width="1"/>
    <text x="124" y="39" fill="#F5F6FA" font-family="sans-serif" font-size="13" font-weight="600">Launch Side Project</text>
    <rect x="410" y="20" width="76" height="28" rx="14" fill="#10B981" fill-opacity="0.18" stroke="#10B981" stroke-opacity="0.4"/>
    <text x="448" y="39" text-anchor="middle" fill="#6EE7B7" font-family="monospace" font-size="13" font-weight="700">67%</text>

    <!-- Bezier connectors -->
    <path d="M255 170 C255 215 142 200 142 246" fill="none" stroke="#818CF8" stroke-width="2.5" stroke-linecap="round"/>
    <path d="M255 170 C255 215 368 200 368 246" fill="none" stroke="#6EE7B7" stroke-width="2.5" stroke-linecap="round"/>
    <path d="M142 332 C142 360 142 364 142 384" fill="none" stroke="#272B38" stroke-width="2" stroke-linecap="round"/>
    <path d="M368 332 C368 360 368 364 368 384" fill="none" stroke="#F59E0B" stroke-width="2.2" stroke-linecap="round"/>

    <!-- Root Goal Node -->
    <rect x="132" y="92" width="246" height="78" rx="16" fill="#202432" stroke="#4F46E5" stroke-width="2"/>
    <rect x="148" y="106" width="66" height="22" rx="11" fill="#4F46E5" fill-opacity="0.25"/>
    <text x="181" y="121" text-anchor="middle" fill="#A5B4FC" font-family="monospace" font-size="12" font-weight="700">gl_kfm</text>
    <text x="148" y="151" fill="#F5F6FA" font-family="sans-serif" font-size="18" font-weight="700">Launch Side Project</text>
    <circle cx="255" cy="170" r="5" fill="#4F46E5" stroke="#181B24" stroke-width="2"/>

    <!-- Left Milestone Node (Completed) -->
    <rect x="38" y="246" width="208" height="86" rx="14" fill="#11131A" stroke="#10B981" stroke-width="1.5"/>
    <circle cx="60" cy="272" r="9" fill="#10B981"/>
    <path d="M56 272 L59 275 L64.5 268.5" fill="none" stroke="#11131A" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
    <text x="78" y="277" fill="#6EE7B7" font-family="monospace" font-size="12" font-weight="600">gl_kfm2</text>
    <text x="52" y="308" fill="#F5F6FA" font-family="sans-serif" font-size="15" font-weight="600">Design landing map</text>

    <!-- Right Milestone Node (Agent working) -->
    <rect x="264" y="246" width="208" height="86" rx="14" fill="#11131A" stroke="#818CF8" stroke-width="1.5"/>
    <circle cx="286" cy="272" r="6" fill="#818CF8"/>
    <text x="302" y="277" fill="#A5B4FC" font-family="monospace" font-size="12" font-weight="600">gl_kfm5</text>
    <text x="278" y="308" fill="#F5F6FA" font-family="sans-serif" font-size="15" font-weight="600">Wire API &amp; tests</text>

    <!-- Bottom Left Task -->
    <rect x="38" y="384" width="208" height="72" rx="14" fill="#11131A" stroke="#272B38" stroke-width="1.5"/>
    <text x="54" y="410" fill="#9AA1B2" font-family="monospace" font-size="11">gl_kfm3 · DONE</text>
    <text x="54" y="436" fill="#F5F6FA" font-family="sans-serif" font-size="14" font-weight="500">Share with family</text>

    <!-- Bottom Right Task (Review Amber) -->
    <rect x="264" y="384" width="208" height="72" rx="14" fill="#11131A" stroke="#F59E0B" stroke-width="1.5"/>
    <circle cx="282" cy="406" r="4.5" fill="#F59E0B"/>
    <text x="294" y="410" fill="#FCD34D" font-family="monospace" font-size="11" font-weight="600">REVIEW · @codex</text>
    <text x="278" y="436" fill="#F5F6FA" font-family="sans-serif" font-size="14" font-weight="500">2/2 rules verified</text>
  </g>
</svg>
`;

await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toFile(out);
console.log('Wrote', out);

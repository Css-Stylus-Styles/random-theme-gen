#!/usr/bin/env node
/**
 * @file verify-classify.mjs
 * Offline regression fixtures for the auto-mapper classification tie-break.
 *
 * These reproduce the real-world name/usage inputs of two benchmark sites
 * WITHOUT touching the network: a Wikipedia-like design-token dump (a fill
 * variable whose name ties Surfaces/Text/Actions) and a Hacker-News-like page
 * whose colours are all synthesized presentational-hint tokens.
 *
 * Run: node extension/test/verify-classify.mjs (exit 1 on FAIL).
 */
import { classifySiteToken, classifyAllSiteTokens } from '../src/bridge/auto-mapper.js';
import { projectThemeToSite } from '../src/bridge/theme-projector.js';
import { parseOklch } from '../src/engine/color-math.js';

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`);
  return !!ok;
}

const tok = (key, usedOn, l, c, h = 210.3, virtualCategory = null) => ({
  key,
  rawValue: 'oklch(' + l + ' ' + c + ' ' + h + ')',
  formatKind: 'color',
  originalOklch: { l, c, h, a: 1 },
  usedOn,
  virtualCategory,
});

// ---------------------------------------------------------------- fixtures
// Wikipedia-ish: a light skin whose design tokens are named `--<property>-<scale>
// <tone>` (Codex/Evergreen vocabulary). `--background-color-neutral-subtle` is a
// FILL: `subtle` is a tone word, `neutral` is an action word, so the name votes
// Surfaces 3 / Text 3 / Actions 1 and the fill must still win.
const WIKI = [
  tok('--background-color-base', ['background-color'], 0.99, 0.002),
  tok('--background-color-neutral', ['background-color'], 0.97, 0.004),
  tok('--background-color-neutral-subtle', ['background-color'], 0.93, 0.006),
  tok('--background-color-interactive', ['background-color'], 0.88, 0.0),
  tok('--color-base', ['color'], 0.15, 0.01),
  tok('--color-subtle', ['color'], 0.55, 0.01),
  tok('--color-progressive', ['color'], 0.42, 0.11, 264),
  tok('--border-color-base', ['border-color'], 0.82, 0.006),
  tok('--border-color-subtle', ['border-color'], 0.92, 0.0),
];

// Hacker-News-ish: zero custom properties; every colour is a presentational
// hint captured as a `--ntb-*` token, which must classify by its bucket.
const HN = [
  tok('--ntb-bg-f6f6ef', ['background-color'], 0.965, 0.004, 96.0, 'Surfaces'),
  tok('--ntb-bg-ff6600', ['background-color'], 0.64, 0.186, 40.0, 'Surfaces'),
  tok('--ntb-link-000000', ['color'], 0.0, 0.0, 0.0, 'Accent'),
  tok('--ntb-muted-828282', ['color'], 0.55, 0.0, 0.0, 'Text'),
  tok('--ntb-border-eeeeee', ['border-color'], 0.945, 0.0, 0.0, 'Borders'),
  tok('--ntb-base-bg', ['background-color'], 1.0, 0.002, 0.0, 'Surfaces'),
  tok('--ntb-base-text', ['color'], 0.0, 0.0, 0.0, 'Text'),
  tok('--ntb-base-link', ['color'], 0.0, 0.0, 0.0, 'Accent'),
];

// Tailwind/shadcn-ish: the same fill/ink tie resolved by usage.
const TW = [
  tok('--primary', ['background-color'], 0.55, 0.16),
  tok('--primary-foreground', ['color'], 0.98, 0.0),
  tok('--muted', ['background-color'], 0.92, 0.008),
  tok('--muted-foreground', ['color'], 0.52, 0.01),
  tok('--card', ['background-color'], 0.97, 0.003),
  tok('--card-text', ['color'], 0.22, 0.01),
];

const ENGINE_FIXTURE = {
  '--app-bg': 'oklch(0.98 0.004 210)',
  '--surface-1': 'oklch(0.96 0.004 210)',
  '--surface-2': 'oklch(0.93 0.006 210)',
  '--surface-3': 'oklch(0.9 0.008 210)',
  '--text-primary': 'oklch(0.18 0.01 210)',
  '--text-secondary': 'oklch(0.42 0.01 210)',
  '--text-tertiary': 'oklch(0.62 0.01 210)',
  '--border-dim': 'oklch(0.86 0.006 210)',
  '--border-strong': 'oklch(0.6 0.02 210)',
  '--accent-marker': 'oklch(0.42 0.11 264)',
  '--primary-fill': 'oklch(0.45 0.13 210)',
  '--primary-content': 'oklch(0.97 0.01 210)',
  '--secondary-fill': 'oklch(0.9 0.03 205)',
  '--secondary-content': 'oklch(0.22 0.02 210)',
  '--status-success': 'oklch(0.45 0.12 150)',
  '--status-warning': 'oklch(0.6 0.12 85)',
  '--status-danger': 'oklch(0.5 0.16 25)',
};

const cat = (tokens, key, mode) => classifySiteToken(tokens.find((t) => t.key === key), mode).category;
const role = (tokens, key, mode) => classifySiteToken(tokens.find((t) => t.key === key), mode).role;

function groupWikipediaLike() {
  console.log('\n== Wikipedia-like: a name-score tie must not land a fill in Text ==');
  const subtle = classifySiteToken(WIKI.find((t) => t.key === '--background-color-neutral-subtle'), 'light');
  check('--background-color-neutral-subtle -> Surfaces', subtle.category === 'Surfaces', subtle.category);
  check('subtle fill is not painted as tertiary ink', subtle.role !== '--text-tertiary', subtle.role);
  check('--background-color-neutral -> Surfaces', cat(WIKI, '--background-color-neutral', 'light') === 'Surfaces');
  check('--border-color-subtle stays Borders', cat(WIKI, '--border-color-subtle', 'light') === 'Borders');
  check('--color-subtle stays Text (ink usage wins)', cat(WIKI, '--color-subtle', 'light') === 'Text');
  check('--color-progressive stays Accent/Text ink, never Surfaces',
    ['Text', 'Accent'].includes(cat(WIKI, '--color-progressive', 'light')), cat(WIKI, '--color-progressive', 'light'));

  // The tie-break must survive projection: a fill never becomes tertiary ink.
  const engine = { '--app-bg': 'oklch(0.99 0.002 210)', '--surface-1': 'oklch(0.96 0.004 210)', '--surface-2': 'oklch(0.93 0.006 210)', '--surface-3': 'oklch(0.9 0.008 210)',
    '--text-primary': 'oklch(0.18 0.01 210)', '--text-secondary': 'oklch(0.42 0.01 210)', '--text-tertiary': 'oklch(0.62 0.01 210)',
    '--border-dim': 'oklch(0.86 0.006 210)', '--border-strong': 'oklch(0.6 0.02 210)', '--accent-marker': 'oklch(0.42 0.11 264)' };
  const proj = projectThemeToSite(engine, WIKI, 'light', null, { contrastFloor: 0 });
  const subtleCss = parseOklch(proj.siteTokens['--background-color-neutral-subtle']);
  check('projected subtle fill is light (L >= 0.8)', !!subtleCss && subtleCss.l >= 0.8, proj.siteTokens['--background-color-neutral-subtle']);
  const baseCss = parseOklch(proj.siteTokens['--color-base']);
  check('projected body ink is dark (L <= 0.35)', !!baseCss && baseCss.l <= 0.35, proj.siteTokens['--color-base']);
}

function groupHackerNewsLike() {
  console.log('\n== Hacker-News-like: synthesized tokens classify by bucket, not by name ==');
  const kinds = classifyAllSiteTokens(HN, 'light');
  const byKey = Object.fromEntries(kinds.map((t) => [t.key, t]));
  check('--ntb-bg-f6f6ef -> Surfaces', byKey['--ntb-bg-f6f6ef'].category === 'Surfaces', byKey['--ntb-bg-f6f6ef'].category);
  check('--ntb-bg-ff6600 (accented header) -> Surfaces', byKey['--ntb-bg-ff6600'].category === 'Surfaces', byKey['--ntb-bg-ff6600'].category);
  check('--ntb-link-000000 -> Accent', byKey['--ntb-link-000000'].category === 'Accent', byKey['--ntb-link-000000'].category);
  check('--ntb-muted-828282 -> Text', byKey['--ntb-muted-828282'].category === 'Text', byKey['--ntb-muted-828282'].category);
  check('--ntb-border-eeeeee -> Borders', byKey['--ntb-border-eeeeee'].category === 'Borders', byKey['--ntb-border-eeeeee'].category);
  check('--ntb-base-bg -> Surfaces', byKey['--ntb-base-bg'].category === 'Surfaces', byKey['--ntb-base-bg'].category);
  check('no NaN/Infinity in any classified role', kinds.every((t) => !/NaN|Infinity/.test(String(t.role) + String(t.category))));
}

function groupUsageTies() {
  console.log('\n== Usage outweighs the static category order ==');
  // `--primary` is a control name, so a fill paints a control surface (Actions),
  // never ink; what must not happen is a fill projected as a text colour.
  const primary = classifySiteToken(TW.find((t) => t.key === '--primary'), 'dark');
  check('--primary used as background-color -> Actions (control surface)', primary.category === 'Actions', primary.category);
  check('--primary fill never becomes text ink', !/text/.test(primary.role), primary.role);
  check('--primary-foreground used as color -> Text', cat(TW, '--primary-foreground', 'dark') === 'Text', cat(TW, '--primary-foreground', 'dark'));
  // `--muted` is a dual-use token (both a faded fill and faded ink); the tone word
  // makes it the faded INK here, which is the shadcn contract.
  check('--muted used as background-color -> Text (tone word wins dual use)', cat(TW, '--muted', 'light') === 'Text', cat(TW, '--muted', 'light'));
  check('--card-text (fill+ink mixed, text name) -> Text', cat(TW, '--card-text', 'dark') === 'Text', cat(TW, '--card-text', 'dark'));
  const ambiguous = tok('--background-and-text', ['color', 'background-color'], 0.5, 0.0);
  const amb = classifySiteToken(ambiguous, 'dark');
  check('genuinely ambiguous fill+ink keeps a finite category', typeof amb.category === 'string' && amb.category.length > 0, amb.category);
}

function groupEngineSanity() {
  console.log('\n== Projection sanity on both fixtures ==');
  // A fixed engine palette keeps this suite offline and independent of palette
  // tuning; it is exactly the 17 roles the projector consumes.
  const engine = ENGINE_FIXTURE;
  for (const [name, tokens] of [['wiki', WIKI], ['hn', HN]]) {
    const proj = projectThemeToSite(engine, tokens, 'light', null, {});
    check(name + ': every token projected, no NaN', Object.keys(proj.siteTokens).length === tokens.length && Object.values(proj.siteTokens).every((v) => !/NaN|Infinity/.test(String(v))),
      Object.keys(proj.siteTokens).length + '/' + tokens.length);
  }
}

groupWikipediaLike();
groupHackerNewsLike();
groupUsageTies();
groupEngineSanity();

const failed = results.filter((r) => !r.ok);
console.log(`\nSUMMARY: ${results.length - failed.length}/${results.length} fixtures passed, ${failed.length} failed`);
if (failed.length) process.exit(1);
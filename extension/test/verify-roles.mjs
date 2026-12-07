#!/usr/bin/env node
/**
 * @file verify-roles.mjs
 * Offline checks for src/engine/roles.js: the WCAG targets per role, large-text
 * detection, ink and surface role priority, and pair scoring. No browser needed.
 *
 * Run: node extension/test/verify-roles.mjs (exit 1 on FAIL).
 */
import {
  WCAG, INK_ROLES, SURFACE_ROLES, ROLE_TABLE,
  isLargeText, requiredRatio, inkRoleOf, surfaceRoleOf, scorePair,
} from '../src/engine/roles.js';

let failed = 0;
let total = 0;
function check(name, ok, detail = '') {
  total++;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`);
}

// --- Table shape ------------------------------------------------------------
check('every ink role has a table row', INK_ROLES.every((r) => ROLE_TABLE[r] && ROLE_TABLE[r].kind === 'ink'));
check('every surface role has a table row', SURFACE_ROLES.every((r) => ROLE_TABLE[r] && ROLE_TABLE[r].kind === 'surface'));
check('no duplicate role names across surfaces and inks', new Set([...SURFACE_ROLES, ...INK_ROLES]).size === SURFACE_ROLES.length + INK_ROLES.length);

// --- WCAG thresholds --------------------------------------------------------
check('AA text target is 4.5', WCAG.AA.text === 4.5);
check('AA large text target is 3', WCAG.AA.large === 3);
check('AA non-text target is 3', WCAG.AA.nonText === 3);
check('AAA text target is 7', WCAG.AAA.text === 7);

// --- Large text -------------------------------------------------------------
check('24px regular is large', isLargeText(24, 400));
check('23px regular is not large', !isLargeText(23, 400));
check('18.66px bold is large', isLargeText(18.66, 700));
check('18.66px regular is not large', !isLargeText(18.66, 400));
check('18px bold is not large', !isLargeText(18, 700));

// --- Required ratio per role ------------------------------------------------
check('body text needs 4.5 at 16px', requiredRatio('body', { fontPx: 16, fontWeight: 400 }) === 4.5);
check('heading at 32px needs 3 (large)', requiredRatio('heading', { fontPx: 32, fontWeight: 400 }) === 3);
check('link at 14px needs 4.5', requiredRatio('link', { fontPx: 14 }) === 4.5);
check('border needs 3 regardless of size', requiredRatio('border', { fontPx: 10 }) === 3);
check('AAA body needs 7', requiredRatio('body', { fontPx: 16, level: 'AAA' }) === 7);
check('surface role needs 0 (no text on it)', requiredRatio('page') === 0);
check('unknown role needs 0', requiredRatio('nope') === 0);

// --- Ink role priority ------------------------------------------------------
check('h2 is heading', inkRoleOf({ tag: 'H2' }) === 'heading');
check('a[href] is link', inkRoleOf({ tag: 'A', isLink: true }) === 'link');
check('button is control', inkRoleOf({ tag: 'BUTTON' }) === 'control');
check('role=button on a div is control', inkRoleOf({ tag: 'DIV', role: 'button' }) === 'control');
check('role=heading on a div is heading', inkRoleOf({ tag: 'DIV', role: 'heading' }) === 'heading');
check('plain p is body', inkRoleOf({ tag: 'P' }) === 'body');
check('control beats link (button inside a link)', inkRoleOf({ tag: 'BUTTON', isLink: true }) === 'control');
check('link beats heading (heading wrapping a link)', inkRoleOf({ tag: 'H3', isLink: true }) === 'link');
check('status beats body', inkRoleOf({ tag: 'SPAN', status: true }) === 'status');
check('muted flag yields muted', inkRoleOf({ tag: 'SPAN', isMuted: true }) === 'muted');
check('empty measurement yields body', inkRoleOf({}) === 'body');

// --- Surface role ----------------------------------------------------------
check('page wins over everything', surfaceRoleOf({ isPage: true, isFixed: true, chroma: 0.2 }) === 'page');
check('fixed surface is overlay', surfaceRoleOf({ isFixed: true }) === 'overlay');
check('saturated surface is accent', surfaceRoleOf({ chroma: 0.15 }) === 'accent');
check('neutral inset is inset', surfaceRoleOf({ isInset: true, chroma: 0.01 }) === 'inset');
check('default surface is raised', surfaceRoleOf({}) === 'raised');

// --- Scoring ---------------------------------------------------------------
const pass = scorePair(4.5, 'body', { fontPx: 16 });
check('4.5 passes body text', pass.pass === true && pass.required === 4.5);
const fail = scorePair(4.49, 'body', { fontPx: 16 });
check('4.49 fails body text', fail.pass === false);
check('NaN ratio fails', scorePair(NaN, 'body').pass === false);
check('surface pair always passes (nothing to score)', scorePair(1, 'page').pass === true);

console.log(`\n${total - failed}/${total} passed`);
process.exit(failed ? 1 : 0);

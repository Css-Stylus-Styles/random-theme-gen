import { projectThemeToSite } from '../src/bridge/theme-projector.js';
const engine = { '--app-bg':'oklch(0.98 0.008 237)','--surface-1':'oklch(0.97 0.01 237)','--surface-2':'oklch(0.94 0.01 237)','--surface-3':'oklch(0.9 0.01 237)','--text-primary':'oklch(0.33 0.07 57)','--text-secondary':'oklch(0.45 0.05 57)','--text-tertiary':'oklch(0.55 0.04 57)','--primary-fill':'oklch(0.5 0.15 250)','--primary-content':'oklch(0.98 0 0)','--secondary-fill':'oklch(0.9 0.03 250)','--secondary-content':'oklch(0.3 0.03 250)','--border-dim':'oklch(0.85 0.01 237)','--border-strong':'oklch(0.7 0.02 237)','--accent-marker':'oklch(0.807 0.11 57)','--status-success':'oklch(0.7 0.15 150)','--status-warning':'oklch(0.8 0.15 80)','--status-danger':'oklch(0.6 0.2 25)' };
const scanned = [
  { key:'--ntb-base-bg', category:'Surfaces', usedOn:['background-color'], formatKind:'color', originalOklch:{l:0.98,c:0.005,h:90,a:1}, bindings:[] },
  { key:'--ntb-base-text', category:'Text', usedOn:['color'], formatKind:'color', originalOklch:{l:0.2,c:0.01,h:250,a:1}, bindings:[{property:'color',selector:'body'}] },
  { key:'--ntb-base-link', category:'Accent', usedOn:['color'], formatKind:'color', originalOklch:{l:0.55,c:0.2,h:300,a:1}, bindings:[{property:'color',selector:'a'}] },
];
const out = projectThemeToSite(engine, scanned, 'light', null, { contrastFloor: 4.5, shuffleMode: 'pastel' });
console.log(Object.keys(out).join(' '), out.siteTokens);

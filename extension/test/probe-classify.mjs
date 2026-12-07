import { classifySiteToken } from '../src/bridge/auto-mapper.js';
const cases = [
  ['--fg-primary', ['color'], 0.92, 0.01, 'dark'],
  ['--bg-primary', ['background-color'], 0.16, 0.01, 'dark'],
  ['--text-primary', ['background-color'], 0.2, 0.01, 'light'],
  ['--surface-hover', ['color'], 0.3, 0.01, 'dark'],
  ['--gray-900', ['color'], 0.25, 0.01, 'light'],
  ['--gray-100', ['background-color'], 0.96, 0.005, 'light'],
  ['--ink', ['color'], 0.3, 0.02, 'light'],
  ['--c1', ['color'], 0.5, 0.01, 'dark'],
  ['--c2', ['background-color'], 0.5, 0.01, 'dark'],
  ['--zz', ['color','background-color'], 0.5, 0.01, 'dark'],
  ['--icon-bg', ['background-color'], 0.4, 0.01, 'dark'],
  ['--nav-link', ['color'], 0.7, 0.12, 'dark'],
  ['--panel-text', ['color'], 0.8, 0.01, 'dark'],
  ['--header-bg', ['background-color'], 0.2, 0.01, 'dark'],
];
for (const [name, usedOn, l, c, mode] of cases) {
  const r = classifySiteToken({ key: name, usedOn, originalOklch: { l, c, h: 250, a: 1 } }, mode);
  console.log(name.padEnd(16), usedOn.join(',').padEnd(26), mode.padEnd(6), '->', r.category.padEnd(10), r.role);
}

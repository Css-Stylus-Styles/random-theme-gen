import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
const root = resolve('src');
const files = [];
(function walk(d){ for (const f of readdirSync(d)) { const p = join(d,f); statSync(p).isDirectory() ? walk(p) : p.endsWith('.js') && files.push(p); } })(root);
let problems = 0;
for (const f of files) {
  const src = readFileSync(f, 'utf8');
  const re = /import\s*\{([^}]*)\}\s*from\s*'([^']+)'/g;
  let m;
  while ((m = re.exec(src))) {
    const target = resolve(dirname(f), m[2]);
    let exp;
    try { exp = readFileSync(target, 'utf8'); } catch { console.log('MISSING MODULE', f, m[2]); problems++; continue; }
    for (let name of m[1].split(',').map(s => s.trim()).filter(Boolean)) {
      name = name.split(/\s+as\s+/)[0].trim();
      const ok = new RegExp(`export\\s+(?:async\\s+)?(?:function\\*?|const|let|var|class)\\s+${name}\\b|export\\s*\\{[^}]*\\b${name}\\b`).test(exp);
      if (!ok) { console.log('MISSING EXPORT', f, '->', m[2], name); problems++; }
    }
  }
}
console.log('checked', files.length, 'files; problems:', problems);

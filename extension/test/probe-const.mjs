import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
const files = [];
(function walk(d){ for (const f of readdirSync(d)) { const p = join(d,f); statSync(p).isDirectory() ? walk(p) : p.endsWith('.js') && files.push(p); } })('src');
for (const f of files) {
  const lines = readFileSync(f,'utf8').split('\n');
  const consts = new Map();
  lines.forEach((ln, i) => {
    const m = ln.match(/^\s*const\s+([A-Za-z_$][\w$]*)\s*=/);
    if (m) consts.set(m[1], i);
  });
  for (const [name, decl] of consts) {
    lines.forEach((ln, i) => {
      if (i <= decl) return;
      const re = new RegExp(`(^|[^.\\w$])${name.replace(/\$/g,'\\$')}\\s*(=(?!=)|\\+=|-=|\\*=|\\/=|\\+\\+|--)`);
      if (re.test(ln) && !/(const|let|var)\s+$/.test(ln.slice(0, ln.search(re)))) console.log(`${f}:${i+1}: reassigns const '${name}' (declared line ${decl+1}): ${ln.trim().slice(0,100)}`);
    });
  }
}
console.log('scan done');

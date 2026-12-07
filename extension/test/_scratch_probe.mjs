
import { generateCohesiveTheme } from '/home/bi/Code/archive/random-theme-gen/extension/src/engine/generator.js';
const a = generateCohesiveTheme({hue:59.5,chroma:0.084,mode:'light',lift:0.195});
const b = generateCohesiveTheme({hue:59.5,chroma:0.084,mode:'light',harmony:'analogous',spread:109,lift:0.195,gain:0.95,gamma:1});
console.log('a', a['--app-bg'], 'b', b['--app-bg']);
const c = generateCohesiveTheme({hue:59.5,chroma:0.084,mode:'light',lift:0.195,gain:0.9});
console.log('c gain .9', c['--app-bg']);

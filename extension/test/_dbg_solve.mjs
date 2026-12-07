import { compositedContrast, clampCompositedToContrastBand } from '../src/engine/contrast-harmony.js';
const band={minRatio:4.5,maxRatio:7,idealRatio:5.5};
for (const l of [0.43,0.44,0.45,0.46]) console.log(l, compositedContrast('oklch('+l+' 0.005 210)','oklch(0.98 0 0)'), JSON.stringify(clampCompositedToContrastBand({l,c:0.005,h:210,a:1},'oklch(0.98 0 0)',band).l));
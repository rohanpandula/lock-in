// Split the existing, MIT-licensed anatomy asset into template layers for SwiftUI.
import { mkdirSync, writeFileSync } from 'node:fs';
import { anatomy } from '../public/anatomy.js';
const regions = {
  body: Object.keys(anatomy), chest:['chest'], back:['trapezius','upper-back'], lats:['upper-back'],
  quads:['quadriceps'], hams:['hamstring','gluteal'], shoulders:['deltoids'], biceps:['biceps'], triceps:['triceps'], abs:['abs'],
};
for (const [key, groups] of Object.entries(regions)) {
  const url = new URL('../ios/LockIn/Assets.xcassets/muscle-'+key+'.imageset/', import.meta.url);
  mkdirSync(url, {recursive:true});
  const paths = groups.flatMap(k=>anatomy[k]).map(d=>'<path d="'+d+'"/>');
  writeFileSync(new URL('layer.svg',url), '<svg xmlns="http://www.w3.org/2000/svg" width="1448" height="1448" viewBox="0 0 1448 1448">\n'+paths.join('\n')+'\n</svg>\n');
  writeFileSync(new URL('Contents.json',url),JSON.stringify({images:[{idiom:'universal',filename:'layer.svg'}],info:{author:'xcode',version:1},properties:{'preserves-vector-representation':true,'template-rendering-intent':'template'}},null,2)+'\n');
}

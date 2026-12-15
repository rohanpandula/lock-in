import {writeFileSync} from 'node:fs';
import {starterPlans} from '../src/starters.js';
writeFileSync(new URL('../public/Starters.json',import.meta.url), JSON.stringify(starterPlans())+'\n');

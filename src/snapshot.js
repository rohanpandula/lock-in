// Optional producer for an HAent bridge. Pipe directly over SSH to the private data volume.
import { readSensors } from './ha-ssh.js';
import { ouraQuery } from './oura.js';
import { makeHA } from './ha.js';
const env = process.env;
const entities = makeHA({kv:new Map(),env}).entities();
const sensors = await readSensors(env.LOCKIN_HA_SSH,Object.values(entities),ouraQuery(entities,new Date()).path);
if (!Object.keys(sensors).some(k => k.startsWith('sensor.'))) throw new Error('No Home Assistant sensors available.');
process.stdout.write(JSON.stringify({at:Date.now(),sensors}));

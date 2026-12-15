// Tonal's mobile API is unofficial. Keep payload assumptions here, away from programming.
import { MOVES } from './program.js';
import { matchMovement } from './tonal.js';

export const canCustomize = (key) => !!MOVES[key]?.reps && !MOVES[key].straps;

export const sameId = (a, b) => String(a) === String(b);
export const eligible = (key, m) => m.supported !== false && (!m.custom || canCustomize(key));

export function resolveMoves(catalog, saved, keys = Object.keys(MOVES)) {
  const map = {};
  const base = catalog.filter(m => !m.custom && m.supported !== false);
  for (const key of keys) {
    if (saved[key]) {
      const pinned = catalog.find(m => sameId(m.id, saved[key].id) && eligible(key, m));
      // Never quietly substitute a different movement after a rename or deletion.
      map[key] = pinned ? { ...pinned, exact: true, pinned: true } : null;
      continue;
    }
    const move = MOVES[key];
    // Exclude aliases shared by different training slots before resolving the catalog.
    const aliases = (move.alt || []).filter(name =>
      !Object.values(MOVES).some(other => other !== move && other.tonal.includes(name)));
    const stock = matchMovement([move.name, ...aliases], base);
    if (stock?.exact) { map[key] = stock; continue; }
    const personal = catalog.filter(m => m.custom && eligible(key,m) && m.name.toLowerCase() === move.name.toLowerCase());
    if (personal.length) {
      map[key] = personal.length === 1 ? {...personal[0],exact:true} : null;
      continue;
    }
    // A single declared alias is also eligible for direct export and import.
    map[key] = stock ? { ...stock, exact:true } : null;
  }
  return map;
}

// Keep each custom ID separate from stock exercise history.
export function importKeys(catalog, saved) {
  const byId = new Map();
  for (const [key, m] of Object.entries(resolveMoves(catalog, {}))) {
    if (m?.exact) byId.set(String(m.id), key);
  }
  for (const [key, m] of Object.entries(saved)) byId.set(String(m.id), key);
  return byId;
}

import { currentDraft, hasDraft } from '../public/draft.js';
import { limitText } from '../public/text.js';

// Single owner, one active draft. Reject stale writes, including replays of a completed log.
export function liveWorkout(kv, today, parseSession, bad, conflict, snapshot = () => null) {
  const read = () => {
    const saved = kv.get('live'), day = today();
    return currentDraft(saved, day) ? saved : {day, revision:saved?.revision || 0, plan:null, draft:{}};
  };
  function check(body) {
    const state = read();
    if (body.day !== state.day || body.revision !== state.revision) throw conflict();
    return state;
  }
  function save(state) {
    state.revision++;
    kv.set('live',state);
    return state;
  }
  function edit(state) {
    if (hasDraft(state)) {
      state.context ||= snapshot();
      state.editedAt = Date.now();
    } else {
      state.day = today();
      state.context = null;
      delete state.editedAt;
    }
    return save(state);
  }
  function write(body) {
    const state = check(body);
    const plan = parseSession(body.plan || {});
    const draft = body.draft;
    if (!draft || typeof draft !== 'object' || Array.isArray(draft) || Object.keys(draft).length > 50) throw bad('Invalid workout.');
    for (const [id,rows] of Object.entries(draft)) {
      if (!/^[a-zA-Z0-9_.:-]{1,128}$/.test(id) || id in Object.prototype) throw bad('Invalid exercise.');
      if (Array.isArray(rows) && rows.length > 20) throw bad('Too many sets.');
      for (const row of Array.isArray(rows) ? rows : [rows]) {
        if (typeof row?.done !== 'boolean' || ![row.w,row.r].every(x => x == null || (typeof x === 'string' && x.length < 12 && Number.isFinite(Number(x))))) throw bad('Invalid set.');
      }
    }
    const same = state.plan && Object.keys(plan).every(k => plan[k] === state.plan[k]);
    if (body.notes != null && typeof body.notes !== 'string') throw bad('Enter a text note.');
    // A watch or older client may update sets without sending the note.
    const notes = limitText(body.notes ?? (same ? state.notes : '') ?? '', 2000);
    return edit({...state,plan,draft,notes,context:same ? state.context : null});
  }
  function replace(from, body) {
    const state = body.day != null || body.revision != null ? check(body) : read();
    for (const [id, rows] of Object.entries(state.draft)) {
      if (!id.startsWith(from + '-')) continue;
      if ([rows].flat().some(row => row.done)) throw bad('Uncheck the completed sets before swapping this exercise.');
      delete state.draft[id];
    }
    return edit(state);
  }
  function touch(clear=false) {
    const state = read();
    save(clear ? {day:today(), revision:state.revision, plan:null, draft:{}} : state);
  }
  return {read,check,write,replace,touch};
}

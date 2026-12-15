// Single owner, one active draft. Reject stale writes, including replays of a completed log.
export function liveWorkout(kv, today, parseSession, bad, conflict, snapshot = () => null) {
  const read = () => {
    const saved = kv.get('live');
    return saved?.day === today() ? saved : {day:today(),revision:saved?.revision || 0, plan:null, draft:{}};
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
    const started = Object.values(draft).flat().some(row => row.done || row.r || row.w);
    const same = state.plan && Object.keys(plan).every(k => plan[k] === state.plan[k]);
    const context = started ? (same && state.context) || snapshot() : null;
    return save({...state,plan,draft,context});
  }
  function touch(clear=false) {
    const state=read();
    if (clear) { state.plan=null; state.draft={}; delete state.context; }
    save(state);
  }
  return {read,check,write,touch};
}

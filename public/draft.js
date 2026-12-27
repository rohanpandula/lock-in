// A plan preview expires at midnight. A recent set or note can still be
// finished on its original training date, even across a week boundary.
export function hasDraft({draft = {}, notes}) {
  return Boolean(notes?.trim() || Object.values(draft).flat().some(row => row.done || row.r || row.w));
}

export function currentDraft(record, today) {
  if (!record) return false;
  if (record.day === today) return true;
  const elapsed = Date.now() - record.editedAt;
  return elapsed >= 0 && elapsed < 4 * 3600e3 &&
    Date.parse(today) - Date.parse(record.day) === 86400e3 && hasDraft(record);
}

// Compare the choices the editor opened with, independently of changes to
// the daily workout. Retrying an accepted edit must leave a newer plan alone.
export function needsProfileSave(current, previous, next, where = 'on another device') {
  if (previous === undefined) return true; // Older clients don't send the original choices.
  const matches = profile => ['goal', 'experience', 'equipment', 'minutes', 'completed']
    .every(key => current[key] === profile?.[key]);
  if (matches(next)) return false;
  if (matches(previous)) return true;
  throw Object.assign(new Error(`Preferences changed ${where}. Your edits weren’t saved. Choose “Review latest” to replace them with the saved choices.`), {status:412});
}

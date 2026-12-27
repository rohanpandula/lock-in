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

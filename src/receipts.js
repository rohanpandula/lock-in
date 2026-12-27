import { createHash } from 'node:crypto';

// Run only synchronous writes inside a transaction. Savepoints can nest when
// an insert, its rows, the live draft and the receipt all commit together.
export function atomic(db, write) {
  db.exec('SAVEPOINT lockin_write');
  try {
    const result = write();
    db.exec('RELEASE lockin_write');
    return result;
  } catch (error) {
    db.exec('ROLLBACK TO lockin_write; RELEASE lockin_write');
    throw error;
  }
}

export const validRequestId = id => typeof id === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

// A lost reply is ambiguous. Clients can look up the original confirmation
// in this log, or resubmit that exact operation without applying it again.
export function saveReceipts(db, bad) {
  const find = db.prepare('SELECT fingerprint, reply FROM save_receipts WHERE kind = ? AND request_id = ?');
  const insert = db.prepare('INSERT INTO save_receipts (kind,request_id,record_id,fingerprint,reply,created_at) VALUES (?,?,?,?,?,?)');
  const expire = db.prepare(`DELETE FROM save_receipts WHERE created_at < ? OR rowid IN
    (SELECT rowid FROM save_receipts ORDER BY rowid DESC LIMIT -1 OFFSET 256)`);
  const deleted = db.prepare('UPDATE save_receipts SET reply = NULL WHERE kind = ? AND record_id = ?');

  function lookup(kind, id) {
    if (!['workout','shot'].includes(kind) || !validRequestId(id)) {
      throw bad('Invalid save identifier.');
    }
    return find.get(kind, id.toLowerCase());
  }

  return {
    read(kind, id) {
      const row = lookup(kind, id);
      return row?.reply ? { saved: true, result: JSON.parse(row.reply) } : { saved: false };
    },
    forget(kind, recordId) { deleted.run(kind, recordId); },
    save(kind, body, write) {
      const id = body.requestId;
      if (id == null) return atomic(db, write).result; // Older apps still use the draft revision.
      const existing = lookup(kind, id);
      // Swift and JavaScript encoders may emit object keys in different orders.
      const normalized = JSON.stringify(body, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
      const fingerprint = createHash('sha256').update(normalized).digest('hex');
      if (existing) {
        if (!existing.reply) throw bad('This entry was removed. Start a new entry to save it again.');
        if (existing.fingerprint !== fingerprint) throw bad('This save was already accepted with different values. Check your log.');
        return JSON.parse(existing.reply);
      }
      return atomic(db, () => {
        const { recordId, result } = write();
        insert.run(kind, id.toLowerCase(), recordId, fingerprint, JSON.stringify(result), Date.now());
        expire.run(Date.now() - 30 * 86400000);
        return result;
      });
    },
  };
}

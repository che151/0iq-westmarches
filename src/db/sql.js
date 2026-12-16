// Raw SQL for admins. Reads run on a separate read-only connection, so they can never
// change anything. Anything that would write is refused there and must be confirmed.
import { DatabaseSync } from 'node:sqlite';
import { GameError } from '../game/errors.js';
import { transaction } from './index.js';

const SQLITE_READONLY = 8;

function oneStatement(sql) {
  const clean = String(sql ?? '').trim().replace(/;\s*$/, '');
  if (!clean) throw new GameError('Write a SQL statement.');
  // a ";" followed by more SQL (outside quotes) means several statements
  const outsideQuotes = clean.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, '');
  if (outsideQuotes.includes(';')) throw new GameError('One statement at a time, please.');
  return clean;
}

// Returns { columns, rows } for a read, or { write: true } if the statement would change data.
export function tryRead(dbPath, sql) {
  const statement = oneStatement(sql);
  const ro = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const stmt = ro.prepare(statement);
    const columns = stmt.columns().map((c) => c.name);
    if (!columns.length) {
      // no result columns: it's a write (or a no-op); make sure by running it read-only
      stmt.run();
      return { columns: [], rows: [] };
    }
    return { columns, rows: stmt.all() };
  } catch (err) {
    if (err.errcode === SQLITE_READONLY) return { write: true, statement };
    throw new GameError(`SQL error: ${err.message}`);
  } finally {
    ro.close();
  }
}

// Runs a change inside a transaction. Returns how many rows changed.
export function runWrite(db, sql) {
  const statement = oneStatement(sql);
  try {
    return transaction(db, () => {
      const r = db.prepare(statement).run();
      return { changes: Number(r.changes) };
    });
  } catch (err) {
    throw new GameError(`SQL error: ${err.message}`);
  }
}

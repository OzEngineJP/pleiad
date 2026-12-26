import { personStorage } from '../../../person-storage.mjs';
const prefix = 'pleiad.database.people:';
const limit = 100;

function storage() {
  try { return personStorage(); } catch { return undefined; }
}

/** Names previously typed in user columns of this database (a convenience history, not workspace data). */
export function readPeople(databaseId: string): string[] {
  try {
    const value = storage()?.getItem(prefix + databaseId);
    const list = value ? JSON.parse(value) : [];
    return Array.isArray(list) ? list.filter((name): name is string => typeof name === 'string' && !!name.trim()).slice(0, limit) : [];
  } catch { return []; }
}

/** Adds a name to the database's user history, most recently used first. Empty values are never kept. */
export function rememberPerson(databaseId: string, name: unknown) {
  if (typeof name !== 'string' || !name.trim()) return;
  const text = name.trim();
  try {
    const next = [text, ...readPeople(databaseId).filter(item => item !== text)].slice(0, limit);
    storage()?.setItem(prefix + databaseId, JSON.stringify(next));
  } catch { /* full or unavailable storage only loses this completion aid */ }
}

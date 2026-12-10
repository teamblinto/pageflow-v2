import type { Db } from '../db'

/**
 * Every place that can hold the address of a stored file, also in the trash and in history.
 * Add new ones here: a file that isn't found in any of them gets deleted. Small tables come
 * first, because the search stops once every file has been found.
 */
const PLACES = [
  "SELECT value AS text FROM settings WHERE key = 'workspace'",
  'SELECT media_name AS text FROM form_uploads',
  'SELECT answers AS text FROM submissions',
  'SELECT media AS text FROM publications',
  'SELECT brief AS text FROM projects',
  'SELECT content AS text FROM projects WHERE content IS NOT NULL',
  "SELECT args AS text FROM confirmations WHERE status = 'pending'",
  'SELECT draft_files AS text FROM templates WHERE draft_files IS NOT NULL',
  'SELECT files AS text FROM template_versions',
  'SELECT sample AS text FROM template_versions',
  'SELECT content AS text FROM project_revisions',
  'SELECT html AS text FROM publications',
  'SELECT css AS text FROM publications',
]
const NAMES = /[0-9a-f]{64}\.[a-z]{3,4}/g

/** Which of these files nothing refers to. Reads everything once, however many names there are. */
export function findUnused(db: Db, names: string[]): Set<string> {
  const unused = new Set(names)
  for (const sql of PLACES) {
    if (unused.size === 0) break
    for (const row of db.raw.prepare(sql).iterate()) for (const [name] of String(row['text']).matchAll(NAMES)) unused.delete(name)
  }
  return unused
}

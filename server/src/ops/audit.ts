import type { Id } from '@pageflow/shared'
import type { Db } from '../db'
import { nowIso } from '../util'

/** What gets recorded. Never put answers, tokens or page content in `data`. */
export class Audit {
  constructor(private readonly db: Db) {}
  /** `actorId` is null for the system and the command line. Call it inside the transaction that makes the change. */
  record(actorId: Id | null, action: string, target: { kind: string; id: Id } | null = null, data: Record<string, unknown> = {}): void {
    this.db.insert('audit_log', { at: nowIso(), actor_id: actorId, action, target_kind: target?.kind ?? null, target_id: target?.id ?? null, data: JSON.stringify(data) })
  }
}

import { sql } from 'drizzle-orm';
import type { Db } from '../db/db.module.js';

export interface Colleague { id: string; displayName: string; email: string }

/**
 * The people someone has worked with: on an event together, or admins of the
 * same uploader. On a shared ledger, leads and uploader admins can add these
 * people straight away and pick them from a list; anyone else has to be
 * invited by email and accept, so nobody can list strangers' emails or put
 * them on things without asking.
 */
export async function workedWith(db: Db, userId: string, onlyId?: string): Promise<Colleague[]> {
  const r = await db.execute<{ id: string; display_name: string; email: string }>(sql`
    select u.id, u.display_name, u.email from auth.users u
    where u.disabled_at is null and u.deleted_at is null and u.id <> ${userId}
      ${onlyId ? sql`and u.id = ${onlyId}` : sql``}
      and (
        exists (select 1 from console.event_members a join console.event_members b on b.event_id = a.event_id where a.user_id = ${userId} and b.user_id = u.id)
        or exists (select 1 from ledger.uploader_admins a join ledger.uploader_admins b on b.uploader_id = a.uploader_id where a.user_id = ${userId} and b.user_id = u.id)
      )
    order by lower(u.display_name)`);
  return r.rows.map((x) => ({ id: x.id, displayName: x.display_name, email: x.email }));
}

export async function hasWorkedWith(db: Db, userId: string, otherId: string): Promise<boolean> {
  return (await workedWith(db, userId, otherId)).length > 0;
}

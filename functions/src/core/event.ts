import type { Firestore } from 'firebase-admin/firestore';
import type { EventDoc } from '@nt/shared';
import { fail } from './errors.js';

/**
 * 受付中（scheduled / open）のイベントすべて。開場時刻の早い順（同じなら ID 順）。
 * ブース型と単一型を同じ日に並べる、複数日を先に作っておく、といった運用で、同時に複数あってよい。
 */
export async function listActiveEvents(db: Firestore): Promise<{ eid: string; event: EventDoc }[]> {
  const snap = await db.collection('events').where('state', 'in', ['scheduled', 'open']).get();
  return snap.docs
    .map((d) => ({ eid: d.id, event: d.data() as EventDoc }))
    .sort((a, b) => a.event.opensAt.toMillis() - b.event.opensAt.toMillis() || (a.eid < b.eid ? -1 : a.eid > b.eid ? 1 : 0));
}

/**
 * 入場コード・スタッフコードの照合先の候補。QR やコードにはイベント ID を入れないため、
 * 受付中のイベントをすべて候補にして、コードが一致したイベントに決める（visitor.enterEvent・staff.staffLogin）。
 *
 * anchor（開場時刻が最も早い1件）は、試行制限の記録の置き場所。照合の結果によらず同じ場所に積むので、
 * どのイベントのコードを試しても、まちがえた回数は端末・IP ごとに合算される。受付中のイベントがなければ noEvent
 */
export async function findActiveEvents(db: Firestore): Promise<{ anchor: { eid: string; event: EventDoc }; all: { eid: string; event: EventDoc }[] }> {
  const all = await listActiveEvents(db);
  const anchor = all[0];
  if (!anchor) fail('failed-precondition', 'noEvent');
  return { anchor, all };
}

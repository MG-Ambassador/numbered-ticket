// 閉場後（削除前・削除後）の設定変更・再開（もう一度開場する）・フォルダやごみ箱の移動。
// 以前は、閉場した回は設定も開場のやり直しもできず、閉場時刻を延ばしても TTL の期限が古いままだった。
import { HttpsError } from 'firebase-functions/v2/https';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  paths,
  type AdminRequest,
  type AuditLogDoc,
  type BoardDoc,
  type EventDoc,
  type EventSettings,
  type SecretCodesDoc,
  type StaffDoc,
  type TicketDoc,
  type VisitorDoc,
} from '@nt/shared';
import { admin } from '../../../functions/src/core/admin.js';
import { PURGE_AFTER_CLOSE_MS, tick } from '../../../functions/src/core/scheduler.js';
import * as visitor from '../../../functions/src/core/visitor.js';
import {
  NOW,
  adminCaller,
  clearFirestore,
  db,
  expectReason,
  makeDeps,
  read,
  seedEvent,
  seedOperator,
  seedStaff,
  seedVisitors,
  visitorCaller,
} from './fixture.js';

const OPENS = new Date('2027-03-20T01:00:00Z');
const CLOSES = new Date('2027-03-20T07:00:00Z');
const at = (ms: number) => makeDeps(new Date(ms));
const call = <T = unknown>(req: AdminRequest, d = makeDeps(), who = 'dev') => admin(d, adminCaller(who), req) as Promise<T>;
const event = () => read<EventDoc>(paths.event('e1'));

const SETTINGS: Omit<EventSettings, 'kind'> = {
  title: '変更後の名前',
  opensAt: OPENS.toISOString(),
  closesAt: CLOSES.toISOString(),
  consultMinutes: 12,
  skipReturnMinutes: 10,
  themes: ['入試', '授業'],
};
const CSV = (id: string) => `id,nickname,department,bio,tags,location,order\n${id},たろう,経済学部,,留学,A-9,9\n`;

/** 開場中の回に、来場者1人・整理券1枚・スタッフ1人を作る */
async function openEventWithData() {
  await seedEvent({ studentSlots: [{ id: 's1' }, { id: 's2', occupied: false }] });
  await seedVisitors('e1', ['v1']);
  await seedStaff('e1', [{ uid: 'st1', role: 'student', slotId: 's1' }]);
  const t = await visitor.issueTicket(makeDeps(), visitorCaller('v1'), { slotId: 's1', callName: 'テスト', grade: null, themes: [], memo: 'メモ' });
  return { ticketId: t.ticketId };
}

/** 予定の閉場時刻の少し後に、定期処理で閉場させる */
async function closeByTick(extraMs = 1000) {
  const res = await tick(at(CLOSES.getTime() + extraMs));
  expect(res.closed).toEqual(['e1']);
}

beforeEach(async () => {
  await clearFirestore();
  await seedOperator('dev', { role: 'developer' });
  await seedOperator('mem', { role: 'member' });
});

describe('閉場後（削除前）の設定変更', () => {
  it('イベント設定（名前・時刻・テーマ・相談時間）を変えられる。状態は閉場のまま', async () => {
    await openEventWithData();
    await closeByTick();
    const later = new Date(CLOSES.getTime() + 3 * 3600_000).toISOString();
    await call({ op: 'updateEvent', eid: 'e1', settings: { ...SETTINGS, closesAt: later } }, at(CLOSES.getTime() + 5000));
    expect(await event()).toMatchObject({ state: 'closed', title: '変更後の名前', consultMinutes: 12 });
    expect((await event()).closesAt.toDate().toISOString()).toBe(later);
  });

  it('学生の枠・CSV・教員相談の紹介・コードの再発行ができる', async () => {
    await openEventWithData();
    await closeByTick();
    const d = at(CLOSES.getTime() + 5000);
    await call({ op: 'importSlots', eid: 'e1', csv: CSV('') }, d);
    await call({ op: 'upsertSlot', eid: 'e1', slot: { id: 's2', nickname: '直した', department: '', bio: '', tags: [], location: 'B-1', order: 2 } }, d);
    await call({ op: 'updateFacultyProfile', eid: 'e1', profile: { title: '教員相談', fields: ['入試'], description: '' } }, d);
    const before = await read<SecretCodesDoc>(paths.secretCodes('e1'));
    await call({ op: 'reissueCode', eid: 'e1', kind: 'entry' }, d);
    expect((await read<SecretCodesDoc>(paths.secretCodes('e1'))).entryCode).not.toBe(before.entryCode);
  });
});

describe('閉場から1時間後（削除済み）', () => {
  async function purged() {
    await openEventWithData();
    await closeByTick();
    const res = await tick(at(CLOSES.getTime() + PURGE_AFTER_CLOSE_MS + 1000));
    expect(res.purged).toEqual(['e1']);
  }

  it('名前だけは変えられる。ほかの項目・枠・コード・再開は、分かる理由で断る（internal にならない）', async () => {
    await purged();
    const d = at(CLOSES.getTime() + PURGE_AFTER_CLOSE_MS + 5000);
    await call({ op: 'updateEvent', eid: 'e1', settings: { title: '終了した回の名前' } }, d);
    expect(await event()).toMatchObject({ state: 'purged', title: '終了した回の名前' });
    await expectReason(call({ op: 'updateEvent', eid: 'e1', settings: { consultMinutes: 20 } }, d), 'eventPurged');
    await expectReason(call({ op: 'updateEvent', eid: 'e1', settings: { title: 'x', themes: ['a'] } }, d), 'eventPurged');
    await expectReason(call({ op: 'importSlots', eid: 'e1', csv: CSV('') }, d), 'eventPurged');
    await expectReason(call({ op: 'viewCodes', eid: 'e1' }, d), 'eventPurged');
    await expectReason(call({ op: 'reissueCode', eid: 'e1', kind: 'entry' }, d), 'eventPurged');
    await expectReason(call({ op: 'reopenEvent', eid: 'e1', closesAt: new Date(d.now().getTime() + 3600_000).toISOString() }, d), 'eventPurged');
  });

  it('フォルダの移動・ごみ箱・戻す・ごみ箱を空にする', async () => {
    await purged();
    const d = at(CLOSES.getTime() + PURGE_AFTER_CLOSE_MS + 5000);
    await call({ op: 'setEventFolder', eid: 'e1', folder: '2027年度' }, d);
    expect((await event()).folder).toBe('2027年度');
    await call({ op: 'setEventTrashed', eid: 'e1', trashed: true }, d);
    await call({ op: 'setEventTrashed', eid: 'e1', trashed: false }, d);
    expect((await event()).trashed).toBe(false);
    await call({ op: 'setEventTrashed', eid: 'e1', trashed: true }, d);
    expect(await call({ op: 'emptyTrash' }, d)).toEqual({ deleted: 1 });
  });
});

describe('再開（もう一度開場する）', () => {
  it('削除前なら再開でき、無効になった整理券は戻らず、新しく発券できる。入場済みの来場者・ログイン済みスタッフはそのまま', async () => {
    const { ticketId } = await openEventWithData();
    await closeByTick();
    expect((await event()).closedAt).toBeDefined();
    const nowMs = CLOSES.getTime() + 10 * 60_000;
    const newClose = new Date(nowMs + 2 * 3600_000).toISOString();
    await call({ op: 'reopenEvent', eid: 'e1', closesAt: newClose }, at(nowMs));

    const ev = await event();
    expect(ev.state).toBe('open');
    expect(ev.closedAt).toBeUndefined();
    expect(ev.closesAt.toDate().toISOString()).toBe(newClose);
    expect((await read<TicketDoc>(paths.ticket('e1', ticketId))).state).toBe('expired');
    expect((await read<BoardDoc>(paths.board('e1'))).slots.s1).toBeDefined();
    // 担当はそのまま・来場者は続けて発券できる
    expect((await read<StaffDoc>(paths.staff('e1', 'st1'))).role).toBe('student');
    expect(await read<VisitorDoc>(paths.visitor('e1', 'v1'))).toBeDefined();
    const again = await visitor.issueTicket(at(nowMs), visitorCaller('v1'), { slotId: 's1', callName: 'もう一度', grade: null, themes: [], memo: null });
    expect(again.ticketId).not.toBe(ticketId);
    // 監査に残る
    const actions = (await db.collection(paths.auditLog('e1')).get()).docs.map((x) => (x.data() as AuditLogDoc).action);
    expect(actions).toContain('event.reopen');
  });

  it('再開すると、元の閉場の1時間後の定期処理でも消されず、新しい閉場時刻で閉場する', async () => {
    await openEventWithData();
    await closeByTick();
    const nowMs = CLOSES.getTime() + 10 * 60_000;
    const newClose = nowMs + 3 * 3600_000;
    await call({ op: 'reopenEvent', eid: 'e1', closesAt: new Date(newClose).toISOString() }, at(nowMs));
    const afterOldPurge = await tick(at(CLOSES.getTime() + PURGE_AFTER_CLOSE_MS + 60_000));
    expect(afterOldPurge).toMatchObject({ closed: [], purged: [] });
    expect((await event()).state).toBe('open');
    const closing = await tick(at(newClose + 1000));
    expect(closing.closed).toEqual(['e1']);
    expect((await event()).closedAt?.toMillis()).toBe(newClose + 1000);
  });

  it('再開できない場合: 開場中・開場前・閉場から1時間後・過去の閉場時刻・開場より前の閉場時刻', async () => {
    await seedEvent();
    const d = at(NOW.getTime());
    const future = new Date(NOW.getTime() + 3600_000).toISOString();
    await expectReason(call({ op: 'reopenEvent', eid: 'e1', closesAt: future }, d), 'invalidState'); // 開場中
    await db.doc(paths.event('e1')).update({ state: 'scheduled' });
    await expectReason(call({ op: 'reopenEvent', eid: 'e1', closesAt: future }, d), 'invalidState');

    await clearFirestore();
    await seedOperator('dev', { role: 'developer' });
    await seedEvent();
    await closeByTick();
    const nowMs = CLOSES.getTime() + 10 * 60_000;
    await expectReason(call({ op: 'reopenEvent', eid: 'e1', closesAt: new Date(nowMs - 1000).toISOString() }, at(nowMs)), 'invalidInput');
    await expectReason(call({ op: 'reopenEvent', eid: 'e1', closesAt: 'bad' }, at(nowMs)), 'invalidInput');
    await expectReason(call({ op: 'reopenEvent', eid: 'e1', closesAt: new Date(OPENS.getTime() - 1000).toISOString() }, at(nowMs)), 'invalidInput');
    // 閉場から1時間（削除の時刻）を過ぎたら、定期処理が削除する前でも再開できない
    const late = CLOSES.getTime() + 1000 + PURGE_AFTER_CLOSE_MS;
    await expectReason(call({ op: 'reopenEvent', eid: 'e1', closesAt: new Date(late + 3600_000).toISOString() }, at(late)), 'reopenExpired');
  });

  it('担当者（member）も再開できる（開場・閉場と同じ権限）', async () => {
    await seedEvent();
    await closeByTick();
    const nowMs = CLOSES.getTime() + 60_000;
    await call({ op: 'reopenEvent', eid: 'e1', closesAt: new Date(nowMs + 3600_000).toISOString() }, at(nowMs), 'mem');
    expect((await event()).state).toBe('open');
  });

  it('ごみ箱に入れていた回は、再開するとごみ箱から出る', async () => {
    await seedEvent();
    await closeByTick();
    const nowMs = CLOSES.getTime() + 60_000;
    await call({ op: 'setEventTrashed', eid: 'e1', trashed: true }, at(nowMs));
    await call({ op: 'reopenEvent', eid: 'e1', closesAt: new Date(nowMs + 3600_000).toISOString() }, at(nowMs));
    expect((await event()).trashed).toBeFalsy();
  });
});

describe('閉場時刻の変更と TTL（expireAt）', () => {
  const expireOf = async (path: string) => (await read<{ expireAt: { toMillis(): number } }>(path)).expireAt.toMillis();

  it('開場中に閉場時刻を延ばすと、来場者・スタッフ・整理券・記録の期限も新しい閉場時刻 + 2時間になる', async () => {
    const { ticketId } = await openEventWithData();
    const newClose = new Date(CLOSES.getTime() + 5 * 3600_000);
    await call({ op: 'updateEvent', eid: 'e1', settings: { ...SETTINGS, closesAt: newClose.toISOString() } });
    const expected = newClose.getTime() + 2 * 3600_000;
    expect(await expireOf(paths.visitor('e1', 'v1'))).toBe(expected);
    expect(await expireOf(paths.staff('e1', 'st1'))).toBe(expected);
    expect(await expireOf(paths.ticket('e1', ticketId))).toBe(expected);
    const logs = await db.collection(paths.auditLog('e1')).get();
    expect(logs.size).toBeGreaterThan(0);
    for (const l of logs.docs) expect(l.get('expireAt').toMillis()).toBe(expected);
  });

  it('閉場時刻を変えない更新では、期限を書き換えない', async () => {
    await openEventWithData();
    const before = await expireOf(paths.visitor('e1', 'v1'));
    await call({ op: 'updateEvent', eid: 'e1', settings: { ...SETTINGS, consultMinutes: 15 } });
    expect(await expireOf(paths.visitor('e1', 'v1'))).toBe(before);
  });

  it('件数が多くても（400件ずつのバッチをまたぐ数千件）、すべての期限を付け直し、実用的な時間で終わる', async () => {
    await openEventWithData();
    const old = new Date(CLOSES.getTime() + 2 * 3600_000);
    const N_TICKETS = 2500;
    const N_VISITORS = 1200;
    const writer = db.bulkWriter();
    for (let i = 0; i < N_TICKETS; i++) {
      writer.set(db.doc(paths.ticket('e1', `bulk-t${i}`)), { state: 'completed', number: 1000 + i, expireAt: old });
    }
    for (let i = 0; i < N_VISITORS; i++) {
      writer.set(db.doc(paths.visitor('e1', `bulk-v${i}`)), { expireAt: old });
    }
    await writer.close();
    const newClose = new Date(CLOSES.getTime() + 6 * 3600_000);
    const t0 = Date.now();
    await call({ op: 'updateEvent', eid: 'e1', settings: { ...SETTINGS, closesAt: newClose.toISOString() } });
    const ms = Date.now() - t0;
    const expected = newClose.getTime() + 2 * 3600_000;
    const stale = async (coll: string) => (await db.collection(coll).where('expireAt', '<', new Date(expected)).count().get()).data().count;
    expect(await stale(`events/e1/tickets`)).toBe(0);
    expect(await stale(`events/e1/visitors`)).toBe(0);
    expect(ms).toBeLessThan(60_000);
  }, 120_000);

  it('再開でも期限を付け直す（延長が2時間を超えても、開催中に消えない）', async () => {
    const { ticketId } = await openEventWithData();
    await closeByTick();
    const nowMs = CLOSES.getTime() + 10 * 60_000;
    const newClose = nowMs + 6 * 3600_000;
    await call({ op: 'reopenEvent', eid: 'e1', closesAt: new Date(newClose).toISOString() }, at(nowMs));
    const expected = newClose + 2 * 3600_000;
    expect(await expireOf(paths.visitor('e1', 'v1'))).toBe(expected);
    expect(await expireOf(paths.ticket('e1', ticketId))).toBe(expected);
  });
});

describe('閉場後のごみ箱', () => {
  it('閉場後（削除前）の回もごみ箱に入れて戻せる。ごみ箱を空にしても、削除前の回は消えない', async () => {
    await seedEvent();
    await closeByTick();
    const d = at(CLOSES.getTime() + 60_000);
    await call({ op: 'setEventTrashed', eid: 'e1', trashed: true }, d);
    expect((await event()).trashed).toBe(true);
    expect(await call({ op: 'emptyTrash' }, d)).toEqual({ deleted: 0 });
    expect((await db.doc(paths.event('e1')).get()).exists).toBe(true);
    await call({ op: 'setEventTrashed', eid: 'e1', trashed: false }, d);
    expect((await event()).trashed).toBe(false);
  });

  it('開場中・開場前の回はごみ箱に入れられない', async () => {
    await seedEvent();
    await expectReason(call({ op: 'setEventTrashed', eid: 'e1', trashed: true }), 'invalidState');
  });
});

describe('操作 × 状態: どの状態でも internal エラーにならず、成功か理由つきの拒否になる', () => {
  const OPS: AdminRequest[] = [
    { op: 'updateEvent', eid: 'e1', settings: { title: '名前' } },
    { op: 'updateEvent', eid: 'e1', settings: SETTINGS },
    { op: 'upsertSlot', eid: 'e1', slot: { nickname: 'ひと', department: '', bio: '', tags: [], location: 'C-1', order: 5 } },
    { op: 'importSlots', eid: 'e1', csv: CSV('') },
    { op: 'deleteSlot', eid: 'e1', slotId: 's2' },
    { op: 'updateFacultyProfile', eid: 'e1', profile: { title: '教員', fields: [], description: '' } },
    { op: 'viewCodes', eid: 'e1' },
    { op: 'reissueCode', eid: 'e1', kind: 'entry' },
    { op: 'reissueCode', eid: 'e1', kind: 'slot', slotId: 's1' },
    { op: 'setEventFolder', eid: 'e1', folder: 'F' },
    { op: 'setEventTrashed', eid: 'e1', trashed: true },
    { op: 'setGlobalPaused', eid: 'e1', paused: true },
    { op: 'updateSlotSettings', eid: 'e1', slotId: 's1', paused: true },
    { op: 'forceRelease', eid: 'e1', slotId: 's1', staffUid: 'nobody' },
    { op: 'dashboard', eid: 'e1' },
    { op: 'previewStats', eid: 'e1' },
    { op: 'openEvent', eid: 'e1' },
    { op: 'closeEvent', eid: 'e1' },
    { op: 'reopenEvent', eid: 'e1', closesAt: '2027-03-20T20:00:00Z' },
    { op: 'recordLogin', eid: 'e1' },
  ];

  for (const state of ['scheduled', 'open', 'closed', 'purged'] as const) {
    it(`状態 ${state}`, async () => {
      await seedEvent({ studentSlots: [{ id: 's1' }, { id: 's2', occupied: false }] });
      await db.doc(paths.event('e1')).update({ state, ...(state === 'closed' || state === 'purged' ? { closedAt: new Date(CLOSES.getTime()) } : {}) });
      const d = at(CLOSES.getTime() + 60_000);
      const failures: string[] = [];
      for (const req of OPS) {
        try {
          await admin(d, adminCaller('dev'), req);
        } catch (e) {
          if (!(e instanceof HttpsError) || e.code === 'internal' || !(e.details as { reason?: string } | undefined)?.reason) failures.push(`${req.op}: ${String(e)}`);
        }
      }
      expect(failures).toEqual([]);
    });
  }
});

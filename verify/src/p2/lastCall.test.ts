// 最終受付（待ち時間の目安から逆算）・閉場時の相談中の方・再開場後の発券・全員に配信される書き込み
import { beforeEach, describe, expect, it } from 'vitest';
import { Timestamp } from 'firebase-admin/firestore';
import { FACULTY_SLOT_ID, paths, type EventDoc, type QueueDoc, type TicketDoc, type VisitorDoc } from '@nt/shared';
import * as staff from '../../../functions/src/core/staff.js';
import * as visitor from '../../../functions/src/core/visitor.js';
import { closeEvent, reopenEvent } from '../../../functions/src/core/lifecycle.js';
import { NOW, clearFirestore, db, expectReason, makeDeps, read, seedEvent, seedStaff, seedVisitors, staffCaller, visitorCaller } from './fixture.js';

const CLOSES = Date.parse('2027-03-20T07:00:00Z');
const F0 = staffCaller('fac-0', 'faculty');
const before = (min: number) => makeDeps(new Date(CLOSES - min * 60_000));
const issue = (uid: string, deps = makeDeps()) =>
  visitor.issueTicket(deps, visitorCaller(uid), { slotId: FACULTY_SLOT_ID, callName: uid, grade: null, themes: [], memo: 'メモ' });

beforeEach(async () => {
  await clearFirestore();
  await seedEvent({ facultyBooths: 1 });
  await seedVisitors('e1', ['a', 'b', 'c', 'd']);
  await seedStaff('e1', [{ uid: 'fac-0', role: 'faculty', booth: 'F-1' }]);
});

describe('最終受付', () => {
  it('待ち時間の目安が閉場までの残り時間を超えると lastCall。すぐ案内できるなら閉場の直前でも出す', async () => {
    await issue('a', before(16)); // 待ちなし
    await expectReason(issue('b', before(14)), 'lastCall'); // 前に1組＝15分
    await issue('b', before(15));
    await expectReason(issue('c', before(0)), 'lastCall');
  });
});

describe('閉場', () => {
  it('相談中の方は完了、待っている方は無効。メモと有効な整理券を消し、再開場すると発券できる', async () => {
    const a = await issue('a');
    const b = await issue('b');
    await staff.callNext(makeDeps(), F0);
    await staff.startConsult(makeDeps(), F0, { ticketId: a.ticketId });
    await closeEvent(db, 'e1', NOW);

    expect(await read<TicketDoc>(paths.ticket('e1', a.ticketId))).toMatchObject({ state: 'completed', memo: null, completedAt: Timestamp.fromDate(NOW) });
    expect(await read<TicketDoc>(paths.ticket('e1', b.ticketId))).toMatchObject({ state: 'expired', memo: null });
    for (const uid of ['a', 'b']) expect((await read<VisitorDoc>(paths.visitor('e1', uid))).activeTicketId).toBeNull();

    await reopenEvent(db, 'e1', Timestamp.fromMillis(CLOSES), NOW);
    expect((await issue('b')).number).toBe(103);
  });
});

describe('全員が購読しているドキュメントへの書き込み', () => {
  it('発券はイベントを、相談開始は board を書き換えない', async () => {
    const later = makeDeps(new Date(NOW.getTime() + 60_000));
    const version = async (path: string) => (await db.doc(path).get()).updateTime!.toMillis();
    const event = await version(paths.event('e1'));
    const a = await issue('a', later);
    expect(await version(paths.event('e1'))).toBe(event);
    expect((await read<EventDoc>(paths.event('e1'))).nextTicketNumber).toBe(101);

    await staff.callNext(later, F0);
    const board = await version(paths.board('e1'));
    await staff.startConsult(makeDeps(new Date(NOW.getTime() + 120_000)), F0, { ticketId: a.ticketId });
    expect(await version(paths.board('e1'))).toBe(board);
  });
});

describe('保留からすぐ始める（returnTicket の startNow）', () => {
  const start = (ticketId: string) => staff.returnTicket(makeDeps(), F0, { ticketId, startNow: true });
  it('列に戻さず1回で相談中になる。対応中がいれば busy', async () => {
    const a = await issue('a');
    const b = await issue('b');
    await staff.callNext(makeDeps(), F0);
    await staff.skipTicket(makeDeps(), F0, { ticketId: a.ticketId });
    await staff.callNext(makeDeps(), F0);
    await expectReason(start(a.ticketId), 'busy');
    await staff.startConsult(makeDeps(), F0, { ticketId: b.ticketId });
    await staff.completeConsult(makeDeps(), F0, { ticketId: b.ticketId });

    await start(a.ticketId);
    expect(await read<TicketDoc>(paths.ticket('e1', a.ticketId))).toMatchObject({ state: 'in_progress', booth: 'F-1', staffUid: 'fac-0', returnDeadline: null });
    expect(await read<QueueDoc>(paths.queue('e1', FACULTY_SLOT_ID))).toMatchObject({ waiting: [], skipped: [], serving: [{ ticketId: a.ticketId, state: 'in_progress' }] });
    await staff.completeConsult(makeDeps(), F0, { ticketId: a.ticketId });
  });

  it('先に呼ぶ番号の方がいれば notNext、期限を過ぎていれば returnExpired。どちらも保留のまま', async () => {
    const a = await issue('a');
    const b = await issue('b');
    await staff.callNext(makeDeps(), F0);
    await staff.skipTicket(makeDeps(), F0, { ticketId: a.ticketId });
    await staff.callNext(makeDeps(), F0);
    await staff.skipTicket(makeDeps(), F0, { ticketId: b.ticketId });
    await staff.returnTicket(makeDeps(), F0, { ticketId: a.ticketId });
    await expectReason(start(b.ticketId), 'notNext');
    const late = makeDeps(new Date(NOW.getTime() + 15 * 60_000 + 1));
    await expectReason(staff.returnTicket(late, F0, { ticketId: b.ticketId, startNow: true }), 'returnExpired');
    expect((await read<TicketDoc>(paths.ticket('e1', b.ticketId))).state).toBe('skipped');
  });
});

// 試行運用フィードバックの反映: 枠ごとの目安（consultMinutes）・PC 運用（adminManaged）・管理者の列操作（queueAction）。
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULTS, FACULTY_SLOT_ID, paths, type AdminRequest, type AuditLogDoc, type BoardDoc, type QueueDoc, type SlotDoc, type StudentSlotDoc, type TicketDoc, type VisitorDoc } from '@nt/shared';
import { admin } from '../../../functions/src/core/admin.js';
import { computeBoardSlot } from '../../../functions/src/core/board.js';
import * as staff from '../../../functions/src/core/staff.js';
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
  staffCaller,
  visitorCaller,
} from './fixture.js';

const deps = makeDeps();
const ADMIN = adminCaller();
const call = <T = unknown>(req: AdminRequest, d = deps) => admin(d, ADMIN, req) as Promise<T>;
const S1 = staffCaller('staff-s1', 'student');

const queueOf = (slotId = 's1') => read<QueueDoc>(paths.queue('e1', slotId));
const ticketOf = (id: string) => read<TicketDoc>(paths.ticket('e1', id));
const boardOf = async (slotId = 's1') => (await read<BoardDoc>(paths.board('e1'))).slots[slotId]!;
const logs = async () => (await db.collection(paths.auditLog('e1')).get()).docs.map((d) => d.data() as AuditLogDoc);

/** 来場者 uid ごとに発券し、整理券 ID を並び順で返す */
async function issue(uids: string[], slotId = 's1'): Promise<string[]> {
  await seedVisitors('e1', uids);
  const ids: string[] = [];
  for (const u of uids) {
    ids.push((await visitor.issueTicket(deps, visitorCaller(u), { slotId, callName: `呼び名${u}`, grade: null, themes: [], memo: 'メモ' })).ticketId);
  }
  return ids;
}

beforeEach(async () => {
  await clearFirestore();
  await seedOperator();
});

describe('枠ごとの目安（consultMinutes）', () => {
  it('枠に値があれば実績やイベントの値より優先して board の avgConsultSeconds に入る', async () => {
    await seedEvent({ studentSlots: [{ id: 's1', consultMinutes: 7 }, { id: 's2' }] });
    expect((await boardOf('s1')).avgConsultSeconds).toBe(7 * 60);
    expect((await boardOf('s2')).avgConsultSeconds).toBe(DEFAULTS.consultMinutes * 60);

    // 実績があっても枠の値が勝つ。null ならこれまでどおり実績の平均
    const event = await read(paths.event('e1'));
    const slot = await read<SlotDoc>(paths.slot('e1', 's1'));
    const queue = { ...(await queueOf('s1')), recentDurations: [120, 240] };
    expect(computeBoardSlot(event as never, slot, queue).avgConsultSeconds).toBe(7 * 60);
    expect(computeBoardSlot(event as never, { ...slot, consultMinutes: null }, queue).avgConsultSeconds).toBe(180);
    // 既存のドキュメントに無い（undefined）場合も null 扱い
    const legacy = { ...slot } as Partial<SlotDoc>;
    delete legacy.consultMinutes;
    expect(computeBoardSlot(event as never, legacy as SlotDoc, queue).avgConsultSeconds).toBe(180);
  });

  it('updateSlotSettings・upsertSlot・CSV で設定でき、1〜60 の整数か null だけ受け付ける', async () => {
    await seedEvent();
    await call({ op: 'updateSlotSettings', eid: 'e1', slotId: 's1', consultMinutes: 15 });
    expect(await read<SlotDoc>(paths.slot('e1', 's1'))).toMatchObject({ consultMinutes: 15 });
    expect((await boardOf('s1')).avgConsultSeconds).toBe(900);
    for (const bad of [0, 61, 1.5, '5' as never]) {
      await expectReason(call({ op: 'updateSlotSettings', eid: 'e1', slotId: 's1', consultMinutes: bad }), 'invalidInput');
    }
    await call({ op: 'updateSlotSettings', eid: 'e1', slotId: 's1', consultMinutes: null });
    expect((await read<SlotDoc>(paths.slot('e1', 's1'))).consultMinutes).toBeNull();
    // 教員枠にも設定できる
    await call({ op: 'updateSlotSettings', eid: 'e1', slotId: FACULTY_SLOT_ID, consultMinutes: 20 });
    expect((await boardOf(FACULTY_SLOT_ID)).avgConsultSeconds).toBe(1200);

    const base = { nickname: 'あや', department: '', bio: '', tags: [], location: 'B-1', order: 5 };
    const { slotIds } = await call<{ slotIds: string[] }>({ op: 'upsertSlot', eid: 'e1', slot: { ...base, consultMinutes: 8 } });
    expect(await read<SlotDoc>(paths.slot('e1', slotIds[0]!))).toMatchObject({ consultMinutes: 8, adminManaged: false });
    // 省略なら変えない・null で戻す
    await call({ op: 'upsertSlot', eid: 'e1', slot: { ...base, id: slotIds[0] } });
    expect((await read<SlotDoc>(paths.slot('e1', slotIds[0]!))).consultMinutes).toBe(8);
    await call({ op: 'upsertSlot', eid: 'e1', slot: { ...base, id: slotIds[0], consultMinutes: null } });
    expect((await read<SlotDoc>(paths.slot('e1', slotIds[0]!))).consultMinutes).toBeNull();
    await expectReason(call({ op: 'upsertSlot', eid: 'e1', slot: { ...base, consultMinutes: 99 } }), 'invalidInput');

    const csv = 'nickname,department,bio,tags,location,order,consultMinutes\nゆい,,,,C-1,1,12\nりく,,,,C-2,2,\n';
    const res = await call<{ slotIds: string[] }>({ op: 'importSlots', eid: 'e1', csv });
    expect((await read<SlotDoc>(paths.slot('e1', res.slotIds[0]!))).consultMinutes).toBe(12);
    expect((await read<SlotDoc>(paths.slot('e1', res.slotIds[1]!))).consultMinutes).toBeNull();
  });
});

describe('adminManaged（PC で運用）', () => {
  it('占有者がいなくても準備中にせず、activeBooths は 1。発券もできる。切ると準備中に戻る', async () => {
    await seedEvent({ studentSlots: [{ id: 's1', occupied: false }, { id: 's2', occupied: false, adminManaged: true }] });
    expect(await boardOf('s1')).toMatchObject({ status: 'preparing', activeBooths: 0 });
    expect(await boardOf('s2')).toMatchObject({ status: 'available', activeBooths: 1 });
    await seedVisitors('e1', ['v']);
    await visitor.issueTicket(deps, visitorCaller('v'), { slotId: 's2', callName: 'テスト', grade: null, themes: [], memo: null });

    await call({ op: 'updateSlotSettings', eid: 'e1', slotId: 's1', adminManaged: true });
    expect(await read<StudentSlotDoc>(paths.slot('e1', 's1'))).toMatchObject({ adminManaged: true });
    expect(await boardOf('s1')).toMatchObject({ status: 'available', activeBooths: 1 });
    await call({ op: 'updateSlotSettings', eid: 'e1', slotId: 's1', adminManaged: false });
    expect(await boardOf('s1')).toMatchObject({ status: 'preparing', activeBooths: 0 });

    // 教員枠・型違いは不可
    await expectReason(call({ op: 'updateSlotSettings', eid: 'e1', slotId: FACULTY_SLOT_ID, adminManaged: true }), 'invalidInput');
    await expectReason(call({ op: 'updateSlotSettings', eid: 'e1', slotId: 's1', adminManaged: 'x' as never }), 'invalidInput');
  });
});

describe('queueAction（管理者が PC から列を操作）', () => {
  it('権限のない運営スタッフ（staff ロール）は拒否される。ambassador は通る', async () => {
    await seedEvent({ studentSlots: [{ id: 's1', occupied: false, adminManaged: true }] });
    await issue(['a']);
    await seedOperator('stf', { role: 'staff' });
    await seedOperator('amb', { role: 'ambassador' });
    const req: AdminRequest = { op: 'queueAction', eid: 'e1', slotId: 's1', action: 'call' };
    await expectReason(admin(deps, adminCaller('stf'), req), 'forbidden');
    expect((await queueOf()).waiting).toHaveLength(1);
    await expect(admin(deps, adminCaller('amb'), req)).resolves.toMatchObject({ number: 101 });
  });

  it('呼出 → 保留 → 復帰 → 呼出 → 開始 → 完了 が通り、auditLog に記録される（個人情報なし）', async () => {
    await seedEvent({ studentSlots: [{ id: 's1', occupied: false, adminManaged: true }] });
    const [a, b] = await issue(['a', 'b']);
    await seedOperator('amb', { role: 'ambassador' });
    const amb = adminCaller('amb');
    const act = (action: 'call' | 'start' | 'complete' | 'hold' | 'return', ticketId?: string) =>
      admin(deps, amb, { op: 'queueAction', eid: 'e1', slotId: 's1', action, ticketId });

    expect(await act('call')).toEqual({ ticketId: a, number: 101 });
    // 管理者が呼ぶ: ServingEntry・整理券の staffUid は null、booth は枠の位置
    expect((await queueOf()).serving[0]).toMatchObject({ ticketId: a, state: 'calling', staffUid: null, booth: 'A-1' });
    expect(await ticketOf(a!)).toMatchObject({ state: 'calling', staffUid: null, booth: 'A-1', callName: '呼び名a' });
    // 学生は1組まで
    await expectReason(act('call'), 'busy');

    await act('hold', a);
    expect(await ticketOf(a!)).toMatchObject({ state: 'skipped', staffUid: null });
    expect((await queueOf()).skipped).toHaveLength(1);
    await act('return', a);
    expect((await queueOf()).waiting.map((w) => w.ticketId)).toEqual([a, b]); // 番号順（a が先に発券）
    expect(await ticketOf(a!)).toMatchObject({ state: 'waiting', returnDeadline: null });

    await act('call');
    await act('start', a);
    expect(await ticketOf(a!)).toMatchObject({ state: 'in_progress', staffUid: null });
    await act('complete', a);
    expect(await ticketOf(a!)).toMatchObject({ state: 'completed', memo: null, staffUid: null });
    expect((await queueOf()).recentDurations).toHaveLength(1);
    expect((await queueOf()).serving).toEqual([]);
    // visitor.activeTicketId をクリア
    expect((await read<VisitorDoc>(paths.visitor('e1', 'a'))).activeTicketId).toBeNull();

    const records = (await logs()).filter((l) => l.action === 'queue.adminAction');
    expect(records).toHaveLength(6);
    for (const r of records) expect(r).toMatchObject({ target: 's1', actor: { role: 'admin' } });
    expect(records.map((r) => r.detail.action).sort()).toEqual(['call', 'call', 'complete', 'hold', 'return', 'start']);
    expect(records.every((r) => r.detail.number === 101)).toBe(true);
    expect(records.every((r) => Object.keys(r.detail).sort().join() === 'action,number')).toBe(true);
  });

  it('管理者が呼んだ整理券を、占有中の相談員端末が開始・完了できる（staffUid が null の引き継ぎ）', async () => {
    await seedEvent();
    await seedStaff('e1', [{ uid: 'staff-s1', role: 'student', slotId: 's1' }]);
    const [a] = await issue(['a']);
    await call({ op: 'queueAction', eid: 'e1', slotId: 's1', action: 'call' });
    await staff.startConsult(deps, S1, { ticketId: a! });
    expect(await ticketOf(a!)).toMatchObject({ state: 'in_progress', staffUid: 'staff-s1' });
    expect((await queueOf()).serving[0]).toMatchObject({ staffUid: 'staff-s1' });
    await staff.completeConsult(deps, S1, { ticketId: a! });
    expect(await ticketOf(a!)).toMatchObject({ state: 'completed', staffUid: 'staff-s1' });

    // 相談員が開始した整理券でも、管理者は列全体の権限で保留・完了できる
    const [b] = await issue(['b']);
    await staff.callNext(deps, S1);
    await staff.startConsult(deps, S1, { ticketId: b! });
    await call({ op: 'queueAction', eid: 'e1', slotId: 's1', action: 'complete', ticketId: b });
    expect(await ticketOf(b!)).toMatchObject({ state: 'completed', staffUid: null });
  });

  it('相談員端末が呼んだ整理券が対応中の学生枠では、管理者の呼出は busy', async () => {
    await seedEvent();
    await seedStaff('e1', [{ uid: 'staff-s1', role: 'student', slotId: 's1' }]);
    await issue(['a', 'b']);
    await staff.callNext(deps, S1);
    await expectReason(call({ op: 'queueAction', eid: 'e1', slotId: 's1', action: 'call' }), 'busy');
  });

  it('教員枠・不正な入力・状態の違いは拒否される', async () => {
    await seedEvent();
    const [a] = await issue(['a']);
    const base = { op: 'queueAction', eid: 'e1' } as const;
    await expectReason(call({ ...base, slotId: FACULTY_SLOT_ID, action: 'call' }), 'invalidInput');
    await expectReason(call({ ...base, slotId: 's1', action: 'nope' as never }), 'invalidInput');
    await expectReason(call({ ...base, slotId: 's1', action: 'start' }), 'invalidInput'); // ticketId 必須
    await expectReason(call({ ...base, slotId: 's1', action: 'start', ticketId: a }), 'invalidState'); // まだ呼んでいない
    await expectReason(call({ ...base, slotId: 's1', action: 'return', ticketId: a }), 'invalidState');
    await expectReason(call({ ...base, slotId: 'zzz', action: 'call' }), 'notFound');
  });

  it('イベントの状態: 呼出は開場中のみ、ほかは開場前も可、閉場後は不可', async () => {
    await seedEvent({ state: 'scheduled' });
    await expectReason(call({ op: 'queueAction', eid: 'e1', slotId: 's1', action: 'call' }), 'eventNotOpen');
    await expectReason(call({ op: 'queueAction', eid: 'e1', slotId: 's1', action: 'hold', ticketId: 'x1' }), 'invalidState');
    await db.doc(paths.event('e1')).update({ state: 'closed' });
    await expectReason(call({ op: 'queueAction', eid: 'e1', slotId: 's1', action: 'hold', ticketId: 'x1' }), 'eventNotOpen');
  });

  it('保留の復帰期限（既定 15 分）を過ぎると復帰できない', async () => {
    await seedEvent({ studentSlots: [{ id: 's1', occupied: false, adminManaged: true }] });
    const [a] = await issue(['a']);
    await call({ op: 'queueAction', eid: 'e1', slotId: 's1', action: 'call' });
    await call({ op: 'queueAction', eid: 'e1', slotId: 's1', action: 'hold', ticketId: a });
    const t = await ticketOf(a!);
    expect(t.returnDeadline!.toMillis() - NOW.getTime()).toBe(15 * 60_000);
    const late = makeDeps(new Date(NOW.getTime() + 16 * 60_000));
    await expectReason(call({ op: 'queueAction', eid: 'e1', slotId: 's1', action: 'return', ticketId: a }, late), 'returnExpired');
  });
});

describe('教員相談を本部の PC で運用（adminBooths）', () => {
  const F = FACULTY_SLOT_ID;
  const setBooths = (adminBooths: string[]) => call({ op: 'updateSlotSettings', eid: 'e1', slotId: F, adminBooths });
  const act = (action: 'call' | 'start' | 'complete' | 'hold' | 'return', booth?: string, ticketId?: string) =>
    call<{ ticketId: string; number: number } | undefined>({ op: 'queueAction', eid: 'e1', slotId: F, action, ...(booth ? { booth } : {}), ...(ticketId ? { ticketId } : {}) });

  it('教員スタッフがいなくても、PC のブースの数だけ activeBooths に数えて受け付ける。外すと準備中に戻る', async () => {
    await seedEvent({ facultyBooths: 0 });
    expect(await boardOf(F)).toMatchObject({ status: 'preparing', activeBooths: 0 });
    await setBooths([' S-1 ', 'S-2']);
    expect((await read<SlotDoc>(paths.slot('e1', F))) as unknown).toMatchObject({ adminBooths: ['S-1', 'S-2'] });
    expect(await boardOf(F)).toMatchObject({ status: 'available', activeBooths: 2 });
    await issue(['a'], F);
    await setBooths([]);
    expect(await boardOf(F)).toMatchObject({ status: 'preparing', activeBooths: 0 });
    const records = (await logs()).filter((l) => l.action === 'slot.update' && 'adminBooths' in l.detail);
    expect(records.map((r) => r.detail.adminBooths)).toEqual(expect.arrayContaining(['S-1,S-2', '']));
  });

  it('1台の PC で複数の教員ブースを呼出〜終了まで操作でき、ブースごとに1組まで', async () => {
    await seedEvent({ facultyBooths: 0 });
    await setBooths(['S-1', 'S-2']);
    const [a, b, c] = await issue(['a', 'b', 'c'], F);

    expect(await act('call', 'S-1')).toEqual({ ticketId: a, number: 101 });
    await expectReason(act('call', 'S-1'), 'busy'); // 同じブースは1組まで
    expect(await act('call', 'S-2')).toEqual({ ticketId: b, number: 102 });
    expect(await ticketOf(a!)).toMatchObject({ state: 'calling', booth: 'S-1', staffUid: null });
    expect(await ticketOf(b!)).toMatchObject({ state: 'calling', booth: 'S-2', staffUid: null });

    // ほかのブースの方は操作できない
    await expectReason(act('start', 'S-2', a), 'invalidState');
    await act('start', 'S-1', a);
    await act('complete', 'S-1', a);
    expect(await ticketOf(a!)).toMatchObject({ state: 'completed', memo: null });
    expect((await read<VisitorDoc>(paths.visitor('e1', 'a'))).activeTicketId).toBeNull();

    // 保留 → 復帰（復帰はブース不要）→ 空いた S-1 で呼ぶ
    await act('hold', 'S-2', b);
    await act('return', undefined, b);
    expect((await queueOf(F)).waiting.map((w) => w.ticketId)).toEqual([b, c]);
    expect(await act('call', 'S-1')).toMatchObject({ ticketId: b });

    const records = (await logs()).filter((l) => l.action === 'queue.adminAction');
    expect(records.find((r) => r.detail.action === 'call')).toMatchObject({ target: F, detail: { booth: expect.any(String) } });
  });

  it('PC で運用していないブース・ブースの指定なしは拒否される', async () => {
    await seedEvent({ facultyBooths: 1 }); // 教員の端末が F-1 を使っている
    await setBooths(['S-1']);
    await issue(['a'], F);
    await expectReason(act('call'), 'invalidInput');
    await expectReason(act('call', 'S-9'), 'notAssigned');
    await expectReason(act('call', 'F-1'), 'notAssigned'); // 教員の端末のブースは PC から呼べない
    await expectReason(act('call', 'bad booth!'), 'invalidInput');
  });

  it('教員の端末と番号が重ならない。対応中の PC ブースは外せない。入力の検査', async () => {
    await seedEvent({ facultyBooths: 1 });
    await expectReason(setBooths(['F-1']), 'boothTaken');
    await setBooths(['S-1']);
    // 教員スタッフは PC のブース番号を使えない
    await seedStaff('e1', [{ uid: 'fac-x', role: 'faculty' }]);
    await expectReason(staff.setBooth(deps, staffCaller('fac-x', 'faculty'), { booth: 'S-1' }), 'boothTaken');
    expect(await boardOf(F)).toMatchObject({ activeBooths: 2 });

    await issue(['a'], F);
    await act('call', 'S-1');
    await expectReason(setBooths([]), 'busy');
    await setBooths(['S-1', 'S-2']); // 足すのはできる

    await expectReason(setBooths(['S-1', 'S-1']), 'invalidInput');
    await expectReason(setBooths(['あ']), 'invalidInput');
    await expectReason(setBooths('S-1' as never), 'invalidInput');
    await expectReason(setBooths(Array.from({ length: 31 }, (_, i) => `S-${i}`)), 'invalidInput');
    // 学生枠には使えない
    await expectReason(call({ op: 'updateSlotSettings', eid: 'e1', slotId: 's1', adminBooths: ['S-1'] }), 'invalidInput');
  });
});

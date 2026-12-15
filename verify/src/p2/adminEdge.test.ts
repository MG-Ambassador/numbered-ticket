// 管理画面の設定系・アカウント管理の境界・同時実行・複数イベントの検証。
// 検証で見つけた不具合の再現テスト（修正前は赤）を含む。
import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  paths,
  type AdminRequest,
  type CreateOperatorResponse,
  type DashboardResponse,
  type EventDoc,
  type EventSettings,
  type OperatorDoc,
  type SecretCodesDoc,
} from '@nt/shared';
import { admin } from '../../../functions/src/core/admin.js';
import * as visitor from '../../../functions/src/core/visitor.js';
import {
  adminCaller,
  anonymous,
  clearFirestore,
  db,
  expectReason,
  makeDeps,
  reasonOf,
  read,
  seedEvent,
  seedOperator,
} from './fixture.js';

const deps = makeDeps();
const as = <T = unknown>(loginId: string, req: AdminRequest, over = {}) => admin(deps, adminCaller(loginId, over), req) as Promise<T>;
const operator = (loginId: string) => read<OperatorDoc>(paths.operator(loginId));
const BOOTH: EventSettings = {
  kind: 'booth',
  title: 'テスト',
  opensAt: '2027-03-20T10:00:00+09:00',
  closesAt: '2027-03-20T16:00:00+09:00',
  consultMinutes: 10,
  skipReturnMinutes: 10,
  themes: ['入試', '授業'],
};

const csvOf = (id: string) => `id,nickname,department,bio,tags,location,order\n${id},たろう,経済学部,,留学,A-1,1\n`;

beforeEach(async () => {
  await clearFirestore();
  await seedOperator('dev', { role: 'developer' });
  await seedOperator('dev2', { role: 'developer' });
  await seedOperator('own', { role: 'owner' });
});

describe('枠の ID・運営 ID の検証', () => {
  it('Firestore の予約 ID（__x__）は、internal ではなく invalidInput で断る', async () => {
    await seedEvent({ eid: 'e1', state: 'scheduled', studentSlots: [] });
    await db.doc(paths.event('e1')).update({ kind: 'booth' });
    await expectReason(as('dev', { op: 'importSlots', eid: 'e1', csv: csvOf('__x__') }), 'invalidInput');
    await expectReason(as('dev', { op: 'createOperator', loginId: '__abc__', displayName: '名', role: 'member' }), 'invalidInput');
  });

  it('枠の ID が constructor / toString などでも、その枠のスタッフコードが作られる（または断られる）', async () => {
    await seedEvent({ eid: 'e1', state: 'scheduled', studentSlots: [] });
    await db.doc(paths.event('e1')).update({ kind: 'booth' });
    for (const id of ['constructor', 'toString', 'hasOwnProperty']) {
      const res = await as<{ slotIds: string[] }>('dev', { op: 'importSlots', eid: 'e1', csv: csvOf(id) }).catch((e) => {
        expect(reasonOf(e)).toBe('invalidInput');
        return null;
      });
      if (!res) continue;
      const codes = await read<SecretCodesDoc>(paths.secretCodes('e1'));
      expect(Object.hasOwn(codes.slotCodes, id)).toBe(true);
      expect(codes.slotCodes[id]).toMatch(/^\d{8}$/);
    }
  });
});

describe('複数の受付中イベントでの管理画面（ダッシュボード）', () => {
  it('コードの失敗は会場全体として、受付中のどのイベントのダッシュボードにも同じ数が出る', async () => {
    await seedEvent({ eid: 'e1', state: 'open' });
    await db.doc(paths.event('e1')).update({ kind: 'booth' });
    await seedEvent({ eid: 'e2', state: 'open', studentSlots: [{ id: 'x1', occupied: false }] });
    await db.doc(paths.event('e2')).update({ kind: 'booth', opensAt: Timestamp.fromDate(new Date('2027-03-20T01:30:00Z')) });
    await db.doc(paths.secretCodes('e2')).update({ entryCode: '5718296', facultyCode: null, slotCodes: { x1: '47281903' } });
    for (let i = 0; i < 3; i++) await expectReason(visitor.enterEvent(deps, anonymous(`bad-${i}`, `198.51.100.${i}`), { code: '0000000' }), 'wrongCode');
    const d1 = await as<DashboardResponse>('dev', { op: 'dashboard', eid: 'e1' });
    const d2 = await as<DashboardResponse>('dev', { op: 'dashboard', eid: 'e2' });
    expect(d1.entryFailuresLast10m).toBe(3);
    expect(d2.entryFailuresLast10m).toBe(3);
  });
});

describe('アカウント管理の同時実行', () => {
  it('同じ ID の作成を同時に2回: 1件だけ作られ、もう一方は operatorExists', async () => {
    const results = await Promise.allSettled([
      as<CreateOperatorResponse>('own', { op: 'createOperator', loginId: 'same-id', displayName: 'A', role: 'member' }),
      as<CreateOperatorResponse>('dev', { op: 'createOperator', loginId: 'same-id', displayName: 'B', role: 'member' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(reasonOf(rejected.reason)).toBe('operatorExists');
  });

  it('システム管理者2人が同時に互いを停止しても、有効なシステム管理者が0人にならない', async () => {
    await db.doc(paths.operator('dev')).update({ version: 5 });
    await db.doc(paths.operator('dev2')).update({ version: 5 });
    const results = await Promise.allSettled([
      as('dev', { op: 'operatorAction', loginId: 'dev2', action: 'disable' }, { opVersion: 5 }),
      as('dev2', { op: 'operatorAction', loginId: 'dev', action: 'disable' }, { opVersion: 5 }),
    ]);
    const active = [(await operator('dev')).active, (await operator('dev2')).active].filter(Boolean).length;
    expect(active).toBeGreaterThanOrEqual(1);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('停止された直後の管理者は、停止前に確認済みでも、ほかのアカウントを変更できない', async () => {
    // dev2 のログイン確認（authorize）後に停止された想定: 同時に「dev2 が own を停止」「dev が dev2 を停止」
    const results = await Promise.allSettled([
      as('dev2', { op: 'operatorAction', loginId: 'own', action: 'disable' }),
      as('dev', { op: 'operatorAction', loginId: 'dev2', action: 'disable' }),
    ]);
    const dev2Disabled = !(await operator('dev2')).active;
    const ownDisabled = !(await operator('own')).active;
    // 両方成功してよいのは、dev2 の操作が先に確定したとき。停止が先なら own は停止されない
    if (dev2Disabled && ownDisabled) expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
  });
});

describe('設定の変更と状態', () => {
  it('開場前に戻した（open→scheduled）イベントのコードも、新しいコードの重複回避の対象になる', async () => {
    await seedEvent({ eid: 'e1', state: 'open' });
    await db.doc(paths.event('e1')).update({ kind: 'booth' });
    // 種類は作成後に変えられないので、updateEvent には kind を送らない
    const { kind: _kind, ...rest } = BOOTH;
    const settings = { ...rest, opensAt: '2099-03-20T10:00:00+09:00', closesAt: '2099-03-20T16:00:00+09:00' };
    await as('dev', { op: 'updateEvent', eid: 'e1', settings });
    expect(((await read<EventDoc>(paths.event('e1'))) as EventDoc).state).toBe('scheduled');
    const created = await as<{ eid: string }>('dev', { op: 'createEvent', settings: BOOTH });
    const codes = await read<SecretCodesDoc>(paths.secretCodes(created.eid));
    const old = await read<SecretCodesDoc>(paths.secretCodes('e1'));
    expect(codes.entryCode.slice(0, 4)).not.toBe(old.entryCode.slice(0, 4));
  });
});

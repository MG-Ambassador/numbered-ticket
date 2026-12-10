// 運営アカウント（明学の質問箱と同じ体系）: ログイン・試行制限・パスワード変更・ロールごとの権限・アカウント管理
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ADMIN_OP_PERMISSIONS,
  OPERATOR_ROLES,
  can,
  manageableRoles,
  normalizeRole,
  paths,
  type AdminRequest,
  type OperatorActionResponse,
  type OperatorAuditDoc,
  type OperatorDoc,
  type OperatorLoginResponse,
  type OperatorRole,
  type OperatorSummary,
  type UpdateOperatorResponse,
  type CreateOperatorResponse,
} from '@nt/shared';
import { admin } from '../../../functions/src/core/admin.js';
import { operatorLogin } from '../../../functions/src/core/operators.js';
import { verifyPassword } from '../../../functions/src/core/password.js';
import { OPERATOR_PASSWORD, NOW, adminCaller, anonymous, clearFirestore, db, expectReason, makeDeps, read, seedEvent, seedOperator } from './fixture.js';

const deps = makeDeps();
const NEW_PASSWORD = 'a-brand-new-passphrase';

const login = (loginId: string, password: string, ip = '198.51.100.7', d = deps) => operatorLogin(d, anonymous('x', ip), { loginId, password });
const as = <T = unknown>(loginId: string, req: AdminRequest, over = {}) => admin(deps, adminCaller(loginId, over), req) as Promise<T>;
const operator = (loginId: string) => read<OperatorDoc>(paths.operator(loginId));
const auditActions = async () =>
  (await db.collection(paths.operatorAudit).get()).docs.map((d) => (d.data() as OperatorAuditDoc).action).sort();

beforeEach(async () => {
  await clearFirestore();
});

describe('ロールと権限（shared/roles.ts）', () => {
  it('3段階（システム管理者・運営責任者・担当者）。担当者はアカウント管理とごみ箱を空にする以外の全部', () => {
    expect(OPERATOR_ROLES).toEqual(['developer', 'owner', 'member']);
    for (const r of ['developer', 'owner'] as const) {
      expect(can(r, 'accounts.manage')).toBe(true);
      expect(can(r, 'trash.empty')).toBe(true);
    }
    for (const p of ['event.view', 'event.toggle', 'event.operate', 'event.manage', 'codes.manage', 'queue.operate'] as const) expect(can('member', p)).toBe(true);
    expect(can('member', 'accounts.manage')).toBe(false);
    expect(can('member', 'trash.empty')).toBe(false);
    // 5段階だったころの教員・アンバサダーは担当者。スタッフと不明な値は何もできない
    expect(normalizeRole('faculty')).toBe('member');
    expect(normalizeRole('ambassador')).toBe('member');
    expect(normalizeRole('staff')).toBeNull();
    expect(can('faculty', 'event.manage')).toBe(true);
    expect(can('staff', 'event.view')).toBe(false);
    expect(can(undefined, 'event.view')).toBe(false);
    expect(manageableRoles('developer')).toEqual([...OPERATOR_ROLES]);
    expect(manageableRoles('owner')).toEqual(['member']);
    expect(manageableRoles('member')).toEqual([]);
  });

  it('すべての op に必要な権限が決まっている', () => {
    expect(ADMIN_OP_PERMISSIONS.viewCodes).toBe('codes.manage');
    expect(ADMIN_OP_PERMISSIONS.createEvent).toBe('event.manage');
    expect(ADMIN_OP_PERMISSIONS.openEvent).toBe('event.operate');
    expect(ADMIN_OP_PERMISSIONS.setGlobalPaused).toBe('event.toggle');
    expect(ADMIN_OP_PERMISSIONS.createOperator).toBe('accounts.manage');
    expect(ADMIN_OP_PERMISSIONS.me).toBeNull();
  });

  it('adminApi はロールの権限がない op を forbidden にする', async () => {
    await seedEvent();
    await seedOperator('mem', { role: 'member' });
    await seedOperator('fac', { role: 'faculty' });
    await seedOperator('own', { role: 'owner' });
    // 担当者（5段階だったころの教員も）: コード・開場・編集はできるが、アカウント管理・ごみ箱を空にするはできない
    for (const id of ['mem', 'fac']) {
      await as(id, { op: 'viewCodes', eid: 'e1' });
      await as(id, { op: 'setGlobalPaused', eid: 'e1', paused: true });
      await expectReason(as(id, { op: 'listOperators' }), 'forbidden');
      await expectReason(as(id, { op: 'emptyTrash' }), 'forbidden');
      await expectReason(as(id, { op: 'createOperator', loginId: 'x-user', displayName: 'x', role: 'member' }), 'forbidden');
    }
    // 運営責任者: アカウント管理ができる
    await as('own', { op: 'listOperators' });
  });

  it('5段階だったころのスタッフのロールは、ログインも操作もできない', async () => {
    await seedEvent();
    await seedOperator('stf', { role: 'staff' as OperatorRole });
    await expectReason(login('stf', OPERATOR_PASSWORD), 'invalidCredentials');
    await expectReason(as('stf', { op: 'dashboard', eid: 'e1' }), 'forbidden');
    await seedOperator('own', { role: 'owner' });
    // 一覧では担当者・利用停止中として見える。再開すると担当者になる
    const list = await as<OperatorSummary[]>('own', { op: 'listOperators' });
    expect(list.find((o) => o.loginId === 'stf')).toMatchObject({ role: 'member', active: false });
    await as('own', { op: 'operatorAction', loginId: 'stf', action: 'enable' });
    expect(await operator('stf')).toMatchObject({ role: 'member', active: true });
    expect((await login('stf', OPERATOR_PASSWORD)).identity.role).toBe('member');
  });
});

describe('ログイン', () => {
  it('運営ID＋パスワードで入れる。運営IDの大文字小文字は区別しない。トークンのクレームに opId・opv が入る', async () => {
    await seedOperator('Tester-1'.toLowerCase(), { role: 'member', displayName: '山田', version: 4 });
    const res = await login('TESTER-1', OPERATOR_PASSWORD);
    expect(res.identity).toEqual({ loginId: 'tester-1', displayName: '山田', role: 'member', mustChange: false });
    const decoded = await deps.auth.verifyIdToken((await exchange(res.token)).idToken).catch(() => null);
    // Auth Emulator ではカスタムトークンを ID トークンに交換して、クレームを確かめる
    expect(decoded).toMatchObject({ admin: true, opId: 'tester-1', opv: 4, uid: 'op_tester-1' });
    expect(decoded?.firebase.sign_in_provider).toBe('custom');
  });

  it('違うパスワード・登録のない ID・停止中は、どれも同じ invalidCredentials', async () => {
    await seedOperator('tester');
    await seedOperator('off', { active: false });
    await expectReason(login('tester', 'wrong-password-value'), 'invalidCredentials');
    await expectReason(login('nobody', OPERATOR_PASSWORD), 'invalidCredentials');
    await expectReason(login('off', OPERATOR_PASSWORD), 'invalidCredentials');
    await expectReason(login('x', OPERATOR_PASSWORD), 'invalidCredentials');
    await expectReason(login('', OPERATOR_PASSWORD), 'invalidCredentials');
  });

  it('運営IDごとに15分10回まで（成否にかかわらず数える）。IP ごとに10分30回まで', async () => {
    await seedOperator('tester');
    for (let i = 0; i < 10; i++) await expectReason(login('tester', `wrong-password-${i}`, `198.51.100.${i + 1}`), 'invalidCredentials');
    // 11回目は、正しいパスワードでも止まる
    const err = await expectReason(login('tester', OPERATOR_PASSWORD, '198.51.100.99'), 'rateLimited');
    expect(err.details?.retryAfterSeconds).toBeGreaterThan(0);

    for (let i = 0; i < 30; i++) await login(`user-${i % 25}`, 'wrong-password-value', '203.0.113.50').catch(() => {});
    await expectReason(login('another', 'wrong-password-value', '203.0.113.50'), 'rateLimited');
    // 別の IP・別の ID は影響を受けない
    await seedOperator('other');
    await login('other', OPERATOR_PASSWORD, '203.0.113.51');
  });

  it('パスワードのハッシュは質問箱と同じ形式（scrypt）で、平文は保存しない', async () => {
    await seedOperator('tester');
    const doc = await operator('tester');
    expect(doc.passwordHash).toMatch(/^scrypt\$16384\$8\$5\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
    expect(JSON.stringify(doc)).not.toContain(OPERATOR_PASSWORD);
    expect(await verifyPassword(OPERATOR_PASSWORD, doc.passwordHash)).toBe(true);
    expect(await verifyPassword('wrong', doc.passwordHash)).toBe(false);
  });
});

describe('初回のパスワード変更', () => {
  it('仮パスワードのままでは、自分の情報の取得とパスワード変更だけできる', async () => {
    await seedOperator('newbie', { mustChange: true, password: 'temporary-password-xyz' });
    await seedEvent();
    expect(await as<{ mustChange: boolean }>('newbie', { op: 'me' })).toMatchObject({ mustChange: true, loginId: 'newbie' });
    await expectReason(as('newbie', { op: 'dashboard', eid: 'e1' }), 'passwordChangeRequired');
    await expectReason(as('newbie', { op: 'listOperators' }), 'passwordChangeRequired');

    const res = await as<OperatorLoginResponse>('newbie', { op: 'changePassword', currentPassword: 'temporary-password-xyz', newPassword: NEW_PASSWORD });
    expect(res.identity.mustChange).toBe(false);
    const doc = await operator('newbie');
    expect(doc).toMatchObject({ mustChange: false, version: 2 });
    expect(await verifyPassword(NEW_PASSWORD, doc.passwordHash)).toBe(true);

    // 変更前のログイン（version 1）は無効、新しいログイン（version 2）は使える
    await expectReason(as('newbie', { op: 'me' }), 'sessionExpired');
    await as('newbie', { op: 'dashboard', eid: 'e1' }, { opVersion: 2 });
    await login('newbie', NEW_PASSWORD);
    expect(await auditActions()).toEqual(['operator_password_change']);
  });

  it('現在のパスワードが違う・15文字未満・現在と同じ・128文字超は拒否', async () => {
    await seedOperator('tester');
    await expectReason(as('tester', { op: 'changePassword', currentPassword: 'wrong-current-value', newPassword: NEW_PASSWORD }), 'invalidCredentials');
    await expectReason(as('tester', { op: 'changePassword', currentPassword: OPERATOR_PASSWORD, newPassword: 'short-pass-14c' }), 'passwordPolicy');
    await expectReason(as('tester', { op: 'changePassword', currentPassword: OPERATOR_PASSWORD, newPassword: OPERATOR_PASSWORD }), 'passwordPolicy');
    await expectReason(as('tester', { op: 'changePassword', currentPassword: OPERATOR_PASSWORD, newPassword: 'x'.repeat(129) }), 'passwordPolicy');
    expect((await operator('tester')).version).toBe(1);
  });
});

describe('アカウント管理', () => {
  beforeEach(async () => {
    await seedOperator('dev', { role: 'developer' });
    await seedOperator('own', { role: 'owner' });
  });

  it('作成: 仮パスワードを一度だけ返し、ハッシュだけ保存する。初回は仮パスワードの変更が必要', async () => {
    const res = await as<CreateOperatorResponse>('own', { op: 'createOperator', loginId: 'New-Staff', displayName: '新人', role: 'member' });
    expect(res.loginId).toBe('new-staff');
    expect(res.temporaryPassword.length).toBeGreaterThanOrEqual(24);
    const doc = await operator('new-staff');
    expect(doc).toMatchObject({ role: 'member', active: true, mustChange: true, displayName: '新人' });
    expect(doc.version).toBeGreaterThan(1_000_000_000_000); // 作成時刻（ミリ秒）から始まる
    expect(JSON.stringify(doc)).not.toContain(res.temporaryPassword);
    expect((await login('new-staff', res.temporaryPassword)).identity.mustChange).toBe(true);
    expect(await auditActions()).toEqual(['operator_create']);
  });

  it('作成の制限: 同じ ID は不可。不正な ID・名前・ロールは不可。運営責任者はシステム管理者・運営責任者を作れない', async () => {
    await as('own', { op: 'createOperator', loginId: 'taro', displayName: '太郎', role: 'member' });
    await expectReason(as('own', { op: 'createOperator', loginId: 'TARO', displayName: '太郎2', role: 'member' }), 'operatorExists');
    for (const bad of [{ loginId: 'ab' }, { loginId: 'has space' }, { loginId: 'あいう' }, { displayName: '' }, { displayName: 'あ'.repeat(41) }, { role: 'boss' }, { role: 'faculty' }, { role: 'staff' }]) {
      await expectReason(as('own', { op: 'createOperator', loginId: 'valid-id', displayName: '名', role: 'member', ...bad } as never), 'invalidInput');
    }
    await expectReason(as('own', { op: 'createOperator', loginId: 'big', displayName: '名', role: 'owner' }), 'forbidden');
    await expectReason(as('own', { op: 'createOperator', loginId: 'big', displayName: '名', role: 'developer' }), 'forbidden');
    await as('dev', { op: 'createOperator', loginId: 'big', displayName: '名', role: 'owner' });
  });

  it('再発行・停止・再開は version を進めて、その人のログインを全部無効にする', async () => {
    await seedOperator('taro', { role: 'member' });
    const reset = await as<OperatorActionResponse>('own', { op: 'operatorAction', loginId: 'taro', action: 'reset' });
    expect(reset).toMatchObject({ mustChange: true, active: true });
    expect(reset.temporaryPassword).toBeTruthy();
    expect(await operator('taro')).toMatchObject({ version: 2, mustChange: true });
    await expectReason(as('taro', { op: 'me' }), 'sessionExpired');
    expect((await login('taro', reset.temporaryPassword!)).identity.mustChange).toBe(true);
    await expectReason(login('taro', OPERATOR_PASSWORD), 'invalidCredentials');

    expect(await as<OperatorActionResponse>('own', { op: 'operatorAction', loginId: 'taro', action: 'disable' })).toMatchObject({ active: false });
    await expectReason(login('taro', reset.temporaryPassword!), 'invalidCredentials');
    await expectReason(as('taro', { op: 'me' }, { opVersion: 3 }), 'sessionExpired');

    expect(await as<OperatorActionResponse>('own', { op: 'operatorAction', loginId: 'taro', action: 'enable' })).toMatchObject({ active: true });
    expect((await operator('taro')).version).toBe(4);
    expect(await auditActions()).toEqual(['operator_disable', 'operator_enable', 'operator_reset']);
  });

  it('自分自身の停止・再発行・ロール変更はできない。管理できないロールの人も操作できない', async () => {
    await expectReason(as('own', { op: 'operatorAction', loginId: 'own', action: 'disable' }), 'selfOperation');
    await expectReason(as('own', { op: 'operatorAction', loginId: 'own', action: 'reset' }), 'selfOperation');
    await expectReason(as('own', { op: 'setOperatorRole', loginId: 'own', role: 'member' }), 'selfOperation');
    // 運営責任者はシステム管理者・運営責任者のアカウントを変えられない
    await seedOperator('own2', { role: 'owner' });
    await expectReason(as('own', { op: 'operatorAction', loginId: 'dev', action: 'disable' }), 'forbidden');
    await expectReason(as('own', { op: 'operatorAction', loginId: 'own2', action: 'reset' }), 'forbidden');
    await expectReason(as('own', { op: 'setOperatorRole', loginId: 'own2', role: 'member' }), 'forbidden');
    await expectReason(as('own', { op: 'operatorAction', loginId: 'ghost', action: 'disable' }), 'operatorNotFound');
    // システム管理者は運営責任者を操作できる
    await as('dev', { op: 'operatorAction', loginId: 'own2', action: 'disable' });
  });

  it('ロール変更: 変更前・変更後のどちらも管理できる範囲に限る。変更すると再ログインになる', async () => {
    await seedOperator('taro', { role: 'faculty' as OperatorRole });
    // 5段階だったころの教員を担当者に付け直す（読み替えでは同じでも、保存値を変える）
    await as('own', { op: 'setOperatorRole', loginId: 'taro', role: 'member' });
    expect(await operator('taro')).toMatchObject({ role: 'member', version: 2 });
    await expectReason(as('taro', { op: 'me' }), 'sessionExpired');
    await expectReason(as('own', { op: 'setOperatorRole', loginId: 'taro', role: 'owner' }), 'forbidden');
    // 同じロールへの変更は何もしない（version も進めない）
    await as('own', { op: 'setOperatorRole', loginId: 'taro', role: 'member' });
    expect((await operator('taro')).version).toBe(2);
    await as('dev', { op: 'setOperatorRole', loginId: 'taro', role: 'owner' });
    expect(await auditActions()).toEqual(['operator_role_faculty_to_member', 'operator_role_member_to_owner']);
  });

  it('一覧にはパスワードのハッシュを含めない', async () => {
    const list = await as<OperatorSummary[]>('own', { op: 'listOperators' });
    expect(list.map((o) => o.loginId)).toEqual(['dev', 'own']);
    expect(JSON.stringify(list)).not.toContain('scrypt');
    expect(Object.keys(list[0]!).sort()).toEqual(['active', 'displayName', 'loginId', 'mustChange', 'role']);
  });
});

describe('運営ID・表示名の変更（updateOperator）', () => {
  beforeEach(async () => {
    await seedOperator('dev', { role: 'developer' });
    await seedOperator('own', { role: 'owner' });
    await seedOperator('taro', { role: 'member', displayName: '太郎' });
  });

  it('名前の変更: version は上げず、ログインは維持される。監査に残る', async () => {
    const res = await as<UpdateOperatorResponse>('own', { op: 'updateOperator', loginId: 'taro', displayName: '  太郎さん ' });
    expect(res).toEqual({ loginId: 'taro', displayName: '太郎さん', idChanged: false });
    expect(await operator('taro')).toMatchObject({ displayName: '太郎さん', version: 1 });
    await as('taro', { op: 'me' }); // 古いトークンのまま使える
    expect(await auditActions()).toEqual(['operator_rename_display']);
    await expectReason(as('own', { op: 'updateOperator', loginId: 'taro', displayName: '   ' }), 'invalidInput');
    await expectReason(as('own', { op: 'updateOperator', loginId: 'taro', displayName: 'あ'.repeat(41) }), 'invalidInput');
    await expectReason(as('own', { op: 'updateOperator', loginId: 'taro' }), 'invalidInput');
    await expectReason(as('own', { op: 'updateOperator', loginId: 'taro', newLoginId: 'x y' }), 'invalidInput');
    await expectReason(as('own', { op: 'updateOperator', loginId: 'ghost', displayName: 'x' }), 'operatorNotFound');
  });

  it('ID の変更: 新 ID で入れて、旧 ID では入れない。旧トークンは無効（新 ID のドキュメントは version+1）', async () => {
    const res = await as<UpdateOperatorResponse>('own', { op: 'updateOperator', loginId: 'taro', newLoginId: 'Taro-New' });
    expect(res).toEqual({ loginId: 'taro-new', displayName: '太郎', idChanged: true });
    expect((await db.doc(paths.operator('taro')).get()).exists).toBe(false);
    expect(await operator('taro-new')).toMatchObject({ loginId: 'taro-new', role: 'member', displayName: '太郎', version: 2, active: true });

    await expectReason(login('taro', OPERATOR_PASSWORD), 'invalidCredentials');
    expect((await login('taro-new', OPERATOR_PASSWORD)).identity).toMatchObject({ loginId: 'taro-new', displayName: '太郎' });
    await expectReason(as('taro', { op: 'me' }), 'sessionExpired'); // 旧 ID のトークン
    await expectReason(as('taro-new', { op: 'me' }), 'sessionExpired'); // 新 ID でも version が違う旧トークン
    await as('taro-new', { op: 'me' }, { opVersion: 2 });
    expect(await auditActions()).toEqual(['operator_rename_id']);
    const audit = (await db.collection(paths.operatorAudit).get()).docs[0]!.data() as OperatorAuditDoc;
    expect(audit).toMatchObject({ actor: 'own', target: 'taro→taro-new', version: 2 });
  });

  it('ID の変更で空いた旧 ID を作り直しても、旧 ID の古いログインは通らない', async () => {
    await as('own', { op: 'updateOperator', loginId: 'taro', newLoginId: 'taro-new' });
    await as('own', { op: 'createOperator', loginId: 'taro', displayName: '別の人', role: 'member' });
    await expectReason(as('taro', { op: 'me' }), 'sessionExpired'); // 改名前の taro のトークン（version 1）
  });

  it('ID と名前を同時に変えられる。同じ ID への変更は ID の変更にならない', async () => {
    expect(await as('own', { op: 'updateOperator', loginId: 'taro', newLoginId: 'taro', displayName: '次郎' })).toEqual({ loginId: 'taro', displayName: '次郎', idChanged: false });
    expect((await operator('taro')).version).toBe(1);
    expect(await as('own', { op: 'updateOperator', loginId: 'taro', newLoginId: 'jiro', displayName: '三郎' })).toEqual({ loginId: 'jiro', displayName: '三郎', idChanged: true });
    expect(await auditActions()).toEqual(['operator_rename_display', 'operator_rename_display', 'operator_rename_id']);
  });

  it('ID が使われていれば loginIdTaken で、何も変えない', async () => {
    await expectReason(as('own', { op: 'updateOperator', loginId: 'taro', newLoginId: 'DEV' }), 'loginIdTaken');
    expect(await operator('taro')).toMatchObject({ version: 1, displayName: '太郎' });
    expect(await auditActions()).toEqual([]);
  });

  it('運営責任者は自分を変えられる（名前も ID も）。ID を変えると自分のトークンは無効', async () => {
    await as('own', { op: 'updateOperator', loginId: 'own', displayName: '新責任者' });
    expect(await operator('own')).toMatchObject({ displayName: '新責任者', version: 1 });
    const res = await as<UpdateOperatorResponse>('own', { op: 'updateOperator', loginId: 'own', newLoginId: 'owner-2' });
    expect(res.idChanged).toBe(true);
    expect(await operator('owner-2')).toMatchObject({ role: 'owner', displayName: '新責任者', version: 2 });
    await expectReason(as('own', { op: 'me' }), 'sessionExpired');
  });

  it('運営責任者はシステム管理者・ほかの運営責任者を変えられない。システム管理者は全員と自分を変えられる', async () => {
    await seedOperator('own2', { role: 'owner' });
    await expectReason(as('own', { op: 'updateOperator', loginId: 'dev', displayName: 'x' }), 'forbidden');
    await expectReason(as('own', { op: 'updateOperator', loginId: 'own2', newLoginId: 'own3' }), 'forbidden');
    expect((await operator('own2')).version).toBe(1);
    await as('dev', { op: 'updateOperator', loginId: 'own2', displayName: '別の責任者' });
    await as('dev', { op: 'updateOperator', loginId: 'dev', displayName: '開発者2' });
    expect((await operator('own2')).displayName).toBe('別の責任者');
  });

  it('担当者（5段階だったころの教員・アンバサダーも）はこの操作自体ができない（自分に対しても）', async () => {
    await seedOperator('amb', { role: 'ambassador' as OperatorRole });
    for (const id of ['taro', 'amb']) {
      await expectReason(as(id, { op: 'updateOperator', loginId: id, displayName: 'x' }), 'forbidden');
      await expectReason(as(id, { op: 'updateOperator', loginId: 'own', displayName: 'x' }), 'forbidden');
    }
    expect(ADMIN_OP_PERMISSIONS.updateOperator).toBe('accounts.manage');
  });
});

/** Auth Emulator でカスタムトークンを ID トークンに交換する */
async function exchange(customToken: string): Promise<{ idToken: string }> {
  const host = process.env.FIREBASE_AUTH_EMULATOR_HOST!;
  const res = await fetch(`http://${host}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: customToken, returnSecureToken: true }),
  });
  return (await res.json()) as { idToken: string };
}

void NOW;
void ({} as OperatorRole);

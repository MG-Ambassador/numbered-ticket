// 管理者（運営）アカウントのロールと権限。3段階で、数字が大きいほど強い。
// サーバー（functions/src/core/operators.ts）が判定の正本で、画面は表示を絞るためにだけ使う。
// 学生スタッフ・教員スタッフはスタッフコードで入る別の画面（/staff）を使い、管理画面には入らない。
//
// | 操作                                     | 3 システム管理者 | 2 運営責任者   | 1 担当者 |
// | 当日の確認（ダッシュボード・統計）       | ◯                | ◯              | ◯        |
// | 受付の一時停止・列の設定                 | ◯                | ◯              | ◯        |
// | 開場・閉場・強制解除                     | ◯                | ◯              | ◯        |
// | イベント・枠の作成と編集                 | ◯                | ◯              | ◯        |
// | コードの表示・再発行                     | ◯                | ◯              | ◯        |
// | 管理画面から列を操作（呼出〜終了・保留） | ◯                | ◯              | ◯        |
// | ごみ箱を空にする                         | ◯                | ◯              | －       |
// | アカウント管理                           | ◯ 全員           | ◯ 担当者だけ   | －       |
// | 自分の運営ID・表示名の変更               | ◯                | ◯              | －       |
import type { AdminOp } from './api.js';

/** 強い順。developer＝システム管理者、owner＝運営責任者、member＝担当者 */
export const OPERATOR_ROLES = ['developer', 'owner', 'member'] as const;
export type OperatorRole = (typeof OPERATOR_ROLES)[number];

export const ROLE_LABELS: Record<OperatorRole, string> = {
  developer: 'システム管理者',
  owner: '運営責任者',
  member: '担当者',
};

/** 画面に出すレベル（3 が最も強い） */
export const ROLE_LEVELS: Record<OperatorRole, 1 | 2 | 3> = { developer: 3, owner: 2, member: 1 };

export type Permission =
  /** 当日の確認（ダッシュボード・統計） */
  | 'event.view'
  /** 受付の一時停止・列の上限と停止 */
  | 'event.toggle'
  /** 開場・閉場・強制解除 */
  | 'event.operate'
  /** イベント・枠の作成と編集 */
  | 'event.manage'
  /** 入場コード・スタッフコードの表示と再発行 */
  | 'codes.manage'
  /** 管理画面から列を操作する（呼出・開始・終了・保留・復帰） */
  | 'queue.operate'
  /** ごみ箱（手動で入れた削除済みのイベント）を空にする */
  | 'trash.empty'
  /** アカウント管理 */
  | 'accounts.manage';

const MEMBER: readonly Permission[] = ['event.view', 'event.toggle', 'event.operate', 'event.manage', 'codes.manage', 'queue.operate'];
const GRANTS: Record<OperatorRole, readonly Permission[]> = {
  developer: [...MEMBER, 'trash.empty', 'accounts.manage'],
  owner: [...MEMBER, 'trash.empty', 'accounts.manage'],
  member: MEMBER,
};

/**
 * 保存済みのロールを現行のロールに読み替える。
 * 5段階だったころの教員（faculty）・アンバサダー（ambassador）は担当者。
 * スタッフ（staff）と不明な値は null（管理画面に入れない。ロールを付け直すと使える）
 */
export function normalizeRole(role: unknown): OperatorRole | null {
  if ((OPERATOR_ROLES as readonly unknown[]).includes(role)) return role as OperatorRole;
  if (role === 'faculty' || role === 'ambassador') return 'member';
  return null;
}

export function can(role: unknown, permission: Permission): boolean {
  const r = normalizeRole(role);
  return r !== null && GRANTS[r].includes(permission);
}

/** そのロールの人が作成・再発行・利用停止・ロール変更できるアカウントのロール */
export function manageableRoles(role: unknown): OperatorRole[] {
  switch (normalizeRole(role)) {
    case 'developer':
      return [...OPERATOR_ROLES];
    case 'owner':
      return ['member'];
    default:
      return [];
  }
}

/** adminApi の op ごとに必要な権限。null は、ログインしていれば誰でも（自分の情報・パスワード変更） */
export const ADMIN_OP_PERMISSIONS: Record<AdminOp, Permission | null> = {
  me: null,
  changePassword: null,
  recordLogin: 'event.view',
  dashboard: 'event.view',
  previewStats: 'event.view',
  setGlobalPaused: 'event.toggle',
  updateSlotSettings: 'event.toggle',
  openEvent: 'event.operate',
  closeEvent: 'event.operate',
  reopenEvent: 'event.operate',
  forceRelease: 'event.operate',
  queueAction: 'queue.operate',
  createEvent: 'event.manage',
  updateEvent: 'event.manage',
  setEventFolder: 'event.manage',
  setEventTrashed: 'event.manage',
  importSlots: 'event.manage',
  upsertSlot: 'event.manage',
  updateFacultyProfile: 'event.manage',
  deleteSlot: 'event.manage',
  viewCodes: 'codes.manage',
  reissueCode: 'codes.manage',
  listOperators: 'accounts.manage',
  createOperator: 'accounts.manage',
  operatorAction: 'accounts.manage',
  setOperatorRole: 'accounts.manage',
  updateOperator: 'accounts.manage',
  emptyTrash: 'trash.empty',
};

/** ログインの有効期間（質問箱と同じ8時間・延長なし）。ルール（firestore.rules）の 28800 と同じ値 */
export const OPERATOR_SESSION_SECONDS = 8 * 60 * 60;

/** Firestore が予約している ID（`__名前__`）。ドキュメント ID に使うと書き込みで失敗する */
export function isReservedDocId(id: string): boolean {
  return /^__.*__$/.test(id);
}

/** 運営ID: 半角英数字・ハイフン・アンダーバーの3〜40文字（`__x__` の形は不可）。小文字に正規化する。不正なら null */
export function normalizeLoginId(value: unknown): string | null {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{3,40}$/.test(value) && !isReservedDocId(value) ? value.toLowerCase() : null;
}

/**
 * 枠の ID: 英数字・_・- の1〜64文字。ただし Firestore の予約 ID（`__x__`）と、オブジェクトの既存のプロパティ名
 * （constructor・toString など。`slotCodes[id]` が最初から値を持って見え、スタッフコードが作られなくなる）は使えない
 */
export const SLOT_ID_PATTERN = /^(?!__.*__$)(?!(?:constructor|prototype|toString|valueOf|hasOwnProperty|isPrototypeOf|propertyIsEnumerable|toLocaleString)$)[A-Za-z0-9_-]{1,64}$/;

export const PASSWORD_MIN_LENGTH = 15;
export const PASSWORD_MAX_LENGTH = 128;

/** 文字数はコードポイント単位で数える */
export function passwordValid(value: unknown): value is string {
  return typeof value === 'string' && [...value].length >= PASSWORD_MIN_LENGTH && value.length <= PASSWORD_MAX_LENGTH;
}

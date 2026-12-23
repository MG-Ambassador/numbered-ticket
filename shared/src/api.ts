// Cloud Functions（callable）の入出力とエラー理由。画面（P3）はこの型で呼ぶ。
// エラーは HttpsError で返し、details.reason に下の ErrorReason を入れる。
import type { OperatorRole } from './roles.js';
import type { Grade } from './index.js';
import type { EventKind, FacultyProfile, StaffRole, StatsDoc } from './model.js';

export const FUNCTION_NAMES = {
  enterEvent: 'enterEvent',
  issueTicket: 'issueTicket',
  cancelTicket: 'cancelTicket',
  markArriving: 'markArriving',
  staffLogin: 'staffLogin',
  claimSlot: 'claimSlot',
  setBooth: 'setBooth',
  releaseAssignment: 'releaseAssignment',
  heartbeat: 'heartbeat',
  callNext: 'callNext',
  startConsult: 'startConsult',
  completeConsult: 'completeConsult',
  skipTicket: 'skipTicket',
  returnTicket: 'returnTicket',
  setSlotPaused: 'setSlotPaused',
  setQueueLimit: 'setQueueLimit',
  setStaffCount: 'setStaffCount',
  /** 管理者の操作はすべてこの1つの関数で受ける（op で振り分け）。起動待ちを1台にまとめるため */
  admin: 'adminApi',
  /** 管理者のログイン（運営ID＋パスワード → Firebase のカスタムトークン） */
  operatorLogin: 'operatorLogin',
} as const;

/** V-01 入場コード照合。成功したらクライアントは getIdToken(true) でトークンを更新する */
export interface EnterEventRequest {
  /** 7桁。区切りのハイフン・空白は関数側で取り除く */
  code: string;
}
export interface EnterEventResponse {
  eid: string;
  /** イベントの種類。画面はこれで来場者の URL（VISITOR_PATHS）を決める。種類なしの既存イベントは null */
  kind: EventKind | null;
  /** 有効な整理券があればその ID（再入場時に整理券画面へ戻すため） */
  activeTicketId: string | null;
}

/** V-03 発券 */
export interface IssueTicketRequest {
  slotId: string;
  /** 呼び名（必須・前後の空白を除いて1〜10字、改行・制御文字不可） */
  callName: string;
  grade: Grade | null;
  themes: string[];
  memo: string | null;
}
export interface IssueTicketResponse {
  ticketId: string;
  number: number;
}

/** V-06 キャンセル／V-05「いま向かいます」 */
export interface TicketRequest {
  ticketId: string;
}

/** 保留からの復帰。startNow なら列に戻さず、そのまま相談を始める（列の誰よりも番号が小さいときだけ） */
export interface ReturnTicketRequest extends TicketRequest {
  startNow?: boolean;
}

/** S-01 スタッフログイン。成功したらクライアントは getIdToken(true) でトークンを更新する */
export interface StaffLoginRequest {
  /** 8桁。区切りのハイフン・空白は関数側で取り除く。学生枠のコードか教員のコードかで役割が決まる */
  code: string;
}
export interface StaffLoginResponse {
  eid: string;
  role: StaffRole;
  /** 再ログイン時に担当を戻すため */
  slotId: string | null;
  booth: string | null;
}

/** S-02 学生: 枠の占有 */
export interface ClaimSlotRequest {
  slotId: string;
}
/** S-02 教員: ブース番号の設定 */
export interface SetBoothRequest {
  booth: string;
}

/** S-04 呼出の結果。列が空なら queueEmpty で失敗する */
export interface CallNextResponse {
  ticketId: string;
  number: number;
}

/** S-07 受付停止・再開（自分の列） */
export interface SetSlotPausedRequest {
  paused: boolean;
}
/** S-08 列の上限（学生 1〜10、教員 10〜80 を 5刻み） */
export interface SetQueueLimitRequest {
  queueLimit: number;
}
/** 単一型: 職員の人数（1〜20）。受付の端末から当日も変えられる */
export interface SetStaffCountRequest {
  staffCount: number;
}

// ---------------------------------------------------------------------------
// 管理者（A-01〜A-07）。運営ID＋パスワードでログインした運営アカウントだけが呼べる。権限はロールごと（roles.ts）
// 日時は ISO 8601 の文字列でやり取りする（callable は Timestamp をそのまま運べないため）
// ---------------------------------------------------------------------------

export interface EventSettings {
  /** イベントの種類。作成時に必須で、あとから変えられない */
  kind: EventKind;
  title: string;
  /** ISO 8601（例: 2027-03-20T10:00:00+09:00） */
  opensAt: string;
  closesAt: string;
  consultMinutes: number;
  skipReturnMinutes: number;
  themes: string[];
  /** 単一型だけ: 職員の人数（1〜20）。省略すると既定の人数。ブース型に送ると invalidInput */
  staffCount?: number;
}

/** 学生枠の登録内容（A-04）。CSV の1行と同じ */
export interface StudentSlotInput {
  /** 既存の枠を直すときだけ指定。新規なら省略 */
  id?: string;
  nickname: string;
  department: string;
  bio: string;
  tags: string[];
  location: string | null;
  order: number;
  /** 1組の目安（分、1〜60）。null・省略はイベントの値 */
  consultMinutes?: number | null;
}

export const QUEUE_ACTIONS = ['call', 'start', 'complete', 'hold', 'return'] as const;
export type QueueAction = (typeof QUEUE_ACTIONS)[number];

export type AdminRequest =
  /** A-01: ログインしている自分の情報（ロール・初回パスワード変更が必要か） */
  | { op: 'me' }
  /** A-01: 自分のパスワードを変更する。新しいログイン用のトークンを返す（古い端末のログインは無効になる） */
  | { op: 'changePassword'; currentPassword: string; newPassword: string }
  /** A-01: ログインの記録（auditLog の admin.login） */
  | { op: 'recordLogin'; eid: string }
  /** A-08 アカウント管理（accounts.manage） */
  | { op: 'listOperators' }
  | { op: 'createOperator'; loginId: string; displayName: string; role: OperatorRole }
  /** reset: 仮パスワードを再発行 / disable: 利用停止 / enable: 利用再開。いずれも対象者のログインを無効にする */
  | { op: 'operatorAction'; loginId: string; action: 'reset' | 'disable' | 'enable' }
  | { op: 'setOperatorRole'; loginId: string; role: OperatorRole }
  /** 運営ID・表示名の変更。自分自身は運営責任者以上、他人は manageableRoles の範囲。ID を変えると対象者のログインは全部無効（再ログイン） */
  | { op: 'updateOperator'; loginId: string; newLoginId?: string; displayName?: string }
  /** A-02 */
  | { op: 'createEvent'; settings: EventSettings }
  /** kind は作成時に固定。settings に kind が含まれていたら invalidInput */
  | { op: 'updateEvent'; eid: string; settings: Partial<Omit<EventSettings, 'kind'>> }
  /** Room 一覧のフォルダに入れる（null・空文字で未分類へ）。閉場・削除済みのイベントも動かせる */
  | { op: 'setEventFolder'; eid: string; folder: string | null }
  /** ごみ箱に入れる・戻す。閉場後の削除が済んだ（purged）イベントだけ入れられる。戻すとアーカイブに戻る */
  | { op: 'setEventTrashed'; eid: string; trashed: boolean }
  /** ごみ箱（trashed にした削除済みのイベント）を空にする。統計も含めて完全に消える */
  | { op: 'emptyTrash' }
  /** A-03: 表示と再発行は auditLog に残す */
  | { op: 'viewCodes'; eid: string }
  /** slot は slotId の学生枠のコードだけを作り直す */
  | { op: 'reissueCode'; eid: string; kind: 'entry' | 'faculty' | 'slot'; slotId?: string }
  /** A-04 */
  | { op: 'importSlots'; eid: string; csv: string }
  | { op: 'upsertSlot'; eid: string; slot: StudentSlotInput }
  | { op: 'updateFacultyProfile'; eid: string; profile: FacultyProfile }
  | { op: 'deleteSlot'; eid: string; slotId: string }
  /** A-05 */
  | { op: 'openEvent'; eid: string }
  | { op: 'closeEvent'; eid: string }
  /** 閉場から1時間以内（削除前）の回を、新しい閉場時刻で開場中に戻す。無効になった整理券・消したメモは戻らない */
  | { op: 'reopenEvent'; eid: string; closesAt: string }
  | { op: 'setGlobalPaused'; eid: string; paused: boolean }
  /** adminManaged は学生枠だけ、adminBooths（PC で運用する教員ブースの番号の一覧）は教員枠だけ */
  | { op: 'updateSlotSettings'; eid: string; slotId: string; paused?: boolean; queueLimit?: number; consultMinutes?: number | null; adminManaged?: boolean; adminBooths?: string[] }
  /**
   * 管理者が PC から列を操作する（queue.operate）。call 以外は ticketId 必須。
   * 教員枠は booth（adminBooths のどれか）も必須（復帰だけは列全体の操作なので不要）。単一型は受付が1つなので booth は不要
   */
  | { op: 'queueAction'; eid: string; slotId: string; action: QueueAction; ticketId?: string; booth?: string }
  | { op: 'forceRelease'; eid: string; slotId: string; staffUid: string }
  /** A-06・A-07 */
  | { op: 'dashboard'; eid: string }
  | { op: 'previewStats'; eid: string };

export type AdminOp = AdminRequest['op'];

/** ログインしている運営アカウント */
export interface OperatorIdentity {
  loginId: string;
  displayName: string;
  role: OperatorRole;
  /** 仮パスワードのまま。パスワードを変えるまで、ほかの操作はできない */
  mustChange: boolean;
}
export interface OperatorLoginRequest {
  loginId: string;
  password: string;
}
/** token は signInWithCustomToken に渡す */
export interface OperatorLoginResponse {
  token: string;
  identity: OperatorIdentity;
}
export interface OperatorSummary {
  loginId: string;
  displayName: string;
  role: OperatorRole;
  active: boolean;
  mustChange: boolean;
}
export interface CreateOperatorResponse {
  loginId: string;
  displayName: string;
  /** 一度だけ表示する（保存するのはハッシュだけ） */
  temporaryPassword: string;
}
export interface OperatorActionResponse {
  loginId: string;
  active: boolean;
  mustChange: boolean;
  temporaryPassword?: string;
}

export interface UpdateOperatorResponse {
  /** 変更後の運営ID */
  loginId: string;
  displayName: string;
  /** ID を変えた。対象者のログインは無効になるので、本人は新しい ID で再ログインする */
  idChanged: boolean;
}

export interface EmptyTrashResponse {
  /** 完全に削除したイベントの数 */
  deleted: number;
}
export interface CreateEventResponse {
  eid: string;
}
export interface SlotCodeEntry {
  slotId: string;
  /** 管理画面の表示用（例: "A-3 ゆい"） */
  label: string;
  code: string;
}
export interface ViewCodesResponse {
  entryCode: string;
  /** ブース型のイベントは null（教員コードなし） */
  facultyCode: string | null;
  /** 学生枠の並び順 */
  slotCodes: SlotCodeEntry[];
}
export interface ImportSlotsResponse {
  /** 取り込んだ枠の ID（CSV の行の順） */
  slotIds: string[];
}
/** CSV の取り込みで弾いた行（details.rows に入る） */
export interface SlotRowError {
  /** 1 始まり（見出し行を除く） */
  row: number;
  field: string;
  message: string;
}
export interface DashboardResponse {
  /** 直近10分の発券数 */
  issuedLast10m: number;
  /** 直近10分の入場コード・スタッフコードの失敗数 */
  entryFailuresLast10m: number;
  staffFailuresLast10m: number;
  warnings: ('issueSpike' | 'staffCodeFailures' | 'entryCodeFailures')[];
}
export type PreviewStatsResponse = Omit<StatsDoc, 'createdAt'>;

/**
 * 来場者の画面の URL。相談の種類ごとに分け、入場の記録（ログイン）も画面側で別々に持つ。
 * 同じ URL だと、同じ端末で別の相談の QR を読んでも前回の相談の画面が開いてしまうため
 */
export const VISITOR_PATHS: Readonly<Record<EventKind, string>> = { booth: '/student', single: '/office' };

/** ポスター用の QR の URL（A-03）。読み込んだ画面は #code= をすぐ URL から消す（V-01）。種類なしの既存イベントは / のまま */
export function entryUrl(origin: string, entryCode: string, kind?: EventKind | null): string {
  return `${origin.replace(/\/$/, '')}${kind ? VISITOR_PATHS[kind] : '/'}#code=${entryCode}`;
}
/** スタッフログインの QR の URL（A-03）。読み込んだ画面は #code= をすぐ URL から消し、そのままログインする（S-01）。code なしは手入力用 */
export function staffLoginUrl(origin: string, code?: string): string {
  return `${origin.replace(/\/$/, '')}/staff${code ? `#code=${code}` : ''}`;
}

export const ERROR_REASONS = {
  /** 入場コードが違う */
  wrongCode: '入場コードが違います',
  /** 試行制限（details.retryAfterSeconds あり） */
  rateLimited: '試行回数が多すぎます。しばらく待ってからお試しください',
  /** 受付中のイベントがない */
  noEvent: '現在受付中のイベントはありません',
  eventNotOpen: 'まだ開場していないか、すでに閉場しています',
  /** 会場全体の受付停止 */
  globalPaused: '現在、会場全体で受付を一時停止しています',
  /** 担当の受付停止 */
  slotPaused: 'この相談員は受付を一時停止しています',
  /** 列が上限に達した */
  full: '待ちの上限に達しています',
  /** 最終受付を過ぎた（待ち時間の目安が閉場までの残り時間を超える） */
  lastCall: '閉場までにご案内できない見込みのため、受付を終了しました',
  /** 担当スタッフがまだいない */
  preparing: 'この相談員は準備中です',
  /** 有効な整理券を持っている（1端末1枚） */
  alreadyHasTicket: 'すでに整理券をお持ちです',
  /** 状態遷移が許されない */
  invalidState: 'この整理券では行えない操作です',
  notFound: '見つかりません',
  invalidInput: '入力内容を確認してください',
  /** 同時に操作が集中してトランザクションが通らなかった。少し待って再試行してよい */
  contention: '混み合っています。もう一度お試しください',
  /** 権限がない（匿名ログインでない・役割が違う・担当でない） */
  forbidden: 'この操作はできません',
  /** スタッフ: ほかの端末がその枠を占有している（1枠1台） */
  slotTaken: 'この枠はほかの端末が担当しています',
  /** スタッフ: そのブース番号はほかの教員が使っている */
  boothTaken: 'このブース番号はほかの方が使っています',
  /** スタッフ: すでに別の担当がある（外してから選び直す） */
  alreadyAssigned: 'すでに担当があります。担当を外してから選び直してください',
  /** スタッフ: 担当（枠・ブース）が未設定 */
  notAssigned: '担当が設定されていません',
  /** スタッフ: 対応中の方がいる（呼出・担当の解除ができない） */
  busy: '対応中の方がいます',
  /** スタッフ: 待っている方がいない */
  queueEmpty: '待っている方はいません',
  /** スタッフ: 先に呼ぶ番号の方がいるので、保留からすぐには始められない */
  notNext: '先にお呼びする方がいるため、すぐには始められません。待ち列に戻してください',
  /** スタッフ: 保留から復帰できる時間を過ぎた */
  returnExpired: '復帰できる時間を過ぎています',
  /** 管理者: URL・SNS の ID を含む入力（A-04） */
  containsContact: 'URL や SNS の ID は登録できません',
  /** 管理者: 入場した方がいるので、開場時刻をあとに変えられない（開場前に戻すと入った方を締め出す） */
  eventStarted: '入場した方がいるため、開場時刻をあとに変えられません',
  /** 管理者: 削除済みの回は、名前の変更とフォルダ・ごみ箱の移動しかできない */
  eventPurged: '削除済みの回のため変更できません（名前の変更とフォルダ・ごみ箱の移動だけできます）',
  /** 管理者: 閉場から1時間がたって、再開できない */
  reopenExpired: '閉場から1時間がたったため、再開できません',
  /** 管理者: 並んでいる方・担当がいる枠は消せない */
  slotInUse: '並んでいる方か担当のいる枠は削除できません',
  /** 運営ログイン: 運営IDかパスワードが違う（どちらが違うかは教えない）・停止中のアカウントも同じ */
  invalidCredentials: '運営IDかパスワードが違います',
  /** 運営アカウント: パスワードが長さの条件を満たさない・現在と同じ */
  passwordPolicy: '新しいパスワードは現在と異なる15〜128文字で入力してください',
  operatorExists: 'この運営IDはすでに使われています',
  operatorNotFound: 'アカウントが見つかりません',
  /** 運営ID の変更先がすでに使われている */
  loginIdTaken: 'この運営IDはすでに使われています',
  /** 単一型（教員相談）のイベントに学生ブースは登録できない */
  noStudentSlots: 'このイベントは職員相談（単一型）のため学生ブースは登録できません',
  /** ブース型（学生相談）のイベントに教員相談の編集・コード再発行はできない */
  noFacultySlot: 'このイベントは学生個別相談（ブース型）のため職員相談はありません',
  /** 自分自身の停止・再発行・ロール変更はできない */
  selfOperation: '自分自身には行えない操作です',
  /** 仮パスワードのまま。パスワードを変えるまでほかの操作はできない */
  passwordChangeRequired: '先にパスワードを変更してください',
  /** ログインの有効期間（8時間）が過ぎた・アカウントが停止・再発行・変更された */
  sessionExpired: 'ログインの有効期限が切れました。もう一度ログインしてください',
} as const;
export type ErrorReason = keyof typeof ERROR_REASONS;

export interface ErrorDetails {
  reason: ErrorReason;
  retryAfterSeconds?: number;
  /** importSlots で弾いた行 */
  rows?: SlotRowError[];
}

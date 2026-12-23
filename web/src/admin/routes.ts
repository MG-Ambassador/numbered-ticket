// 管理画面の画面構成と URL（hash）。運営画面 共通UI/UX のプロトタイプ（ふだまる）に合わせた並び。
// 画面・React・Firebase に依存しない（verify の単体テストから読む）
import type { Permission } from '@nt/shared';
import type { AIconName } from './AIcon';

export type PageId = 'rooms' | 'today' | 'booths' | 'records' | 'prep' | 'settings';
/** 画面を移る（sub は中のチップ。省略すると今の画面なら今のまま、違う画面なら先頭） */
export type GoFn = (page: PageId, sub?: string) => void;

/** 記録と統計の中の切り替え（URL の hash にも使う）。統計はこのチップから見る */
export type RecordsListId = 'completed' | 'holding' | 'afterHold' | 'canceled';
export type RecordsView = RecordsListId | 'stats';
export const RECORDS_VIEWS: { id: RecordsView; label: string }[] = [
  { id: 'completed', label: '対応終了' },
  { id: 'holding', label: '保留中' },
  { id: 'afterHold', label: '保留後キャンセル' },
  { id: 'canceled', label: 'キャンセル' },
  { id: 'stats', label: '統計' },
];

export interface SubDef {
  id: string;
  label: string;
  need: Permission;
}
export interface PageDef {
  id: PageId;
  label: string;
  /** レール・下部バーに出す短い名前 */
  short: string;
  icon: AIconName;
  /** 600px 未満の下部バーに出す項目。「事前の準備」は出さず、設定の先頭のリンクから開く */
  phone?: boolean;
  /** 中をチップで切り替える画面。権限のないチップは出さず、全部なければ画面ごと出さない */
  subs?: SubDef[];
  need?: Permission;
}

/** 画面ごとの必要な権限（shared の roles.ts）。権限のない画面は出さない */
export const PAGES: PageDef[] = [
  /** 入口。イベントをフォルダごとに並べ、選んだイベントの「今日」へ移る */
  { id: 'rooms', label: 'イベントとフォルダ', short: 'イベント', icon: 'home', phone: true, need: 'event.view' },
  { id: 'today', label: '今日', short: '今日', icon: 'bell', phone: true, need: 'event.view' },
  { id: 'booths', label: 'ブース', short: 'ブース', icon: 'grid', phone: true, need: 'event.view' },
  { id: 'records', label: '記録と統計', short: '記録', icon: 'list', phone: true, subs: RECORDS_VIEWS.map((v) => ({ ...v, need: 'event.view' as const })) },
  {
    id: 'prep',
    label: '事前の準備',
    short: '準備',
    icon: 'pen',
    subs: [
      { id: 'students', label: '学生の枠', need: 'event.manage' },
      { id: 'faculty', label: '職員相談の紹介', need: 'event.manage' },
      { id: 'codes', label: 'コード', need: 'codes.manage' },
    ],
  },
  {
    id: 'settings',
    label: '設定',
    short: '設定',
    icon: 'gear',
    phone: true,
    subs: [
      { id: 'event', label: 'イベントの設定', need: 'event.manage' },
      { id: 'accounts', label: 'アカウント', need: 'accounts.manage' },
    ],
  },
];

/** 旧い hash の読み替え（ブックマーク・共有された URL を新しい画面へ） */
const LEGACY_HASH: Record<string, [PageId, string?]> = {
  dashboard: ['today'],
  slots: ['prep', 'students'],
  stats: ['records', 'stats'],
  codes: ['prep', 'codes'],
  accounts: ['settings', 'accounts'],
  more: ['settings'],
};
/** 旧い「イベント設定」の中にあった項目（#settings/students など）は「事前の準備」へ */
const MOVED_TO_PREP = new Set(['students', 'faculty']);

export const visibleSubs = (p: PageDef, can: (x: Permission) => boolean) => (p.subs ?? []).filter((s) => can(s.need));
export const pageVisible = (p: PageDef, can: (x: Permission) => boolean): boolean => (p.subs ? visibleSubs(p, can).length > 0 : !!p.need && can(p.need));

const safeDecode = (v: string) => {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
};

/** hash を、権限で見られる画面（と中のチップ）に解決する。見られなければ先頭の画面へ */
export function resolveRoute(hash: string, can: (x: Permission) => boolean): { page: PageDef; sub: string | undefined } | null {
  const parts = hash.replace(/^#\/?/, '').split('/');
  let id = parts[0] ?? '';
  let sub = parts[1];
  const legacy = LEGACY_HASH[id];
  if (legacy) {
    id = legacy[0];
    sub = sub ?? legacy[1];
  } else if (id === 'settings' && sub && MOVED_TO_PREP.has(sub)) {
    id = 'prep';
  }
  const visible = PAGES.filter((p) => pageVisible(p, can));
  const page = visible.find((p) => p.id === id) ?? visible[0];
  if (!page) return null;
  // ブースは、中身が枠の ID（#booths/<ID>）。選んだブースを再読み込みしても覚える
  if (page.id === 'booths') return { page, sub: sub ? safeDecode(sub) : undefined };
  const subs = visibleSubs(page, can);
  const chosen = subs.length === 0 ? undefined : (subs.find((s) => s.id === sub) ?? subs[0])!.id;
  return { page, sub: chosen };
}

export const routeHash = (page: PageId, sub?: string) => `#${page}${sub ? `/${page === 'booths' ? encodeURIComponent(sub) : sub}` : ''}`;

// 管理画面の枠組み: 左のサイドバー（ロゴ・新しいファイル・項目・ログイン中の人＝アカウントのメニュー）と、右の本文（見出し・各画面）
// 開いている画面は URL の hash に残す（#dashboard など）。再読み込み・戻る/進むでも同じ画面に戻る
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { signInWithCustomToken } from 'firebase/auth';
import { collection, orderBy, query } from 'firebase/firestore';
import { PASSWORD_MIN_LENGTH, ROLE_LABELS, ROLE_LEVELS, eventHasFaculty, eventHasStudents, passwordValid, type EventDoc, type EventState, type OperatorLoginResponse, type Permission } from '@nt/shared';
import { clients } from '../firebase';
import { errorMessage } from '../lib/api';
import { useNow, useQuery } from '../lib/hooks';
import { Loading, Logo, Notice } from '../ui';
import './admin.css';
import { AIcon, type AIconName } from './AIcon';
import { Card } from './Card';
import { Booths } from './Booths';
import { Chips } from './Chips';
import { Codes } from './Codes';
import { OperatorManager } from './OperatorManager';
import { EventForm } from './EventForm';
import type { AdminSession } from './session';
import { Rooms } from './Rooms';
import { SystemStatusCard } from './RuntimeStatusBar';
import { usePhone } from './usePhone';
import { RECORDS_VIEWS, Records, type RecordsView } from './Records';
import { SlotsAdmin } from './SlotsAdmin';
import { SnackProvider } from './Snack';
import { ReopenEvent } from './ReopenEvent';
import { Stats } from './Stats';
import { Today } from './Today';
import { formatClock, formatJst } from './time';

export const EVENT_STATE_LABELS: Record<EventState, string> = {
  scheduled: '開場前',
  open: '開場中',
  closed: '閉場',
  purged: '終了',
};

export type PageId = 'rooms' | 'dashboard' | 'booths' | 'records' | 'settings' | 'accounts' | 'more';
/** 画面を移る（sub は中のチップ。省略すると今の画面なら今のまま、違う画面なら先頭） */
export type GoFn = (page: PageId, sub?: string) => void;

interface SubDef {
  id: string;
  label: string;
  need: Permission;
}
interface PageDef {
  id: PageId;
  label: string;
  /** 狭いレール・下部バーに出す短い名前 */
  short: string;
  icon: AIconName;
  group: string;
  /** 600px 未満の下部バーに出す項目（出さない項目は「その他」から開く） */
  phone?: boolean;
  /** 中をチップで切り替える画面。権限のないチップは出さず、全部なければ画面ごと出さない */
  subs?: SubDef[];
  need?: Permission;
}

/** 画面ごとの必要な権限（shared の roles.ts）。権限のない画面は出さない */
const PAGES: PageDef[] = [
  /** 入口。Room（イベント）をフォルダごとに並べ、選んだ Room のダッシュボードへ移る */
  { id: 'rooms', label: 'ホーム', short: 'ホーム', icon: 'home', group: '全体', phone: true, need: 'event.view' },
  { id: 'dashboard', label: '運営の状況', short: '運営', icon: 'bell', group: '当日の運営', phone: true, need: 'event.view' },
  { id: 'booths', label: 'ブースの操作', short: 'ブース', icon: 'grid', group: '当日の運営', phone: true, need: 'event.view' },
  { id: 'records', label: '記録と統計', short: '記録', icon: 'list', group: '当日の運営', phone: true, subs: RECORDS_VIEWS.map((v) => ({ ...v, need: 'event.view' as const })) },
  {
    id: 'settings',
    label: 'イベント設定',
    short: '設定',
    icon: 'gear',
    group: '事前の準備',
    subs: [
      { id: 'event', label: '開場・相談の設定', need: 'event.manage' },
      { id: 'students', label: '学生の枠', need: 'event.manage' },
      { id: 'faculty', label: '教員相談の紹介', need: 'event.manage' },
      /** 入場コード・スタッフコード（イベント設定の中の1項目） */
      { id: 'codes', label: 'コード', need: 'codes.manage' },
    ],
  },
  { id: 'accounts', label: 'アカウント', short: '管理', icon: 'ppl', group: '管理', need: 'accounts.manage' },
  /** 600px 未満の下部バーの「その他」。設定・コード・アカウントへのリンク一覧（レールには出さない） */
  { id: 'more', label: 'その他', short: 'その他', icon: 'more', group: '' },
];
const MORE_TARGETS: PageId[] = ['settings', 'accounts'];

/** 旧い hash（#today #slots #stats #codes）の読み替え */
const LEGACY_HASH: Record<string, [PageId, string?]> = { today: ['dashboard'], slots: ['settings', 'students'], stats: ['records', 'stats'], codes: ['settings', 'codes'] };

const visibleSubs = (p: PageDef, can: (x: Permission) => boolean) => (p.subs ?? []).filter((s) => can(s.need));
const pageVisible = (p: PageDef, can: (x: Permission) => boolean): boolean =>
  p.id === 'more' ? PAGES.some((q) => MORE_TARGETS.includes(q.id) && pageVisible(q, can)) : p.subs ? visibleSubs(p, can).length > 0 : !!p.need && can(p.need);

/** hash を、権限で見られる画面（と中のチップ）に解決する。見られなければ先頭の画面へ */
function resolveRoute(hash: string, can: (x: Permission) => boolean): { page: PageDef; sub: string | undefined } | null {
  const parts = hash.replace(/^#\/?/, '').split('/');
  let id = parts[0] ?? '';
  let sub = parts[1];
  const legacy = LEGACY_HASH[id];
  if (legacy) {
    id = legacy[0];
    sub = sub ?? legacy[1];
  }
  const visible = PAGES.filter((p) => pageVisible(p, can));
  const page = visible.find((p) => p.id === id) ?? visible[0];
  if (!page) return null;
  // ブースの操作は、中身が枠の ID（#booths/<ID>）。選んだブースを再読み込みしても覚える
  if (page.id === 'booths') return { page, sub: sub ? safeDecode(sub) : undefined };
  const subs = visibleSubs(page, can);
  const chosen = subs.length === 0 ? undefined : (subs.find((s) => s.id === sub) ?? subs[0])!.id;
  return { page, sub: chosen };
}
const safeDecode = (v: string) => {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
};
const routeHash = (page: PageId, sub?: string) => `#${page}${sub ? `/${page === 'booths' ? encodeURIComponent(sub) : sub}` : ''}`;

/** イベント選択の一覧に出す、種類の短い表示 */
const kindShort = (e: EventDoc) => (e.kind === 'booth' ? 'ブース型' : e.kind === 'single' ? '単一型' : '両方');

const EID_KEY = 'nt.admin.eid';

export interface AdminEvent extends EventDoc {
  id: string;
}

export function Console({ session, onSignOut }: { session: AdminSession; onSignOut: () => void }) {
  const events = useQuery<EventDoc>(query(collection(session.db, 'events'), orderBy('opensAt', 'desc')), `admin-events:${session.uid}`);
  const [eid, setEid] = useState<string | null>(() => {
    try {
      return localStorage.getItem(EID_KEY);
    } catch {
      return null;
    }
  });
  const [hash, setHash] = useState(() => location.hash);
  const [creating, setCreating] = useState(false);
  /** Room 一覧の「このフォルダにイベントを作る」から作るとき、作ったあとに入れるフォルダ */
  const [createFolder, setCreateFolder] = useState<string | null>(null);
  /** 「学生の枠を追加」の主ボタンから SlotsAdmin のダイアログを開くための合図 */
  const [addTick, setAddTick] = useState(0);
  const logged = useRef(new Set<string>());
  const [attention, setAttention] = useState(0);
  const now = useNow(10_000);
  const phone = usePhone();
  /** スマホ: 上のバーから開く「表示するファイル」のシート */
  const [evSheet, setEvSheet] = useState(false);
  /** サイドバー下のログイン中の人から開く、アカウントのメニュー */
  const [acctSheet, setAcctSheet] = useState(false);

  const route = resolveRoute(hash, session.can);
  const pageId = route?.page.id ?? null;

  // 戻る/進む・手での書き換えに追従する
  useEffect(() => {
    const on = () => setHash(location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  // 旧い hash や権限のない画面は、見られる画面の hash に直す（履歴は増やさない）
  const canonical = route ? routeHash(route.page.id, route.sub) : '';
  useEffect(() => {
    if (hash && canonical && hash !== canonical) {
      history.replaceState(null, '', canonical);
      setHash(canonical);
    }
  }, [hash, canonical]);
  // 画面を切り替えたら一番上に戻す
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pageId]);

  const list = events.status === 'ok' ? events.data : [];
  const current = list.find((e) => e.id === eid) ?? list.find((e) => e.state !== 'purged') ?? null;

  function select(id: string) {
    setEid(id);
    setCreating(false);
    try {
      localStorage.setItem(EID_KEY, id);
    } catch {
      /* 保存できなくても選択はできる */
    }
  }

  // A-01: ログインを auditLog に残す（auditLog はイベントごとなので、開いたイベントに記録する）
  useEffect(() => {
    if (!current || current.state === 'purged' || logged.current.has(current.id)) return;
    logged.current.add(current.id);
    void session.api({ op: 'recordLogin', eid: current.id }).catch(() => {});
  }, [current, session]);

  const go: GoFn = (id, sub) => {
    setCreating(false);
    const def = PAGES.find((p) => p.id === id);
    if (!def) return;
    const keep = !sub && route?.page.id === id ? route.sub : undefined;
    const next = routeHash(id, sub ?? keep ?? visibleSubs(def, session.can)[0]?.id);
    if (location.hash !== next) location.hash = next;
  };

  const page = route?.page ?? null;
  const sub = route?.sub;
  const isAccounts = pageId === 'accounts';
  /** Room 一覧はどの Room にも属さない画面なので、上の Room の状態・選択は出さない */
  const isRooms = pageId === 'rooms';
  /** Room を選んで、そのダッシュボードを開く */
  const openRoom = (id: string) => {
    select(id);
    go('dashboard');
  };
  const ended = current?.state === 'closed' || current?.state === 'purged';
  const live = !!current && !creating && current.state !== 'purged';
  const heading = creating && !isAccounts ? '新しいファイル' : pageId === 'rooms' ? 'ファイルの一覧' : (page?.label ?? '');

  const navItem = (p: PageDef) => {
    const moreActive = p.id === 'more' && pageId !== null && (pageId === 'more' || MORE_TARGETS.includes(pageId));
    const here = p.id === 'more' ? moreActive : pageId === p.id && (!creating || p.id === 'accounts');
    return (
      <a
        key={p.id}
        href={routeHash(p.id)}
        className={`nv${p.phone ? '' : ' desk-only'}`}
        aria-current={here ? 'page' : undefined}
        onClick={(e) => {
          e.preventDefault();
          // スマホのブースは一覧と詳細を別の画面にしている。下のバーから開くときは一覧から
          if (phone && p.id === 'booths') {
            setCreating(false);
            location.hash = '#booths';
          } else go(p.id);
        }}
      >
        <AIcon name={p.icon} />
        <span className="lbl">{p.label}</span>
        <span className="lbl-s">{p.short}</span>
        {p.id === 'dashboard' && attention > 0 && (
          <span className="badge" aria-label={`要対応 ${attention}件`}>
            {attention}
          </span>
        )}
      </a>
    );
  };
  /** サイドバーの項目（見出しなしで並べる）。アカウントは下のログイン中の人から開く */
  const railPages = PAGES.filter((p) => p.group && p.id !== 'accounts' && pageVisible(p, session.can));
  /** 新しいファイルを作る。Room に属さない画面（アカウント・その他）からはホームに移ってから作る */
  const startCreate = () => {
    setCreateFolder(null);
    if (isAccounts || pageId === 'more') location.hash = routeHash('rooms');
    setCreating(true);
  };
  const morePage = PAGES.find((p) => p.id === 'more')!;

  // 設定の項目は、そのイベントにある種類だけ（学生の枠はブース型、教員相談の紹介は単一型。種類なしの既存イベントは両方）
  const settingsChips =
    page?.id === 'settings'
      ? visibleSubs(page, session.can).filter((c) => (c.id === 'students' ? eventHasStudents(current) : c.id === 'faculty' ? eventHasFaculty(current) : true))
      : [];
  const settingsSub = settingsChips.some((c) => c.id === sub) ? sub : settingsChips[0]?.id;
  const stateIcon: AIconName = current?.state === 'open' ? 'check' : current?.state === 'scheduled' ? 'clock' : 'moon';

  return (
    <div className="adm">
      <SnackProvider>
        <nav className="rail" aria-label="管理メニュー">
          <div className="brand">
            <Logo variant="symbol" height={36} />
            <div className="tx">
              <div className="bn">個別相談 整理券</div>
              <div className="bs">本部画面</div>
            </div>
          </div>

          {session.can('event.manage') && (
            <button className="newbtn" onClick={startCreate} aria-label="新しいファイル">
              <AIcon name="plus" />
              <span className="lbl">新しいファイル</span>
            </button>
          )}

          <div className="nvs">
            {railPages.map(navItem)}
            {pageVisible(morePage, session.can) && (
              <a
                href={routeHash('more')}
                className="nv only-phone"
                aria-current={pageId === 'more' || (pageId !== null && MORE_TARGETS.includes(pageId)) ? 'page' : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  go('more');
                }}
              >
                <AIcon name="more" />
                <span className="lbl">その他</span>
                <span className="lbl-s">その他</span>
              </a>
            )}
          </div>

          <div className="who">
            <button className="me" aria-haspopup="dialog" aria-current={isAccounts ? 'page' : undefined} onClick={() => setAcctSheet(true)}>
              <span className="av" aria-hidden="true">
                {session.identity.displayName.charAt(0)}
              </span>
              <span className="tx">
                <span className="ll">{session.identity.displayName}</span>
                <span className="lm soft">{ROLE_LABELS[session.identity.role]}</span>
              </span>
              <span className="sr-only">（アカウントのメニューを開く）</span>
            </button>
          </div>
        </nav>
        {acctSheet && (
          <AccountSheet
            session={session}
            onClose={() => setAcctSheet(false)}
            onSignOut={onSignOut}
            onManage={() => {
              setAcctSheet(false);
              go('accounts');
            }}
          />
        )}

        <main>
          {phone && (
            <PhoneTop
              session={session}
              title={heading}
              back={
                creating
                  ? () => setCreating(false)
                  : pageId === 'booths' && sub
                    ? () => (location.hash = '#booths')
                    : pageId !== null && MORE_TARGETS.includes(pageId)
                      ? () => go('more')
                      : null
              }
              event={!creating && (pageId === 'dashboard' || pageId === 'booths' || pageId === 'records') ? current : null}
              onEvents={() => setEvSheet(true)}
              onMe={() => go('more')}
            />
          )}
          {phone && evSheet && (
            <div className="scrim bottom" onClick={(e) => e.target === e.currentTarget && setEvSheet(false)}>
              <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="ev-sheet-title">
                <div className="grip" />
                <span className="hl" id="ev-sheet-title">
                  表示するファイル
                </span>
                <div className="evopts">
                  {list.map((e) => (
                    <button
                      key={e.id}
                      className="evopt"
                      aria-pressed={e.id === current?.id}
                      onClick={() => {
                        select(e.id);
                        setEvSheet(false);
                      }}
                    >
                      <span className={`dot s-${e.state}`} aria-hidden="true" />
                      <span className="col">
                        <span className="ll">{e.title}</span>
                        <span className="lm soft">
                          {formatJst(e.opensAt.toMillis()).slice(0, 10)}・{kindShort(e)}・{EVENT_STATE_LABELS[e.state]}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
                <button
                  className="btn text"
                  onClick={() => {
                    setEvSheet(false);
                    go('rooms');
                  }}
                >
                  ホームでファイルの一覧を見る
                </button>
              </div>
            </div>
          )}
          <div className="top pc-only">
            <h1 className="hs">{heading}</h1>
            {current && !creating && !isAccounts && !isRooms && (
              <span className={`pill lm${current.state === 'open' ? ' live' : ''}`}>
                {current.state !== 'open' && <AIcon name={stateIcon} />}
                {EVENT_STATE_LABELS[current.state]} {formatClock(current.opensAt.toMillis())}–{formatClock(current.closesAt.toMillis())}
              </span>
            )}
            <span className="sp" />
            <span className="lm soft num" aria-label="現在の時刻">
              現在 {formatClock(now)}
            </span>
            {events.status === 'ok' && (
              <>
                <label className="sr-only" htmlFor="a-event">
                  イベント
                </label>
                {!isRooms && (
                <select id="a-event" className="sel compact" value={creating ? '' : (current?.id ?? '')} onChange={(e) => e.target.value && select(e.target.value)}>
                  {creating && <option value="">（新しいファイル）</option>}
                  {list.length === 0 && !creating && <option value="">（まだありません）</option>}
                  {list.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.title}（{formatJst(e.opensAt.toMillis()).slice(0, 10)}・{kindShort(e)}・{EVENT_STATE_LABELS[e.state]}）
                    </option>
                  ))}
                </select>
                )}
              </>
            )}
          </div>

          {events.status === 'loading' && <Loading />}
          {events.status === 'error' && (
            <Notice kind="danger" icon="alert">
              イベントを読み込めませんでした（{events.error.message}）。
            </Notice>
          )}

          <div className="enter" key={`${pageId}${creating ? '-new' : ''}`}>
            {pageId === 'more' ? (
              <MorePage session={session} onSignOut={onSignOut} go={go} />
            ) : isAccounts ? (
              <OperatorManager session={session} onSignOut={onSignOut} />
            ) : creating && session.can('event.manage') ? (
              <Card title={createFolder ? `新しいファイル（フォルダ「${createFolder}」）` : '新しいファイル'} aside="種類を選んで作ります。ブース型は入場コードだけで、学生枠は「イベント設定」の「学生の枠」で登録します。単一型は入場コード・教員のスタッフコードと教員相談の枠ができます。">
                <EventForm session={session} event={null} onSaved={(id) => {
                    if (!id) return;
                    // フォルダに入れるのは表示のためだけなので、失敗しても作成は済んでいる（一覧から入れ直せる）
                    if (createFolder) void session.api({ op: 'setEventFolder', eid: id, folder: createFolder }).catch(() => {});
                    setCreateFolder(null);
                    if (isRooms) openRoom(id);
                    else select(id);
                  }} onCancel={() => setCreating(false)} />
              </Card>
            ) : isRooms ? (
              events.status === 'ok' && (
                <Rooms
                  session={session}
                  events={list}
                  currentId={current?.id ?? null}
                  onOpen={openRoom}
                  onCreate={(folder) => {
                    setCreateFolder(folder);
                    setCreating(true);
                  }}
                />
              )
            ) : current && page ? (
              <>
                {current.state === 'purged' && pageId !== 'dashboard' && !(pageId === 'settings' && settingsSub === 'event') ? (
                  <Notice kind="info" icon="alert">
                    閉場後の削除が済んでいるため、この画面は変更できません。残っているのは統計だけです（名前の変更と、フォルダ・ごみ箱への移動は「ファイルの一覧」からできます）。
                  </Notice>
                ) : null}
                {pageId === 'dashboard' &&
                  (ended ? (
                    <>
                      <Card title="この回は終了しました">
                        <p className="p">
                          {current.state === 'purged'
                            ? '閉場後の削除が済んでいます。残っているのは統計だけです。'
                            : '閉場しました。整理券はすべて無効になっています。結果は統計から確かめられます。閉場から1時間は、設定の変更と、もう一度開場することができます。'}
                        </p>
                        <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => go('records', 'stats')}>
                          <AIcon name="chart" />
                          統計を見る
                        </button>
                      </Card>
                      {current.state === 'closed' && <ReopenEvent session={session} event={current} />}
                    </>
                  ) : (
                    <Today session={session} event={current} onAttention={setAttention} onGo={go} />
                  ))}
                {pageId === 'booths' && live && <Booths session={session} event={current} selected={sub} onSelect={(key) => go('booths', key)} />}
                {pageId === 'records' &&
                  (current.state === 'purged' ? <Stats session={session} event={current} /> : <Records session={session} event={current} view={(sub ?? 'completed') as RecordsView} onView={(v) => go('records', v)} />)}
                {pageId === 'settings' && (
                  <>
                    <Chips label="イベント設定の項目" items={settingsChips.map((c) => ({ id: c.id, label: c.label }))} value={settingsSub ?? ''} onChange={(id) => go('settings', id)} />
                    {settingsSub === 'event' && (
                      <Card title="開場・閉場と相談の設定">
                        <EventForm session={session} event={current} onSaved={() => {}} />
                      </Card>
                    )}
                    {(settingsSub === 'students' || settingsSub === 'faculty') && live && <SlotsAdmin session={session} event={current} show={settingsSub} addTick={addTick} />}
                    {settingsSub === 'codes' && live && <Codes session={session} event={current} />}
                  </>
                )}
              </>
            ) : (
              events.status === 'ok' && <p className="p">ファイル（イベント）がありません。「新しいファイル」から始めてください。</p>
            )}
          </div>
        </main>
      </SnackProvider>
    </div>
  );
}

/** 600px 未満の下部バーの「その他」。自分のアカウント、設定・コード・アカウントへのリンク、システムの状態、ログアウト */
/**
 * サイドバー下のログイン中の人から開く、アカウントのメニュー。
 * パスワードの変更（変えると古いログインは無効になるので、返ってきたトークンで入り直す）・アカウントの管理・ログアウト
 */
function AccountSheet({ session, onClose, onSignOut, onManage }: { session: AdminSession; onClose: () => void; onSignOut: () => void; onManage: () => void }) {
  const [mode, setMode] = useState<'menu' | 'password' | 'done'>('menu');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const me = session.identity;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (next !== confirm) return setError('確認のパスワードが一致しません。');
    if (next === current) return setError('いまのパスワードと違うものにしてください。');
    setBusy(true);
    setError(null);
    try {
      const res = await session.api<OperatorLoginResponse>({ op: 'changePassword', currentPassword: current, newPassword: next });
      await signInWithCustomToken(clients('admin').auth, res.token);
      session.updateIdentity(res.identity);
      setMode('done');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="scrim acct" onClick={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="acct-title">
        <div className="grip" />
        <div className="row">
          <span className="hl grow" id="acct-title">
            {mode === 'menu' ? 'アカウント' : 'パスワードを変更'}
          </span>
          <button className="icon-btn" aria-label="閉じる" disabled={busy} onClick={onClose}>
            <AIcon name="x" />
          </button>
        </div>
        {mode === 'menu' && (
          <>
            <p className="p soft">
              {me.displayName}（{me.loginId}）・{ROLE_LABELS[me.role]} でログイン中
            </p>
            <div className="acct-ops">
              <button className="btn out" onClick={() => setMode('password')}>
                <AIcon name="key" />
                パスワードを変更
              </button>
              {session.can('accounts.manage') && (
                <button className="btn out" onClick={onManage}>
                  <AIcon name="user" />
                  アカウントを管理
                </button>
              )}
              <button className="btn out" onClick={onSignOut}>
                <AIcon name="out" />
                ログアウト
              </button>
            </div>
          </>
        )}
        {mode === 'password' && (
          <form className="list" onSubmit={(e) => void submit(e)}>
            {error && (
              <Notice kind="danger" icon="alert">
                {error}
              </Notice>
            )}
            <div className="field">
              <label className="label" htmlFor="ac-cur">
                いまのパスワード
              </label>
              <input id="ac-cur" className="in" type="password" autoComplete="current-password" autoFocus value={current} onChange={(e) => setCurrent(e.target.value)} />
            </div>
            <div className="field">
              <label className="label" htmlFor="ac-new">
                新しいパスワード（{PASSWORD_MIN_LENGTH}文字以上）
              </label>
              <input id="ac-new" className="in" type="password" autoComplete="new-password" maxLength={128} value={next} onChange={(e) => setNext(e.target.value)} />
            </div>
            <div className="field">
              <label className="label" htmlFor="ac-new2">
                もう一度
              </label>
              <input id="ac-new2" className="in" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            </div>
            <div className="adm-dlg-ops">
              <button type="button" className="btn2" disabled={busy} onClick={() => setMode('menu')}>
                戻る
              </button>
              <button className="btn" type="submit" disabled={busy || !current || !passwordValid(next) || !confirm}>
                パスワードを変える
              </button>
            </div>
          </form>
        )}
        {mode === 'done' && (
          <>
            <Notice kind="ok" icon="check">
              パスワードを変えました。ほかの端末でのログインは無効になりました。
            </Notice>
            <div className="adm-dlg-ops">
              <button className="btn" onClick={onClose}>
                閉じる
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function MorePage({ session, onSignOut, go }: { session: AdminSession; onSignOut: () => void; go: GoFn }) {
  const items = PAGES.filter((p) => MORE_TARGETS.includes(p.id) && pageVisible(p, session.can));
  const HINTS: Partial<Record<PageId, string>> = { settings: '開場・相談の設定、学生の枠、コード', accounts: '運営アカウントとロール' };
  const groups = [...new Set(items.map((p) => p.group))];
  return (
    <div className="more">
      <div className="mcard me">
        <span className="av lg" aria-hidden="true">
          {session.identity.displayName.charAt(0)}
        </span>
        <span className="col">
          <span className="tm">{session.identity.displayName}</span>
          <span className="lm soft">
            {session.identity.loginId}・LEVEL {ROLE_LEVELS[session.identity.role]} {ROLE_LABELS[session.identity.role]}
          </span>
        </span>
      </div>
      {groups.map((g) => (
        <section key={g} aria-label={g} className="more-g">
          <h2 className="lm soft">{g}</h2>
          <div className="mlist">
            {items
              .filter((p) => p.group === g)
              .map((p) => (
                <a
                  key={p.id}
                  className="mli"
                  href={routeHash(p.id)}
                  onClick={(e) => {
                    e.preventDefault();
                    go(p.id);
                  }}
                >
                  <AIcon name={p.icon} />
                  <span className="col">
                    <span className="ll">{p.label}</span>
                    {HINTS[p.id] && <span className="lm soft">{HINTS[p.id]}</span>}
                  </span>
                  <AIcon name="chev" />
                </a>
              ))}
          </div>
        </section>
      ))}
      <SystemStatusCard session={session} />
      <button className="btn out" onClick={onSignOut}>
        <AIcon name="out" />
        ログアウト
      </button>
    </div>
  );
}

/** スマホの上のバー。サブ画面は「戻る」と見出し、当日の画面は表示するファイルの切り替え、ほかはロゴと見出し。右は自分（その他へ） */
function PhoneTop({
  session,
  title,
  back,
  event,
  onEvents,
  onMe,
}: {
  session: AdminSession;
  title: string;
  back: (() => void) | null;
  event: AdminEvent | null;
  onEvents: () => void;
  onMe: () => void;
}) {
  return (
    <header className="ptop">
      {back ? (
        <>
          <button className="icon-btn" onClick={back} aria-label="戻る">
            <AIcon name="left" />
          </button>
          <h1 className="tl">{title}</h1>
        </>
      ) : event ? (
        <button className="evc" onClick={onEvents} aria-label={`表示するファイル: ${event.title}。押すと切り替えられます`}>
          <span className={`dot s-${event.state}`} aria-hidden="true" />
          <span className="col">
            <span className="ll">{event.title}</span>
            <span className="ls soft">
              {EVENT_STATE_LABELS[event.state]} {formatClock(event.opensAt.toMillis())}–{formatClock(event.closesAt.toMillis())}
            </span>
          </span>
          <AIcon name="down" />
        </button>
      ) : (
        <>
          <Logo variant="symbol" height={24} />
          <h1 className="tl">{title}</h1>
        </>
      )}
      <span className="sp" />
      <button className="av sm" onClick={onMe} aria-label={`自分のアカウント（${session.identity.displayName}）`}>
        {session.identity.displayName.charAt(0)}
      </button>
    </header>
  );
}

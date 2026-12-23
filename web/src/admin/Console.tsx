// 管理画面の枠組み（運営画面 共通UI/UX。admin-ui.css の .adm-* 骨組み）: 左のナビ（ブランド・作るボタン・項目・大学のロゴ・アカウント）と、右の本文（見出し・各画面）
// ナビは幅で ドロワー（840px 以上）／レール（600〜839）／下部バー（600 未満）に変わる。画面の構成と hash は routes.ts
// 開いている画面は URL の hash に残す（#today など）。再読み込み・戻る/進むでも同じ画面に戻る
import { useEffect, useRef, useState } from 'react';
import { collection, orderBy, query } from 'firebase/firestore';
import { ROLE_LABELS, ROLE_LEVELS, eventHasFaculty, eventHasStudents, type EventDoc, type EventState, type Permission } from '@nt/shared';
import { useNow, useQuery } from '../lib/hooks';
import { FudamaruMark, Loading, Logotype, Notice } from '../ui';
import { seasonOf } from '../login-gate/LoginGate';
import './admin-ui.css';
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
import { Records, type RecordsView } from './Records';
import { PAGES, pageVisible, resolveRoute, routeHash, visibleSubs, type GoFn, type PageDef, type PageId } from './routes';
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

export type { GoFn, PageId };

/** イベント選択の一覧に出す、種類の短い表示 */
const kindShort = (e: EventDoc) => (e.kind === 'booth' ? 'ブース型' : e.kind === 'single' ? '単一型' : '両方');

const EID_KEY = 'nt.admin.eid';

export interface AdminEvent extends EventDoc {
  id: string;
}

/** 端末のダーク設定に追従する（admin-ui.css の色は data-theme="dark" で切り替わる） */
function useDark(): boolean {
  const q = '(prefers-color-scheme: dark)';
  const [dark, setDark] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setDark(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return dark;
}

const brandSrc = (file: string) => `${import.meta.env.BASE_URL}brand/${file}`;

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
  /** イベント一覧の「このフォルダにイベントを作る」から作るとき、作ったあとに入れるフォルダ */
  const [createFolder, setCreateFolder] = useState<string | null>(null);
  /** 「学生の枠を追加」の主ボタンから SlotsAdmin のダイアログを開くための合図 */
  const [addTick] = useState(0);
  const logged = useRef(new Set<string>());
  const [attention, setAttention] = useState(0);
  const now = useNow(10_000);
  const phone = usePhone();
  const dark = useDark();
  const [season] = useState(() => seasonOf());
  /** スマホ: 上のバーから開く「表示するイベント」のシート */
  const [evSheet, setEvSheet] = useState(false);
  /** アカウント（自分・システムの状態・ログアウト）のシート */
  const [acct, setAcct] = useState(false);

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
  /** アカウント管理はどのイベントにも属さない */
  const isAccounts = pageId === 'settings' && sub === 'accounts';
  /** イベント一覧はどのイベントにも属さない画面なので、上のイベントの状態・選択は出さない */
  const isRooms = pageId === 'rooms';
  /** イベントを選んで、その「今日」を開く */
  const openRoom = (id: string) => {
    select(id);
    go('today');
  };
  const startCreate = () => {
    setCreateFolder(null);
    setCreating(true);
    if (isAccounts) location.hash = routeHash('today');
  };
  const ended = current?.state === 'closed' || current?.state === 'purged';
  const live = !!current && !creating && current.state !== 'purged';
  const heading = creating && !isAccounts ? '新しいイベント' : (page?.label ?? '');
  const visiblePages = PAGES.filter((p) => pageVisible(p, session.can));
  const settingsVisible = visiblePages.some((p) => p.id === 'settings');
  const prepVisible = visiblePages.some((p) => p.id === 'prep');

  const navItem = (p: PageDef) => {
    const here = pageId === p.id && (!creating || isAccounts);
    // 下部バーには出さない項目（事前の準備）。設定が見られないロールでは代わりに出す
    const onBar = p.phone || (p.id === 'prep' && !settingsVisible);
    return (
      <a
        key={p.id}
        href={routeHash(p.id)}
        className={`sk-nav-item${onBar ? '' : ' desk-only'}`}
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
        <AIcon name={p.icon} className="sk-icon" />
        <span className="lbl">{p.label}</span>
        <span className="lbl-s">{p.short}</span>
        {p.id === 'today' && attention > 0 && (
          <span className="sk-badge" aria-label={`要対応 ${attention}件`}>
            {attention}
          </span>
        )}
      </a>
    );
  };

  // 事前の準備の項目は、そのイベントにある種類だけ（学生の枠はブース型、職員相談の紹介は単一型。種類なしの既存イベントは両方）
  const prepChips =
    page?.id === 'prep'
      ? visibleSubs(page, session.can).filter((c) => (c.id === 'students' ? eventHasStudents(current) : c.id === 'faculty' ? eventHasFaculty(current) : true))
      : [];
  const prepSub = prepChips.some((c) => c.id === sub) ? sub : prepChips[0]?.id;
  const settingsChips = page?.id === 'settings' ? visibleSubs(page, session.can) : [];
  const stateIcon: AIconName = current?.state === 'open' ? 'check' : current?.state === 'scheduled' ? 'clock' : 'moon';
  const roleLabel = ROLE_LABELS[session.identity.role];
  const initial = session.identity.displayName.charAt(0);

  return (
    <div className="adm sk adm-shell" data-theme={dark ? 'dark' : undefined} data-season={season}>
      <SnackProvider>
        <nav className="sk-nav adm-nav" aria-label="管理メニュー">
          <a
            href={routeHash('rooms')}
            className="adm-brand"
            aria-label="ふだまる 運営管理のトップ"
            onClick={(e) => {
              e.preventDefault();
              go('rooms');
            }}
          >
            <Logotype height={40} className="adm-logotype" />
            <FudamaruMark size={28} className="adm-symbol" />
            <span className="sk-eyebrow">運営管理</span>
          </a>
          {session.can('event.manage') && (
            <button type="button" className="sk-fab adm-fab" onClick={startCreate} aria-label="新しいイベントを作る" title="新しいイベントを作る">
              <AIcon name="plus" className="sk-icon" />
              <span className="adm-fab-label" aria-hidden="true">
                イベントを作る
              </span>
            </button>
          )}
          <div className="adm-nav-items">{visiblePages.map(navItem)}</div>
          <div className="adm-nav-spacer" />
          <img className="adm-univ lockup" src={brandSrc('mg-lockup-2line.svg')} alt="明治学院大学 Meiji Gakuin University" width={124} height={36} />
          <img className="adm-univ symbol" src={brandSrc('mg-symbol.svg')} alt="明治学院大学" width={30} height={26} />
          <button type="button" className="adm-acct" onClick={() => setAcct(true)} aria-label={`アカウント：${session.identity.displayName}（${roleLabel}）`} title="アカウント">
            <span className="adm-avatar" aria-hidden="true">
              {initial}
            </span>
            <span className="adm-acct-text" aria-hidden="true">
              <span className="title-small">{session.identity.displayName}</span>
              <span className="body-small sk-soft">{roleLabel}</span>
            </span>
            <AIcon name="down" className="sk-icon" />
          </button>
        </nav>

        <main className="adm-main">
          <div className="adm-phonebrand">
            <Logotype height={24} className="adm-logotype" />
            <span className="sk-eyebrow">運営管理</span>
            <img className="adm-univ" src={brandSrc('mg-symbol.svg')} alt="明治学院大学" width={26} height={22} />
          </div>
          {phone && (
            <PhoneTop
              session={session}
              title={heading}
              back={
                creating
                  ? () => setCreating(false)
                  : pageId === 'booths' && sub
                    ? () => (location.hash = '#booths')
                    : pageId === 'prep' && settingsVisible
                      ? () => go('settings')
                      : null
              }
              event={!creating && (pageId === 'today' || pageId === 'booths' || pageId === 'records') ? current : null}
              onEvents={() => setEvSheet(true)}
              onMe={() => setAcct(true)}
            />
          )}
          {phone && evSheet && (
            <div className="scrim bottom" onClick={(e) => e.target === e.currentTarget && setEvSheet(false)}>
              <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="ev-sheet-title">
                <div className="grip" />
                <span className="hl" id="ev-sheet-title">
                  表示するイベント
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
                  イベントとフォルダを見る
                </button>
              </div>
            </div>
          )}
          {acct && <AccountSheet session={session} onSignOut={onSignOut} onClose={() => setAcct(false)} bottom={phone} />}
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
            {events.status === 'ok' && !isRooms && !isAccounts && (
              <>
                <label className="sr-only" htmlFor="a-event">
                  イベント
                </label>
                <select id="a-event" className="sel compact" value={creating ? '' : (current?.id ?? '')} onChange={(e) => e.target.value && select(e.target.value)}>
                  {creating && <option value="">（新しいイベント）</option>}
                  {list.length === 0 && !creating && <option value="">（まだありません）</option>}
                  {list.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.title}（{formatJst(e.opensAt.toMillis()).slice(0, 10)}・{kindShort(e)}・{EVENT_STATE_LABELS[e.state]}）
                    </option>
                  ))}
                </select>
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
            {pageId === 'settings' && !creating && (
              <>
                {phone && prepVisible && (
                  <a
                    className="adm-preplink"
                    href={routeHash('prep')}
                    onClick={(e) => {
                      e.preventDefault();
                      go('prep');
                    }}
                  >
                    <AIcon name="pen" />
                    <span className="col">
                      <span className="ll">事前の準備</span>
                      <span className="lm soft">学生の枠・職員相談の紹介・コード</span>
                    </span>
                    <AIcon name="chev" />
                  </a>
                )}
                {settingsChips.length > 1 && <Chips label="設定の項目" items={settingsChips.map((c) => ({ id: c.id, label: c.label }))} value={sub ?? ''} onChange={(id) => go('settings', id)} />}
              </>
            )}
            {isAccounts ? (
              <OperatorManager session={session} onSignOut={onSignOut} />
            ) : creating && session.can('event.manage') ? (
              <Card title={createFolder ? `新しいイベント（フォルダ「${createFolder}」）` : '新しいイベント'} aside="種類を選んで作ります。ブース型は入場コードだけで、学生枠は「事前の準備」の「学生の枠」で登録します。単一型は入場コード・職員のスタッフコードと職員相談の枠ができます。">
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
                {current.state === 'purged' && pageId !== 'today' && pageId !== 'settings' ? (
                  <Notice kind="info" icon="alert">
                    閉場後の削除が済んでいるため、この画面は変更できません。残っているのは統計だけです（名前の変更と、フォルダ・ごみ箱への移動は「イベントとフォルダ」からできます）。
                  </Notice>
                ) : null}
                {pageId === 'today' &&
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
                {pageId === 'prep' && (
                  <>
                    <Chips label="事前の準備の項目" items={prepChips.map((c) => ({ id: c.id, label: c.label }))} value={prepSub ?? ''} onChange={(id) => go('prep', id)} />
                    {(prepSub === 'students' || prepSub === 'faculty') && live && <SlotsAdmin session={session} event={current} show={prepSub} addTick={addTick} />}
                    {prepSub === 'codes' && live && <Codes key={current.id} session={session} event={current} />}
                  </>
                )}
                {pageId === 'settings' && sub === 'event' && (
                  <Card title="開場・閉場と相談の設定">
                    <EventForm session={session} event={current} onSaved={() => {}} />
                  </Card>
                )}
              </>
            ) : (
              events.status === 'ok' && <p className="p">イベントがありません。「イベントを作る」から始めてください。</p>
            )}
          </div>

          <footer className="adm-credit">
            <span className="body-small sk-soft">企画・制作</span>
            <img src={brandSrc('tetra-logo.svg')} alt="Tetra" width={71} height={40} />
          </footer>
        </main>
      </SnackProvider>
    </div>
  );
}

/** アカウントのシート（ナビのアカウント欄・スマホの上のバーの自分から開く）。自分、システムの状態、ログアウト */
function AccountSheet({ session, onSignOut, onClose, bottom }: { session: AdminSession; onSignOut: () => void; onClose: () => void; bottom: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className={`scrim${bottom ? ' bottom' : ''}`} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet adm-acctsheet" role="dialog" aria-modal="true" aria-labelledby="acct-title">
        <div className="grip" />
        <span className="hl" id="acct-title">
          アカウント
        </span>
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
        <SystemStatusCard session={session} />
        <div className="adm-dlg-ops">
          <button className="btn2" onClick={onClose} autoFocus>
            閉じる
          </button>
          <button className="btn out" onClick={onSignOut}>
            <AIcon name="out" />
            ログアウト
          </button>
        </div>
      </div>
    </div>
  );
}

/** スマホの上のバー。サブ画面は「戻る」と見出し、当日の画面は表示するイベントの切り替え、ほかは見出し。右は自分（アカウント） */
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
        <button className="evc" onClick={onEvents} aria-label={`表示するイベント: ${event.title}。押すと切り替えられます`}>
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
        <h1 className="tl">{title}</h1>
      )}
      <span className="sp" />
      <button className="av sm" onClick={onMe} aria-label={`自分のアカウント（${session.identity.displayName}）`}>
        {session.identity.displayName.charAt(0)}
      </button>
    </header>
  );
}

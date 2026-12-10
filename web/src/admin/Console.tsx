// 管理画面の枠組み: 左のサイドバー（ブランド・イベントの選択・項目・自分）と、右の本文（見出し・各項目）
// 項目は「当日の運営」「事前の準備」「管理」の3つにまとめる。
//   - 旧「イベント設定」と旧「枠」は、どちらもイベントの中身を決める作業なので「イベント設定」に統合し、中をチップで切り替える
//   - アカウントはイベントに依存しないので「管理」に分ける
//   - 開いている項目は URL のハッシュ（#settings/students など）に残し、再読み込みしても同じ画面に戻る
import { useEffect, useRef, useState } from 'react';
import { collection, orderBy, query } from 'firebase/firestore';
import { ROLE_LABELS, type EventDoc, type EventState, type Permission } from '@nt/shared';
import { useNow, useQuery } from '../lib/hooks';
import { Icon, Loading, Notice, type IconName } from '../ui';
import './admin.css';
import { Card } from './Card';
import { Codes } from './Codes';
import { OperatorManager } from './OperatorManager';
import { EventForm } from './EventForm';
import type { AdminSession } from './session';
import { SlotsAdmin } from './SlotsAdmin';
import { Stats } from './Stats';
import { Today } from './Today';
import { formatClock, formatJst } from './time';

export const EVENT_STATE_LABELS: Record<EventState, string> = {
  scheduled: '開場前',
  open: '開場中',
  closed: '閉場',
  purged: '削除済み',
};

type Tab = 'today' | 'stats' | 'settings' | 'codes' | 'accounts';
type SettingsPart = 'basic' | 'students' | 'faculty';

interface TabDef {
  id: Tab;
  label: string;
  /** 見出し（サイドバーの文字と違うときだけ） */
  heading?: string;
  icon: IconName;
  need: Permission;
}

/** 項目ごとの必要な権限（shared の roles.ts）。権限のない項目は出さない */
const GROUPS: { label: string | null; tabs: TabDef[] }[] = [
  {
    label: '当日の運営',
    tabs: [
      { id: 'today', label: 'ダッシュボード', icon: 'grid', need: 'event.view' },
      { id: 'stats', label: '統計', icon: 'chart', need: 'event.view' },
    ],
  },
  {
    label: '事前の準備',
    tabs: [
      { id: 'settings', label: 'イベント設定', icon: 'sliders', need: 'event.manage' },
      { id: 'codes', label: 'コード', heading: '入場コードとスタッフコード', icon: 'key', need: 'codes.manage' },
    ],
  },
  {
    label: '管理',
    tabs: [{ id: 'accounts', label: 'アカウント', heading: '運営アカウント', icon: 'shield', need: 'accounts.manage' }],
  },
];
const ALL_TABS = GROUPS.flatMap((g) => g.tabs);

const SETTINGS_PARTS: { id: SettingsPart; label: string }[] = [
  { id: 'basic', label: '開場・相談の設定' },
  { id: 'students', label: '学生の枠' },
  { id: 'faculty', label: '教員相談の紹介' },
];

const EID_KEY = 'nt.admin.eid';

export interface AdminEvent extends EventDoc {
  id: string;
}

/** #settings/students → { tab: 'settings', part: 'students' } */
function readHash(): { tab: Tab; part: SettingsPart } {
  const [t, p] = location.hash.replace(/^#\/?/, '').split('/');
  const tab = ALL_TABS.some((x) => x.id === t) ? (t as Tab) : t === 'slots' ? 'settings' : 'today';
  const part = SETTINGS_PARTS.some((x) => x.id === p) ? (p as SettingsPart) : t === 'slots' ? 'students' : 'basic';
  return { tab, part };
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
  const [{ tab, part }, setRoute] = useState(readHash);
  const [creating, setCreating] = useState(false);
  const logged = useRef(new Set<string>());
  const [attention, setAttention] = useState(0);
  const now = useNow(10_000);

  const groups = GROUPS.map((g) => ({ ...g, tabs: g.tabs.filter((t) => session.can(t.need)) })).filter((g) => g.tabs.length > 0);
  const allowed = groups.flatMap((g) => g.tabs);
  const active = allowed.find((t) => t.id === tab) ?? allowed[0]!;

  // ハッシュと画面を合わせる（戻る・進むでも切り替わる）
  useEffect(() => {
    const want = `#${active.id}${active.id === 'settings' && part !== 'basic' ? `/${part}` : ''}`;
    if (location.hash !== want) history.replaceState(null, '', want);
  }, [active.id, part]);
  useEffect(() => {
    const onHash = () => setRoute(readHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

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

  function go(id: Tab, p: SettingsPart = 'basic') {
    setRoute({ tab: id, part: p });
    setCreating(false);
    window.scrollTo({ top: 0 });
  }

  function startCreating() {
    setRoute({ tab: 'settings', part: 'basic' });
    setCreating(true);
  }

  // A-01: ログインを auditLog に残す（auditLog はイベントごとなので、開いたイベントに記録する）
  useEffect(() => {
    if (!current || current.state === 'purged' || logged.current.has(current.id)) return;
    logged.current.add(current.id);
    void session.api({ op: 'recordLogin', eid: current.id }).catch(() => {});
  }, [current, session]);

  const isCreating = creating && active.id === 'settings' && session.can('event.manage');
  const eventScoped = active.id !== 'accounts';
  const live = !!current && current.state !== 'purged' && current.state !== 'closed';
  const heading = isCreating ? '新しいイベント' : (active.heading ?? active.label);
  const eyebrow = isCreating || !eventScoped || !current ? '管理者 · ADMIN' : `${current.title} · ${formatJst(current.opensAt.toMillis()).slice(0, 10)}`;

  return (
    <div className="adm">
      <nav className="adm-side" aria-label="管理メニュー">
        <div className="adm-brand">
          <span className="adm-logo" aria-hidden="true">
            整
          </span>
          <span className="col" style={{ gap: 0, minWidth: 0 }}>
            <b>整理券 管理</b>
            <span className="small adm-ellipsis">{current && !creating ? current.title : '管理者 · ADMIN'}</span>
          </span>
        </div>

        {events.status === 'ok' && (
          <div className="adm-event">
            <label className="adm-nav-sep" htmlFor="a-event" style={{ padding: '0 6px' }}>
              開いているイベント
            </label>
            <select id="a-event" className="sel" value={creating ? '' : (current?.id ?? '')} onChange={(e) => e.target.value && select(e.target.value)}>
              {creating && <option value="">（新しいイベント）</option>}
              {list.length === 0 && !creating && <option value="">（まだありません）</option>}
              {list.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.title}（{formatJst(e.opensAt.toMillis()).slice(0, 10)}・{EVENT_STATE_LABELS[e.state]}）
                </option>
              ))}
            </select>
            {session.can('event.manage') && (
              <button className="quiet adm-new" onClick={startCreating}>
                <Icon name="plus" size={16} />
                新しいイベントを作る
              </button>
            )}
          </div>
        )}

        <div className="adm-nav">
          {groups.map((g) => (
            <div key={g.label} className="adm-nav-group" role="group" aria-label={g.label ?? undefined}>
              {g.label && <span className="adm-nav-sep">{g.label}</span>}
              {g.tabs.map((t) => (
                <button key={t.id} type="button" aria-current={active.id === t.id && !(creating && t.id !== 'settings') ? 'page' : undefined} onClick={() => go(t.id)}>
                  <span className="ic">
                    <Icon name={t.icon} size={20} />
                  </span>
                  {t.label}
                  {t.id === 'today' && attention > 0 && (
                    <span className="adm-count" aria-label={`要対応 ${attention}件`}>
                      {attention}
                    </span>
                  )}
                </button>
              ))}
            </div>
          ))}
        </div>

        <div className="adm-who">
          <span className="adm-avatar" aria-hidden="true">
            {session.identity.displayName.slice(0, 1)}
          </span>
          <span className="col" style={{ gap: 0, minWidth: 0, flex: 1 }}>
            <span className="adm-ellipsis" style={{ fontSize: 14, fontWeight: 500 }}>
              {session.identity.displayName}
            </span>
            <span className="small adm-ellipsis">
              {ROLE_LABELS[session.identity.role]} · {session.identity.loginId}
            </span>
          </span>
          <button className="quiet" onClick={onSignOut}>
            ログアウト
          </button>
        </div>
      </nav>

      <main className="adm-main">
        <div className="adm-head">
          <div className="col" style={{ gap: 2, minWidth: 0 }}>
            <span className="eyebrow">
              {eyebrow}
              {eventScoped && current && !isCreating && <span className={`adm-state adm-state--${current.state}`}>{EVENT_STATE_LABELS[current.state]}</span>}
            </span>
            <h1>{heading}</h1>
          </div>
          {active.id === 'today' && (
            <div className="adm-clock">
              <span className="small">現在</span>
              <b>{formatClock(now)}</b>
            </div>
          )}
        </div>

        {eventScoped && events.status === 'loading' && <Loading />}
        {eventScoped && events.status === 'error' && (
          <Notice kind="danger" icon="alert">
            イベントを読み込めませんでした（{events.error.message}）。
          </Notice>
        )}

        {active.id === 'accounts' ? (
          <OperatorManager session={session} />
        ) : isCreating ? (
          <Card title="新しいイベント" aside="作ると、入場コード・スタッフコードと教員相談の枠ができます。学生の枠は、作ったあと「イベント設定 › 学生の枠」で登録します。">
            <EventForm session={session} event={null} onSaved={(id) => id && select(id)} onCancel={() => setCreating(false)} />
          </Card>
        ) : current ? (
          <>
            {current.state === 'purged' && (
              <Notice kind="info" icon="alert">
                このイベントは閉場後の削除が済んでいます。残っているのは統計だけです。
              </Notice>
            )}
            {active.id === 'today' &&
              (live ? (
                <Today session={session} event={current} onAttention={setAttention} onGo={(t) => go(t)} />
              ) : (
                <Ended state={current.state} onStats={() => go('stats')} />
              ))}
            {active.id === 'stats' && <Stats session={session} event={current} />}
            {active.id === 'settings' && (
              <>
                <div className="adm-chips" role="tablist" aria-label="イベント設定の項目">
                  {SETTINGS_PARTS.map((p) => (
                    <button key={p.id} type="button" role="tab" aria-selected={part === p.id} onClick={() => go('settings', p.id)}>
                      {p.label}
                    </button>
                  ))}
                </div>
                {part === 'basic' && (
                  <Card title="開場・閉場と相談の設定">
                    {current.state === 'closed' || current.state === 'purged' ? (
                      <Notice kind="info" icon="alert">
                        閉場後は変更できません。
                      </Notice>
                    ) : (
                      <EventForm session={session} event={current} onSaved={() => {}} />
                    )}
                  </Card>
                )}
                {part !== 'basic' && (current.state === 'purged' ? <Unavailable what="枠" /> : <SlotsAdmin session={session} event={current} part={part} />)}
              </>
            )}
            {active.id === 'codes' && (current.state === 'purged' ? <Unavailable what="コード" /> : <Codes session={session} event={current} />)}
          </>
        ) : (
          events.status === 'ok' && (
            <Card title="イベントがありません" hero>
              <p className="p">最初のイベントを作ると、入場コード・スタッフコードと教員相談の枠ができます。</p>
              {session.can('event.manage') && (
                <button className="btn" onClick={startCreating}>
                  <Icon name="plus" size={16} />
                  新しいイベントを作る
                </button>
              )}
            </Card>
          )
        )}
      </main>
    </div>
  );
}

/** 閉場後・削除後のダッシュボード（以前は何も出ず真っ白だった） */
function Ended({ state, onStats }: { state: EventState; onStats: () => void }) {
  return (
    <Card title={state === 'closed' ? 'このイベントは閉場しました' : 'このイベントは削除済みです'} hero>
      <p className="p">
        {state === 'closed'
          ? '整理券はすべて無効になりました。閉場の1時間後に統計を残して、来場者の記録を削除します。'
          : '来場者の記録は削除済みです。残っているのは統計だけです。'}
      </p>
      <button className="btn" onClick={onStats}>
        統計を見る
        <Icon name="chev" size={16} />
      </button>
    </Card>
  );
}

function Unavailable({ what }: { what: string }) {
  return (
    <Notice kind="info" icon="alert">
      このイベントは削除済みのため、{what}は使えません。
    </Notice>
  );
}

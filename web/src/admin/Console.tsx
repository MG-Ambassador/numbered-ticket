// 管理画面の枠組み: 左のサイドバー（イベントの選択と項目）と、右の本文（見出し・運用状態・各項目）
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
import { RuntimeStatusBar } from './RuntimeStatusBar';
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

/** 項目ごとの必要な権限（shared の roles.ts）。権限のない項目は出さない */
const ALL_TABS: { id: string; label: string; need: Permission }[] = [
  { id: 'today', label: '当日', need: 'event.view' },
  { id: 'settings', label: 'イベント設定', need: 'event.manage' },
  { id: 'codes', label: 'コード', need: 'codes.manage' },
  { id: 'slots', label: '枠', need: 'event.manage' },
  { id: 'stats', label: '統計', need: 'event.view' },
  { id: 'accounts', label: 'アカウント', need: 'accounts.manage' },
];
type Tab = 'today' | 'settings' | 'codes' | 'slots' | 'stats' | 'accounts';
/** サイドバーの上の段（当日に使う項目）。残りは「事前の準備」の下 */
const TOP_TABS: Tab[] = ['today', 'stats'];
const TAB_ICONS: Record<Tab, IconName> = { today: 'grid', stats: 'chart', settings: 'sliders', codes: 'key', slots: 'list', accounts: 'shield' };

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
  const [tab, setTab] = useState<Tab>('today');
  const [creating, setCreating] = useState(false);
  const tabs = ALL_TABS.filter((t) => session.can(t.need));
  const logged = useRef(new Set<string>());
  const [attention, setAttention] = useState(0);
  const now = useNow(10_000);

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

  const live = current && !creating && current.state !== 'purged';
  const showAccounts = tab === 'accounts' && session.can('accounts.manage');
  const tabLabel = creating && !showAccounts ? '新しいイベント' : (ALL_TABS.find((t) => t.id === tab)?.label ?? '');
  const heading = tab === 'today' && !creating && !showAccounts ? '当日のダッシュボード' : tabLabel;

  function go(id: Tab) {
    setTab(id);
    if (id !== 'accounts') setCreating(false);
  }

  const navItem = (t: (typeof ALL_TABS)[number]) => (
    <button key={t.id} type="button" aria-current={tab === t.id && (!creating || t.id === 'accounts') ? 'page' : undefined} onClick={() => go(t.id as Tab)}>
      <span className="ic">
        <Icon name={TAB_ICONS[t.id as Tab]} size={20} />
      </span>
      {t.label}
      {t.id === 'today' && attention > 0 && (
        <span className="adm-count" aria-label={`要対応 ${attention}件`}>
          {attention}
        </span>
      )}
    </button>
  );

  return (
    <div className="adm">
      <nav className="adm-side" aria-label="管理メニュー">
        <div className="adm-brand">
          <span className="eyebrow">管理者 · ADMIN</span>
          <b>整理券 管理</b>
        </div>

        {events.status === 'ok' && (
          <div className="adm-event">
            <label className="eyebrow" htmlFor="a-event">
              イベント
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
              <button
                className="btn2 sm"
                onClick={() => {
                  setCreating(true);
                  if (tab === 'accounts') setTab('today');
                }}
              >
                <Icon name="plus" size={16} />
                新しいイベントを作る
              </button>
            )}
          </div>
        )}

        <div className="adm-nav">
          {tabs.filter((t) => TOP_TABS.includes(t.id as Tab)).map(navItem)}
          <span className="adm-nav-sep">事前の準備</span>
          {tabs.filter((t) => !TOP_TABS.includes(t.id as Tab)).map(navItem)}
        </div>

        <div className="adm-who">
          <span style={{ fontSize: 14, fontWeight: 500 }}>{session.identity.displayName}</span>
          <span className="small">
            {ROLE_LABELS[session.identity.role]} · 運営ID {session.identity.loginId}
          </span>
          <button className="quiet" onClick={onSignOut}>
            ログアウト
          </button>
        </div>
      </nav>

      <main className="adm-main">
        <div className="adm-head">
          <div className="col" style={{ gap: 2 }}>
            <span className="eyebrow">{current && !creating && !showAccounts ? `${current.title} · ${formatJst(current.opensAt.toMillis()).slice(0, 10)} · ${EVENT_STATE_LABELS[current.state]}` : '管理者 · ADMIN'}</span>
            <h1>{heading}</h1>
          </div>
          <div className="adm-clock">
            <span className="small">現在</span>
            <b>{formatClock(now)}</b>
          </div>
        </div>

        <RuntimeStatusBar session={session} />

        {events.status === 'loading' && <Loading />}
        {events.status === 'error' && (
          <Notice kind="danger" icon="alert">
            イベントを読み込めませんでした（{events.error.message}）。
          </Notice>
        )}

        {showAccounts ? (
          <OperatorManager session={session} />
        ) : creating && session.can('event.manage') ? (
          <Card title="新しいイベント" aside="作ると、入場コード・スタッフコードと教員相談の枠ができます。学生枠は「枠」で登録します。">
            <EventForm session={session} event={null} onSaved={(id) => id && select(id)} onCancel={() => setCreating(false)} />
          </Card>
        ) : current ? (
          <>
            {current.state === 'purged' ? (
              <Notice kind="info" icon="alert">
                このイベントは閉場後の削除が済んでいます。残っているのは統計だけです。
              </Notice>
            ) : null}
            {tab === 'today' && live && <Today session={session} event={current} onAttention={setAttention} onGo={go} />}
            {tab === 'settings' && (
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
            {tab === 'codes' && live && <Codes session={session} event={current} />}
            {tab === 'slots' && live && <SlotsAdmin session={session} event={current} />}
            {tab === 'stats' && <Stats session={session} event={current} />}
          </>
        ) : (
          events.status === 'ok' && <p className="p">イベントがありません。「新しいイベントを作る」から始めてください。</p>
        )}
      </main>
    </div>
  );
}

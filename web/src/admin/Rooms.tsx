// イベントとフォルダ（管理画面の入口）。めいがく といばこの「ルームとフォルダ」と同じ部品（admin-ui.css の sk-*／adm-*）:
// 上にいま開場中のイベントのヒーロー（なければ「続きから」の帯）、その下に 通常・アーカイブ・ごみ箱 の切り替えと、
// フォルダの形のカード（中にイベントの行、下に「このフォルダにイベントを作る」「名前を変更」）。
// フォルダはイベントの folder の値（setEventFolder で変える）。中身のないフォルダは持たない
import { useMemo, useState, type FormEvent } from 'react';
import type { EmptyTrashResponse } from '@nt/shared';
import { errorMessage } from '../lib/api';
import { Notice } from '../ui';
import { AIcon, type AIconName } from './AIcon';
import { useConfirm } from './Confirm';
import { EVENT_STATE_LABELS, type AdminEvent } from './Console';
import type { AdminSession } from './session';
import { useSnack } from './Snack';
import { formatClock, formatJst } from './time';

/** フォルダ名の上限（関数の FOLDER_MAX_LENGTH と同じ） */
const FOLDER_MAX = 30;
const UNFILED = '';
const COLLAPSED_KEY = 'nt.admin.rooms.collapsed';

/**
 * タブ: 通常（開場前・開場中）・アーカイブ（閉場したもの。閉場後は自動でここに入り、閉場＋1時間の削除が済んでもここに残る）・
 * ごみ箱（アーカイブから手で入れたもの。運営責任者以上が空にできる）
 */
type Tab = 'active' | 'archive' | 'trash';
const tabOf = (e: AdminEvent): Tab => (e.trashed && (e.state === 'closed' || e.state === 'purged') ? 'trash' : e.state === 'closed' || e.state === 'purged' ? 'archive' : 'active');
const TABS: { id: Tab; label: string }[] = [
  { id: 'active', label: '通常' },
  { id: 'archive', label: 'アーカイブ' },
  { id: 'trash', label: 'ごみ箱' },
];

/** 並び順: 開場中 → 開場前（近い順）→ 終了（新しい順） */
const rank = (e: AdminEvent) => (e.state === 'open' ? 0 : e.state === 'scheduled' ? 1 : 2);
function byUrgency(a: AdminEvent, b: AdminEvent) {
  const r = rank(a) - rank(b);
  if (r !== 0) return r;
  const d = a.opensAt.toMillis() - b.opensAt.toMillis();
  return rank(a) === 2 ? -d : d;
}

const folderOf = (e: AdminEvent) => (e.folder ?? '').trim();
const dateOf = (e: AdminEvent) => formatJst(e.opensAt.toMillis()).slice(0, 10).replace(/-/g, '/');
const kindLabel = (e: AdminEvent) => (e.kind === 'booth' ? 'ブース型' : e.kind === 'single' ? '単一型' : 'ブース＋職員');
const kindIcon = (e: AdminEvent): AIconName => (e.kind === 'single' ? 'chat' : 'grid');
/** 状態の印（admin-ui.css の sk-status の色）。受付停止中の開場は注意の色 */
const statusTone = (e: AdminEvent) => (e.state === 'open' ? (e.paused ? 'hold' : 'live') : e.state === 'scheduled' ? 'soon' : '');
const statusLabel = (e: AdminEvent) => (e.state === 'open' && e.paused ? '受付停止' : EVENT_STATE_LABELS[e.state]);

/** フォルダの中の Room の開催日の幅（例: 2027/03/20 〜 03/21） */
function dateRange(rooms: AdminEvent[]): string {
  const days = rooms.map(dateOf).sort();
  const first = days[0] ?? '';
  const last = days[days.length - 1] ?? '';
  if (first === last) return first;
  return `${first} 〜 ${last.slice(0, 4) === first.slice(0, 4) ? last.slice(5) : last}`;
}

function loadCollapsed(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

type Dialog = { kind: 'move'; event: AdminEvent } | { kind: 'create' } | { kind: 'rename'; folder: string };

export function Rooms({
  session,
  events,
  currentId,
  onOpen,
  onCreate,
}: {
  session: AdminSession;
  events: AdminEvent[];
  currentId: string | null;
  onOpen: (id: string) => void;
  /** 新しいイベントを作る（folder を渡すと、作ったあとそのフォルダに入れる） */
  onCreate: (folder: string | null) => void;
}) {
  const snack = useSnack();
  const { confirm, element: confirmEl } = useConfirm();
  const canManage = session.can('event.manage');
  const canEmpty = session.can('trash.empty');
  const [tab, setTab] = useState<Tab>('active');
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const [dialog, setDialog] = useState<Dialog | null>(null);

  const folderNames = useMemo(() => [...new Set(events.map(folderOf).filter((f) => f !== UNFILED))].sort((a, b) => a.localeCompare(b, 'ja')), [events]);
  const openRooms = events.filter((e) => e.state === 'open');
  /** 「続きから」で開く Room: 最後に開いた Room（削除済みでなければ）、なければ開場中・開場前の一番急ぎ */
  const resume = events.find((e) => e.id === currentId && e.state !== 'purged') ?? [...events].filter((e) => tabOf(e) === 'active').sort(byUrgency)[0] ?? null;
  const hero = openRooms.slice().sort(byUrgency)[0] ?? resume;

  const tabCount = (t: Tab) => events.filter((e) => tabOf(e) === t).length;
  /** 空にできるのは、閉場後の削除が済んだものだけ */
  const purgedTrash = events.filter((e) => tabOf(e) === 'trash' && e.state === 'purged').length;
  const shown = events.filter((e) => tabOf(e) === tab);
  // フォルダの並び: 中の一番急ぎの Room の順（開場中・近い開場前のあるフォルダが上）。フォルダなしは最後
  const groups = folderNames
    .map((name) => ({ name, rooms: shown.filter((e) => folderOf(e) === name).sort(byUrgency) }))
    .filter((g) => g.rooms.length > 0)
    .sort((a, b) => byUrgency(a.rooms[0]!, b.rooms[0]!))
    .concat([{ name: UNFILED, rooms: shown.filter((e) => folderOf(e) === UNFILED).sort(byUrgency) }].filter((g) => g.rooms.length > 0));

  function toggle(name: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
      } catch {
        /* 保存できなくても開閉はできる */
      }
      return next;
    });
  }

  /** Room をフォルダに入れる（複数まとめて）。一つずつ送り、失敗したら止めて知らせる */
  async function moveAll(ids: string[], folder: string | null) {
    for (const eid of ids) await session.api({ op: 'setEventFolder', eid, folder });
  }

  /** アーカイブ ⇔ ごみ箱 */
  async function setTrashed(e: AdminEvent, trashed: boolean) {
    try {
      await session.api({ op: 'setEventTrashed', eid: e.id, trashed });
      snack(trashed ? `「${e.title}」をごみ箱に移しました` : `「${e.title}」をアーカイブに戻しました`);
    } catch (err) {
      snack(errorMessage(err));
    }
  }

  const others = openRooms.filter((e) => e.id !== hero?.id).sort(byUrgency);
  const TAB_NOTE: Record<Tab, string> = {
    active: '開場前・開場中のイベントです。フォルダを押すと開いたり閉じたりでき、行の右のフォルダの印から入れるフォルダを変えられます。',
    archive:
      '閉場したイベントは自動でここに入ります。閉場の1時間後に整理券などを消し、統計だけを残します。閉場から1時間のあいだは、開いて設定を変えたり、もう一度開場したりできます。不要になったイベントは、右の印からごみ箱に移せます。',
    trash: 'アーカイブから移したイベントです。右の印からアーカイブに戻せます。空にすると、閉場後の削除が済んだイベントが統計も含めて完全に消え、元に戻せません（閉場から1時間以内のイベントは削除が済むまで残ります）。',
  };

  return (
    <div className="rooms adm-stack">
      {confirmEl}
      {hero && hero.state === 'open' ? (
        <section className="sk-hero adm-hero" aria-label="いま開場中のイベント">
          <div className="adm-hero-text">
            <span className="sk-eyebrow accent">いま開場中のイベント{openRooms.length > 1 ? `（${openRooms.length}件）` : ''}</span>
            <h2 className="headline-medium">{hero.title}</h2>
            <span className="sk-soft">{[folderOf(hero) || 'フォルダなし', `${formatClock(hero.opensAt.toMillis())}–${formatClock(hero.closesAt.toMillis())}`, kindLabel(hero)].join(' · ')}</span>
          </div>
          <div className="adm-hero-ops">
            <button type="button" className="sk-btn lg" onClick={() => onOpen(hero.id)} aria-label={`${hero.title}を開く`}>
              開く
            </button>
            {resume && resume.id !== hero.id && (
              <button type="button" className="sk-btn text sm" onClick={() => onOpen(resume.id)}>
                <AIcon name="back" className="sk-icon sm" />
                続きから（{resume.title}）
              </button>
            )}
          </div>
          {others.length > 0 && (
            <ul className="adm-hero-more" aria-label="ほかに開場中のイベント">
              {others.map((e) => (
                <li key={e.id}>
                  <button type="button" className="sk-list-item" onClick={() => onOpen(e.id)} aria-label={`${e.title}を開く`}>
                    <span className="tx">
                      <span className="title-small">{e.title}</span>
                      <span className="body-small sk-soft">{[folderOf(e) || 'フォルダなし', kindLabel(e)].join(' · ')}</span>
                    </span>
                    <span className="sk-status live">開場中</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
        <div className="sk-card sunk adm-row adm-nohero">
          <span className="title-medium">{events.length === 0 ? 'まだイベントがありません' : 'いま開場中のイベントはありません'}</span>
          {resume && (
            <button type="button" className="sk-btn tonal sm" onClick={() => onOpen(resume.id)}>
              <AIcon name="back" className="sk-icon sm" />
              続きから（{resume.title}）
            </button>
          )}
          <span className="body-small sk-soft adm-full">開場時刻になると自動で受付が始まり、ここに出ます。</span>
        </div>
      )}
      {canManage && (
        <button className="pfab ph-only" onClick={() => onCreate(null)}>
          <AIcon name="plus" />
          イベントを作る
        </button>
      )}

      <div className="adm-row adm-section-head">
        <h2 className="headline-small">イベントの一覧</h2>
        <div className="adm-row">
          <div className="sk-seg" role="tablist" aria-label="イベントの状態">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>
                {t.label} {tabCount(t.id)}
              </button>
            ))}
          </div>
          {canManage && events.length > 0 && (
            <button type="button" className="sk-btn text sm" onClick={() => setDialog({ kind: 'create' })}>
              <AIcon name="folder" className="sk-icon sm" />
              フォルダを作る
            </button>
          )}
        </div>
      </div>
      <p className="body-medium sk-soft adm-note">{TAB_NOTE[tab]}</p>

      {tab === 'trash' && canEmpty && (
        <div className="adm-row">
          <button
            type="button"
            className="sk-btn danger-outlined sm"
            disabled={purgedTrash === 0}
            onClick={() =>
              confirm({
                title: 'ごみ箱を空にしますか',
                body: `ごみ箱の ${purgedTrash} 件（閉場後の削除が済んだもの）を、統計も含めて完全に削除します。元に戻せません。`,
                confirmLabel: '完全に削除する',
                danger: true,
                run: async () => {
                  try {
                    const res = await session.api<EmptyTrashResponse>({ op: 'emptyTrash' });
                    snack(`ごみ箱を空にしました（${res.deleted}件）`);
                  } catch (e) {
                    snack(errorMessage(e));
                  }
                },
              })
            }
          >
            <AIcon name="trash" className="sk-icon sm" />
            ごみ箱を空にする
          </button>
        </div>
      )}

      {groups.length === 0 && (
        <section className="sk-card adm-empty">
          <AIcon name="folder" className="sk-icon" />
          <h3 className="title-large">{events.length === 0 ? 'イベントがありません' : tab === 'trash' ? 'ごみ箱は空です' : 'この中のイベントはありません'}</h3>
          {events.length === 0 && canManage && <p className="body-medium sk-soft">「イベントを作る」から始めてください。</p>}
        </section>
      )}

      <div className="adm-folders">
        {groups.map((g) => {
          const open = !collapsed.has(g.name);
          const live = g.rooms.filter((e) => e.state === 'open').length;
          const bodyId = `fold-${g.name || 'unfiled'}`;
          const label = g.name || 'フォルダなし';
          return (
            <section key={g.name || '__unfiled'} className={`sk-folder${live > 0 ? ' live' : ''}`} aria-label={label}>
              <button type="button" className="sk-folder-head adm-fold" aria-expanded={open} aria-controls={bodyId} onClick={() => toggle(g.name)}>
                <AIcon name="folder" className="sk-icon" />
                <span className="adm-fold-text">
                  <span className="title-large">{label}</span>
                  <span className="body-small sk-soft">
                    {dateRange(g.rooms)}　イベント {g.rooms.length}
                  </span>
                </span>
                {live > 0 && <span className="sk-status live">開場中 {live}</span>}
                <AIcon name="down" className="sk-icon adm-chev" />
              </button>
              {open && (
                <ul className="sk-folder-rows" id={bodyId}>
                  {g.rooms.map((e) => (
                    <RoomRow
                      key={e.id}
                      event={e}
                      current={e.id === currentId}
                      canManage={canManage}
                      onOpen={() => onOpen(e.id)}
                      onMove={() => setDialog({ kind: 'move', event: e })}
                      onTrash={canManage && (e.state === 'closed' || e.state === 'purged') ? () => void setTrashed(e, !e.trashed) : undefined}
                    />
                  ))}
                </ul>
              )}
              {open && canManage && (tab === 'active' || g.name) && (
                <div className="adm-fops">
                  {tab === 'active' && (
                    <button type="button" className="sk-btn text sm" onClick={() => onCreate(g.name || null)}>
                      <AIcon name="plus" className="sk-icon sm" />
                      {g.name ? 'このフォルダにイベントを作る' : 'イベントを作る'}
                    </button>
                  )}
                  {g.name && (
                    <button type="button" className="sk-btn text sm" onClick={() => setDialog({ kind: 'rename', folder: g.name })}>
                      <AIcon name="pen" className="sk-icon sm" />
                      名前を変更
                    </button>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>

      {dialog?.kind === 'move' && (
        <FolderDialog
          title="フォルダを移す"
          lead={`「${dialog.event.title}」を入れるフォルダを選びます。`}
          folders={folderNames}
          initial={folderOf(dialog.event)}
          allowUnfiled
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            await moveAll([dialog.event.id], name || null);
            snack(name ? `「${name}」に移しました` : 'フォルダから出しました');
          }}
        />
      )}
      {dialog?.kind === 'create' && (
        <FolderDialog
          title="フォルダを作る"
          lead="フォルダの名前と、入れるイベントを選びます。"
          folders={[]}
          initial=""
          rooms={events}
          onClose={() => setDialog(null)}
          onSubmit={async (name, ids) => {
            await moveAll(ids ?? [], name);
            snack(`フォルダ「${name}」を作りました`);
          }}
        />
      )}
      {dialog?.kind === 'rename' && (
        <FolderDialog
          title="フォルダの名前を変更"
          lead={`「${dialog.folder}」の中のイベント ${events.filter((e) => folderOf(e) === dialog.folder).length}件の入れ先が、新しい名前に変わります。同じ名前のフォルダがあれば、まとめられます。空にするとフォルダを解除し、中のイベントは「フォルダなし」に戻ります。`}
          folders={[]}
          initial={dialog.folder}
          allowUnfiled
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            if (name === dialog.folder) return;
            await moveAll(
              events.filter((e) => folderOf(e) === dialog.folder).map((e) => e.id),
              name || null,
            );
            if (collapsed.has(dialog.folder)) toggle(dialog.folder);
            snack(name ? `「${name}」に変更しました` : 'フォルダを解除しました');
          }}
        />
      )}
    </div>
  );
}

function RoomRow({
  event: e,
  current,
  canManage,
  onOpen,
  onMove,
  onTrash,
}: {
  event: AdminEvent;
  current: boolean;
  canManage: boolean;
  onOpen: () => void;
  onMove: () => void;
  /** ごみ箱に移す・アーカイブに戻す（閉場したイベントだけ） */
  onTrash?: () => void;
}) {
  return (
    <li className="adm-rrow">
      <button type="button" className="sk-list-item two-line" onClick={onOpen} aria-label={`${e.title}を開く（${statusLabel(e)}）`}>
        <span className="lead" aria-hidden="true">
          <AIcon name={kindIcon(e)} className="sk-icon sm" />
        </span>
        <span className="tx">
          <span className="title-medium">{e.title}</span>
          <span className="body-small sk-soft">
            {dateOf(e)}　{formatClock(e.opensAt.toMillis())}–{formatClock(e.closesAt.toMillis())}　{kindLabel(e)}
            {current && '・最後に開いたイベント'}
          </span>
        </span>
        <span className={`sk-status ${statusTone(e)}`}>{statusLabel(e)}</span>
      </button>
      {canManage && (
        <button type="button" className="sk-icon-btn" onClick={onMove} aria-label={`${e.title}のフォルダを移す`} title="フォルダを移す">
          <AIcon name="folder" className="sk-icon sm" />
        </button>
      )}
      {onTrash && (
        <button
          type="button"
          className="sk-icon-btn"
          onClick={onTrash}
          aria-label={e.trashed ? `${e.title}をアーカイブに戻す` : `${e.title}をごみ箱に移す`}
          title={e.trashed ? 'アーカイブに戻す' : 'ごみ箱に移す'}
        >
          <AIcon name={e.trashed ? 'back' : 'trash'} className="sk-icon sm" />
        </button>
      )}
    </li>
  );
}

function FolderDialog({
  title,
  lead,
  folders,
  initial,
  rooms,
  allowUnfiled,
  onClose,
  onSubmit,
}: {
  title: string;
  lead: string;
  /** 選べる既存のフォルダ（移すとき） */
  folders: string[];
  initial: string;
  /** フォルダを作るとき、入れる Room を選ばせる */
  rooms?: AdminEvent[];
  /** 空（フォルダなし）を許す */
  allowUnfiled?: boolean;
  onClose: () => void;
  onSubmit: (name: string, ids?: string[]) => Promise<void>;
}) {
  const NEW = '\u0000new';
  const [pick, setPick] = useState(folders.length > 0 ? (folders.includes(initial) || initial === '' ? initial : NEW) : NEW);
  const [name, setName] = useState(folders.length > 0 && folders.includes(initial) ? '' : initial);
  const [ids, setIds] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const value = (pick === NEW ? name : pick).trim().replace(/\s+/g, ' ');
  const tooLong = [...value].length > FOLDER_MAX;
  const ok = !tooLong && (allowUnfiled || value !== '') && (!rooms || ids.size > 0);

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(value, rooms ? [...ids] : undefined);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <div className="scrim" onClick={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <form className="sheet adm-dlg" role="dialog" aria-modal="true" aria-labelledby="fd-title" onSubmit={(e) => void submit(e)}>
        <div className="grip" />
        <span className="hl" id="fd-title">
          {title}
        </span>
        <p className="p small">{lead}</p>
        {error && (
          <Notice kind="danger" icon="alert">
            {error}
          </Notice>
        )}
        {folders.length > 0 && (
          <div className="field">
            <label className="label" htmlFor="fd-pick">
              フォルダ
            </label>
            <select id="fd-pick" className="sel" value={pick} onChange={(e) => setPick(e.target.value)} disabled={busy}>
              {allowUnfiled && <option value="">フォルダなし</option>}
              {folders.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
              <option value={NEW}>新しいフォルダ…</option>
            </select>
          </div>
        )}
        {pick === NEW && (
          <div className="field">
            <label className="label" htmlFor="fd-name">
              フォルダの名前（{FOLDER_MAX}文字まで）
            </label>
            <input id="fd-name" className="in" autoFocus maxLength={FOLDER_MAX + 10} placeholder="例: 2027年度 春のオープンキャンパス" value={name} onChange={(e) => setName(e.target.value)} disabled={busy} />
            {tooLong && <span className="small warn-text">{FOLDER_MAX}文字までにしてください。</span>}
          </div>
        )}
        {rooms && (
          <fieldset className="field fd-rooms">
            <legend className="label">入れるイベント（{ids.size}件）</legend>
            {[...rooms].sort(byUrgency).map((r) => (
              <label key={r.id} className="fd-room">
                <input
                  type="checkbox"
                  checked={ids.has(r.id)}
                  disabled={busy}
                  onChange={(e) =>
                    setIds((prev) => {
                      const next = new Set(prev);
                      if (e.target.checked) next.add(r.id);
                      else next.delete(r.id);
                      return next;
                    })
                  }
                />
                <span className="ll">{r.title}</span>
                <span className="lm soft">
                  {dateOf(r)}
                  {folderOf(r) && `・今は「${folderOf(r)}」`}
                </span>
              </label>
            ))}
          </fieldset>
        )}
        <div className="adm-dlg-ops">
          <button type="button" className="btn2" disabled={busy} onClick={onClose}>
            やめる
          </button>
          <button type="submit" className="btn" disabled={busy || !ok}>
            {busy ? '保存しています…' : '保存する'}
          </button>
        </div>
      </form>
    </div>
  );
}

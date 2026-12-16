// Room 一覧（管理画面の入口）。明学の質問箱の「ルームとフォルダ」と同じ組み立て:
// 上に要約のカード（いま開場中の Room・数字・「続きから」「新しいイベント」）、その下にタブ（通常・アーカイブ・ごみ箱）と、
// フォルダの形のカード（中に Room の行、下に「このフォルダにイベントを作る」「名前を変更」）。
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
const kindLabel = (e: AdminEvent) => (e.kind === 'booth' ? 'ブース型' : e.kind === 'single' ? '単一型' : 'ブース＋教員');
const kindIcon = (e: AdminEvent): AIconName => (e.kind === 'single' ? 'chat' : 'grid');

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

  return (
    <div className="rooms">
      {confirmEl}
      <section className="rsum" aria-label="ファイルの要約">
        <div className="rsum-now">
          <span className="ls soft">{openRooms.length > 0 ? `いま開場中・${openRooms.length}ファイル` : 'いま開場中のファイルはありません'}</span>
          <span className="tl rsum-title">{hero?.title ?? 'まだファイルがありません'}</span>
        </div>
        <div className="rsum-figs">
          <Fig value={openRooms.length} label="開場中" />
          <Fig value={events.filter((e) => e.state === 'scheduled').length} label="開場前" />
          <Fig value={folderNames.length} label="フォルダ" />
          <Fig value={events.length} label="ファイル" />
        </div>
        <div className="rsum-ops">
          {resume && (
            <button className="btn rsum-go" onClick={() => onOpen(resume.id)}>
              <span className="rsum-go-t">続きから（{resume.title}）</span>
            </button>
          )}
          {canManage && (
            <button className="btn out pc-only" onClick={() => onCreate(null)}>
              <AIcon name="plus" />
              新しいファイル
            </button>
          )}
        </div>
      </section>
      {canManage && (
        <button className="pfab ph-only" onClick={() => onCreate(null)}>
          <AIcon name="plus" />
          新しいファイル
        </button>
      )}

      <div className="rooms-h">
        <h2 className="tm">ファイルの一覧</h2>
        <span className="small soft pc-only">フォルダを押すと、中のファイルを開いたり閉じたりできます。ファイルの右のフォルダの印から、入れるフォルダを変えられます。</span>
      </div>

      <div className="rooms-bar">
        <div className="rtabs" role="tablist" aria-label="ファイルの種類">
          {TABS.map((t) => (
            <button key={t.id} role="tab" className="rtab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>
              {t.label} ({tabCount(t.id)})
            </button>
          ))}
        </div>
        <span className="sp" />
        {canManage && events.length > 0 && (
          <button className="btn text sm" onClick={() => setDialog({ kind: 'create' })}>
            <AIcon name="folder" />
            フォルダを作る
          </button>
        )}
      </div>

      {tab === 'archive' && (
        <div className="trash-bar">
          <span className="bm grow">
            閉場したファイルは自動でここに入ります。閉場の1時間後に整理券などを消し、統計だけを残します。閉場から1時間のあいだは、開いて設定を変えたり、もう一度開場したりできます。不要になったファイルは、右の印からごみ箱に移せます。
          </span>
        </div>
      )}

      {tab === 'trash' && (
        <div className="trash-bar">
          <span className="bm grow">
            アーカイブから移したファイルです。右の印からアーカイブに戻せます。空にすると、閉場後の削除が済んだファイルが統計も含めて完全に消え、元に戻せません（閉場から1時間以内のファイルは削除が済むまで残ります）。
          </span>
          {canEmpty && (
            <button
              className="btn danger-fill sm"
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
              <AIcon name="trash" />
              ごみ箱を空にする
            </button>
          )}
        </div>
      )}

      {groups.length === 0 && (
        <p className="p soft">
          {events.length === 0 ? 'ファイル（イベント）がありません。「新しいファイル」から始めてください。' : tab === 'trash' ? 'ごみ箱は空です。' : 'この中のファイルはありません。'}
        </p>
      )}

      <div className="folders">
        {groups.map((g) => {
          const open = !collapsed.has(g.name);
          const live = g.rooms.filter((e) => e.state === 'open').length;
          const here = g.rooms.some((e) => e.id === currentId);
          const bodyId = `fold-${g.name || 'unfiled'}`;
          return (
            <section key={g.name || '__unfiled'} className={`fcard${here ? ' here' : ''}`} aria-label={g.name || 'フォルダなし'}>
              <button className="fcard-h" aria-expanded={open} aria-controls={bodyId} onClick={() => toggle(g.name)}>
                <span className="fcard-name">
                  <AIcon name="folder" />
                  <span className="tl">{g.name || 'フォルダなし'}</span>
                </span>
                <span className={`chev${open ? ' on' : ''}`} aria-hidden="true">
                  <AIcon name="chev" />
                </span>
                {live > 0 && <span className="pill live lm">開場中</span>}
              </button>
              <div className="fcard-meta lm soft">
                <span className="num">{dateRange(g.rooms)}</span>
                <span>
                  ファイル {g.rooms.length}
                  {live > 0 && `　開場中 ${live}`}
                </span>
              </div>
              {open && (
                <ul className="rrows" id={bodyId}>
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
              {canManage && (tab === 'active' || g.name) && (
                <div className="fcard-ops">
                  {tab === 'active' && (
                    <button className="btn text sm" onClick={() => onCreate(g.name || null)}>
                      <AIcon name="plus" />
                      {g.name ? 'このフォルダにファイルを作る' : 'ファイルを作る'}
                    </button>
                  )}
                  {g.name && (
                    <button className="btn text sm" onClick={() => setDialog({ kind: 'rename', folder: g.name })}>
                      <AIcon name="pen" />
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
          lead="フォルダの名前と、入れるファイルを選びます。"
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
          lead={`「${dialog.folder}」の中のファイル ${events.filter((e) => folderOf(e) === dialog.folder).length}件の入れ先が、新しい名前に変わります。同じ名前のフォルダがあれば、まとめられます。空にするとフォルダを解除し、中のファイルは「フォルダなし」に戻ります。`}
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

function Fig({ value, label }: { value: number; label: string }) {
  return (
    <div className="rfig">
      <span className="hs num">{value}</span>
      <span className="lm soft">{label}</span>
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
  /** ごみ箱に移す・アーカイブに戻す（閉場したファイルだけ） */
  onTrash?: () => void;
}) {
  const ended = e.state === 'closed' || e.state === 'purged';
  return (
    <li className={`rrow${current ? ' is-cur' : ''}${onTrash ? ' has-trash' : ''}`}>
      <button className="rrow-open" onClick={onOpen} aria-label={`${e.title}を開く（${EVENT_STATE_LABELS[e.state]}）`}>
        <AIcon name={kindIcon(e)} />
        <span className="rrow-tx">
          <span className="ll rrow-t">{e.title}</span>
          <span className="lm soft rrow-s">
            {dateOf(e)}　{formatClock(e.opensAt.toMillis())}–{formatClock(e.closesAt.toMillis())}　{kindLabel(e)}
            {current && '・最後に開いたファイル'}
          </span>
        </span>
        {e.paused && e.state === 'open' ? (
          <span className="rstate hold lm">受付停止</span>
        ) : (
          <span className={`rstate lm ${e.state === 'open' ? 'live' : ended ? 'off' : 'soon'}`}>{EVENT_STATE_LABELS[e.state]}</span>
        )}
      </button>
      {canManage && (
        <button className="icon-btn rrow-move" onClick={onMove} aria-label={`${e.title}のフォルダを移す`} title="フォルダを移す">
          <AIcon name="folder" />
        </button>
      )}
      {onTrash && (
        <button
          className="icon-btn rrow-move trash"
          onClick={onTrash}
          aria-label={e.trashed ? `${e.title}をアーカイブに戻す` : `${e.title}をごみ箱に移す`}
          title={e.trashed ? 'アーカイブに戻す' : 'ごみ箱に移す'}
        >
          <AIcon name={e.trashed ? 'back' : 'trash'} />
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
      <form className="sheet" role="dialog" aria-modal="true" aria-labelledby="fd-title" onSubmit={(e) => void submit(e)}>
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
            <legend className="label">入れるファイル（{ids.size}件）</legend>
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

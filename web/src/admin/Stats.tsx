// A-07 統計。ブースごとの対応数（ブース比較・時間帯）と、閉場＋1時間に stats/{日付} に保存したものと当日の整理券からの試算
import { useEffect, useState } from 'react';
import { collection } from 'firebase/firestore';
import { GRADES, type PreviewStatsResponse, type StatsDoc } from '@nt/shared';
import { errorMessage } from '../lib/api';
import { useQuery } from '../lib/hooks';
import { Loading, Notice } from '../ui';
import type { Ticket } from './boothModel';
import type { AdminEvent } from './Console';
import type { AdminSession } from './session';

const JST_OFFSET_MS = 9 * 3600_000;

export interface StatBooth {
  key: string;
  label: string;
  /** 対応終了の件数 */
  done: number;
}

/** ブースごとの統計。「すべて」ならブース比較の棒（押すとそのブースへ）、ブースを選んでいれば時間帯ごとの対応数 */
export function BoothStats({ selected, booths, completed, onPick }: { selected: string; booths: StatBooth[]; completed: Ticket[]; onPick: (key: string) => void }) {
  if (selected === 'all') {
    const max = Math.max(1, ...booths.map((b) => b.done));
    const top = booths.length > 0 ? booths.reduce((a, b) => (b.done > a.done ? b : a)) : null;
    return (
      <section className="mcard">
        <h2 className="tl">{top && top.done > 0 ? `${top.label}がいちばん多く対応しています` : 'まだ対応の記録がありません'}</h2>
        <div className="lm soft" style={{ marginBottom: 16 }}>
          ブースごとの対応終了数。行を押すとそのブースの記録を開きます
        </div>
        <div className="bars">
          {booths.map((b) => (
            <button key={b.key} className="hbar" onClick={() => onPick(b.key)}>
              <span className="bm nm">{b.label}</span>
              <span className="t">
                <span style={{ width: `${(b.done / max) * 100}%` }} />
              </span>
              <span className="tm num" style={{ textAlign: 'right' }}>
                {b.done}
              </span>
            </button>
          ))}
        </div>
      </section>
    );
  }
  const label = booths.find((b) => b.key === selected)?.label ?? '';
  const byHour = new Map<number, number>();
  for (const t of completed) {
    if (!t.completedAt) continue;
    const h = new Date(t.completedAt.toMillis() + JST_OFFSET_MS).getUTCHours();
    byHour.set(h, (byHour.get(h) ?? 0) + 1);
  }
  const hours = [...byHour.keys()];
  const from = Math.min(9, ...hours);
  const to = Math.max(16, ...hours);
  const rows = Array.from({ length: to - from + 1 }, (_, i) => from + i).map((h) => [h, byHour.get(h) ?? 0] as const);
  const max = Math.max(1, ...rows.map((r) => r[1]));
  const peak = rows.reduce((a, b) => (b[1] > a[1] ? b : a), rows[0]!);
  return (
    <section className="mcard">
      <h2 className="tl">{peak[1] > 0 ? `${peak[0]}時台がいちばん混みました` : 'まだ対応の記録がありません'}</h2>
      <div className="lm soft" style={{ marginBottom: 16 }}>{label}の時間帯ごとの対応終了数</div>
      <div className="bars">
        {rows.map(([h, v]) => (
          <div key={h} className="hbar">
            <span className="bm num">{h}時台</span>
            <span className="t">
              <span style={{ width: `${(v / max) * 100}%` }} />
            </span>
            <span className="tm num" style={{ textAlign: 'right' }}>
              {v}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

export function Stats({ session, event }: { session: AdminSession; event: AdminEvent }) {
  const saved = useQuery<StatsDoc>(collection(session.db, `events/${event.id}/stats`), `a-stats:${event.id}`);
  const [preview, setPreview] = useState<PreviewStatsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = event.state !== 'purged';

  useEffect(() => {
    if (!live) return;
    session.api<PreviewStatsResponse>({ op: 'previewStats', eid: event.id }).then(setPreview, (e) => setError(errorMessage(e)));
  }, [session, event.id, live]);

  const savedList = saved.status === 'ok' ? saved.data : [];
  return (
    <div className="stack-w">
      {error && (
        <Notice kind="danger" icon="alert">
          {error}
        </Notice>
      )}
      {savedList.map((s) => (
        <StatsView key={s.id} title={`${s.date} の統計（保存済み）`} s={s} themes={event.themes} />
      ))}
      {live && (preview ? <StatsView title="いまの整理券からの試算（会場全体）" s={preview} themes={event.themes} /> : !error && <Loading />)}
      {!live && savedList.length === 0 && saved.status === 'ok' && <p className="bm soft">保存された統計はありません。</p>}
    </div>
  );
}

function minutes(sec: number): string {
  return `${Math.round(sec / 60)}`;
}

function StatsView({ title, s, themes }: { title: string; s: PreviewStatsResponse; themes: string[] }) {
  const grades = [...GRADES, ...Object.keys(s.gradeTheme).filter((g) => !(GRADES as readonly string[]).includes(g))];
  const themeCols = [...themes, ...new Set(Object.values(s.gradeTheme).flatMap((t) => Object.keys(t)))].filter((t, i, a) => a.indexOf(t) === i);
  const hours = Object.keys(s.issuedByHour).sort((a, b) => Number(a) - Number(b));
  const max = Math.max(1, ...Object.values(s.issuedByHour));
  const tiles: [string, string, string][] = [
    ['発券', String(s.issued), '枚'],
    ['完了', String(s.completed), '件'],
    ['キャンセル', String(s.canceled), '件'],
    ['無効', String(s.expired), '件'],
    ['平均の待ち', minutes(s.avgWaitSeconds), '分'],
    // 受付方式（単一型）は相談の終わりを記録しないので出せない
    ['平均の相談', s.avgConsultSeconds > 0 ? minutes(s.avgConsultSeconds) : '—', '分'],
  ];
  return (
    <section className="mcard">
      <h2 className="tl" style={{ marginBottom: 16 }}>
        {title}
      </h2>
      <div className="kpis auto">
        {tiles.map(([l, v, u]) => (
          <div key={l} className="kpi">
            <span className="ll soft">{l}</span>
            <div>
              <span className="hm num">{v}</span> <span className="bm soft">{u}</span>
            </div>
          </div>
        ))}
      </div>

      <h3 className="tm sec-h">学年 × テーマ</h3>
      <div className="scroll">
        <table className="stack compact">
          <thead>
            <tr>
              <th scope="col">学年</th>
              {themeCols.map((t) => (
                <th key={t} scope="col">
                  {t}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grades.map((g) => (
              <tr key={g}>
                <th scope="row" data-l="学年">{g}</th>
                {themeCols.map((t) => (
                  <td key={t} className="num" data-l={t}>
                    {s.gradeTheme[g]?.[t] ?? 0}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 className="tm sec-h">時間帯別の発券数</h3>
      {hours.length === 0 ? (
        <p className="bm soft" style={{ margin: 0 }}>
          まだありません。
        </p>
      ) : (
        <div className="bars">
          {hours.map((h) => (
            <div key={h} className="hbar">
              <span className="bm num">{h}時</span>
              <span className="t">
                <span style={{ width: `${(s.issuedByHour[h]! / max) * 100}%` }} />
              </span>
              <span className="tm num" style={{ textAlign: 'right' }}>
                {s.issuedByHour[h]}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

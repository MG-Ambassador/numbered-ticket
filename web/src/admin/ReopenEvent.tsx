// 閉場後（削除前）の回を、もう一度開場する。閉場から1時間（削除まで）の間だけ
import { useState } from 'react';
import { PURGE_AFTER_CLOSE_MS } from '@nt/shared';
import { errorMessage } from '../lib/api';
import { useNow } from '../lib/hooks';
import { Notice } from '../ui';
import { Card } from './Card';
import { useConfirm } from './Confirm';
import type { AdminEvent } from './Console';
import type { AdminSession } from './session';
import { useSnack } from './Snack';
import { formatJst, fromJstInput, toJstInput } from './time';

const HOUR = 3600_000;

/** 削除までの残り（分）。切り上げ */
export const minutesUntilPurge = (event: AdminEvent, now: number) => Math.ceil(((event.closedAt?.toMillis() ?? event.closesAt.toMillis()) + PURGE_AFTER_CLOSE_MS - now) / 60_000);

export function ReopenEvent({ session, event }: { session: AdminSession; event: AdminEvent }) {
  const now = useNow(10_000);
  const snack = useSnack();
  const { confirm, element } = useConfirm();
  const [closesAt, setClosesAt] = useState(() => toJstInput(Math.max(Date.now() + HOUR, event.closesAt.toMillis())));
  const [error, setError] = useState<string | null>(null);
  const left = minutesUntilPurge(event, now);
  const allowed = session.can('event.operate');
  const target = closesAt ? Date.parse(fromJstInput(closesAt)) : NaN;
  const valid = Number.isFinite(target) && target > now && target > event.opensAt.toMillis();

  if (left <= 0) {
    return (
      <Notice kind="info" icon="alert">
        閉場から1時間がたったため、もう一度開場することはできません。
      </Notice>
    );
  }
  return (
    <Card title="もう一度開場する">
      <p className="p">
        閉場の操作を間違えたときや、時間を延ばしたいときに、閉場から1時間（削除まで）のあいだはもう一度開場できます。あと約 {left} 分です。
      </p>
      <p className="small p">閉場のときに無効にした整理券と、消した問診メモは戻りません。来場者は新しく整理券を取ります。スタッフの担当はそのまま使えます。</p>
      <div className="field">
        <label className="label" htmlFor="reopen-close">
          新しい閉場時刻（JST）
        </label>
        <input id="reopen-close" className="in" type="datetime-local" value={closesAt} onChange={(e) => setClosesAt(e.target.value)} disabled={!allowed} />
      </div>
      {error && (
        <Notice kind="danger" icon="alert">
          {error}
        </Notice>
      )}
      {!allowed && <p className="small p">この操作を行う権限がありません。</p>}
      <div className="acts">
        <button
          className="btn"
          disabled={!allowed || !valid}
          onClick={() =>
            confirm({
              title: 'もう一度開場しますか',
              body: `すぐに受付を再開し、${formatJst(target)} に閉場します。無効になった整理券は戻りません。`,
              confirmLabel: '開場する',
              run: async () => {
                setError(null);
                try {
                  await session.api({ op: 'reopenEvent', eid: event.id, closesAt: fromJstInput(closesAt) });
                  snack('もう一度開場しました');
                } catch (e) {
                  setError(errorMessage(e));
                }
              },
            })
          }
        >
          もう一度開場する
        </button>
      </div>
      {!valid && closesAt && <p className="small p">閉場時刻は、いまより後にしてください。</p>}
      {element}
    </Card>
  );
}

// 定期処理が書き込む運用状態（常駐台数・本日の Firestore 読み取り回数）。ダッシュボードの右カラムに出す
import { FIRESTORE_FREE_READS_PER_DAY, paths, type RuntimeStatusDoc } from '@nt/shared';
import { useDoc } from '../lib/hooks';
import type { AdminSession } from './session';
import { formatClock } from './time';

export function RuntimeStatusBar({ session }: { session: AdminSession }) {
  const status = useDoc<RuntimeStatusDoc>(session.db, paths.runtimeStatus);
  const data = status.status === 'ok' ? status.data : null;
  const hot = data?.hotInstances ?? null;
  const reads = data?.firestoreReads ?? null;
  const pct = reads ? Math.round((reads.today / FIRESTORE_FREE_READS_PER_DAY) * 100) : null;
  const readsWarn = reads ? reads.today >= FIRESTORE_FREE_READS_PER_DAY * 0.8 : false;
  const readsOver = reads ? reads.today >= FIRESTORE_FREE_READS_PER_DAY : false;

  return (
    <section className="adm-card" aria-labelledby="rt-h">
      <div className="adm-card-head">
        <h2 id="rt-h">システムの状態</h2>
      </div>
      <dl className="adm-dl">
        <div>
          <dt>発券・呼出の常駐</dt>
          <dd>
            {hot ? (
              <span className={`st ${hot.applied === 1 ? 'st-available' : 'st-preparing'}`}>{hot.applied === 1 ? '常駐中（オン）' : '待機オフ（0）'}</span>
            ) : (
              <span className="st st-preparing">未取得</span>
            )}
            {hot && <span className="adm-sub">{formatClock(hot.checkedAt.toMillis())} 確認</span>}
          </dd>
        </div>
        <div>
          <dt>本日のDB読み取り</dt>
          <dd>
            {reads ? (
              <>
                <b className="num" style={readsOver ? { color: 'var(--p-danger)' } : readsWarn ? { color: 'var(--p-warning)' } : undefined}>
                  {reads.today.toLocaleString()}
                </b>
                <span className="small num"> / {FIRESTORE_FREE_READS_PER_DAY.toLocaleString()}回</span>
                <div className="adm-bar" role="img" aria-label={`無料枠の${pct}%`} style={{ marginTop: 6 }}>
                  <span style={{ width: `${Math.min(100, pct ?? 0)}%`, background: readsOver ? 'var(--p-danger)' : readsWarn ? 'var(--p-warning)' : undefined }} />
                </div>
                <span className="adm-sub num">
                  {pct}%・{formatClock(reads.updatedAt.toMillis())} 更新{readsOver ? '・無料枠超過' : readsWarn ? '・無料枠80%超' : ''}
                </span>
              </>
            ) : (
              <b>—</b>
            )}
          </dd>
        </div>
      </dl>
      <div className="adm-foot">開場30分前に自動で常駐オン・閉場後にオフ。DB読み取りは当日（JST）の目安で、数分遅れます。</div>
    </section>
  );
}

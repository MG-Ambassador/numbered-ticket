// 定期処理が書き込む運用状態（常駐台数・本日の Firestore 読み取り回数）を出す「システムの状態」カード。ダッシュボードの右カラム
import { FIRESTORE_FREE_READS_PER_DAY, paths, type RuntimeStatusDoc } from '@nt/shared';
import { useDoc } from '../lib/hooks';
import { Pill } from './AIcon';
import type { AdminSession } from './session';
import { formatClock } from './time';

export function SystemStatusCard({ session }: { session: AdminSession }) {
  const status = useDoc<RuntimeStatusDoc>(session.db, paths.runtimeStatus);
  const data = status.status === 'ok' ? status.data : null;
  const hot = data?.hotInstances ?? null;
  const reads = data?.firestoreReads ?? null;
  const pct = reads ? Math.round((reads.today / FIRESTORE_FREE_READS_PER_DAY) * 100) : null;
  const readsWarn = reads ? reads.today >= FIRESTORE_FREE_READS_PER_DAY * 0.8 : false;
  const readsOver = reads ? reads.today >= FIRESTORE_FREE_READS_PER_DAY : false;

  return (
    <section className="mcard sunk" aria-labelledby="sys-h">
      <h3 className="tm" id="sys-h">
        システムの状態
      </h3>
      <div className="line first">
        <span style={{ display: 'grid', gap: 2 }}>
          <span>応答の速さ（常駐）</span>
          {hot && <span className="lm soft num">{formatClock(hot.checkedAt.toMillis())} 確認</span>}
        </span>
        {hot ? (
          hot.applied === 1 ? (
            <Pill kind="ok" icon="check">
              常駐中
            </Pill>
          ) : (
            <Pill kind="idle" icon="moon">
              待機オフ
            </Pill>
          )
        ) : (
          <Pill kind="idle" icon="clock">
            未取得
          </Pill>
        )}
      </div>
      <div className="line">
        <span style={{ display: 'grid', gap: 2 }}>
          <span>DB 読み取り{reads?.since ? `（${formatClock(reads.since.toMillis())} から）` : ''}</span>
          {reads && (
            <span className="lm soft num">
              / {FIRESTORE_FREE_READS_PER_DAY.toLocaleString()}回（{pct}%・{formatClock(reads.updatedAt.toMillis())} 更新）
            </span>
          )}
        </span>
        {reads ? (
          <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <b className="num" style={readsOver ? { color: 'var(--bad)' } : readsWarn ? { color: 'var(--warn)' } : undefined}>
              {reads.today.toLocaleString()} 回
            </b>
            {readsOver ? (
              <Pill kind="none" icon="alert">
                無料枠超過
              </Pill>
            ) : readsWarn ? (
              <Pill kind="hold" icon="alert">
                無料枠80%超
              </Pill>
            ) : null}
          </span>
        ) : (
          <b>—</b>
        )}
      </div>
      <p className="lm soft" style={{ margin: 0 }}>
        開場30分前に自動で常駐オン・閉場後にオフ／DB読み取りは無料枠が戻る時刻（日本時間の冬17時・夏16時）からの目安（数分遅延）
      </p>
    </section>
  );
}

// 本番の Cloud Run / Cloud Monitoring REST API 呼び出し。
// 新規パッケージを増やさず、firebase-admin の ADC トークンと Node 標準の fetch で通信する。
import { applicationDefault } from 'firebase-admin/app';
import { REGION } from '@nt/shared';

/** 常駐台数を自動切替する Cloud Run サービス名（発券・呼出・入場・スタッフログイン・管理者ログイン・管理 API） */
export const HOT_SERVICES = ['issueticket', 'callnext', 'enterevent', 'stafflogin', 'operatorlogin', 'adminapi'] as const;

function projectId(): string | null {
  return process.env.GCLOUD_PROJECT ?? process.env.GOOGLE_CLOUD_PROJECT ?? null;
}

async function accessToken(): Promise<string> {
  const { access_token } = await applicationDefault().getAccessToken();
  if (!access_token) throw new Error('failed to obtain GCP access token');
  return access_token;
}

export interface SetHotInstancesOptions {
  project?: string | null;
  fetch?: typeof globalThis.fetch;
  getAccessToken?: () => Promise<string>;
}

const SERVICE_MIN_SCALE_ANNOTATION = 'run.googleapis.com/minScale';

interface V1Condition {
  type?: string;
  status?: string;
  reason?: string;
  message?: string;
}

interface V1Service {
  apiVersion?: string;
  kind?: string;
  metadata?: {
    annotations?: Record<string, string>;
    resourceVersion?: string;
    [key: string]: unknown;
  };
  spec?: Record<string, unknown>;
  status?: {
    conditions?: V1Condition[];
    [key: string]: unknown;
  };
  error?: { code?: number; message?: string; status?: string };
  [key: string]: unknown;
}

function putBodyFailure(body: V1Service | null): string | null {
  if (!body) return null;
  if (body.error) {
    return body.error.message ?? JSON.stringify(body.error);
  }
  const notReady = body.status?.conditions?.find((c) => c.type === 'Ready' && c.status === 'False');
  if (notReady) {
    return `${notReady.reason ?? 'NotReady'}: ${notReady.message ?? ''}`.trim();
  }
  return null;
}

/**
 * HOT_SERVICES（6 サービス）のサービス単位の最小インスタンス数（run.googleapis.com/minScale 注釈）を count に揃える。
 * Cloud Functions が管理するサービスでは v2 の PATCH が 409 になるため（2026-12-16 に heartbeat で確認）、
 * gcloud と同じ v1 API（serving.knative.dev/v1）の GET → PUT でサービス単位の注釈 run.googleapis.com/minScale のみを更新する。
 * spec.template には一切触れないため新しいリビジョンは作られない。
 * resourceVersion の食い違いで 409 が返ったときだけ 1 回 GET し直して PUT をやり直す。
 * 1 つでも変更したら true、すでに目標値と一致していれば false を返す。
 * 途中のサービスで失敗しても残りのサービスをすべて試し、失敗があれば最後にまとめて例外を投げる。
 */
export async function setHotInstances(count: 0 | 1, opts: SetHotInstancesOptions = {}): Promise<boolean> {
  const project = opts.project === undefined ? projectId() : opts.project;
  if (!project) return false;
  const doFetch = opts.fetch ?? globalThis.fetch;
  const token = await (opts.getAccessToken ?? accessToken)();
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  let changed = false;
  const failures: string[] = [];

  for (const service of HOT_SERVICES) {
    try {
      const baseUrl = `https://${REGION}-run.googleapis.com/apis/serving.knative.dev/v1/namespaces/${project}/services/${service}`;
      for (let attempt = 0; attempt < 2; attempt++) {
        const getRes = await doFetch(baseUrl, { headers });
        if (!getRes.ok) {
          failures.push(`Cloud Run GET ${service} failed: ${getRes.status} ${await getRes.text()}`);
          break;
        }
        const svc = (await getRes.json()) as V1Service;
        const currentRaw = svc.metadata?.annotations?.[SERVICE_MIN_SCALE_ANNOTATION];
        if ((count === 1 && currentRaw === '1') || (count === 0 && currentRaw === undefined)) {
          break;
        }

        const annotations = { ...(svc.metadata?.annotations ?? {}) };
        if (count === 1) {
          annotations[SERVICE_MIN_SCALE_ANNOTATION] = '1';
        } else {
          delete annotations[SERVICE_MIN_SCALE_ANNOTATION];
        }
        // gcloud --log-http と同じく、apiVersion / kind / metadata / spec / status を維持したまま注釈のみ差し替える（spec.template には触れない）
        const next: V1Service = {
          ...svc,
          metadata: {
            ...(svc.metadata ?? {}),
            annotations,
          },
        };

        const putRes = await doFetch(baseUrl, {
          method: 'PUT',
          headers,
          body: JSON.stringify(next),
        });
        if (putRes.status === 409 && attempt === 0) {
          continue;
        }
        if (!putRes.ok) {
          failures.push(`Cloud Run PUT ${service} failed: ${putRes.status} ${await putRes.text()}`);
          break;
        }
        const putBody = (await putRes.json().catch(() => null)) as V1Service | null;
        const bodyErr = putBodyFailure(putBody);
        if (bodyErr) {
          failures.push(`Cloud Run PUT ${service} failed: ${bodyErr}`);
          break;
        }
        changed = true;
        break;
      }
    } catch (e) {
      failures.push(`Cloud Run ${service} error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  if (failures.length > 0) {
    throw new Error(failures.join('\n'));
  }
  return changed;
}

const PACIFIC_HOUR = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: '2-digit', hourCycle: 'h23' });

/** Firestore の無料枠が戻った時刻。太平洋時間の0時（日本時間では冬17時・夏16時）で、JST の0時ではない */
export function freeTierDayStart(now: Date): Date {
  const hour = 60 * 60_000;
  let t = Math.floor(now.getTime() / hour) * hour;
  while (Number(PACIFIC_HOUR.format(t)) !== 0) t -= hour;
  return new Date(t);
}

/**
 * 今の無料枠の1日（freeTierDayStart〜現在）の Firestore ドキュメント読み取り合計を Cloud Monitoring から取得する。
 */
export async function getTodayFirestoreReads(now: Date): Promise<{ today: number; since: Date }> {
  const since = freeTierDayStart(now);
  const project = projectId();
  if (!project || now.getTime() <= since.getTime()) return { today: 0, since };

  const token = await accessToken();
  let total = 0;
  let pageToken: string | undefined;

  do {
    const params = new URLSearchParams({
      filter: 'metric.type="firestore.googleapis.com/document/read_count"',
      'interval.startTime': since.toISOString(),
      'interval.endTime': now.toISOString(),
      'aggregation.alignmentPeriod': '3600s',
      'aggregation.perSeriesAligner': 'ALIGN_SUM',
      'aggregation.crossSeriesReducer': 'REDUCE_SUM',
    });
    if (pageToken) params.set('pageToken', pageToken);

    const url = `https://monitoring.googleapis.com/v3/projects/${project}/timeSeries?${params.toString()}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
      throw new Error(`Cloud Monitoring query failed: ${res.status} ${await res.text()}`);
    }
    const data = (await res.json()) as {
      timeSeries?: { points?: { value?: { int64Value?: string; doubleValue?: number } }[] }[];
      nextPageToken?: string;
    };
    for (const series of data.timeSeries ?? []) {
      for (const point of series.points ?? []) {
        const v = point.value;
        if (v?.int64Value != null) total += Number(v.int64Value);
        else if (typeof v?.doubleValue === 'number') total += Math.round(v.doubleValue);
      }
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  return { today: total, since };
}

// Cloud Run 常駐台数の切替（gcpOps.ts）のユニットテスト。Emulator は使わない（npm run test:unit）
import { describe, expect, it } from 'vitest';
import { REGION } from '@nt/shared';
import { freeTierDayStart, HOT_SERVICES, setHotInstances } from '../../../functions/src/core/gcpOps.js';

interface RecordedCall {
  url: string;
  method: string;
  body: Record<string, unknown> | undefined;
}

function makeV1Service(service: string, opts: { minScale?: string; resourceVersion?: string } = {}) {
  const annotations: Record<string, string> = {
    'run.googleapis.com/maxScale': '10',
    'cloudfunctions.googleapis.com/function-id': service,
  };
  if (opts.minScale !== undefined) {
    annotations['run.googleapis.com/minScale'] = opts.minScale;
  }
  return {
    apiVersion: 'serving.knative.dev/v1',
    kind: 'Service',
    metadata: {
      name: service,
      resourceVersion: opts.resourceVersion ?? `rv-${service}-1`,
      annotations,
    },
    spec: {
      template: {
        metadata: {
          name: `${service}-00001-abc`,
          annotations: { 'autoscaling.knative.dev/maxScale': '10' },
        },
        spec: { containerConcurrency: 80 },
      },
    },
    status: {
      latestReadyRevisionName: `${service}-00001-abc`,
      conditions: [{ type: 'Ready', status: 'True' }],
    },
  };
}

function makeMockFetch(
  handler: (
    service: string,
    method: string,
    url: string,
    body: Record<string, unknown> | undefined,
  ) => { ok: boolean; status: number; json?: unknown; text?: string },
) {
  const calls: RecordedCall[] = [];
  const fetchMock: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';
    const parsed = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    calls.push({ url, method, body: parsed });
    const match = /\/services\/([^/?]+)/.exec(url);
    const service = match?.[1] ?? '';
    const res = handler(service, method, url, parsed);
    return {
      ok: res.ok,
      status: res.status,
      json: async () => res.json,
      text: async () => res.text ?? '',
    } as Response;
  };
  return { fetchMock, calls };
}

describe('setHotInstances（Cloud Run v1 サービス単位の minScale 注釈更新）', () => {
  it('HOT_SERVICES に開催日の常駐対象 6 サービス（operatorlogin・adminapi 含む）が含まれる', () => {
    expect(HOT_SERVICES).toEqual(['issueticket', 'callnext', 'enterevent', 'stafflogin', 'operatorlogin', 'adminapi']);
  });

  it('count=1 で v1 URL に GET → PUT し、spec.template を変えずに minScale="1" を付ける（設定済みは PUT しない）', async () => {
    const snapshots = new Map(HOT_SERVICES.map((s) => [s, makeV1Service(s, { minScale: s === 'callnext' ? '1' : undefined })]));
    const { fetchMock, calls } = makeMockFetch((service, method) => {
      const snap = snapshots.get(service)!;
      if (method === 'GET') return { ok: true, status: 200, json: snap };
      return { ok: true, status: 200, json: snap };
    });

    const changed = await setHotInstances(1, {
      project: 'test-project',
      fetch: fetchMock,
      getAccessToken: async () => 'test-token',
    });

    expect(changed).toBe(true);
    const expectedBase = (s: string) =>
      `https://${REGION}-run.googleapis.com/apis/serving.knative.dev/v1/namespaces/test-project/services/${s}`;
    const gets = calls.filter((c) => c.method === 'GET');
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(gets.map((c) => c.url)).toEqual(HOT_SERVICES.map(expectedBase));
    expect(puts.map((c) => c.url)).toEqual(HOT_SERVICES.filter((s) => s !== 'callnext').map(expectedBase));

    for (const p of puts) {
      const svc = /\/services\/([^/?]+)/.exec(p.url)![1]!;
      const orig = snapshots.get(svc)!;
      const body = p.body as typeof orig;
      expect(body.metadata.annotations['run.googleapis.com/minScale']).toBe('1');
      expect(body.metadata.annotations['run.googleapis.com/maxScale']).toBe('10');
      expect(body.metadata.resourceVersion).toBe(orig.metadata.resourceVersion);
      expect(body.spec).toEqual(orig.spec);
      expect(body.status).toEqual(orig.status);
    }
  });

  it('count=0 で run.googleapis.com/minScale 注釈を削除して PUT し、spec.template には触れない', async () => {
    const snapshots = new Map(HOT_SERVICES.map((s) => [s, makeV1Service(s, { minScale: '1' })]));
    const { fetchMock, calls } = makeMockFetch((service, method) => {
      const snap = snapshots.get(service)!;
      if (method === 'GET') return { ok: true, status: 200, json: snap };
      return { ok: true, status: 200, json: snap };
    });

    const changed = await setHotInstances(0, {
      project: 'test-project',
      fetch: fetchMock,
      getAccessToken: async () => 'test-token',
    });

    expect(changed).toBe(true);
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts).toHaveLength(HOT_SERVICES.length);
    for (const p of puts) {
      const svc = /\/services\/([^/?]+)/.exec(p.url)![1]!;
      const orig = snapshots.get(svc)!;
      const body = p.body as typeof orig;
      expect('run.googleapis.com/minScale' in body.metadata.annotations).toBe(false);
      expect(body.metadata.annotations['run.googleapis.com/maxScale']).toBe('10');
      expect(body.spec).toEqual(orig.spec);
    }
  });

  it('すでに目標の値（1 なら "1"、0 なら注釈なし）なら PUT せず false を返す', async () => {
    const { fetchMock, calls } = makeMockFetch((service, method) => {
      if (method === 'GET') return { ok: true, status: 200, json: makeV1Service(service) };
      return { ok: true, status: 200, json: {} };
    });

    const changed = await setHotInstances(0, {
      project: 'test-project',
      fetch: fetchMock,
      getAccessToken: async () => 'test-token',
    });

    expect(changed).toBe(false);
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
    expect(calls).toHaveLength(HOT_SERVICES.length);
  });

  it('PUT が resourceVersion 競合等で 409 を返したときだけ 1 回 GET し直して PUT をやり直す', async () => {
    let issueticketGets = 0;
    let issueticketPuts = 0;
    const { fetchMock, calls } = makeMockFetch((service, method, _url, body) => {
      if (service === 'issueticket' && method === 'GET') {
        issueticketGets += 1;
        return { ok: true, status: 200, json: makeV1Service(service, { resourceVersion: `rv-${issueticketGets}` }) };
      }
      if (service === 'issueticket' && method === 'PUT') {
        issueticketPuts += 1;
        if (issueticketPuts === 1) {
          return { ok: false, status: 409, text: 'resourceVersion conflict' };
        }
        return { ok: true, status: 200, json: body };
      }
      if (method === 'GET') {
        return { ok: true, status: 200, json: makeV1Service(service, { minScale: '1' }) };
      }
      return { ok: true, status: 200, json: {} };
    });

    const changed = await setHotInstances(1, {
      project: 'test-project',
      fetch: fetchMock,
      getAccessToken: async () => 'test-token',
    });

    expect(changed).toBe(true);
    expect(issueticketGets).toBe(2);
    expect(issueticketPuts).toBe(2);
    const putRvs = calls
      .filter((c) => c.method === 'PUT' && c.url.endsWith('/issueticket'))
      .map((c) => (c.body?.metadata as { resourceVersion?: string } | undefined)?.resourceVersion);
    expect(putRvs).toEqual(['rv-1', 'rv-2']);
  });

  it('2 回連続 409・GET 失敗・PUT 応答内のエラー状態があっても残りのサービスをすべて試し、最後にまとめて例外を投げる', async () => {
    const { fetchMock, calls } = makeMockFetch((service, method) => {
      if (service === 'issueticket' && method === 'PUT') {
        return { ok: false, status: 409, text: 'still conflict' };
      }
      if (service === 'enterevent' && method === 'GET') {
        return { ok: false, status: 503, text: 'unavailable' };
      }
      if (service === 'stafflogin' && method === 'PUT') {
        return {
          ok: true,
          status: 200,
          json: {
            ...makeV1Service(service),
            status: { conditions: [{ type: 'Ready', status: 'False', reason: 'RevisionFailed', message: 'bad config' }] },
          },
        };
      }
      if (method === 'GET') {
        return { ok: true, status: 200, json: makeV1Service(service) };
      }
      return { ok: true, status: 200, json: makeV1Service(service, { minScale: '1' }) };
    });

    await expect(
      setHotInstances(1, {
        project: 'test-project',
        fetch: fetchMock,
        getAccessToken: async () => 'test-token',
      }),
    ).rejects.toThrow(
      /PUT issueticket failed: 409[\s\S]*GET enterevent failed: 503[\s\S]*PUT stafflogin failed: RevisionFailed: bad config/,
    );

    const putServices = calls
      .filter((c) => c.method === 'PUT')
      .map((c) => /\/services\/([^/?]+)/.exec(c.url)?.[1]);
    expect(putServices).toEqual(['issueticket', 'issueticket', 'callnext', 'stafflogin', 'operatorlogin', 'adminapi']);
  });

  it('project が null のときは fetch を呼ばず false を返す', async () => {
    const { fetchMock, calls } = makeMockFetch(() => ({ ok: true, status: 200, json: {} }));
    const changed = await setHotInstances(1, {
      project: null,
      fetch: fetchMock,
      getAccessToken: async () => 'test-token',
    });
    expect(changed).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

describe('無料枠の1日の始まり（太平洋時間の0時）', () => {
  it('冬は日本時間17時、夏は16時', () => {
    expect(freeTierDayStart(new Date('2026-12-22T12:00:00+09:00')).toISOString()).toBe('2026-12-21T08:00:00.000Z');
    expect(freeTierDayStart(new Date('2026-12-22T17:00:00+09:00')).toISOString()).toBe('2026-12-22T08:00:00.000Z');
    expect(freeTierDayStart(new Date('2026-08-01T15:59:00+09:00')).toISOString()).toBe('2026-07-31T07:00:00.000Z');
  });
});

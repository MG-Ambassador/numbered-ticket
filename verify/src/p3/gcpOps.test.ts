// Cloud Run 常駐台数の切替（gcpOps.ts）のユニットテスト。Emulator は使わない（npm run test:unit）
import { describe, expect, it } from 'vitest';
import { REGION } from '@nt/shared';
import { HOT_SERVICES, setHotInstances } from '../../../functions/src/core/gcpOps.js';

interface RecordedCall {
  url: string;
  method: string;
  body: string | undefined;
}

function makeMockFetch(
  handler: (service: string, method: string, url: string, body: string | undefined) => { ok: boolean; status: number; json?: unknown; text?: string },
) {
  const calls: RecordedCall[] = [];
  const fetchMock: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? init.body : undefined;
    calls.push({ url, method, body });
    const match = /\/services\/([^/?]+)/.exec(url);
    const service = match?.[1] ?? '';
    const res = handler(service, method, url, body);
    return {
      ok: res.ok,
      status: res.status,
      json: async () => res.json,
      text: async () => res.text ?? '',
    } as Response;
  };
  return { fetchMock, calls };
}

describe('setHotInstances（Cloud Run サービス単位のスケーリング更新）', () => {
  it('HOT_SERVICES に開催日の常駐対象 6 サービス（operatorlogin・adminapi 含む）が含まれる', () => {
    expect(HOT_SERVICES).toEqual(['issueticket', 'callnext', 'enterevent', 'stafflogin', 'operatorlogin', 'adminapi']);
  });

  it('全 6 サービスの scaling.minInstanceCount を GET で確認し、差分があれば ?updateMask=scaling.minInstanceCount で PATCH する', async () => {
    const { fetchMock, calls } = makeMockFetch((service, method) => {
      if (method === 'GET') {
        return { ok: true, status: 200, json: { scaling: { minInstanceCount: service === 'callnext' ? 1 : 0 } } };
      }
      return { ok: true, status: 200, json: {} };
    });

    const changed = await setHotInstances(1, {
      project: 'test-project',
      fetch: fetchMock,
      getAccessToken: async () => 'test-token',
    });

    expect(changed).toBe(true);
    const gets = calls.filter((c) => c.method === 'GET');
    const patches = calls.filter((c) => c.method === 'PATCH');
    expect(gets.map((c) => c.url)).toEqual(
      HOT_SERVICES.map((s) => `https://run.googleapis.com/v2/projects/test-project/locations/${REGION}/services/${s}`),
    );
    expect(patches.map((c) => c.url)).toEqual(
      HOT_SERVICES.filter((s) => s !== 'callnext').map(
        (s) => `https://run.googleapis.com/v2/projects/test-project/locations/${REGION}/services/${s}?updateMask=scaling.minInstanceCount`,
      ),
    );
    for (const p of patches) {
      expect(JSON.parse(p.body!)).toEqual({ scaling: { minInstanceCount: 1 } });
    }
  });

  it('すべて目標値と一致しているときは PATCH を送らず false を返す', async () => {
    const { fetchMock, calls } = makeMockFetch((_, method) => {
      if (method === 'GET') return { ok: true, status: 200, json: { scaling: { minInstanceCount: 0 } } };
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

  it('一部サービスで失敗しても残りのサービスをすべて試し、最後にまとめて例外を投げる', async () => {
    const { fetchMock, calls } = makeMockFetch((service, method) => {
      if (service === 'issueticket' && method === 'PATCH') {
        return { ok: false, status: 403, text: 'forbidden' };
      }
      if (service === 'enterevent' && method === 'GET') {
        return { ok: false, status: 503, text: 'unavailable' };
      }
      if (method === 'GET') {
        return { ok: true, status: 200, json: { scaling: {} } };
      }
      return { ok: true, status: 200, json: {} };
    });

    await expect(
      setHotInstances(1, {
        project: 'test-project',
        fetch: fetchMock,
        getAccessToken: async () => 'test-token',
      }),
    ).rejects.toThrow(/PATCH issueticket failed: 403[\s\S]*GET enterevent failed: 503/);

    // 失敗した2サービス以外の4サービスも最後まで PATCH されている
    const patchedServices = calls
      .filter((c) => c.method === 'PATCH')
      .map((c) => /\/services\/([^/?]+)/.exec(c.url)?.[1]);
    expect(patchedServices).toEqual(['issueticket', 'callnext', 'stafflogin', 'operatorlogin', 'adminapi']);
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

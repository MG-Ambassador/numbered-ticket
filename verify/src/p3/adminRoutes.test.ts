// 管理画面の画面構成と hash（web/src/admin/routes.ts）。古い URL が新しい画面へ転送されること。Emulator は使わない（npm run test:unit）
import { describe, expect, it } from 'vitest';
import type { Permission } from '@nt/shared';
import { resolveRoute, routeHash } from '../../../web/src/admin/routes';

const all = () => true;
const only = (...ps: Permission[]) => (p: Permission) => ps.includes(p);
const at = (hash: string, can: (p: Permission) => boolean = all) => {
  const r = resolveRoute(hash, can);
  return r ? routeHash(r.page.id, r.sub) : null;
};

describe('新しい画面の hash', () => {
  it.each([
    ['#rooms', '#rooms'],
    ['#today', '#today'],
    ['#booths', '#booths'],
    ['#booths/S-1', '#booths/S-1'],
    ['#records', '#records/completed'],
    ['#records/holding', '#records/holding'],
    ['#prep', '#prep/students'],
    ['#prep/codes', '#prep/codes'],
    ['#settings', '#settings/event'],
    ['#settings/accounts', '#settings/accounts'],
  ])('%s → %s', (from, to) => expect(at(from)).toBe(to));
  it('空や知らない hash は先頭の画面（イベントとフォルダ）', () => {
    expect(at('')).toBe('#rooms');
    expect(at('#nope')).toBe('#rooms');
  });
});

describe('古い hash の転送', () => {
  it.each([
    ['#dashboard', '#today'],
    ['#slots', '#prep/students'],
    ['#settings/students', '#prep/students'],
    ['#settings/faculty', '#prep/faculty'],
    ['#settings/event', '#settings/event'],
    ['#codes', '#prep/codes'],
    ['#accounts', '#settings/accounts'],
    ['#stats', '#records/stats'],
    ['#more', '#settings/event'],
  ])('%s → %s', (from, to) => expect(at(from)).toBe(to));
});

describe('権限で見えない画面・項目', () => {
  it('閲覧だけのロールには 事前の準備・設定 を出さない', () => {
    const view = only('event.view');
    expect(at('#prep/codes', view)).toBe('#rooms');
    expect(at('#settings', view)).toBe('#rooms');
    expect(at('#accounts', view)).toBe('#rooms');
  });
  it('アカウント管理だけ見られるなら、設定はアカウントだけ', () => {
    const acc = only('event.view', 'accounts.manage');
    expect(at('#settings', acc)).toBe('#settings/accounts');
    expect(at('#settings/event', acc)).toBe('#settings/accounts');
  });
  it('コードだけ管理できるなら、事前の準備はコードだけ', () => {
    expect(at('#prep', only('event.view', 'codes.manage'))).toBe('#prep/codes');
    expect(at('#codes', only('event.view', 'codes.manage'))).toBe('#prep/codes');
  });
  it('何も見られなければ null', () => {
    expect(resolveRoute('#today', () => false)).toBeNull();
  });
});

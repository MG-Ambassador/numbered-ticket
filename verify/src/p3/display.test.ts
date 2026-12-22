// 画面の表示用の計算（shared/src/display.ts）。Emulator は使わない（npm run test:unit）
import { describe, expect, it } from 'vitest';
import { aheadOf, digitsOnly, consultWarnMinutes, estimateWaitMinutes, isPastLastCall, formatCode, formatStaffCode } from '@nt/shared';

const student = (serving: number, avgMin = 10) => ({ activeBooths: 1, servingNumbers: Array(serving).fill(1), avgConsultSeconds: avgMin * 60 });

describe('目安の待ち時間（V-02・V-04）', () => {
  it('学生: 空いていて前に誰もいなければ 0（まもなく）', () => {
    expect(estimateWaitMinutes(student(0), 0)).toBe(0);
  });
  it('学生: 対応中1・前に0組なら、対応中の残り（平均で半分）の5分', () => {
    expect(estimateWaitMinutes(student(1), 0)).toBe(5);
  });
  it('学生: 対応中1・前に2組なら 5 + (10+2)×2 = 29 → 30分', () => {
    expect(estimateWaitMinutes(student(1), 2)).toBe(30);
  });
  it('平均相談時間の実績で計算し、5分単位に切り上げる', () => {
    expect(estimateWaitMinutes(student(1, 7), 1)).toBe(15); // 3.5 + 9 = 12.5分 → 15分
  });
  it('教員: 空きブースの数より前の組が少なければ 0', () => {
    expect(estimateWaitMinutes({ activeBooths: 3, servingNumbers: [1], avgConsultSeconds: 600 }, 1)).toBe(0);
  });
  it('教員: 3ブースすべて対応中・前に5組なら 65÷3 = 21.7 → 25分', () => {
    expect(estimateWaitMinutes({ activeBooths: 3, servingNumbers: [1, 2, 3], avgConsultSeconds: 600 }, 5)).toBe(25);
  });
  it('教員: 4ブースすべて対応中でも、次の番なら最初に空くブースに入れるので5分', () => {
    expect(estimateWaitMinutes({ activeBooths: 4, servingNumbers: [1, 2, 3, 4], avgConsultSeconds: 600 }, 0)).toBe(5);
  });
  it('学生: 空いていて呼出前の方が1組いれば、その方の相談と入れ替わりを待つ', () => {
    expect(estimateWaitMinutes(student(0), 1)).toBe(15); // 12分 → 15分
  });
  it('ブースが0（準備中）でも0分にはしない', () => {
    expect(estimateWaitMinutes({ activeBooths: 0, servingNumbers: [], avgConsultSeconds: 600 }, 0)).toBeGreaterThan(0);
  });
});

describe('最終受付（待ち時間の目安から逆算）', () => {
  const MIN = 60_000;
  const busy = { ...student(1), waitingNumbers: [1, 2] }; // 目安30分
  it('目安が閉場までの残り時間を超えたら受付を終える。ちょうどなら受け付ける', () => {
    expect(isPastLastCall(busy, 30 * MIN, 0)).toBe(false);
    expect(isPastLastCall(busy, 30 * MIN, 1)).toBe(true);
  });
  it('すぐ案内できる枠は閉場まで受け付ける', () => {
    const free = { ...student(0), waitingNumbers: [] };
    expect(isPastLastCall(free, MIN, 0)).toBe(false);
    expect(isPastLastCall(free, MIN, MIN)).toBe(true);
  });
  it('相談の区切りを促す時間は目安の1.5倍', () => {
    expect(consultWarnMinutes(10)).toBe(15);
    expect(consultWarnMinutes(30)).toBe(45);
  });
});

describe('表示の補助', () => {
  it('前に何組いるか。列にいなければ null', () => {
    expect(aheadOf({ waitingNumbers: [101, 103, 104] }, 104)).toBe(2);
    expect(aheadOf({ waitingNumbers: [101] }, 105)).toBeNull();
  });
  it('コードの区切り（038-4712、0384-7125）', () => {
    expect(formatCode('0384712')).toBe('038-4712');
    // 日本語キーボードの全角数字・全角ハイフンも数字として扱う
    expect(digitsOnly('０３８－４７１２')).toBe('0384712');
    expect(formatCode('０３８４７１２')).toBe('038-4712');
    expect(formatCode('03847125')).toBe('0384-7125');
    expect(formatStaffCode('038471')).toBe('0384-71');
  });
});

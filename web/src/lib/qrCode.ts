// QR（URL の #code=…）から来たコードの受け取り。読み込んだ直後に URL から消す（履歴にも残さない。V-01・S-01）
import { useCallback, useEffect, useState } from 'react';

export interface QrCode {
  code: string;
  /** 読み取りごとに変わる番号。同じコードを読み直したときも、もう一度照合する */
  seq: number;
}

let seq = 0;

function codeInHash(digits: number): string | null {
  return new RegExp(`(?:^#|&)code=(\\d{${digits}})(?:&|$)`).exec(location.hash)?.[1] ?? null;
}
function clearHash(): void {
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
}

/**
 * QR のコード。画面を開いたときと、同じタブで #code= だけが変わったときに受け取る。
 * すでに入場・ログイン済みの端末でも、呼び出し側は前回の記録より先にこのコードを照合すること
 */
export function useQrCode(digits: number): [QrCode | null, () => void] {
  const [qr, setQr] = useState<QrCode | null>(() => {
    const code = codeInHash(digits);
    return code ? { code, seq: ++seq } : null;
  });
  useEffect(() => {
    clearHash();
    const onHash = () => {
      const code = codeInHash(digits);
      clearHash();
      if (code) setQr({ code, seq: ++seq });
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [digits]);
  return [qr, useCallback(() => setQr(null), [])];
}

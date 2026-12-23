// QR コード。端末の中で描く（コードを外部のサービスに送らない）
import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

export function QrView({ text, label, size = 176 }: { text: string; label: string; size?: number }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setSrc(null);
    // 印刷しても荒れない大きさで作り、表示だけ縮める
    void QRCode.toDataURL(text, { width: 1024, margin: 4, errorCorrectionLevel: 'M' }).then((v) => alive && setSrc(v));
    return () => {
      alive = false;
    };
  }, [text]);
  return src ? <img src={src} alt={label} width={size} height={size} /> : <span style={{ display: 'block', width: size, height: size }} />;
}

/** QR を PNG で保存する（ポスター用） */
export async function downloadQr(text: string, filename: string): Promise<void> {
  const a = document.createElement('a');
  a.href = await QRCode.toDataURL(text, { width: 1024, margin: 4, errorCorrectionLevel: 'M' });
  a.download = filename;
  a.click();
}

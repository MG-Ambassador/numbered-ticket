// 学生相談と職員相談の整理券は同時に1枚ずつ持てる。もう一方の整理券への行き来の帯
import { Icon } from '../ui';
import { otherTicket, type Zone } from './zone';

export function OtherTicketBand({ zone }: { zone: Zone }) {
  const other = otherTicket(zone);
  if (!other) return null;
  // ログイン状態が別なので、ページごと切り替える
  return (
    <a className="band" href={other.href}>
      <span>
        {other.label}の整理券を見る
        <br />
        <span className="small">お呼び出しは、それぞれの整理券の画面に届きます</span>
      </span>
      <Icon name="chev" />
    </a>
  );
}

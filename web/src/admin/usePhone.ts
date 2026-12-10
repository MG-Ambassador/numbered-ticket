// 600px 未満（スマホ）かどうか。CSS の @media (max-width: 599px) と同じ境目で、画面の組み立てを切り替える
import { useEffect, useState } from 'react';

const QUERY = '(max-width: 599px)';

export function usePhone(): boolean {
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia(QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(QUERY);
    const on = () => setPhone(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return phone;
}

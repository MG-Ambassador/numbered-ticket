// Shirokane の書体（Zen Kaku Gothic New）を管理画面・スタッフ画面でのみ読み込む（来場者画面の初期描画を遅らせないため）。

let loaded = false;

/** preconnect と Google Fonts の CSS を document.head に 1 回だけ追加する */
export function loadShirokaneFont(): void {
  if (loaded || typeof document === 'undefined') return;
  loaded = true;
  if (document.head.querySelector('link[data-shirokane-font]')) return;

  const pre1 = document.createElement('link');
  pre1.rel = 'preconnect';
  pre1.href = 'https://fonts.googleapis.com';

  const pre2 = document.createElement('link');
  pre2.rel = 'preconnect';
  pre2.href = 'https://fonts.gstatic.com';
  pre2.crossOrigin = '';

  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = 'https://fonts.googleapis.com/css2?family=Zen+Kaku+Gothic+New:wght@300;400;500;700&display=swap';
  css.dataset.shirokaneFont = '1';

  document.head.append(pre1, pre2, css);
}

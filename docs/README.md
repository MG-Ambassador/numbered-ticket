# ドキュメント目次

`docs/` 以下のフォルダとファイルの構成です。

## フォルダ構成

| フォルダ | 内容 |
| --- | --- |
| [`requirements/`](requirements/) | 要件定義書・要件設計書・開発スケジュール |
| [`phases/`](phases/) | フェーズ別（P0〜P4）のチェックリスト・検証結果・実装記録 |
| [`manuals/`](manuals/) | 職員向け取扱説明書・費用管理説明書・試用案内 |
| [`design/`](design/) | 画面デザイン・モックアップ |
| [`brand/`](brand/) | サービス名「ふだまる」の仕様とロゴタイプ素材 |

## requirements/ — 要件・設計

- [オープンキャンパス個別相談 整理券配布兼来場者モニターシステム 要件定義書.md](requirements/オープンキャンパス個別相談%20整理券配布兼来場者モニターシステム%20要件定義書.md): システムの元となる要件定義書（Ver1.0）。
- [オープンキャンパス相談システム 要件設計書・開発スケジュール.md](requirements/オープンキャンパス相談システム%20要件設計書・開発スケジュール.md): 詳細な要件設計・アーキテクチャ・開発スケジュール。

## phases/ — フェーズ別の記録

- [p0-checklist.md](phases/p0-checklist.md): P0 準備・技術検証のチェックリスト。
- [p0-verification.md](phases/p0-verification.md): 設計書 7.4 の技術検証結果（Emulator・本番）。
- [p1-data-model.md](phases/p1-data-model.md): P1 データモデルおよびセキュリティルールの記録とテスト結果。
- [p2-functions.md](phases/p2-functions.md): P2 Cloud Functions の実装仕様とテスト結果。
- [p3-screens.md](phases/p3-screens.md): P3 画面（来場者・スタッフ・管理）の実装と確認結果。
- [p4-integration.md](phases/p4-integration.md): P4 結合・負荷テスト、本番デプロイおよび運用手順。

## manuals/ — 説明書・案内

- [職員向け取扱説明書.html](manuals/職員向け取扱説明書.html): 職員向けの操作・運用取扱説明書（HTML 版）。
- [職員向け取扱説明書.pdf](manuals/職員向け取扱説明書.pdf): 職員向けの操作・運用取扱説明書（PDF 版）。
- [費用管理説明書.html](manuals/費用管理説明書.html): 費用見積りと管理方法の説明書。
- [trial-announcement.md](manuals/trial-announcement.md): 職員向けの試用案内（配布用ドラフト）。

## design/ — デザイン

- [mockup.html](design/mockup.html): 来場者・スタッフ画面の見た目を確認するモックアップ。

## brand/ — ブランド・ロゴタイプ

- [brand-fudamaru.md](brand/brand-fudamaru.md): サービス名「ふだまる」とシンボル・ロゴタイプの仕様。
- [`fudamaru-logotype/`](brand/fudamaru-logotype/): 印刷物などに使う半券つきロゴタイプの SVG 素材一式。
  - [fudamaru-logotype_standard_color.svg](brand/fudamaru-logotype/fudamaru-logotype_standard_color.svg): 通常形・カラー版。
  - [fudamaru-logotype_standard_reverse.svg](brand/fudamaru-logotype/fudamaru-logotype_standard_reverse.svg): 通常形・反転（墨地用）版。
  - [fudamaru-logotype_standard_black.svg](brand/fudamaru-logotype/fudamaru-logotype_standard_black.svg): 通常形・黒単色版。
  - [fudamaru-logotype_standard_white.svg](brand/fudamaru-logotype/fudamaru-logotype_standard_white.svg): 通常形・白単色版。
  - [fudamaru-logotype_small_color.svg](brand/fudamaru-logotype/fudamaru-logotype_small_color.svg): 小サイズ形・カラー版。
  - [fudamaru-logotype_small_reverse.svg](brand/fudamaru-logotype/fudamaru-logotype_small_reverse.svg): 小サイズ形・反転（墨地用）版。
  - [fudamaru-logotype_small_black.svg](brand/fudamaru-logotype/fudamaru-logotype_small_black.svg): 小サイズ形・黒単色版。
  - [fudamaru-logotype_small_white.svg](brand/fudamaru-logotype/fudamaru-logotype_small_white.svg): 小サイズ形・白単色版。

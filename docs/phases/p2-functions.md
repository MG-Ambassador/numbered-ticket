# P2 関数

完了条件（設計書 6章）: 同時発券・同時呼出・二重発券・スキップ期限のテストが通る → **すべて通過**（2026-11-24。`npm run test:functions` 90件、`npm run test:e2e` 4件）

| 順 | 範囲 | 状態 |
| --- | --- | --- |
| 1 | 来場者（V-01 入場、V-03 発券、V-05 いま向かいます、V-06 キャンセル）、board 計算、試行制限、新規登録を匿名に限るブロッキング関数 | **済**（2026-11-23）。同時発券・二重発券のテストが通過 |
| 2 | スタッフ（S-01〜S-09）。同時呼出のテスト | **済**（2026-11-23）。同時呼出のテストが通過 |
| 3 | 管理者（A-01〜A-07）、管理スクリプト（管理者作成を含む） | **済**（2026-11-24） |
| 4 | 定期処理（3.4）。スキップ期限のテスト | **済**（2026-11-24）。スキップ期限のテストが通過 |

| 成果物 | ファイル |
| --- | --- |
| 関数の入口（callable・ブロッキング関数） | `functions/src/index.ts` |
| 関数の本体 | `functions/src/core/*.ts`（`visitor.ts`, `staff.ts`, `admin.ts`, `lifecycle.ts`, `board.ts`, `rateLimit.ts` など） |
| 運営アカウント（ログイン・ロール・アカウント管理） | `functions/src/core/operators.ts`, `password.ts`, `shared/src/roles.ts`, `scripts/create-operator.mjs` |
| 入出力とエラー理由 | `shared/src/api.ts` |
| テスト（本体を Emulator に対して直接呼ぶ） | `verify/src/p2/visitor.test.ts`, `staff.test.ts`, `admin.test.ts`, `scheduler.test.ts`（`npm run test:functions`） |
| E2E（Functions Emulator 経由） | `verify/src/e2e/visitor-flow.test.ts`（`npm run test:e2e`） |

## 決めたこと

### 1. 関数の本体は callable から切り離す

`core/` の関数は `(deps, caller, req)` を受け取る普通の非同期関数にした。`index.ts` は認証情報（`Caller`）と秘密の値を渡すだけ。テストは本体を Admin SDK で Emulator に直接呼ぶので、同時実行のテストを何十件も速く回せる。callable の配線は E2E で確かめる。

### 2. エラーは `details.reason` で返す

`HttpsError` の `details` に `{ reason, retryAfterSeconds? }` を入れる。理由と文言は `shared/src/api.ts` の `ERROR_REASONS`。画面（P3）は `reason` で出し分ける（停止中・満員・準備中など、V-03「理由を表示」）。

### 3. 入場コードの照合先

QR とコードにはイベント ID を入れないので、開場前・開場中（`scheduled` / `open`）のイベントを**すべて**照合先にする（ブース型と教員相談型を同じ日に並べる場合など）。全件を読んで照合してから結果を決め、一致したイベントに入場・ログインさせる（同じコードが複数あれば開場の早いほうが優先）。失敗の試行制限だけは、開場時刻が最も早いイベント（アンカー）の `rateLimits` に積む。管理画面で作るコードは、受付中のほかのイベントのコードとも重ならない（先頭4桁も避ける）。開場前でも入場（クレームの付与）はできるが、一覧はルールで開場まで読めない。

### 4. 試行制限は失敗だけを数える

V-01 の「端末ごと 5回/10分、IP ごと 50回/10分」は**失敗した試行**の回数とした。会場の Wi-Fi では大勢が同じ IP になるため、成功も数えると 50組で止まる。

- 端末 = 匿名ユーザーの uid。IP = `X-Forwarded-For` の末尾（7.4-3）。取れなければ `unknown`
- 保存先は `events/{eid}/rateLimits/{scope}_v1_<HMAC>`。uid・IP は `RATE_LIMIT_SECRET` の HMAC-SHA256 にしてから使い、TTL（`expireAt`）で消す
- 値は `shared` の `RATE_LIMITS`。スタッフコード（S-01、端末ごと 3回・IP ごと 50回/10分）も同じ仕組みを使う
- 上限に達しても、**正しいコードなら入れる**（2026-12-22 決定。会場の Wi-Fi で、ほかの人のまちがいに巻き込まれて入れなくなるのを防ぐ）。上限後の誤りには `rateLimited` を返すが、総当たりを止める働きはないので、守りはコードの桁数とダッシュボードの警告（失敗の急増 → コードの再発行）になる

### 5. board は列を書くトランザクションの中で、その枠の分だけ書き直す

`writeBoardSlot` が `board/public` の `slots.<slotId>` と全体の `paused` を `set(..., { merge: true })` で書く。board 自体は**読まない**。読むと、どの枠の発券も board で競合するため。

- 状態の優先順: 全体停止 → 準備中（稼働ブース 0）→ 担当の停止 → 上限到達 → すぐ案内可（待ち 0 かつ空きブースあり）→ 受付中
- 稼働ブースの数を持つため、`QueueDoc` に `booths`（学生は占有者1件、教員はブースを設定した教員スタッフ）を足した。スタッフの関数（P2-2）が更新する
- 準備中の枠には発券しない（`preparing`）

### 6. 新規登録を匿名に限る

`beforeCreate`（`beforeUserCreated`）で、プロバイダ・メール・電話番号のどれかを持つ新規登録を拒否する。

- Emulator では匿名ログインでこの関数は呼ばれず、メール/パスワードの新規登録だけが呼ばれて拒否された（E2E で確認）。本番で匿名ログインが通ることは P4 で確かめる
- 残る穴: 匿名ユーザーがあとからメール/パスワードを**リンク**する操作は `beforeUserCreated` の対象外。リンクしてもクレームは付かないのでデータは読めないが、気になるなら `beforeUserSignedIn` で塞ぐ（全員のログインに関数の起動が挟まるので、今は入れていない）

### 7. 秘密の値

`RATE_LIMIT_SECRET` は `defineSecret` で宣言し、使う関数（今は `enterEvent`）だけに渡す。本番で空なら処理しない（Fail-Fast）。Emulator では既定の値を使う。

本番には 2026-11-23 に登録済み（版 1、複製先は asia-northeast1 のみ）。`firebase functions:secrets:set` が自分で作ると複製が `automatic`（マルチリージョン）になり「すべて東京」に反するため、秘密は gcloud で作ってから値だけ CLI で入れた。作り直すときも同じ手順にする（gcloud の既定アカウントは別なので `--account` で運用アカウントを指定する）。

```bash
gcloud secrets create RATE_LIMIT_SECRET --replication-policy=user-managed --locations=asia-northeast1 --labels=firebase-managed=functions --project oc-ticket-2027 --account <運用アカウント>
openssl rand -base64 32 | firebase functions:secrets:set RATE_LIMIT_SECRET --project prod --data-file=-
```

### 8. スタッフの担当と列の操作

| 関数 | 内容 |
| --- | --- |
| `staffLogin`（S-01） | 8桁コードだけ。役割と担当はコードで決まる（学生枠ごとのコード → その枠、教員のコード → 教員相談）。学生は枠が空いていればそのまま占有し、別の端末が担当中なら担当なしでログインだけする。端末ごと 3回/10分（失敗のみ）。担当を持ったまま別の担当のコードでは入り直せない（`alreadyAssigned`）。同じコードの再ログインでは担当を返す |
| `claimSlot`（S-02 学生） | ログインに使ったコードの枠（`staff.allowedSlotId`）だけを占有できる（ほかの枠は `forbidden`）。`slots.occupant` と `queues.booths` を同時に書く。同時に取り合うと1台だけ成功（`slotTaken`） |
| `setBooth`（S-02 教員） | ブース番号（英数字とハイフン、16文字まで）。ほかの教員と同じ番号は不可（`boothTaken`） |
| `releaseAssignment`（S-09） | 対応中がなければ担当を外す。列は残り、学生枠は「準備中」になる |
| `heartbeat` | `staff.lastSeenAt` の更新（生存確認） |
| `callNext`（S-04） | 列の先頭を呼ぶ。**1人のスタッフが同時に対応できるのは1組**（`busy`）。開場中のみ。受付停止中も呼べる |
| `startConsult` / `completeConsult`（S-04） | 呼んだ本人だけが操作できる。完了で `memo` を消し、相談時間（開始→完了）を `recentDurations` の先頭に入れる |
| `skipTicket` / `returnTicket`（S-05） | 保留（内部名は skipped）は `skipReturnMinutes`（既定 15 分）後が期限。期限ちょうどまでは復帰でき、待ち列の番号順の位置へ戻る（列はいつも番号の小さい順。上限超過可）。復帰はその列の担当なら誰でも押せる。`returnTicket { startNow: true }` は列に戻さず、その場で相談を始める（先に呼ぶ番号の方がいれば `notNext`） |
| `setSlotPaused`（S-07） | 自分の列の受付停止・再開。教員はブース未設定でも可 |
| `setQueueLimit`（S-08） | 学生 1〜10（1刻み）、教員 10〜80（5刻み）。`auditLog` に `queueLimit.change`（from/to）を残す。下げても並んでいる方はそのまま |

- 学生の担当は `staff.slotId` と `slots.occupant.uid` の**両方**が自分のときだけ有効にした。管理者の強制解除（A-05）は `occupant` を消すだけで、その学生の操作が `notAssigned` で止まる
- 呼出・開始・完了・保留・復帰のトランザクション内の処理は `functions/src/core/queueOps.ts` に切り出し、相談員の端末（`staff.ts`）と管理者の PC（`queueAction`）の両方から使う。actor が uid（相談員）か null（管理者）かだけが違う
- 学生枠は誰が呼んだ整理券でも対応中が1組いれば `callNext` は `busy`（管理者が呼んだ整理券があるときに相談員端末がもう1組呼ばないように）
- 保留しても整理券の `booth` は残す。来場者が復帰のために向かう先を出すため（V-07）
- 5秒の取り消し（S-06）は画面側で送信を遅らせるだけなので、関数はない
- テストの準備（`verify/src/p2/fixture.ts`）は board も最初から作る。本番では管理者の準備（P2-3）で作る

### 9. 管理者の操作は1つの callable にまとめる

`adminApi` が `{ op, ... }`（shared の `AdminRequest`）を受けて振り分ける。管理者は2名で呼出は少ないので、関数を分けずに起動待ちを1台にまとめた。呼べるのは admin クレーム＋TOTP 済みのトークンだけ（ルールの `isAdmin` と同じ条件）。日時は ISO 8601 の文字列でやり取りする。

| op | 内容 |
| --- | --- |
| `recordLogin`（A-01） | ログインを auditLog に記録 |
| `createEvent` / `updateEvent`（A-02） | 作成時にコード2つ・教員相談の枠と列・board を一緒に作る。閉場後（削除前）も変更でき、状態は変わらない（開き直すのは `reopenEvent` だけ）。削除済み（purged）は名前（`title`）だけ（他は `eventPurged`）。閉場時刻を変えたら、来場者・スタッフ・整理券・記録の `expireAt` も新しい閉場＋2時間に付け直す（付け直さないと、延ばした分だけ開催中に TTL で消える）。開催の長さや閉場が過去かどうかは検証しない（2026-11-27 に外した。閉場が過去なら次の定期処理ですぐ閉場・削除される。開場より後であればよい）（以前は年の入力違いで意図せず開場するのを防ぐ）。開場中に開場時刻を未来へ変えると、入場・整理券がなければ開場前に戻す（あれば `eventStarted`） |
| `viewCodes` / `reissueCode`（A-03） | どちらも auditLog に残す。再発行しても、入場済み・ログイン済みの端末はそのまま使える |
| `importSlots` / `upsertSlot` / `updateFacultyProfile` / `deleteSlot`（A-04） | 下の「枠の登録」 |
| `reopenEvent`（`event.operate`） | 下の「閉場後の再開」 |
| `openEvent` / `closeEvent` / `setGlobalPaused` / `updateSlotSettings` / `forceRelease`（A-05） | 下の「当日の操作」 |
| `queueAction`（`queue.operate`） | 管理者が PC から列（学生枠・PC で運用する教員ブース）を操作する。下の「管理者の列操作」 |
| `dashboard` / `previewStats`（A-06・A-07） | 直近10分の発券数とコードの失敗数、警告。発券の急増は、会場が10分で対応できる組数の2倍（最低30枚）以上で、開場から20分は列の上限の合計を足す（`issueSpikeThreshold`）。統計は当日の整理券から計算するだけ（保存は定期処理） |

**コード（A-03）**: `crypto.randomInt` で作り、推測されやすいもの（数字が3種類以下、同じ数字が4連続、1ずつ増減する並び、4桁以下の繰り返し、8桁の日付）は作り直す。スタッフコードは教員共通の1つ（`facultyCode`）と学生枠ごとの1つずつ（`slotCodes`）。学生枠のコードは枠の登録で作り、枠の削除で消す。再発行は入場・教員・枠ごとにできる。どのコードも先頭4桁が重ならないようにする。ポスターの QR は `entryUrl(origin, code)`（`<公開URL>/#code=<入場コード>`）。

**枠の登録（A-04）**:

- CSV の見出しは `id,nickname,department,bio,tags,location,order`。`id` が空なら新しい枠、あれば既存の枠を直す（占有・上限・停止はそのまま。位置を変えると占有中の学生の案内先も変わる）。タグは空白・読点・セミコロンで区切る。1回 50 行まで
- 1行でも誤りがあれば何も書かず、`details.rows` に行と列を返す
- URL・SNS の ID は全角を半角にしてから判定する（`https:`、`www.`、`xxx.com` などのドメイン、`@xxx`、「インスタ:」「LINE ID」など）
- プロフィール画像の機能は 2026-11-27 に廃止した（`uploadAvatar`・Storage への保存はない。アバターはニックネームの頭文字）
- 削除は、並んでいる方・担当がいない枠だけ

**閉場後の再開と設定（2026-12-15）**:

- `reopenEvent { eid, closesAt }`: `closed` で、閉場（`closedAt`）から1時間（`PURGE_AFTER_CLOSE_MS`）以内の回だけ `open` に戻す。削除済みは `eventPurged`、閉場後でなければ `invalidState`、閉場から1時間後は `reopenExpired`。新しい閉場時刻はいまと開場時刻より後（そうでなければ `invalidInput`）
- 戻すとき `closedAt`・`trashed` を消す（`closedAt` を残すと定期処理が古い閉場の1時間後に削除する）。board を作り直し、`expireAt` を付け直し、auditLog に `event.reopen` を残す
- 閉場で無効にした整理券・消した問診メモは戻らない。担当（スタッフの席）は閉場で外していないのでそのまま使える。来場者は新しく整理券を取る
- 閉場後（削除前）は、イベント設定・学生の枠・教員の紹介・コードを変更できる。削除済みは名前の変更、フォルダ、ごみ箱だけ（学生の枠・コードなどは `eventPurged`）
- `setEventTrashed` は閉場後（`closed` / `purged`）の回に使える。`emptyTrash` が消すのは、削除済みでごみ箱にあるものだけ（閉場後1時間以内のものは削除が済むまで残る）

**当日の操作（A-05）**:

- 閉場（`closeEvent`）: ①状態を closed にする（以降の発券・呼出は止まり、購読もルールで止まる）②入場記録の有効な整理券を外し、列を空にする ③有効な整理券を expired（相談中は completed）にして問診メモを消す。②③はバッチで行い、途中で失敗しても再実行で続きから進む。定期処理（P2-4）もこれを使う
- 全体の一時停止: board を全枠作り直す。列ごとの停止の設定は残る
- 強制解除: 学生の占有・教員のブースを外す。対応中の整理券は列に残し `staffUid` を null にして、次にその列を担当したスタッフが引き継げるようにした（壊れた端末の対応中が宙に浮かないように）

**管理者の列操作（`queueAction`、2026-12）**: `{ op: 'queueAction', eid, slotId, action: 'call' | 'start' | 'complete' | 'hold' | 'return', ticketId? }`。`call` 以外は `ticketId` 必須。対象は学生枠と、教員枠の PC で運用するブース（`adminBooths`）。教員枠は `booth` も必須（`return` を除く。無ければ `invalidInput`、`adminBooths` に無ければ `notAssigned`）で、呼出はそのブースに1組まで（`busy`）、開始・完了・保留はそのブースの対応中だけ（ほかは `invalidState`）。auditLog の detail に `booth` が入る。イベントの状態は `call` が `open` のみ、ほかは `scheduled` / `open`。

- 権限は `queue.operate`（開発者・責任者・教員・アンバサダー。運営スタッフのロールは不可）
- 管理者が呼ぶと `ServingEntry.staffUid` と整理券の `staffUid` は null、`booth` は枠の位置。占有中の相談員端末は、その整理券を自分の担当として開始・完了・保留できる（相談員端末は自分か null の整理券だけ、管理者は列全体）
- 完了では `recentDurations` の更新・`visitor.activeTicketId` のクリアを相談員の操作と同じに行う
- 操作のたびに `auditLog` の `queue.adminAction`（`detail: { action, number }`。個人情報なし）を記録する
- `updateSlotSettings` で `consultMinutes`（1〜60 の整数か null）と `adminManaged`（学生枠のみ）、`adminBooths`（教員枠のみ。英数字とハイフン16字まで・重複なし・30件まで。教員スタッフが使っている番号は `boothTaken`、本部が呼んだ方の対応が残っているブースを外すと `busy`）も変えられる。教員スタッフの `setBooth` は `adminBooths` の番号に対して `boothTaken`。`upsertSlot` と CSV（任意の `consultMinutes` 列）でも `consultMinutes` を受ける

**運営アカウント**（2026-11-27 から。明学の質問箱 `meigaku-question-box` の運営ID＋パスワード方式と同じ体系）:

- `operators/{運営ID}` に `{ displayName, role, passwordHash, active, mustChange, version }`。パスワードは scrypt（N=16384, r=8, p=5, ユーザーごとの salt）のハッシュだけを保存し、15〜128文字。運営IDは半角英数字・`-`・`_` の3〜40文字（小文字に正規化。Firestore の予約 ID の形 `__x__` は不可）
- ログイン `operatorLogin`（未ログインで呼べる）: 運営ID＋パスワードを照合して Firebase のカスタムトークン（クレーム `admin`・`opId`・`opv`）を返し、画面は `signInWithCustomToken` で入る。未登録 ID・停止中・誤りはどれも同じ `invalidCredentials`（未登録 ID でも同じ計算をする）。試行は成否にかかわらず数え、IP ごとに10分30回・運営IDごとに15分10回まで
- 有効期間は8時間・延長なし（ID トークンの `auth_time` で判定。ルールも同じ）。管理画面のログインはタブを閉じると消える（`browserSessionPersistence`）
- 停止・再発行・ロール変更・ID 変更で無効になったログインは、画面を開いたままでも1分以内にログイン画面へ戻る（`AdminApp` が1分ごと・タブに戻ったときに `me` を呼ぶ。操作の callable は毎回確かめる）。アカウントを変更する操作（作成・再発行・停止・再開・ロール変更・他人の ID/名前の変更）は、トランザクションの中で操作者本人のログイン（`active`・`version`）を読み直す。システム管理者2人が同時に互いを停止しても、片方は `sessionExpired` になり、有効な管理者が0人にならない
- `version` を進める操作（パスワード変更・再発行・停止・再開・ロール変更）で、そのアカウントの全ログインが次の操作から無効になる（callable は毎回 `operators` を読んで照合、ルールは `get()`）
- 仮パスワードのまま（`mustChange`）は `me` と `changePassword` しか呼べない
- ロール5種（開発者・責任者・教員・アンバサダー・スタッフ）と、op ごとの必要な権限は `shared/src/roles.ts`（`ADMIN_OP_PERMISSIONS`）。画面は表示を絞るだけで、判定は関数
- アカウント管理（`listOperators`・`createOperator`・`operatorAction`・`setOperatorRole`）は開発者（全ロール）と責任者（教員以下）だけ。自分自身の停止・再発行・ロール変更は不可。操作は `operatorAudit` に残す（パスワードなど秘密は残さない）
- 運営ID・表示名の変更 `updateOperator { loginId, newLoginId?, displayName? }`（`accounts.manage` ＝開発者・責任者）: 自分自身は ID・名前とも変えられる。他人は `manageableRoles(自分のロール)` に対象のロールが含まれるときだけ（`setOperatorRole` と同じ範囲）。教員・アンバサダー・スタッフはこの操作自体ができない
  - 名前: `setOperatorRole` と同じ検証（`displayName` は1〜40字）。`version` は上げない（ログインは維持）。`operatorAudit` に `operator_rename_display`
  - ID: `normalizeLoginId` で検証。新 ID が既存なら `loginIdTaken`。`operators` のドキュメント ID が運営IDなので、トランザクションで新 ID のドキュメントを作り（`loginId` を新 ID、`version`+1、`updatedAt`）、旧ドキュメントを削除する。カスタムトークンの uid・`opId` は旧 ID なので、旧 ID のログインはすべて無効（`sessionExpired`）。本人は新 ID で入り直す。`operatorAudit` に `operator_rename_id`（`target` は `旧→新`）
  - `auditLog` の `actor.uid`（`op_<旧ID>`）と `operatorAudit` の `actor`・`target` は書き換えず、当時の ID のまま残す（履歴は当時の値で読む。改ざんを避ける）。旧 ID を別の人が作り直すと同じ ID が別人を指すことがあるので、`operatorAudit` の `at` と合わせて読む
  - 自分の ID を変えた画面は、「ID を変更しました。新しい ID で再度ログインしてください」を出してからログアウトする
- 最初の管理者は画面から作れないので CLI で作る:

```bash
gcloud auth application-default login   # 運用アカウントで
node scripts/create-operator.mjs --project oc-ticket-2027 --login-id <運営ID> --display-name <表示名> --role owner            # 確認のみ
node scripts/create-operator.mjs --project oc-ticket-2027 --login-id <運営ID> --display-name <表示名> --role owner --execute  # 作成
node scripts/create-operator.mjs --project oc-ticket-2027 --login-id <運営ID> --reset --execute                               # 再発行
```

- **デプロイの前提**: `createCustomToken` は関数の実行サービスアカウントが自分自身に `roles/iam.serviceAccountTokenCreator` を持っていないと `iam.serviceAccounts.signBlob` で失敗する（Emulator では不要）。初めて出す前に付ける: `gcloud iam service-accounts add-iam-policy-binding <実行SA> --member=serviceAccount:<実行SA> --role=roles/iam.serviceAccountTokenCreator --project oc-ticket-2027`（実行SA は `gcloud functions describe adminApi --region asia-northeast1 --gen2 --format='value(serviceConfig.serviceAccountEmail)'` で分かる）

**イベントの種類（`EventDoc.kind`、作成時に固定）**:

- `'booth'`（ブース型・学生個別相談）: 学生枠だけ。`createEvent` は教員枠・教員の列・board の教員項目・教員コードを作らない（`secrets/codes.facultyCode` は `null`、board は空の `slots`）。教員のスタッフコードでは入れない（`staffLogin` は `facultyCode` が `null` なら教員に一致させない）。`updateFacultyProfile`・`reissueCode(kind: 'faculty')` は `noFacultySlot`
- `'single'`（単一型・職員個別相談）: 全学で1列の教員枠（`FACULTY_SLOT_ID`）だけ。`importSlots`・`upsertSlot`・`reissueCode(kind: 'slot')` は `noStudentSlots`
- `createEvent` は `settings.kind` が必須（`'booth' | 'single'` 以外・無しは `invalidInput`）。`updateEvent` の `settings` に `kind` が含まれていたら `invalidInput`（黙って無視しない）
- **`kind` が無い既存のイベントは、学生・教員の両方を受け付ける**。判定は `shared` の `eventHasStudents(ev)` / `eventHasFaculty(ev)` に集約（`kind` が無ければどちらも true）
- 来場者が種類を知る経路は `EventDoc`（自イベントのクレームを持つ全員が読める）。board には載せない（枠が0件のブース型でも判定できるように、枠の有無ではなくイベントの値で決める）
- `scripts/seed-emulator.mjs` の既定は `booth`（学生枠 5 つだけ・教員コードなし）。`--kind single` で単一型

**受付方式（単一型。2026-12-23 に変更）**:

- 職員は端末を持たず、受付の1台で全員分を操作する。受付用のコード（`secrets/codes.facultyCode`）でログインすると、空いていればそのまま受付になる。2台目は受付になれない
- 同時に呼べるのは `staffCount` 組まで。「相談開始」（`startConsult`）で整理券は `completed` になる。相談の終わりは記録しないので `startedAt` と `recentDurations` には入れず、待ち時間の目安は設定の相談時間と職員の人数から計算する
- `setStaffCount` で、受付の端末から当日も人数を変えられる
- `staffLogin` は、別のイベントの担当を持ったままの端末からの切り替えを `alreadyAssigned` で断る（QR で切り替えると、前の担当が占有されたまま残るため）

### 10. トランザクションの再試行

すべてのトランザクションを `runTx`（`core/common.ts`）で実行する。SDK の再試行（10回）を使い切った競合（`ABORTED`）も間を空けて4回まで試し直し、それでも通らなければ `contention`（「混み合っています」）で返す。

- Emulator では、同時実行のテストでロック待ちが長くなるとトランザクションが閉じられ、SDK が再試行しない `INVALID_ARGUMENT: Transaction is invalid or closed` で失敗していた（全体を流すと3回に1回ほど）。これも再試行の対象にした。コミットされていないので試し直して安全
- 20人同時の発券は Emulator で 8〜13 秒かかる（ロック待ち）。テストの制限時間は 60 秒にした。本番の速さは P4 で計測する
- 採番は `events/{eid}/counters/tickets`（無ければイベントの `nextTicketNumber` から始める）。発券どうしは競合するが、呼出などほかの操作とは競合せず、イベントを購読している全員への配信も起きない。相談開始は board の中身が変わらないので board を書かない
- 最終受付: いま並んだときの待ち時間の目安（`estimateWaitMinutes`）が閉場までの残り時間を超えたら `lastCall` で断る（`isPastLastCall`。画面も同じ式で受付終了と出す）

### 11. 定期処理（3.4）

`scheduledTick`（1分ごと、Asia/Tokyo、再試行なし）が `core/scheduler.ts` の `tick` を呼ぶ。`scheduled` / `open` / `closed` のイベントを順に見て、次を行う。何度呼んでも同じ結果になるように書き、1つのイベントで失敗してもほかのイベントは続ける。

| 時刻 | 処理 |
| --- | --- |
| 開場時刻〜閉場時刻 | `scheduled` → `open`（`openEvent`）。開場しないまま閉場時刻を過ぎたら、そのまま閉場する |
| 閉場時刻 | `closeEvent`（管理者の閉場と同じ）。auditLog の actor は `system` |
| 開場中は毎回 | スキップの復帰期限切れ（`expireSkipped`） |
| 閉場後は毎回 | 有効な整理券が残っていれば後片付けの続き（1件だけ読んで確かめる） |
| 閉場＋1時間 | 削除（`purgeEvent`）。「閉場」は実際に閉場した時刻（`closedAt`）で、管理画面から予定より早く閉場したときもその1時間後。`closedAt` が無い既存のイベントは `closesAt` から数える |

**スキップの復帰期限**: `tickets (state, returnDeadline)` の索引で `returnDeadline < 今` のスキップ中を探し、1件ずつトランザクションで expired にする（列の skipped・board・入場記録の有効な整理券からも外す）。復帰は `今 <= 期限`、無効化は `今 > 期限` なので、期限ちょうどは復帰できる側。期限の直後に復帰と定期処理が同時に走っても、どちらか一方だけが通ることをテストで確かめた。定期処理は1分ごとなので、期限から無効化まで最大1分ほど遅れる（その間の復帰は関数側で拒否する）。

**閉場＋1時間の削除**（設計書 4章 プライバシー）:

1. 統計を `stats/{開催日（JST）}` に保存する（すでにあれば上書きしない）
2. 入場記録・スタッフの記録にある uid のうち、匿名ユーザーだけを Auth から削除する（メール・電話・外部 IdP・admin クレームのあるユーザーは消さない）
3. `stats` 以外のサブコレクション（tickets, queues, slots, board, visitors, staff, rateLimits, auditLog, secrets）を `recursiveDelete` で消す
4. 最後にイベントを `purged` にする。途中で失敗しても `closed` のままなので、次の回に最初から進み直す

## まだ決めていない・あとでやること

- `issueTicket`・`callNext` の `minInstances: 1`（開催日のみ）、App Check の強制は P4 で設定する
- 本番へのデプロイ: 関数・索引・TTL をまとめて行う。索引・TTL は 7.4-5 の TTL 計測（`verifyTtl`）が終わってから。初回のデプロイで Cloud Scheduler の API の有効化を求められる（ジョブは月3件まで無料。`scheduledTick` の1件だけ）→ 2026-11-24 に P3 時点のコードでデプロイし、2026-11-26 に main（PR #4・#5 を含む）に追いついた（[p4-integration.md](p4-integration.md)）
- E2E では Functions Emulator が `RATE_LIMIT_SECRET` を demo プロジェクトの Secret Manager に取りに行き、403 のログが出る。値は Emulator 用の既定値に切り替わるので、テストには影響しない

**枠の ID・ダッシュボード（複数の受付中イベント）**:
- 枠の ID は英数字・`_`・`-` の1〜64文字（`SLOT_ID_PATTERN`）。Firestore の予約 ID（`__x__`）と、オブジェクトの既存のプロパティ名（`constructor`・`toString` など。`slotCodes[id]` が最初から値を持って見え、スタッフコードが作られなくなる）は使えない
- `dashboard` のコードの失敗数は、受付中のイベントのあいだでは開場が最も早いイベントの `rateLimits` にまとめて置かれた会場全体の値を、受付中のどのイベントでも同じに出す（受付中でないイベントは自分の記録）

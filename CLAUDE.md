# recipe — 料理レシピ帳アプリ

レピッタ・パプリカのような自分用レシピ帳。iPhoneで料理中に使う。家庭料理＋ワイン会の料理にも使う。

## 厳守ルール

- 作業はこのフォルダ（`einswine/recipe/`）の中だけで行う。
- 費用は**無料**の範囲で作る（有料APIやAI読み取りは使わない。使う場合は先に金額目安を伝えて相談）。
- ユーザー向けの説明は日本語・日常語で。人に読ませる資料はHTMLで作る。
- 不要ファイルは削除せず `削除フォルダ/` へ移す。

## 決まったこと（2026-12-01 ヒアリング）

詳細は `docs/spec.md`。要点だけ：

- 使う人：本人ひとり、iPhone。ホーム画面に置くアプリ形式（App Storeは使わない）
- 保存先：Googleスプレッドシート（普段のGoogleアカウント）、写真はGoogleドライブ
- 取り込み：レシピサイトはURL貼り付けで自動／Instagram・YouTube・本の写真は文字をコピーして貼り付け→自動振り分け
- 引っ越し：パプリカ・レピッタから約30件
- 料理中：画面が暗くならない・材料に✓・手順を1つずつ表示・タイマー・文字サイズ・YouTubeアプリの小窓と併用
- 人数で分量を自動計算（少々・適量はそのまま）、g⇔大さじ・小さじ換算
- 不要：作った記録・買い物リスト・献立・ワイン名などの欄
- デザイン：A-4（暖かい薄グレー地に白い角丸のまとまり、丸いチェック、差し色は深い赤 #A3242F、主ボタンは黒）。
  **文字はゴシック1種類で統一**（明朝との混在は違和感があると不評。見やすさ重視）。比較ページは `mockup/design-options.html`

## 現状と次にやること

- [x] ヒアリング完了
- [x] 見本（`mockup/recipe-mockup.html`）で見た目と操作感を確認 → 2026-12-01「いったんこれで進める」でOK
- [x] 本番の作り方：アプリ本体はGitHub Pages（eink0212/recipe、公開）、データはGAS（clasp）＋スプレッドシート＋ドライブ
- [x] 本番のプログラム作成（app/・gas/）。取り込みはデリッシュ・クックパッド・クラシル・YouTube説明文で動作確認済み
- [x] 2026-12-01 GAS「レシピ帳」作成・ウェブアプリ公開（@1）、GitHub eink0212/recipe 作成・Pages公開
- [x] クックパッド取り込み改善（共有画像→料理写真、手順内の改行、コツ・ポイント、☆印、「ごく少量」）
- [x] 手順書 `docs/setup-guide.html`（非公開・artifact LBnUG1sHsmaSFoK8tnyVWj）でユーザーが許可→iPhone接続→クックパッド取り込み保存まで完了（2026-12-01）
- [x] 編集画面の作り方を1手順ずつの箱に（sw recipe-v2）
- [x] 2026-12-04 一覧へ戻りやすく：下の「一覧」・写真左上の戻る・左端スワイプ（履歴を1つ積む）・一覧の位置を保持（sw recipe-v3）
- [x] 2026-12-04 パプリカ25件を取り込み済み（Google連携で直接。`importRecipesFromDrive` は未使用・未試験）。写真無し3件
- [ ] 材料の分け方（app.js の splitIng）の弱点：「酢 大4」「醤油 大さじ1 1/2」「こさじ1」「(お好みで) 適量」で名前と分量の境目がずれる。
  パプリカ分はシート側で直した。アプリからの取り込みでは今も起きる（直すときは sw.js の VERSION も上げる）
- [ ] レピッタ：書き出し方法を確認中
- [ ] iOSのバージョン確認（18.4未満だとホーム画面アプリで画面つけっぱなし不可）
- [ ] レピッタからの引っ越し

## 作り（本番）

- `app/` … iPhoneのホーム画面アプリ（index.html・style.css・app.js・sw.js）。https://eink0212.github.io/recipe/
  - 公開は gh-pages ブランチ方式（ghのログインにworkflow権限がなくActionsは使えない）：
    `git push` のあと `git subtree push --prefix app origin gh-pages`
  - 変更したら `sw.js` の VERSION を上げる（上げないと携帯に古い画面が残る）
  - データは携帯の中（IndexedDB）に控え、変更は「送信待ち」に積んで順にGASへ送る
- `gas/` … GAS（Code.js：保存・写真・接続QR、Import.js：URL取り込み、Setup.html：接続ページ）
  - 更新：`cd gas` → `clasp push -f` → `clasp update-deployment <デプロイID>`（URLを変えない）。
    デプロイIDは `clasp list-deployments` の @HEAD 以外。GASのURL・IDは公開リポジトリに書かない
  - `clasp create` は appsscript.json を上書きするので注意（作成時に戻した）
  - 合言葉（KEY）はスクリプトプロパティ。接続コード＝GASのURL＋合言葉（base64）
  - シートは全列「書式なしテキスト」。材料は1行1つ「名前｜分量」、作り方は1行1手順。削除は「削除」シートへ移す
- 会話で「いれといて」と頼まれたレシピ：Googleの連携（Sheets・Drive）で直接入れられる。写真は長辺1200pxのjpgにして「写真」フォルダへ
  （`disableConversionToGoogleType: true` を付けないと文書に変換される）→ そのIDを付けて「レシピ」シートの末尾に1行追加
- `tools/make-icons.js` … アイコン生成

## 資料の場所

- `docs/spec.md` … 仕様（ヒアリング結果）
- `mockup/` … 見本の画面

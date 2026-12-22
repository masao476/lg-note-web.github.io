# GitHub Pages 公開・スマホ（PWA）利用ガイド

LG-Note を **GitHub Pages（無料・HTTPS）** で公開し、スマートフォン（iPhone / Android）や自宅PC・職場インターネット端末から安全に利用するための手順書です。

---

## 公開前のセキュリティ確認

GitHub Pages（無料プラン）ではリポジトリが **Public（公開）** になりますが、公開されるのは**空のアプリ本体（HTML/JS/CSS）のみ**です。

- **公開されないもの**：メモ本文・添付画像・GitHubトークン・Gist ID・共有パスフレーズ（これらはすべて各端末のブラウザ内ローカル領域と、E2EE暗号化された非公開Gistにのみ保存されます）。
- プッシュ前に念のため、不要ファイルや秘密ファイルが混ざっていないか確認できます：
  ```bash
  cd /Users/fujiwaradaisuke/.gemini/antigravity/scratch/lgwan-md-memo
  git status
  git ls-files
  ```
  `sync-server/vault.json` や `.env`、メモデータが含まれていなければ安全です。

---

## Step 1. GitHub で空のリポジトリを作成する

1. GitHub（https://github.com/new）を開く
2. 以下を入力して **Create repository** をクリック：
   - **Repository name**：例 `lgwan-md-memo`（好きな名前でOK）
   - **Visibility**：**Public**（※無料プランで GitHub Pages を使うため）
   - **Add a README file / .gitignore / license**：**すべてチェックなし（空のまま）**

---

## Step 2. Mac から GitHub へプッシュする

ターミナルを開き、以下を実行します（`<リポジトリ名>` は Step 1 で付けた名前に置き換えてください）。

```bash
cd /Users/fujiwaradaisuke/.gemini/antigravity/scratch/lgwan-md-memo
git remote add origin https://github.com/masao476/<リポジトリ名>.git
git push -u origin main --tags
```

※ 初回プッシュ時にGitHub認証を求められた場合は、ブラウザログインまたは Personal Access Token（`repo` 権限）で認証します。

---

## Step 3. GitHub Pages を有効化する

本リポジトリには自動デプロイ用の `.github/workflows/pages.yml` が同梱されているため、**GitHub Actions 方式（推奨）** を使うと `dist/web/` のアプリ本体だけがクリーンに公開されます。

### 方法A：GitHub Actions で自動公開する（推奨）

1. GitHub のリポジトリページで **Settings** → 左メニューの **Pages** を開く
2. **Build and deployment** の **Source** を **`GitHub Actions`** に変更する
3. 上部タブの **Actions** を開き、`Deploy LG-Note to GitHub Pages` を選択 → **Run workflow**（または次回の `git push` で自動実行）
4. 緑色のチェックマーク（完了）になると、公開URLが表示されます：
   ```
   https://masao476.github.io/<リポジトリ名>/
   ```

### 方法B：ブランチから直接公開する（シンプル代替案）

Actions を使わずに公開したい場合：
1. **Settings** → **Pages** を開く
2. **Source** を **`Deploy from a branch`** にする
3. **Branch** で **`main`** と **`/ (root)`** を選び、**Save** をクリック
4. 1〜2分待つと同じURLで公開されます（ルートに `.nojekyll` を配置済みのためそのまま動作します）。

---

## Step 4. スマホで開いてホーム画面に追加（PWA化）＆ E2EE同期設定

### 4-1. スマホのホーム画面にアプリとして追加する

- **iPhone（Safari）**
  1. Safari で公開URL（`https://masao476.github.io/<リポジトリ名>/`）を開く
  2. 画面下部の **共有ボタン（□に↑）** → **「ホーム画面に追加」** → **「追加」**
  3. ホーム画面の「LG-Note」アイコンから起動すると、アドレスバー無しのアプリ画面で使えます
- **Android（Chrome）**
  1. Chrome で公開URLを開く
  2. 右上のメニュー（︙）→ **「アプリをインストール」** または **「ホーム画面に追加」**

> **重要（iPhone の場合）**  
> Safari 本体と「ホーム画面に追加したアイコン」では、iOS の仕様上ローカル保存領域（IndexedDB）が別々になります。**先にホーム画面へ追加してから、アイコン側から起動して Step 4-2 の設定を行う**と二度手間になりません。

### 4-2. GitHub Private Gist 自動同期（E2EE）を設定する

1. スマホの LG-Note で右上の **⚙（設定）** を開く
2. 以下を設定して **「接続テスト」** → **「設定を保存」**：
   - **動作モード**：`インターネットモード（クラウド自動同期＋LGWAN連携）`
   - **端末名**：例 `iPhone` / `Android`
   - **自動同期先プロバイダー**：`GitHub Private Gist`
   - **GitHub Personal Access Token**：`gist` 権限のトークン
   - **Gist ID**：PC側で作成した **同じ Gist ID**
   - **🔐 E2EE暗号化**：ON
   - **共有パスフレーズ**：PC・LGWAN側と **まったく同じ共有パスフレーズ**
3. 保存後、数秒で暗号化データが自動取得・復号され、PC側のメモがスマホに表示されます！

---

## Step 5. 今後のアップデートをスマホへ反映する手順

今後アプリをアップデート（例：`v1.0.3` / `v1.1.0`）したときの反映手順です。

1. Mac側で変更・バージョン更新・コミット後、GitHubへプッシュ：
   ```bash
   cd /Users/fujiwaradaisuke/.gemini/antigravity/scratch/lgwan-md-memo
   git push origin main --tags
   ```
2. 約1分で GitHub Pages が自動更新されます。
3. スマホでアプリを開き直す（キャッシュが残って旧バージョン番号が左下に表示される場合は、一度アプリをタスク終了して再起動するか、ブラウザで再読み込みしてください）。
   - ※ オフラインキャッシュ（Service Worker）はバージョンごとに自動更新されます。メモデータと設定（トークン・Gist ID・パスフレーズ）は IndexedDB に残るため、アップデートで消えることはありません。

---

## トラブルシューティング

- **公開URLを開くと `404 There isn't a GitHub Pages site here` が出る**
  - GitHub Pages の反映には初回1〜3分ほどかかります。**Actions** タブでデプロイが緑の完了になっているか、URL末尾に `/` が付いているか確認してください。
- **スマホ側でバージョンが上がらない（古いまま）**
  - Service Worker が旧キャッシュを返している場合があります。ブラウザのページ再読み込みを2回行うか、PWAアイコンを一度完全に終了して開き直してください（サイドバー左下に最新バージョン番号が出れば更新完了です）。
- **「同期エラー」が表示される**
  - 画面右下のトースト通知、または **⚙設定 →「直近の同期エラー」** に具体的な原因が表示されます。トークンの有効期限、Gist IDのスペルミス、共有パスフレーズの前後の空白を確認してください。
- **スマホを機種変更した／ブラウザ履歴を削除してしまった**
  - 新しいスマホで公開URLを開き、**トークン・Gist ID・共有パスフレーズ** の3点を再入力するだけで、クラウド上の暗号化Gistから全メモをそのまま復元できます。

(function (root) {
  'use strict';

  const LGMemo = (root.LGMemo = root.LGMemo || {});
  const { utils, crypto: lgCrypto, StorageAdapter, diff3, syncEngine, cloudSync, imageHelper, markdown } = LGMemo;

  const DEFAULT_SETTINGS = {
    env: 'lgwan', // 'lgwan' | 'internet'
    deviceName: '',
    deviceId: '',
    theme: 'light',
    viewMode: 'split', // 'edit' | 'split' | 'preview'
    imgMaxWidth: 1200,
    imgQuality: 0.78,
    syncPassphrase: '', // Saved locally only (never exported)
    rememberPassphrase: true,
    cloud: {
      provider: 'none', // 'none' | 'github_gist' | 'custom_api'
      token: '',
      gistId: '',
      endpointUrl: '',
      apiToken: '',
      autoSync: true,
      encryptCloud: true,
      useSharedPassphrase: true,
      passphrase: ''
    }
  };

  const state = {
    storage: new StorageAdapter(),
    settings: utils.deepClone(DEFAULT_SETTINGS),
    notes: [],
    activeNoteId: null,
    filter: {
      view: 'all', // 'all' | 'pinned' | 'unsynced' | 'conflicts' | 'trash'
      folder: null,
      tag: null,
      query: ''
    },
    sortBy: 'updated',
    lastBridgeSyncAt: null,
    lastCloudSyncAt: null,
    cloudSyncStatus: 'idle', // 'idle' | 'syncing' | 'ok' | 'error'
    lastCloudSyncError: '',
    localEditSeq: 0,
    isContentComposing: false,
    isTagComposing: false,
    pendingBridgeImport: null,
    activeHistoryRevisions: [],
    selectedRevId: null,
    dragDepth: 0
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function showToast(message, type = 'info', duration = 3400) {
    const container = $('toast-container');
    if (!container) return;
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.2s';
      setTimeout(() => el.remove(), 220);
    }, duration);
  }

  function createWelcomeNotes(env, deviceId) {
    const guideNote = syncEngine.createEmptyNote(
      {
        title: 'LG-Note はじめに（LGWAN ⇔ インターネット連携ガイド）',
        folder: '使い方',
        tags: ['ガイド', 'LGWAN連携', 'Mermaid'],
        pinned: true,
        content: `# LG-Note へようこそ

**LG-Note** は、インストール不要・完全オフラインで動作する Markdown メモアプリです。
LGWAN環境とインターネット環境のデータを、**暗号化テキストのコピー＆ペースト**と**自動マージ（3-wayマージ）**で安全・瞬時に連携できます。

## 連携ワークフロー

\`\`\`mermaid
sequenceDiagram
    participant L as LGWAN端末 (オフライン)
    participant B as クリップボード（暗号化済）
    participant I as 職場インターネット端末
    participant C as クラウド自動同期 (Gist/API)
    participant H as 自宅PC・スマホ
    L->>B: 1. 差分を暗号化テキスト生成＆コピー
    B->>I: 2. 相手画面へテキスト貼り付け
    I->>I: 3. パスフレーズで復号＆3-way自動マージ
    I->>C: 4. 自動プッシュ
    C->>H: 5. 自宅PC・スマホへ自動反映
\`\`\`

## 基本操作チェックリスト
- [x] **完全オフライン動作**: 外部CDNを使わず、Mermaid図も暗号化処理もすべてローカル完結
- [ ] **共有パスフレーズ**: 右上の「🔐 LGWAN連携」からLGWAN・ネット両側で使う共通パスフレーズを設定
- [ ] **環境設定**: 右上の ⚙ から「LGWANモード / インターネットモード」と端末名を設定
- [ ] **画像の貼り付け**: スクリーンショットを \`Ctrl+V\` で貼り付けると自動リサイズ＆軽量圧縮されます
- [ ] **フォルダ・タグ**: \`#タグ名\` を本文に書くだけで自動分類されます
- [ ] **競合解決**: 両環境で同じ行を編集してもデータ消失せず、比較画面から安全に統合できます
`
      },
      env,
      deviceId
    );

    const sampleNote = syncEngine.createEmptyNote(
      {
        title: '定例会議メモ（テンプレート）',
        folder: '業務/会議',
        tags: ['議事録', 'タスク'],
        pinned: false,
        content: `# 定例会議メモ

- 日時: ${utils.formatDate(new Date().toISOString())}
- 参加者: 担当課メンバー

## 議題と決定事項
| 項目 | 決定内容 | 担当 | 期限 |
| :--- | :--- | :--- | :--- |
| 資料作成 | Markdownで下書きを作成し共有 | 担当A | 今週金曜 |
| システム確認 | LGWAN⇔ネット間の差分同期を試行 | 担当B | 来週火曜 |

## アクションアイテム
- [ ] 関係課への事前説明資料をまとめる
- [ ] 進捗フロー図を更新する

\`\`\`mermaid
flowchart LR
    A[下書き作成] --> B[課内レビュー]
    B --> C[決裁・共有]
\`\`\`

#議事録 #定例
`
      },
      env,
      deviceId
    );

    return [guideNote, sampleNote];
  }

  // ---- Initialization ----
  async function init() {
    await state.storage.init();

    // Load settings
    const savedSettings = await state.storage.getMeta('settings', null);
    if (savedSettings) {
      state.settings = {
        ...utils.deepClone(DEFAULT_SETTINGS),
        ...savedSettings,
        cloud: {
          ...DEFAULT_SETTINGS.cloud,
          ...(savedSettings.cloud || {})
        }
      };
    } else {
      // Auto-detect sensible initial mode: file:// defaults to LGWAN, http(s) defaults to Internet
      const isHttp = location.protocol === 'http:' || location.protocol === 'https:';
      state.settings.env = isHttp ? 'internet' : 'lgwan';
      state.settings.deviceId = utils.generateId('dev').slice(0, 14);
      state.settings.deviceName = isHttp ? 'インターネット端末' : 'LGWAN端末';
      await state.storage.setMeta('settings', state.settings);
    }

    if (!state.settings.deviceId) {
      state.settings.deviceId = utils.generateId('dev').slice(0, 14);
      await state.storage.setMeta('settings', state.settings);
    }

    state.lastBridgeSyncAt = await state.storage.getMeta('lastBridgeSyncAt', null);
    state.lastCloudSyncAt = await state.storage.getMeta('lastCloudSyncAt', null);

    // Load notes
    state.notes = await state.storage.getAllNotes();
    const initialized = await state.storage.getMeta('initialized', false);
    if (!initialized && state.notes.length === 0) {
      const welcome = createWelcomeNotes(state.settings.env, state.settings.deviceId);
      await state.storage.saveNotesBulk(welcome);
      await state.storage.setMeta('initialized', true);
      state.notes = welcome;
    }

    applyTheme(state.settings.theme);
    applyEnvUI();
    applyViewMode(state.settings.viewMode || 'split');
    populateMermaidDropdown();
    bindEvents();

    // Select first visible note
    const visible = getFilteredNotes();
    if (visible.length > 0) {
      selectNote(visible[0].id, false);
    } else {
      renderAll();
    }

    // Register Service Worker on http(s) for PWA offline support (never on file:// or LGWAN)
    if (
      state.settings.env === 'internet' &&
      (location.protocol === 'https:' || location.hostname === 'localhost') &&
      'serviceWorker' in navigator
    ) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    // Trigger initial Internet auto-sync if configured
    if (canAutoCloudSync()) {
      triggerCloudSync(true);
    }

    // Periodic background cloud sync in Internet mode (every 3 minutes)
    setInterval(() => {
      if (canAutoCloudSync() && document.visibilityState === 'visible') {
        triggerCloudSync(true);
      }
    }, 180000);
  }

  function canAutoCloudSync() {
    return (
      state.settings.env === 'internet' &&
      state.settings.cloud &&
      state.settings.cloud.provider !== 'none' &&
      state.settings.cloud.autoSync
    );
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme === 'dark' ? 'dark' : 'light');
    state.settings.theme = theme === 'dark' ? 'dark' : 'light';
    renderActivePreview();
  }

  function applyEnvUI() {
    const isLgwan = state.settings.env === 'lgwan';
    const badge = $('btn-env-badge');
    const label = $('env-badge-label');
    badge.className = `env-badge ${isLgwan ? 'env-lgwan' : 'env-internet'}`;
    label.textContent = isLgwan ? 'LGWAN（オフライン）' : 'インターネット';

    const cloudBtn = $('btn-cloud-sync');
    if (isLgwan || !state.settings.cloud || state.settings.cloud.provider === 'none') {
      cloudBtn.classList.add('hidden');
    } else {
      cloudBtn.classList.remove('hidden');
      updateCloudSyncButton();
    }
  }

  function updateCloudSyncButton() {
    const btn = $('btn-cloud-sync');
    const dot = $('cloud-sync-dot');
    const label = $('cloud-sync-label');
    const lockPrefix = state.settings.cloud && state.settings.cloud.encryptCloud !== false ? '🔐 ' : '';
    dot.className = 'sync-dot';
    if (state.cloudSyncStatus === 'syncing') {
      dot.classList.add('syncing');
      label.textContent = `${lockPrefix}同期中...`;
      btn.title = 'クラウドと同期しています...';
    } else if (state.cloudSyncStatus === 'error') {
      dot.classList.add('error');
      label.textContent = `${lockPrefix}同期エラー`;
      btn.title = state.lastCloudSyncError
        ? `クラウド同期エラー: ${state.lastCloudSyncError}（クリックで再試行）`
        : 'クラウド同期エラー（クリックで再試行）';
    } else if (state.lastCloudSyncAt) {
      dot.classList.add('ok');
      label.textContent = `${lockPrefix}同期済 (${utils.formatRelativeTime(state.lastCloudSyncAt)})`;
      btn.title = `最終クラウド同期: ${utils.formatDate(state.lastCloudSyncAt)}（クリックで今すぐ同期）`;
    } else {
      label.textContent = `${lockPrefix}クラウド同期`;
      btn.title = 'インターネット側クラウドと今すぐ同期';
    }
  }

  function applyViewMode(mode) {
    state.settings.viewMode = mode;
    const body = $('editor-body');
    body.classList.remove('mode-edit', 'mode-split', 'mode-preview');
    body.classList.add(`mode-${mode}`);
    document.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === mode);
    });
    if (mode !== 'edit') {
      renderActivePreview();
    }
  }

  // ---- Filtering & Searching ----
  function getActiveNote() {
    return state.notes.find((n) => n.id === state.activeNoteId) || null;
  }

  function getSearchTokens() {
    const norm = utils.normalizeSearchText(state.filter.query);
    if (!norm) return [];
    return norm.split(/\s+/).filter(Boolean);
  }

  function noteMatchesSearch(note, tokens) {
    if (!tokens.length) return true;
    const haystack = utils.normalizeSearchText(
      `${note.title || ''}\n${note.folder || ''}\n${(note.tags || []).join(' ')}\n${note.content || ''}`
    );
    return tokens.every((t) => haystack.includes(t));
  }

  function getFilteredNotes() {
    const tokens = getSearchTokens();
    const filtered = state.notes.filter((note) => {
      if (state.filter.view === 'trash') {
        if (!note.deletedAt) return false;
      } else {
        if (note.deletedAt) return false;
        if (state.filter.view === 'pinned' && !note.pinned) return false;
        if (state.filter.view === 'conflicts' && !note.conflict) return false;
        if (state.filter.view === 'unsynced' && !syncEngine.isNoteDirtySinceBridgeSync(note, state.lastBridgeSyncAt)) {
          return false;
        }
      }

      if (state.filter.folder !== null) {
        const nf = note.folder || '';
        if (nf !== state.filter.folder && !nf.startsWith(state.filter.folder + '/')) {
          return false;
        }
      }

      if (state.filter.tag !== null) {
        if (!(note.tags || []).includes(state.filter.tag)) {
          return false;
        }
      }

      return noteMatchesSearch(note, tokens);
    });

    filtered.sort((a, b) => {
      if (state.filter.view !== 'trash') {
        if (!!a.conflict !== !!b.conflict) return a.conflict ? -1 : 1;
        if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      }
      if (state.sortBy === 'title') {
        return (a.title || '').localeCompare(b.title || '', 'ja');
      }
      if (state.sortBy === 'created') {
        return (b.createdAt || '').localeCompare(a.createdAt || '');
      }
      return (b.updatedAt || '').localeCompare(a.updatedAt || '');
    });

    return filtered;
  }

  // ---- Rendering ----
  function renderAll() {
    renderSidebar();
    renderNoteList();
    renderEditor();
    updateStorageFooter();
  }

  function renderSidebar() {
    const activeNotes = state.notes.filter((n) => !n.deletedAt);
    const trashNotes = state.notes.filter((n) => !!n.deletedAt);
    const pinnedCount = activeNotes.filter((n) => n.pinned).length;
    const conflictCount = activeNotes.filter((n) => !!n.conflict).length;
    const unsyncedCount = state.notes.filter((n) => syncEngine.isNoteDirtySinceBridgeSync(n, state.lastBridgeSyncAt)).length;

    $('count-all').textContent = String(activeNotes.length);
    $('count-pinned').textContent = String(pinnedCount);
    $('count-unsynced').textContent = String(unsyncedCount);
    $('count-trash').textContent = String(trashNotes.length);

    const conflictBadge = $('count-conflicts');
    conflictBadge.textContent = String(conflictCount);
    conflictBadge.classList.toggle('hidden', conflictCount === 0);

    const dirtyBadge = $('bridge-dirty-badge');
    dirtyBadge.textContent = String(unsyncedCount);
    dirtyBadge.classList.toggle('hidden', unsyncedCount === 0);

    // Highlight active quick view
    document.querySelectorAll('#quick-views .nav-item').forEach((btn) => {
      const isActive =
        state.filter.folder === null && state.filter.tag === null && btn.dataset.view === state.filter.view;
      btn.classList.toggle('active', isActive);
    });

    // Build hierarchical folder counts
    const folderCounts = new Map();
    const allFolderPaths = new Set();
    for (const note of activeNotes) {
      if (!note.folder) continue;
      const parts = note.folder.split('/');
      let acc = '';
      for (const p of parts) {
        acc = acc ? `${acc}/${p}` : p;
        allFolderPaths.add(acc);
        folderCounts.set(acc, (folderCounts.get(acc) || 0) + 1);
      }
    }

    const sortedFolders = Array.from(allFolderPaths).sort((a, b) => a.localeCompare(b, 'ja'));
    const folderTree = $('folder-tree');
    const folderDatalist = $('folder-datalist');
    folderTree.innerHTML = '';
    folderDatalist.innerHTML = '';

    if (sortedFolders.length === 0) {
      folderTree.innerHTML = '<div class="folder-empty-hint">フォルダはまだありません</div>';
    } else {
      for (const path of sortedFolders) {
        const depth = path.split('/').length - 1;
        const leaf = path.split('/').pop();
        const btn = document.createElement('button');
        btn.className = `nav-item${state.filter.folder === path ? ' active' : ''}`;
        btn.style.paddingLeft = `${10 + depth * 14}px`;
        btn.innerHTML = `<span class="nav-label">📁 ${utils.escapeHtml(leaf)}</span><span class="nav-count">${folderCounts.get(path)}</span>`;
        btn.addEventListener('click', () => {
          state.filter.view = 'all';
          state.filter.tag = null;
          state.filter.folder = state.filter.folder === path ? null : path;
          closeMobileSidebar();
          renderSidebar();
          renderNoteList();
        });
        folderTree.appendChild(btn);

        const opt = document.createElement('option');
        opt.value = path;
        folderDatalist.appendChild(opt);
      }
    }

    // Build tag cloud
    const tagCounts = new Map();
    for (const note of activeNotes) {
      for (const t of note.tags || []) {
        tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
      }
    }
    const sortedTags = Array.from(tagCounts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ja'));
    const tagList = $('tag-list');
    tagList.innerHTML = '';
    if (sortedTags.length === 0) {
      tagList.innerHTML = '<div class="folder-empty-hint">タグはまだありません</div>';
    } else {
      for (const [tag, cnt] of sortedTags) {
        const btn = document.createElement('button');
        btn.className = `tag-pill${state.filter.tag === tag ? ' active' : ''}`;
        btn.textContent = `#${tag} (${cnt})`;
        btn.addEventListener('click', () => {
          state.filter.view = 'all';
          state.filter.folder = null;
          state.filter.tag = state.filter.tag === tag ? null : tag;
          closeMobileSidebar();
          renderSidebar();
          renderNoteList();
        });
        tagList.appendChild(btn);
      }
    }
  }

  function highlightMatches(text, tokens) {
    const escaped = utils.escapeHtml(text || '');
    if (!tokens.length) return escaped;
    const pattern = tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    try {
      return escaped.replace(new RegExp(`(${pattern})`, 'gi'), '<mark>$1</mark>');
    } catch {
      return escaped;
    }
  }

  function buildSnippet(content, tokens) {
    const plain = utils
      .normalizeLineEndings(content || '')
      .replace(/```[\s\S]*?```/g, ' [図/コード] ')
      .replace(/[#>*`_\[\]]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!plain) return '（本文なし）';
    if (!tokens.length) return plain.slice(0, 90);

    const normPlain = utils.normalizeSearchText(plain);
    const idx = normPlain.indexOf(tokens[0]);
    if (idx <= 25) return plain.slice(0, 95);
    return '…' + plain.slice(Math.max(0, idx - 24), idx + 75);
  }

  function renderNoteList() {
    const notes = getFilteredNotes();
    const tokens = getSearchTokens();

    // Update filter title
    let filterTitle = 'すべてのメモ';
    if (state.filter.folder) filterTitle = `📁 ${state.filter.folder}`;
    else if (state.filter.tag) filterTitle = `#${state.filter.tag}`;
    else if (state.filter.view === 'pinned') filterTitle = 'ピン留め';
    else if (state.filter.view === 'unsynced') filterTitle = '未連携の変更';
    else if (state.filter.view === 'conflicts') filterTitle = '競合あり';
    else if (state.filter.view === 'trash') filterTitle = 'ゴミ箱';
    if (state.filter.query.trim()) filterTitle = `検索: ${state.filter.query.trim()}`;

    $('list-filter-title').textContent = filterTitle;
    $('list-result-count').textContent = `${notes.length}件`;

    const listEl = $('note-list');
    listEl.innerHTML = '';

    if (notes.length === 0) {
      listEl.innerHTML = '<div class="empty-list">該当するメモがありません。</div>';
      return;
    }

    for (const note of notes) {
      const card = document.createElement('div');
      card.className = `note-card${note.id === state.activeNoteId ? ' active' : ''}${note.conflict ? ' has-conflict' : ''}`;

      const isDirty = syncEngine.isNoteDirtySinceBridgeSync(note, state.lastBridgeSyncAt);
      const badges = [];
      if (note.conflict) badges.push('<span class="conflict-tag">競合</span>');
      if (note.pinned) badges.push('<span title="ピン留め">★</span>');
      if (isDirty && !note.conflict) badges.push('<span class="dirty-dot" title="前回のLGWAN連携以降に変更あり"></span>');

      const folderHtml = note.folder ? `<span class="mini-folder">${utils.escapeHtml(note.folder)}</span>` : '';
      const tagsHtml = (note.tags || [])
        .slice(0, 2)
        .map((t) => `<span class="mini-tag">#${utils.escapeHtml(t)}</span>`)
        .join('');

      const snippet = buildSnippet(note.content, tokens);

      card.innerHTML = `
        <div class="note-card-top">
          <div class="note-card-title">${highlightMatches(note.title || '無題のメモ', tokens)}</div>
          <div class="note-card-badges">${badges.join('')}</div>
        </div>
        <div class="note-card-snippet">${highlightMatches(snippet, tokens)}</div>
        <div class="note-card-footer">
          <div class="note-card-meta">${folderHtml}${tagsHtml}</div>
          <span>${utils.formatRelativeTime(note.updatedAt)}</span>
        </div>
      `;
      card.addEventListener('click', () => selectNote(note.id, true));
      listEl.appendChild(card);
    }
  }

  function selectNote(noteId, openOnMobile = true) {
    state.activeNoteId = noteId;
    if (openOnMobile) {
      document.querySelector('.workspace').classList.add('mobile-editing');
    }
    renderNoteList();
    renderEditor();
  }

  function renderEditor() {
    const note = getActiveNote();
    if (!note) {
      $('editor-empty').classList.remove('hidden');
      $('editor-active').classList.add('hidden');
      return;
    }

    $('editor-empty').classList.add('hidden');
    $('editor-active').classList.remove('hidden');

    $('conflict-banner').classList.toggle('hidden', !note.conflict);
    $('trash-banner').classList.toggle('hidden', !note.deletedAt);

    $('note-title-input').value = note.title || '';
    $('note-folder-input').value = note.folder || '';
    $('note-content-input').value = note.content || '';
    $('btn-pin-note').classList.toggle('active', !!note.pinned);

    renderNoteTagChips(note);
    updateEditorStats(note);
    updateAssetsBadge(note);
    renderActivePreview();
  }

  function renderNoteTagChips(note) {
    const container = $('note-tags-chips');
    container.innerHTML = '';
    for (const tag of note.tags || []) {
      const chip = document.createElement('span');
      chip.className = 'tag-chip';
      chip.innerHTML = `#${utils.escapeHtml(tag)} <button title="タグを削除">×</button>`;
      chip.querySelector('button').addEventListener('click', () => removeTagFromActiveNote(tag));
      container.appendChild(chip);
    }
  }

  function updateEditorStats(note) {
    const text = note.content || '';
    const chars = text.length;
    const lines = text ? text.split('\n').length : 0;
    const envName = note.lastModifiedEnv === 'lgwan' ? 'LGWAN' : 'ネット';
    $('editor-stats').textContent = `${chars.toLocaleString()}文字 / ${lines}行 • rev.${note.revision || 1} (${envName})`;
    $('editor-sync-state').textContent = `更新: ${utils.formatDate(note.updatedAt)}`;
  }

  function updateAssetsBadge(note) {
    const info = $('note-assets-info');
    const assets = note.assets || {};
    const ids = Object.keys(assets);
    if (ids.length === 0) {
      info.classList.add('hidden');
      return;
    }
    const totalBytes = ids.reduce((sum, id) => sum + (assets[id].size || 0), 0);
    const unused = imageHelper.findUnusedAssetIds(note);
    info.classList.remove('hidden');
    info.textContent = `添付画像: ${ids.length}枚 (${utils.formatBytes(totalBytes)})${unused.length ? ` [未使用${unused.length}]` : ''}`;
    info.style.cursor = unused.length ? 'pointer' : 'default';
    info.title = unused.length ? 'クリックして本文から参照されていない画像を整理' : '';
  }

  const renderActivePreview = utils.debounce(async () => {
    const note = getActiveNote();
    const previewEl = $('markdown-preview');
    if (!note || !previewEl || state.settings.viewMode === 'edit') return;
    await markdown.renderIntoElement(previewEl, note.content, note.assets, {
      theme: state.settings.theme
    });
  }, 120);

  async function updateStorageFooter() {
    const stats = await state.storage.getStorageStats();
    const ver = LGMemo.APP_VERSION ? `v${LGMemo.APP_VERSION} • ` : '';
    $('storage-status').textContent = `${ver}${stats.backend} • ${stats.noteCount}件 • ${utils.formatBytes(stats.approxBytes)}`;
    $('last-bridge-status').textContent = state.lastBridgeSyncAt
      ? `LGWAN連携: ${utils.formatRelativeTime(state.lastBridgeSyncAt)}`
      : 'LGWAN連携: 未実施';
  }

  // ---- Note Mutations ----
  const scheduleCloudPushAfterEdit = utils.debounce(() => {
    if (canAutoCloudSync()) {
      triggerCloudSync(true);
    }
  }, 4000);

  const scheduleRevisionSnapshot = utils.debounce(async (noteId) => {
    const note = state.notes.find((n) => n.id === noteId);
    if (!note) return;
    await state.storage.addRevision({
      revId: utils.generateId('rev'),
      noteId: note.id,
      title: note.title,
      content: note.content,
      folder: note.folder,
      savedAt: new Date().toISOString(),
      reason: '自動保存'
    });
  }, 20000);

  async function persistNote(note, touchRevision = true) {
    note.updatedAt = new Date().toISOString();
    if (touchRevision) {
      note.revision = (note.revision || 1) + 1;
    }
    note.lastModifiedEnv = state.settings.env;
    note.lastModifiedDevice = state.settings.deviceName || state.settings.deviceId;
    await state.storage.saveNote(note);
    updateEditorStats(note);
    renderSidebar();
    renderNoteList();
    updateStorageFooter();
    scheduleRevisionSnapshot(note.id);
    scheduleCloudPushAfterEdit();
  }

  async function createNewNote(folderOverride = null) {
    const initialFolder =
      folderOverride !== null
        ? utils.normalizeFolderPath(folderOverride)
        : state.filter.folder || '';
    const initialTags = state.filter.tag ? [state.filter.tag] : [];
    const note = syncEngine.createEmptyNote(
      {
        title: '新しいメモ',
        folder: initialFolder,
        tags: initialTags,
        content: '# 新しいメモ\n\n'
      },
      state.settings.env,
      state.settings.deviceName || state.settings.deviceId
    );
    state.notes.unshift(note);
    await state.storage.saveNote(note);

    if (state.filter.view === 'trash' || state.filter.view === 'conflicts') {
      state.filter.view = 'all';
    }
    selectNote(note.id, true);
    renderSidebar();
    updateStorageFooter();

    const titleInput = $('note-title-input');
    titleInput.focus();
    titleInput.select();
    scheduleCloudPushAfterEdit();
  }

  async function addTagToActiveNote(rawTag) {
    const note = getActiveNote();
    if (!note) return;
    const clean = rawTag.trim().replace(/^#/, '');
    if (!clean) return;
    note.tags = utils.mergeTagLists([...(note.tags || []), clean], note.content);
    renderNoteTagChips(note);
    await persistNote(note, false);
  }

  async function removeTagFromActiveNote(tag) {
    const note = getActiveNote();
    if (!note) return;
    note.tags = (note.tags || []).filter((t) => t !== tag);
    renderNoteTagChips(note);
    await persistNote(note, false);
  }

  // ---- Markdown Toolbar & Image Handling ----
  function insertAtCursor(textarea, before, after = '', placeholder = '') {
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selected = textarea.value.slice(start, end) || placeholder;
    const nextValue = textarea.value.slice(0, start) + before + selected + after + textarea.value.slice(end);
    textarea.value = nextValue;
    const cursorPos = start + before.length + selected.length;
    textarea.focus();
    textarea.setSelectionRange(start + before.length, cursorPos);
    textarea.dispatchEvent(new Event('input'));
  }

  function handleToolbarAction(cmd) {
    const ta = $('note-content-input');
    if (!ta) return;
    switch (cmd) {
      case 'h2':
        insertAtCursor(ta, '\n## ', '\n', '見出し');
        break;
      case 'bold':
        insertAtCursor(ta, '**', '**', '太字テキスト');
        break;
      case 'italic':
        insertAtCursor(ta, '*', '*', '斜体テキスト');
        break;
      case 'strike':
        insertAtCursor(ta, '~~', '~~', '打ち消し');
        break;
      case 'code':
        insertAtCursor(ta, '`', '`', 'code');
        break;
      case 'codeblock':
        insertAtCursor(ta, '\n```\n', '\n```\n', 'コードを入力');
        break;
      case 'ul':
        insertAtCursor(ta, '\n- ', '', '箇条書き');
        break;
      case 'task':
        insertAtCursor(ta, '\n- [ ] ', '', 'タスク内容');
        break;
      case 'quote':
        insertAtCursor(ta, '\n> ', '', '引用文');
        break;
      case 'table':
        insertAtCursor(
          ta,
          '\n| 項目 | 内容 | 備考 |\n| :--- | :--- | :--- |\n| 例1 | 説明 | メモ |\n',
          '',
          ''
        );
        break;
    }
  }

  function populateMermaidDropdown() {
    const menu = $('mermaid-dropdown');
    menu.innerHTML = '';
    for (const tpl of markdown.MERMAID_TEMPLATES) {
      const btn = document.createElement('button');
      btn.className = 'dropdown-item';
      btn.textContent = tpl.label;
      btn.addEventListener('click', () => {
        menu.classList.add('hidden');
        insertAtCursor($('note-content-input'), `\n${tpl.code}\n`, '', '');
      });
      menu.appendChild(btn);
    }
  }

  async function handleImageFiles(files) {
    const note = getActiveNote();
    if (!note) {
      showToast('画像を挿入するメモを先に選択してください。', 'warn');
      return;
    }
    const ta = $('note-content-input');
    for (const file of files) {
      if (!file.type || !file.type.startsWith('image/')) continue;
      try {
        const asset = await imageHelper.compressImageFile(file, {
          maxWidth: state.settings.imgMaxWidth || 1200,
          quality: state.settings.imgQuality || 0.78
        });
        note.assets = note.assets || {};
        note.assets[asset.id] = asset;
        const alt = (asset.name || 'image').replace(/\.[^.]+$/, '');
        insertAtCursor(ta, `\n![${alt}](asset:${asset.id})\n`, '', '');
        updateAssetsBadge(note);
        showToast(
          `画像を圧縮挿入しました (${utils.formatBytes(asset.originalSize)} → ${utils.formatBytes(asset.size)})`,
          'success'
        );
      } catch (err) {
        showToast(`画像処理エラー: ${err.message}`, 'error');
      }
    }
  }

  // ---- Clipboard Helper (works on https://, localhost, and file://) ----
  async function copyTextToClipboard(text, fallbackTextarea = null) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fall through to execCommand fallback (common on file:// in Edge/Chrome)
      }
    }
    try {
      const ta = fallbackTextarea || document.createElement('textarea');
      const ephemeral = !fallbackTextarea;
      if (ephemeral) {
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.top = '-9999px';
        document.body.appendChild(ta);
      } else {
        ta.value = text;
      }
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      if (ephemeral) ta.remove();
      return !!ok;
    } catch {
      return false;
    }
  }

  // ---- LGWAN Bridge Sync Modal (Encrypted Copy-Paste) ----
  function openBridgeModal(initialPasteText = '') {
    const dirtyNotes = state.notes.filter((n) => syncEngine.isNoteDirtySinceBridgeSync(n, state.lastBridgeSyncAt));
    const activeCount = state.notes.filter((n) => !n.deletedAt).length;
    const targetEnvLabel = state.settings.env === 'lgwan' ? 'インターネット側' : 'LGWAN側';

    $('bridge-export-summary').innerHTML = `
      <div>現在の環境: <strong>${state.settings.env === 'lgwan' ? 'LGWAN' : 'インターネット'}</strong> (${utils.escapeHtml(state.settings.deviceName || state.settings.deviceId)})</div>
      <div>未連携の差分メモ: <strong>${dirtyNotes.length}件</strong> / 全メモ ${activeCount}件</div>
      <div>前回連携日時: ${state.lastBridgeSyncAt ? utils.formatDate(state.lastBridgeSyncAt) : '未実施（初回は全件出力）'}</div>
      <div style="color:var(--text-muted); margin-top:4px;">→ ${targetEnvLabel}へ渡す暗号化テキストを生成します</div>
    `;

    const passInput = $('bridge-passphrase');
    passInput.type = 'password';
    passInput.value = state.settings.rememberPassphrase ? (state.settings.syncPassphrase || '') : '';
    $('bridge-remember-pass').checked = !!state.settings.rememberPassphrase;

    $('bridge-copy-output-wrap').classList.add('hidden');
    $('bridge-copy-output').value = '';
    $('bridge-chunk-buttons').innerHTML = '';
    $('bridge-chunk-buttons').classList.add('hidden');

    const initialText = typeof initialPasteText === 'string' ? initialPasteText : '';
    $('bridge-paste-input').value = initialText;
    updatePasteStatusUI();

    $('bridge-import-preview').classList.add('hidden');
    state.pendingBridgeImport = null;
    openModal('modal-bridge');
  }

  async function savePassphrasePreference(passphrase) {
    const remember = $('bridge-remember-pass').checked;
    state.settings.rememberPassphrase = remember;
    state.settings.syncPassphrase = remember ? passphrase : '';
    await state.storage.setMeta('settings', state.settings);
  }

  async function markExportedNotesSynced(envelope) {
    const exportedIds = new Set(envelope.payload.notes.map((n) => n.id));
    const now = new Date().toISOString();
    const updatedNotes = [];
    for (const n of state.notes) {
      if (exportedIds.has(n.id) && !n.conflict) {
        syncEngine.setChannelBase(n, 'bridge', syncEngine.snapshotForSyncBase(n));
        updatedNotes.push(n);
      }
    }
    if (updatedNotes.length > 0) {
      await state.storage.saveNotesBulk(updatedNotes);
    }
    state.lastBridgeSyncAt = now;
    await state.storage.setMeta('lastBridgeSyncAt', now);
    renderSidebar();
    renderNoteList();
    updateStorageFooter();
  }

  async function doBridgeEncryptedCopy(downloadAsFile = false) {
    const passphrase = $('bridge-passphrase').value;
    if (!passphrase || passphrase.length < 4) {
      showToast('共有パスフレーズを4文字以上で入力してください。', 'warn');
      $('bridge-passphrase').focus();
      return;
    }

    const mode = document.querySelector('input[name="export-mode"]:checked').value;
    const excludeAssets = $('bridge-exclude-assets').checked;
    const enableChunk = !downloadAsFile && $('bridge-enable-chunk').checked;
    const maxChunkChars = enableChunk ? Number($('bridge-chunk-size').value) || 16000 : 0;

    const btn = $('btn-do-bridge-copy');
    const prevBtnText = btn.textContent;
    btn.disabled = true;
    btn.textContent = '暗号化中...';

    try {
      await savePassphrasePreference(passphrase);

      const result = await syncEngine.createEncryptedSyncText(state.notes, passphrase, {
        sourceEnv: state.settings.env,
        sourceDevice: state.settings.deviceName || state.settings.deviceId,
        mode,
        lastBridgeSyncAt: state.lastBridgeSyncAt,
        excludeAssets,
        maxChunkChars
      });

      if (result.noteCount === 0 && mode === 'delta') {
        showToast('前回の連携以降に変更されたメモはありません（全件出力する場合は「全件」を選択してください）。', 'warn');
        return;
      }

      if (downloadAsFile) {
        const prefix = state.settings.env === 'lgwan' ? 'from-lgwan' : 'from-internet';
        const filename = `lgnote-encrypted-${prefix}-${utils.formatFilenameTimestamp()}.txt`;
        downloadTextFile(result.armored, filename, 'text/plain;charset=utf-8');
        await markExportedNotesSynced(result.envelope);
        showToast(`${result.noteCount}件を暗号化ファイル (${filename}) として保存しました。`, 'success');
        closeModals();
        return;
      }

      // Render output area
      const ratio = result.rawBytes > 0 ? Math.round((1 - result.encryptedBytes / result.rawBytes) * 100) : 0;
      const compText = result.compressed ? `圧縮済 (${ratio > 0 ? `-${ratio}%` : '最適化'})` : '非圧縮';
      $('bridge-copy-meta').innerHTML = `
        <strong>${result.noteCount}件</strong> を暗号化しました（合計 <strong>${result.charLength.toLocaleString()}文字</strong> / ${compText}${excludeAssets ? ' / 画像除外' : ''}）
      `;
      $('bridge-copy-output-wrap').classList.remove('hidden');

      const chunkContainer = $('bridge-chunk-buttons');
      const singleBox = $('bridge-single-output');
      const outTextarea = $('bridge-copy-output');

      if (result.chunks.length > 1) {
        singleBox.classList.add('hidden');
        chunkContainer.classList.remove('hidden');
        chunkContainer.innerHTML = `<div class="help-text">全 <strong>${result.chunks.length}パート</strong> に分割されました。上から順にコピーして相手側の入力欄へ貼り足してください（ID: ${result.transferId}）。</div>`;
        result.chunks.forEach((chunkText, idx) => {
          const cBtn = document.createElement('button');
          cBtn.type = 'button';
          cBtn.className = 'chunk-btn';
          cBtn.innerHTML = `<span>📋 パート ${idx + 1} / ${result.chunks.length} をコピー</span><span>${chunkText.length.toLocaleString()}文字</span>`;
          cBtn.addEventListener('click', async () => {
            const ok = await copyTextToClipboard(chunkText);
            if (ok) {
              cBtn.classList.add('copied');
              cBtn.innerHTML = `<span>✓ パート ${idx + 1} / ${result.chunks.length} コピー済</span><span>${chunkText.length.toLocaleString()}文字</span>`;
              showToast(`パート ${idx + 1}/${result.chunks.length} をクリップボードにコピーしました。`, 'success', 2200);
            } else {
              showToast('クリップボードへの自動コピーに失敗しました。', 'warn');
            }
          });
          chunkContainer.appendChild(cBtn);
        });
        // Copy first chunk immediately for convenience
        const firstBtn = chunkContainer.querySelector('.chunk-btn');
        if (firstBtn) firstBtn.click();
      } else {
        chunkContainer.classList.add('hidden');
        singleBox.classList.remove('hidden');
        outTextarea.value = result.armored;
        const copied = await copyTextToClipboard(result.armored, outTextarea);
        if (copied) {
          showToast(`${result.noteCount}件の暗号化テキスト（${result.charLength.toLocaleString()}文字）をクリップボードにコピーしました！`, 'success', 4200);
        } else {
          showToast('暗号化テキストを生成しました。下の枠内を選択して Ctrl+C でコピーしてください。', 'warn', 4500);
        }
      }

      await markExportedNotesSynced(result.envelope);
    } catch (err) {
      showToast(`暗号化エラー: ${err.message}`, 'error', 5000);
    } finally {
      btn.disabled = false;
      btn.textContent = prevBtnText;
    }
  }

  function updatePasteStatusUI() {
    const raw = $('bridge-paste-input').value;
    const statusEl = $('bridge-paste-status');
    const info = lgCrypto.inspectEncryptedText(raw);
    statusEl.className = 'paste-status-bar';

    if (info.kind === 'empty') {
      statusEl.classList.add('hidden');
      return;
    }
    statusEl.classList.remove('hidden');
    if (info.kind === 'single') {
      statusEl.classList.add('ok');
      statusEl.textContent = `✓ 暗号化テキストを検出しました（${raw.trim().length.toLocaleString()}文字・復号可能）`;
    } else if (info.kind === 'multipart') {
      if (info.idMismatch) {
        statusEl.classList.add('error');
        statusEl.textContent = '✗ 異なる同期セッションの分割テキストが混在しています。「クリア」してやり直してください。';
      } else if (info.complete) {
        statusEl.classList.add('ok');
        statusEl.textContent = `✓ 分割テキスト 全${info.totalExpected}パートが揃いました（ID: ${info.transferId}・復号可能）`;
      } else {
        statusEl.classList.add('warn');
        statusEl.textContent = `📦 分割テキスト ${info.receivedCount}/${info.totalExpected} パート受信済（残り: パート ${info.missing.join(', ')} を下に貼り足してください）`;
      }
    } else if (info.kind === 'truncated') {
      statusEl.classList.add('error');
      statusEl.textContent = '⚠ テキストの末尾（-----END LGNOTE SYNC-----）が欠けています。最後までコピーしてください。';
    } else if (info.kind === 'plaintext_bundle') {
      statusEl.classList.add('warn');
      statusEl.textContent = '📄 旧形式の非暗号化バンドルを検出しました（「復号してプレビュー」で取り込めます）';
    } else {
      statusEl.classList.add('warn');
      statusEl.textContent = '⚠ LG-Noteの同期テキスト形式を検出できませんでした。';
    }
  }

  async function decryptAndPreviewBridgeInput() {
    const rawText = $('bridge-paste-input').value;
    if (!rawText.trim()) {
      showToast('取り込む暗号化テキストを貼り付けてください。', 'warn');
      $('bridge-paste-input').focus();
      return;
    }

    const info = lgCrypto.inspectEncryptedText(rawText);
    const btn = $('btn-decrypt-preview');
    const prevText = btn.textContent;
    btn.disabled = true;
    btn.textContent = '復号中...';

    try {
      let parsed;
      if (info.kind === 'plaintext_bundle') {
        parsed = syncEngine.parseSyncBundle(rawText);
        parsed.encrypted = false;
      } else {
        const passphrase = $('bridge-passphrase').value;
        if (!passphrase) {
          showToast('復号用の共有パスフレーズを入力してください。', 'warn');
          $('bridge-passphrase').focus();
          return;
        }
        await savePassphrasePreference(passphrase);
        parsed = await syncEngine.parseEncryptedSyncText(rawText, passphrase);
      }

      renderBridgeImportPreview(parsed);
    } catch (err) {
      showToast(`復号・解析エラー: ${err.message}`, 'error', 5500);
    } finally {
      btn.disabled = false;
      btn.textContent = prevText;
    }
  }

  function renderBridgeImportPreview(parsed, filename = '') {
    const analysis = syncEngine.analyzeSync(state.notes, parsed.payload.notes, {
      localEnv: state.settings.env,
      remoteEnv: parsed.payload.sourceEnv || 'unknown',
      remoteDevice: parsed.payload.sourceDevice || 'unknown',
      assetsExcluded: !!parsed.payload.assetsExcluded,
      channel: 'bridge'
    });

    state.pendingBridgeImport = { parsed, analysis, filename };

    const badge = $('bridge-checksum-badge');
    if (parsed.encrypted && parsed.checksumValid) {
      badge.className = 'status-pill ok';
      badge.textContent = '✓ 復号＆HMAC改ざん検証OK';
    } else if (parsed.checksumValid) {
      badge.className = 'status-pill ok';
      badge.textContent = '✓ SHA-256整合性OK';
    } else {
      badge.className = 'status-pill warn';
      badge.textContent = '⚠ チェックサム不一致';
    }

    const srcEnv = parsed.payload.sourceEnv === 'lgwan' ? 'LGWAN' : 'インターネット';
    const assetNote = parsed.payload.assetsExcluded ? ' / 画像除外モード（ローカル画像は維持）' : '';
    $('bridge-preview-meta').textContent =
      `送信元: ${srcEnv} (${parsed.payload.sourceDevice || '-'}) / 作成日時: ${utils.formatDate(parsed.payload.exportedAt)} / 対象: ${parsed.payload.notes.length}件${assetNote}`;

    const s = analysis.stats;
    $('bridge-preview-stats').innerHTML = `
      <span class="stat-pill">新規: ${s.added}</span>
      <span class="stat-pill">更新: ${s.updated}</span>
      <span class="stat-pill">自動マージ: ${s.autoMerged}</span>
      <span class="stat-pill${s.conflict > 0 ? ' conflict' : ''}">競合: ${s.conflict}</span>
      <span class="stat-pill">削除反映: ${s.deleted}</span>
      <span class="stat-pill">変更なし: ${s.unchanged}</span>
    `;

    const actionLabels = {
      added: '新規追加',
      updated: '自動更新',
      autoMerged: '3-way自動マージ',
      conflict: '競合（要解決）',
      deleted: 'ゴミ箱へ移動'
    };

    const listEl = $('bridge-preview-list');
    listEl.innerHTML = '';
    const notable = analysis.items.filter((i) => i.action in actionLabels);
    if (notable.length === 0) {
      listEl.innerHTML = '<div class="help-text">すべてのメモがすでに最新状態です。</div>';
    } else {
      for (const item of notable) {
        const row = document.createElement('div');
        row.className = 'preview-item';
        row.innerHTML = `
          <span>${utils.escapeHtml(item.title || '無題のメモ')}</span>
          <span class="action-badge ${item.action}">${actionLabels[item.action]}</span>
        `;
        listEl.appendChild(row);
      }
    }

    $('bridge-import-preview').classList.remove('hidden');
  }

  async function applyBridgeImport() {
    if (!state.pendingBridgeImport) return;
    const { analysis } = state.pendingBridgeImport;

    const noteMap = new Map(state.notes.map((n) => [n.id, n]));
    const changedNotes = [];

    for (const item of analysis.items) {
      if (item.previousLocal && (item.action === 'updated' || item.action === 'autoMerged' || item.action === 'conflict')) {
        await state.storage.addRevision({
          revId: utils.generateId('rev'),
          noteId: item.previousLocal.id,
          title: item.previousLocal.title,
          content: item.previousLocal.content,
          folder: item.previousLocal.folder,
          savedAt: new Date().toISOString(),
          reason: `LGWAN連携取り込み前 (${item.action})`
        });
      }
      noteMap.set(item.mergedNote.id, item.mergedNote);
      changedNotes.push(item.mergedNote);
    }

    state.notes = Array.from(noteMap.values());
    await state.storage.saveNotesBulk(changedNotes);

    const now = new Date().toISOString();
    state.lastBridgeSyncAt = now;
    await state.storage.setMeta('lastBridgeSyncAt', now);

    const s = analysis.stats;
    state.pendingBridgeImport = null;
    closeModals();
    renderAll();

    if (s.conflict > 0) {
      showToast(`同期を適用しました（競合が ${s.conflict}件 あります。「競合あり」から解決してください）。`, 'warn', 5500);
      state.filter.view = 'conflicts';
      state.filter.folder = null;
      state.filter.tag = null;
      renderSidebar();
      renderNoteList();
    } else {
      showToast(
        `同期完了（新規:${s.added} / 更新:${s.updated} / 自動マージ:${s.autoMerged} / 削除:${s.deleted}）`,
        'success',
        4500
      );
    }

    // If on Internet mode with cloud auto-sync enabled, immediately push merged changes to Home PC / Smartphone!
    if (canAutoCloudSync()) {
      triggerCloudSync(true);
    }
  }

  function getEffectiveCloudConfig() {
    const c = state.settings.cloud || {};
    const useShared = c.useSharedPassphrase !== false;
    return {
      ...c,
      encryptCloud: c.encryptCloud !== false,
      effectivePassphrase: useShared ? (state.settings.syncPassphrase || '') : (c.passphrase || '')
    };
  }

  // ---- Internet Cloud Auto-Sync ----
  let cloudSyncInFlight = false;
  async function triggerCloudSync(silent = false) {
    if (state.settings.env !== 'internet') {
      if (!silent) showToast('LGWANモードではクラウド同期は実行されません。', 'warn');
      return;
    }
    if (!state.settings.cloud || state.settings.cloud.provider === 'none') {
      if (!silent) openSettingsModal();
      return;
    }
    if (cloudSyncInFlight) return;

    cloudSyncInFlight = true;
    state.cloudSyncStatus = 'syncing';
    updateCloudSyncButton();

    // Track edits made WHILE the network request is in flight so we never clobber live typing
    const syncStartSeq = state.localEditSeq;
    const activeBeforeSync = getActiveNote();
    const activeIdBeforeSync = activeBeforeSync ? activeBeforeSync.id : null;
    const activeSnapshotBeforeSync = activeBeforeSync
      ? { title: activeBeforeSync.title, content: activeBeforeSync.content }
      : null;

    try {
      const effectiveCloud = getEffectiveCloudConfig();
      // Pass an immutable snapshot so live keystrokes never mutate the notes being analyzed/pushed
      const notesSnapshot = utils.deepClone(state.notes);
      const result = await cloudSync.syncWithCloud(
        state.settings.env,
        effectiveCloud,
        notesSnapshot,
        state.settings.deviceName || state.settings.deviceId
      );

      if (!result.skipped) {
        for (const snap of result.snapshots || []) {
          await state.storage.addRevision(snap);
        }

        // Preserve any edits the user typed into the active note while sync was in flight,
        // WHILE still adopting the updated cloudSyncBase that was just pushed to the cloud!
        const editedDuringSync = state.localEditSeq !== syncStartSeq;
        let activeNoteChangedByRemote = false;
        const liveActive = activeIdBeforeSync
          ? state.notes.find((n) => n.id === activeIdBeforeSync)
          : null;

        const nextNotes = result.mergedNotes.map((merged) => {
          if (editedDuringSync && liveActive && merged.id === liveActive.id) {
            return {
              ...liveActive,
              cloudSyncBase: merged.cloudSyncBase !== undefined ? merged.cloudSyncBase : liveActive.cloudSyncBase,
              conflict: merged.conflict || liveActive.conflict || null
            };
          }
          return merged;
        });

        state.notes = nextNotes;
        await state.storage.saveNotesBulk(state.notes);

        const activeAfterSync = getActiveNote();
        if (activeAfterSync && activeSnapshotBeforeSync) {
          activeNoteChangedByRemote =
            !editedDuringSync &&
            (activeAfterSync.title !== activeSnapshotBeforeSync.title ||
              activeAfterSync.content !== activeSnapshotBeforeSync.content);
        } else if (!activeBeforeSync && activeAfterSync) {
          activeNoteChangedByRemote = true;
        }

        if (result.newGistId && result.newGistId !== state.settings.cloud.gistId) {
          state.settings.cloud.gistId = result.newGistId;
          await state.storage.setMeta('settings', state.settings);
          showToast(`非公開Gistを自動作成しました (ID: ${result.newGistId})`, 'success', 6000);
        }

        state.lastCloudSyncAt = result.syncedAt;
        state.lastCloudSyncError = '';
        await state.storage.setMeta('lastCloudSyncAt', result.syncedAt);
        state.cloudSyncStatus = 'ok';

        // Avoid touching textarea.value while user is typing / composing IME unless remote actually changed it
        renderSidebar();
        renderNoteList();
        updateStorageFooter();
        if (activeNoteChangedByRemote && !state.isContentComposing) {
          renderEditor();
        } else if (activeAfterSync) {
          $('conflict-banner').classList.toggle('hidden', !activeAfterSync.conflict);
          updateEditorStats(activeAfterSync);
        }

        if (editedDuringSync && canAutoCloudSync()) {
          scheduleCloudPushAfterEdit();
        }

        if (result.stats.conflict > 0) {
          showToast(`クラウド同期で競合が ${result.stats.conflict}件 見つかりました。`, 'warn', 5000);
        } else if (!silent) {
          showToast(
            `クラウド同期完了（新規:${result.stats.added} / 更新:${result.stats.updated} / 自動マージ:${result.stats.autoMerged}）`,
            'success'
          );
        }
      }
    } catch (err) {
      state.cloudSyncStatus = 'error';
      state.lastCloudSyncError = err && err.message ? err.message : String(err);
      showToast(`クラウド同期エラー: ${state.lastCloudSyncError}`, 'error', 7500);
    } finally {
      cloudSyncInFlight = false;
      updateCloudSyncButton();
    }
  }

  // ---- Conflict Resolution Modal ----
  function openConflictModal() {
    const note = getActiveNote();
    if (!note || !note.conflict) return;

    const c = note.conflict;
    const remote = c.remoteNote;
    const remoteEnvLabel = c.remoteEnv === 'lgwan' ? 'LGWAN' : 'インターネット';

    $('conflict-meta-info').textContent =
      `検出日時: ${utils.formatDate(c.detectedAt)} / 相手側: ${remoteEnvLabel} (${c.remoteDevice}) / 競合項目: ${(c.fieldConflicts || []).join(', ')}`;

    $('conflict-local-meta').textContent = `タイトル: ${note.title} / フォルダ: ${note.folder || '(なし)'} / 更新: ${utils.formatDate(note.updatedAt)}`;
    $('conflict-local-body').textContent = note.content || '';

    $('conflict-remote-meta').textContent = `タイトル: ${remote.title} / フォルダ: ${remote.folder || '(なし)'} / 更新: ${utils.formatDate(remote.updatedAt)}`;
    $('conflict-remote-body').textContent = remote.content || '';

    $('conflict-manual-title').value = note.title || remote.title || '';
    $('conflict-manual-content').value = c.mergedDraft || note.content || '';

    openModal('modal-conflict');
  }

  async function applyConflictResolution(strategy) {
    const note = getActiveNote();
    if (!note || !note.conflict) return;

    await state.storage.addRevision({
      revId: utils.generateId('rev'),
      noteId: note.id,
      title: note.title,
      content: note.content,
      folder: note.folder,
      savedAt: new Date().toISOString(),
      reason: `競合解決前 (${strategy})`
    });

    const customData =
      strategy === 'manual'
        ? {
            title: $('conflict-manual-title').value.trim() || '無題のメモ',
            content: $('conflict-manual-content').value
          }
        : {};

    const { resolvedNote, extraNote } = syncEngine.resolveConflict(
      note,
      strategy,
      customData,
      state.settings.env,
      state.settings.deviceName || state.settings.deviceId
    );

    const idx = state.notes.findIndex((n) => n.id === note.id);
    if (idx !== -1) state.notes[idx] = resolvedNote;
    await state.storage.saveNote(resolvedNote);

    if (extraNote) {
      state.notes.unshift(extraNote);
      await state.storage.saveNote(extraNote);
    }

    closeModals();
    renderAll();
    showToast('競合を解決しました。', 'success');
    scheduleCloudPushAfterEdit();
  }

  // ---- History Modal ----
  async function openHistoryModal() {
    const note = getActiveNote();
    if (!note) return;
    const revs = await state.storage.getRevisions(note.id);
    state.activeHistoryRevisions = revs;
    state.selectedRevId = null;

    const listEl = $('history-list');
    listEl.innerHTML = '';
    $('history-diff-view').innerHTML = '';
    $('btn-restore-revision').classList.add('hidden');

    if (revs.length === 0) {
      listEl.innerHTML = '<div class="help-text">まだ保存された履歴はありません。編集や同期を行うと自動的にスナップショットが記録されます。</div>';
    } else {
      for (const rev of revs) {
        const btn = document.createElement('button');
        btn.className = 'history-item';
        btn.innerHTML = `
          <div><strong>${utils.formatDate(rev.savedAt)}</strong></div>
          <div style="color:var(--text-muted); margin-top:2px;">${utils.escapeHtml(rev.reason || '保存')}</div>
        `;
        btn.addEventListener('click', () => {
          state.selectedRevId = rev.revId;
          listEl.querySelectorAll('.history-item').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          renderRevisionDiff(rev, note);
        });
        listEl.appendChild(btn);
      }
      // Auto-select latest snapshot
      listEl.firstElementChild.click();
    }

    openModal('modal-history');
  }

  function renderRevisionDiff(rev, currentNote) {
    $('history-selected-info').textContent = `${utils.formatDate(rev.savedAt)} (${rev.reason || '保存'}) との差分（緑=現在で追加 / 赤=過去から削除）`;
    $('btn-restore-revision').classList.remove('hidden');

    const ops = diff3.computeLineDiff(rev.content || '', currentNote.content || '');
    const view = $('history-diff-view');
    view.innerHTML = ops
      .map((op) => {
        const prefix = op.type === 'insert' ? '+ ' : op.type === 'delete' ? '- ' : '  ';
        return `<div class="diff-line ${op.type}">${utils.escapeHtml(prefix + op.line)}</div>`;
      })
      .join('');
  }

  async function restoreSelectedRevision() {
    const note = getActiveNote();
    const rev = state.activeHistoryRevisions.find((r) => r.revId === state.selectedRevId);
    if (!note || !rev) return;

    await state.storage.addRevision({
      revId: utils.generateId('rev'),
      noteId: note.id,
      title: note.title,
      content: note.content,
      folder: note.folder,
      savedAt: new Date().toISOString(),
      reason: '履歴復元前'
    });

    note.title = rev.title;
    note.content = rev.content;
    note.folder = rev.folder || '';
    note.tags = utils.mergeTagLists(note.tags, note.content);
    await persistNote(note, true);

    closeModals();
    renderEditor();
    showToast('選択したバージョンを復元しました。', 'success');
  }

  // ---- Settings Modal ----
  function openSettingsModal() {
    const titleEl = $('modal-settings-title');
    if (titleEl && LGMemo.APP_VERSION) {
      titleEl.textContent = `⚙ 環境・同期・アプリ設定 (v${LGMemo.APP_VERSION})`;
    }
    $('set-env-mode').value = state.settings.env;
    $('set-device-name').value = state.settings.deviceName || '';
    $('set-cloud-provider').value = (state.settings.cloud && state.settings.cloud.provider) || 'none';
    $('set-gist-token').value = (state.settings.cloud && state.settings.cloud.token) || '';
    $('set-gist-id').value = (state.settings.cloud && state.settings.cloud.gistId) || '';
    $('set-api-url').value = (state.settings.cloud && state.settings.cloud.endpointUrl) || '';
    $('set-api-token').value = (state.settings.cloud && state.settings.cloud.apiToken) || '';
    $('set-auto-sync').checked = !!(state.settings.cloud && state.settings.cloud.autoSync);
    $('set-cloud-e2ee').checked = !state.settings.cloud || state.settings.cloud.encryptCloud !== false;
    $('set-cloud-use-shared-pass').checked = !state.settings.cloud || state.settings.cloud.useSharedPassphrase !== false;
    $('set-shared-passphrase').value = state.settings.syncPassphrase || '';
    $('set-cloud-passphrase').value = (state.settings.cloud && state.settings.cloud.passphrase) || '';
    $('set-img-maxwidth').value = state.settings.imgMaxWidth || 1200;
    $('set-img-quality').value = state.settings.imgQuality || 0.78;
    $('cloud-test-result').classList.add('hidden');

    const lastErrEl = $('cloud-last-error');
    if (state.lastCloudSyncError) {
      lastErrEl.classList.remove('hidden');
      lastErrEl.textContent = `直近の同期エラー: ${state.lastCloudSyncError}`;
    } else {
      lastErrEl.classList.add('hidden');
    }

    syncSettingsVisibility();
    openModal('modal-settings');
  }

  function syncSettingsVisibility() {
    const env = $('set-env-mode').value;
    const provider = $('set-cloud-provider').value;
    const isLgwan = env === 'lgwan';
    const e2eeOn = $('set-cloud-e2ee').checked;
    const useShared = $('set-cloud-use-shared-pass').checked;

    $('cloud-disabled-notice').classList.toggle('hidden', !isLgwan);
    $('cloud-settings-fields').classList.toggle('hidden', isLgwan);
    $('config-github-gist').classList.toggle('hidden', provider !== 'github_gist');
    $('config-custom-api').classList.toggle('hidden', provider !== 'custom_api');
    $('cloud-e2ee-box').classList.toggle('hidden', provider === 'none');
    $('cloud-e2ee-pass-options').classList.toggle('hidden', !e2eeOn);
    $('cloud-shared-pass-edit-wrap').classList.toggle('hidden', !useShared);
    $('cloud-custom-pass-wrap').classList.toggle('hidden', useShared);
    $('cloud-auto-options').classList.toggle('hidden', provider === 'none');
  }

  async function saveSettingsFromModal() {
    const prevEnv = state.settings.env;
    state.settings.env = $('set-env-mode').value;
    state.settings.deviceName = $('set-device-name').value.trim() || (state.settings.env === 'lgwan' ? 'LGWAN端末' : 'インターネット端末');
    state.settings.imgMaxWidth = Math.max(400, Math.min(2400, Number($('set-img-maxwidth').value) || 1200));
    state.settings.imgQuality = Math.max(0.4, Math.min(0.95, Number($('set-img-quality').value) || 0.78));

    const useShared = $('set-cloud-use-shared-pass').checked;
    const sharedPassInput = $('set-shared-passphrase').value;
    if (useShared && sharedPassInput) {
      state.settings.syncPassphrase = sharedPassInput;
      state.settings.rememberPassphrase = true;
    }

    state.settings.cloud = {
      provider: $('set-cloud-provider').value,
      token: $('set-gist-token').value.trim(),
      gistId: cloudSync.normalizeGistId($('set-gist-id').value),
      endpointUrl: $('set-api-url').value.trim(),
      apiToken: $('set-api-token').value.trim(),
      autoSync: $('set-auto-sync').checked,
      encryptCloud: $('set-cloud-e2ee').checked,
      useSharedPassphrase: useShared,
      passphrase: $('set-cloud-passphrase').value
    };

    await state.storage.setMeta('settings', state.settings);
    applyEnvUI();
    closeModals();

    const eff = getEffectiveCloudConfig();
    if (state.settings.env === 'internet' && eff.provider !== 'none' && eff.encryptCloud && eff.effectivePassphrase.length < 4) {
      showToast('設定を保存しました。E2EE同期を開始するには4文字以上の共有パスフレーズを設定してください。', 'warn', 6000);
      return;
    }

    showToast('設定を保存しました。', 'success');

    if (canAutoCloudSync() || (prevEnv !== state.settings.env && state.settings.env === 'internet' && eff.provider !== 'none')) {
      triggerCloudSync(false);
    }
  }

  // ---- File Import / Export Helpers ----
  function downloadTextFile(text, filename, mimeType = 'text/plain;charset=utf-8') {
    const blob = new Blob([text], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function importMarkdownFiles(files) {
    let imported = 0;
    for (const file of files) {
      const text = await file.text();
      // Auto-detect if user dropped an encrypted or legacy LGWAN Sync Bundle!
      const encInfo = lgCrypto.inspectEncryptedText(text);
      if (encInfo.kind === 'single' || encInfo.kind === 'multipart' || encInfo.kind === 'plaintext_bundle') {
        openBridgeModal(text);
        if (encInfo.kind === 'plaintext_bundle' || state.settings.syncPassphrase) {
          decryptAndPreviewBridgeInput();
        } else {
          showToast('暗号化同期テキストを読み込みました。パスフレーズを入力して「復号してプレビュー」を押してください。', 'info', 4500);
        }
        return;
      }
      const fallbackTitle = file.name.replace(/\.(md|markdown|txt)$/i, '') || 'インポートしたメモ';
      const parsed = utils.parseFrontmatterMarkdown(text, fallbackTitle);
      const note = syncEngine.createEmptyNote(
        {
          title: parsed.title,
          folder: parsed.folder,
          tags: utils.mergeTagLists(parsed.tags, parsed.content),
          pinned: parsed.pinned,
          content: parsed.content
        },
        state.settings.env,
        state.settings.deviceName || state.settings.deviceId
      );
      state.notes.unshift(note);
      await state.storage.saveNote(note);
      imported++;
    }
    if (imported > 0) {
      renderAll();
      selectNote(state.notes[0].id, true);
      showToast(`${imported}件のMarkdownファイルを取り込みました。`, 'success');
      scheduleCloudPushAfterEdit();
    }
  }

  // ---- Modal Helpers ----
  function openModal(id) {
    closeModals();
    $('modal-backdrop').classList.remove('hidden');
    $(id).classList.remove('hidden');
  }

  function closeModals() {
    $('modal-backdrop').classList.add('hidden');
    document.querySelectorAll('.modal').forEach((m) => m.classList.add('hidden'));
  }

  function closeMobileSidebar() {
    $('sidebar').classList.remove('open');
  }

  // ---- Event Wiring ----
  function bindEvents() {
    // Top bar
    $('btn-toggle-sidebar').addEventListener('click', () => $('sidebar').classList.toggle('open'));
    $('btn-env-badge').addEventListener('click', openSettingsModal);
    $('btn-settings').addEventListener('click', openSettingsModal);
    $('btn-bridge-sync').addEventListener('click', openBridgeModal);
    $('btn-cloud-sync').addEventListener('click', () => triggerCloudSync(false));
    $('btn-theme').addEventListener('click', async () => {
      const next = state.settings.theme === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      await state.storage.setMeta('settings', state.settings);
    });

    // Global Search
    const searchInput = $('global-search');
    const clearSearch = $('btn-clear-search');
    const onSearchChange = utils.debounce(() => {
      state.filter.query = searchInput.value;
      clearSearch.classList.toggle('hidden', !searchInput.value);
      renderNoteList();
    }, 100);
    searchInput.addEventListener('input', onSearchChange);
    clearSearch.addEventListener('click', () => {
      searchInput.value = '';
      state.filter.query = '';
      clearSearch.classList.add('hidden');
      renderNoteList();
      searchInput.focus();
    });

    // Quick Views
    document.querySelectorAll('#quick-views .nav-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filter.view = btn.dataset.view;
        state.filter.folder = null;
        state.filter.tag = null;
        closeMobileSidebar();
        renderSidebar();
        renderNoteList();
      });
    });

    $('btn-new-folder').addEventListener('click', () => {
      const folder = prompt('新しいフォルダ名を入力してください（階層は / で区切れます。例: 業務/企画）');
      if (folder && folder.trim()) {
        createNewNote(folder.trim());
      }
    });

    // Note list header
    $('sort-select').addEventListener('change', (e) => {
      state.sortBy = e.target.value;
      renderNoteList();
    });
    $('btn-new-note').addEventListener('click', () => createNewNote());
    $('btn-empty-new').addEventListener('click', () => createNewNote());
    $('btn-empty-import').addEventListener('click', openBridgeModal);

    // Editor Header
    $('btn-back-to-list').addEventListener('click', () => {
      document.querySelector('.workspace').classList.remove('mobile-editing');
    });

    document.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        applyViewMode(btn.dataset.mode);
        await state.storage.setMeta('settings', state.settings);
      });
    });

    const titleInput = $('note-title-input');
    titleInput.addEventListener('input', () => {
      const note = getActiveNote();
      if (!note) return;
      state.localEditSeq++;
      note.title = titleInput.value;
      persistNote(note, false);
    });

    const folderInput = $('note-folder-input');
    folderInput.addEventListener('change', () => {
      const note = getActiveNote();
      if (!note) return;
      note.folder = utils.normalizeFolderPath(folderInput.value);
      folderInput.value = note.folder;
      persistNote(note, false);
    });

    const tagInput = $('note-tag-input');
    tagInput.addEventListener('compositionstart', () => {
      state.isTagComposing = true;
    });
    tagInput.addEventListener('compositionend', () => {
      state.isTagComposing = false;
    });
    tagInput.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229 || state.isTagComposing) return;
      if (e.key === 'Enter' || e.key === ',') {
        e.preventDefault();
        addTagToActiveNote(tagInput.value);
        tagInput.value = '';
      }
    });

    $('btn-pin-note').addEventListener('click', async () => {
      const note = getActiveNote();
      if (!note) return;
      note.pinned = !note.pinned;
      $('btn-pin-note').classList.toggle('active', !!note.pinned);
      await persistNote(note, false);
    });

    $('btn-history').addEventListener('click', openHistoryModal);

    $('btn-export-md').addEventListener('click', () => {
      const note = getActiveNote();
      if (!note) return;
      const md = utils.buildFrontmatterMarkdown(note);
      downloadTextFile(md, `${utils.sanitizeFilename(note.title)}.md`, 'text/markdown;charset=utf-8');
      showToast('Markdownファイルを書き出しました。', 'success');
    });

    $('btn-delete-note').addEventListener('click', async () => {
      const note = getActiveNote();
      if (!note) return;
      if (note.deletedAt) {
        if (!confirm('このメモを完全に削除しますか？（元に戻せません）')) return;
        await state.storage.deleteNotePermanently(note.id);
        state.notes = state.notes.filter((n) => n.id !== note.id);
        state.activeNoteId = null;
        renderAll();
        showToast('メモを完全に削除しました。', 'info');
      } else {
        note.deletedAt = new Date().toISOString();
        await persistNote(note, true);
        const remaining = getFilteredNotes();
        state.activeNoteId = remaining.length ? remaining[0].id : null;
        renderAll();
        showToast('メモをゴミ箱へ移動しました（同期先にも反映されます）。', 'info');
      }
    });

    $('btn-restore-note').addEventListener('click', async () => {
      const note = getActiveNote();
      if (!note) return;
      note.deletedAt = null;
      await persistNote(note, true);
      renderAll();
      showToast('メモを復元しました。', 'success');
    });

    $('btn-purge-note').addEventListener('click', async () => {
      const note = getActiveNote();
      if (!note || !confirm('このメモを完全に削除しますか？（元に戻せません）')) return;
      await state.storage.deleteNotePermanently(note.id);
      state.notes = state.notes.filter((n) => n.id !== note.id);
      state.activeNoteId = null;
      renderAll();
    });

    $('btn-open-conflict').addEventListener('click', openConflictModal);

    // Markdown Toolbar
    document.querySelectorAll('.tb-btn[data-md]').forEach((btn) => {
      btn.addEventListener('click', () => handleToolbarAction(btn.dataset.md));
    });

    $('btn-mermaid-menu').addEventListener('click', (e) => {
      e.stopPropagation();
      $('mermaid-dropdown').classList.toggle('hidden');
    });

    document.addEventListener('click', () => $('mermaid-dropdown').classList.add('hidden'));

    $('btn-insert-image').addEventListener('click', () => $('image-file-input').click());
    $('image-file-input').addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length) {
        handleImageFiles(Array.from(e.target.files));
        e.target.value = '';
      }
    });

    $('note-assets-info').addEventListener('click', async () => {
      const note = getActiveNote();
      if (!note) return;
      const unused = imageHelper.findUnusedAssetIds(note);
      if (unused.length === 0) return;
      if (!confirm(`本文から参照されていない画像が ${unused.length}枚 あります。削除してデータ容量を軽くしますか？`)) return;
      for (const id of unused) delete note.assets[id];
      updateAssetsBadge(note);
      await persistNote(note, false);
      showToast(`${unused.length}枚の未使用画像を整理しました。`, 'success');
    });

    // Markdown Textarea (IME-safe editing & Tab indentation)
    const contentInput = $('note-content-input');
    const debouncedPersistContent = utils.debounce(async () => {
      if (state.isContentComposing) return;
      const note = getActiveNote();
      if (!note) return;
      note.tags = utils.mergeTagLists(note.tags, note.content);
      renderNoteTagChips(note);
      await persistNote(note, true);
    }, 350);

    contentInput.addEventListener('compositionstart', () => {
      state.isContentComposing = true;
    });

    contentInput.addEventListener('compositionend', () => {
      state.isContentComposing = false;
      const note = getActiveNote();
      if (!note) return;
      state.localEditSeq++;
      note.content = contentInput.value;
      updateEditorStats(note);
      updateAssetsBadge(note);
      renderActivePreview();
      debouncedPersistContent();
    });

    contentInput.addEventListener('input', () => {
      const note = getActiveNote();
      if (!note) return;
      state.localEditSeq++;
      note.content = contentInput.value;
      updateEditorStats(note);
      updateAssetsBadge(note);
      renderActivePreview();
      if (!state.isContentComposing) {
        debouncedPersistContent();
      }
    });

    // Tab indentation inside Markdown editor (skip during Japanese IME composition!)
    contentInput.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229 || state.isContentComposing) {
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        insertAtCursor(contentInput, '  ', '', '');
      }
    });

    // Paste image directly into editor
    contentInput.addEventListener('paste', (e) => {
      const items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      const imageFiles = [];
      for (const item of items) {
        if (item.type && item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) imageFiles.push(f);
        }
      }
      if (imageFiles.length > 0) {
        e.preventDefault();
        handleImageFiles(imageFiles);
      }
    });

    // Preview click delegation (interactive checkboxes & image lightbox)
    $('markdown-preview').addEventListener('click', async (e) => {
      if (e.target.classList.contains('md-task-checkbox')) {
        const idx = Number(e.target.dataset.checkboxIdx);
        const note = getActiveNote();
        if (!note || isNaN(idx)) return;
        note.content = markdown.toggleTaskCheckboxInMarkdown(note.content, idx);
        $('note-content-input').value = note.content;
        renderActivePreview();
        await persistNote(note, true);
        return;
      }
      if (e.target.classList.contains('md-image')) {
        $('lightbox-img').src = e.target.src;
        $('lightbox').classList.remove('hidden');
      }
    });

    $('lightbox').addEventListener('click', () => $('lightbox').classList.add('hidden'));

    // Bridge Modal Events (Encrypted Copy-Paste + File fallback)
    $('btn-toggle-passphrase').addEventListener('click', () => {
      const input = $('bridge-passphrase');
      input.type = input.type === 'password' ? 'text' : 'password';
    });

    $('btn-gen-passphrase').addEventListener('click', async () => {
      const generated = lgCrypto.generatePassphrase();
      const input = $('bridge-passphrase');
      input.value = generated;
      input.type = 'text';
      await savePassphrasePreference(generated);
      const copied = await copyTextToClipboard(generated);
      showToast(
        copied
          ? '安全な共有パスフレーズを生成してコピーしました（相手環境にも同じ文字を設定してください）。'
          : '安全な共有パスフレーズを生成しました（相手環境にも同じ文字を設定してください）。',
        'success',
        5000
      );
    });

    const debouncedSavePass = utils.debounce(() => {
      if ($('bridge-remember-pass').checked) {
        savePassphrasePreference($('bridge-passphrase').value);
      }
    }, 250);
    $('bridge-passphrase').addEventListener('input', debouncedSavePass);

    $('bridge-remember-pass').addEventListener('change', () => {
      savePassphrasePreference($('bridge-passphrase').value);
    });

    $('btn-do-bridge-copy').addEventListener('click', () => doBridgeEncryptedCopy(false));
    $('btn-recopy-output').addEventListener('click', async () => {
      const ta = $('bridge-copy-output');
      const ok = await copyTextToClipboard(ta.value, ta);
      showToast(ok ? '暗号化テキストをクリップボードにコピーしました。' : 'テキスト枠を選択して Ctrl+C でコピーしてください。', ok ? 'success' : 'warn');
    });

    $('bridge-paste-input').addEventListener('input', updatePasteStatusUI);
    $('bridge-paste-input').addEventListener('paste', (e) => {
      const clip = e.clipboardData && e.clipboardData.getData('text');
      if (!clip) return;
      const ta = $('bridge-paste-input');
      const current = ta.value.trim();
      const clipInfo = lgCrypto.inspectEncryptedText(clip);
      if (current && clipInfo.kind === 'multipart') {
        e.preventDefault();
        ta.value = `${current}\n\n${clip.trim()}`;
        updatePasteStatusUI();
      }
    });

    $('btn-paste-clipboard').addEventListener('click', async () => {
      if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
        showToast('このブラウザではボタン貼り付けが制限されています。入力欄をクリックして Ctrl+V で貼り付けてください。', 'warn', 4500);
        $('bridge-paste-input').focus();
        return;
      }
      try {
        const clip = await navigator.clipboard.readText();
        if (!clip) {
          showToast('クリップボードが空です。', 'warn');
          return;
        }
        const ta = $('bridge-paste-input');
        const current = ta.value.trim();
        const clipInfo = lgCrypto.inspectEncryptedText(clip);
        // If pasting additional multipart chunks, append automatically!
        if (current && clipInfo.kind === 'multipart') {
          ta.value = `${current}\n\n${clip.trim()}`;
        } else {
          ta.value = clip.trim();
        }
        updatePasteStatusUI();
        const combinedInfo = lgCrypto.inspectEncryptedText(ta.value);
        if (combinedInfo.complete && $('bridge-passphrase').value) {
          decryptAndPreviewBridgeInput();
        }
      } catch {
        showToast('クリップボードの読み取りが許可されていません。入力欄で Ctrl+V で貼り付けてください。', 'warn', 4500);
        $('bridge-paste-input').focus();
      }
    });

    $('btn-clear-paste').addEventListener('click', () => {
      $('bridge-paste-input').value = '';
      $('bridge-import-preview').classList.add('hidden');
      state.pendingBridgeImport = null;
      updatePasteStatusUI();
    });

    $('btn-decrypt-preview').addEventListener('click', decryptAndPreviewBridgeInput);

    // Optional File Backup / Transfer inside Bridge Modal
    $('btn-do-bridge-file-export').addEventListener('click', () => doBridgeEncryptedCopy(true));
    $('btn-pick-bridge-file').addEventListener('click', () => $('bridge-file-input').click());
    $('bridge-file-input').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const text = await file.text();
      $('bridge-paste-input').value = text;
      updatePasteStatusUI();
      if ($('bridge-passphrase').value || lgCrypto.inspectEncryptedText(text).kind === 'plaintext_bundle') {
        decryptAndPreviewBridgeInput();
      } else {
        showToast('ファイルを読み込みました。パスフレーズを入力して「復号してプレビュー」を押してください。', 'info', 4500);
      }
      e.target.value = '';
    });

    $('btn-cancel-bridge-import').addEventListener('click', () => {
      state.pendingBridgeImport = null;
      $('bridge-import-preview').classList.add('hidden');
    });
    $('btn-apply-bridge-import').addEventListener('click', applyBridgeImport);

    // Conflict Modal Events
    $('btn-resolve-local').addEventListener('click', () => applyConflictResolution('keep_local'));
    $('btn-resolve-remote').addEventListener('click', () => applyConflictResolution('keep_remote'));
    $('btn-resolve-both').addEventListener('click', () => applyConflictResolution('keep_both'));
    $('btn-resolve-manual').addEventListener('click', () => applyConflictResolution('manual'));

    // History Modal Events
    $('btn-restore-revision').addEventListener('click', restoreSelectedRevision);

    // Settings Modal Events
    $('set-env-mode').addEventListener('change', syncSettingsVisibility);
    $('set-cloud-provider').addEventListener('change', syncSettingsVisibility);
    $('set-cloud-e2ee').addEventListener('change', syncSettingsVisibility);
    $('set-cloud-use-shared-pass').addEventListener('change', syncSettingsVisibility);
    $('btn-save-settings').addEventListener('click', saveSettingsFromModal);

    $('btn-test-cloud').addEventListener('click', async () => {
      const resultEl = $('cloud-test-result');
      resultEl.classList.remove('hidden', 'ok', 'error');
      resultEl.textContent = '接続テスト中...';
      try {
        const res = await cloudSync.testCloudConnection($('set-env-mode').value, {
          provider: $('set-cloud-provider').value,
          token: $('set-gist-token').value.trim(),
          gistId: $('set-gist-id').value.trim(),
          endpointUrl: $('set-api-url').value.trim(),
          apiToken: $('set-api-token').value.trim()
        });
        resultEl.classList.add('ok');
        resultEl.textContent = `✓ ${res.message}`;
      } catch (err) {
        resultEl.classList.add('error');
        resultEl.textContent = `✗ ${err.message}`;
      }
    });

    $('btn-import-md-files').addEventListener('click', () => $('md-file-input').click());
    $('md-file-input').addEventListener('change', async (e) => {
      if (e.target.files && e.target.files.length) {
        await importMarkdownFiles(Array.from(e.target.files));
        e.target.value = '';
        closeModals();
      }
    });

    $('btn-export-all-md').addEventListener('click', () => {
      const active = state.notes.filter((n) => !n.deletedAt);
      const combined = active.map((n) => utils.buildFrontmatterMarkdown(n)).join('\n\n<!-- ===== NEXT NOTE ===== -->\n\n');
      downloadTextFile(combined, `lgnote-all-${utils.formatFilenameTimestamp()}.md`, 'text/markdown;charset=utf-8');
      showToast(`${active.length}件のメモを1つのMarkdownに書き出しました。`, 'success');
    });

    // Modal close buttons
    document.querySelectorAll('[data-close-modal]').forEach((btn) => btn.addEventListener('click', closeModals));
    $('modal-backdrop').addEventListener('click', closeModals);

    // Global Drag & Drop (images into editor, or sync bundles / .md anywhere)
    window.addEventListener('dragenter', (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
        state.dragDepth++;
        $('drop-overlay').classList.remove('hidden');
      }
    });
    window.addEventListener('dragleave', () => {
      state.dragDepth = Math.max(0, state.dragDepth - 1);
      if (state.dragDepth === 0) $('drop-overlay').classList.add('hidden');
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      state.dragDepth = 0;
      $('drop-overlay').classList.add('hidden');
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      if (!files.length) return;

      const images = files.filter((f) => f.type && f.type.startsWith('image/'));
      const docs = files.filter((f) => !f.type || !f.type.startsWith('image/'));
      if (images.length > 0) {
        await handleImageFiles(images);
      }
      if (docs.length > 0) {
        await importMarkdownFiles(docs);
      }
    });

    // Auto-sync on window focus in Internet mode
    window.addEventListener('focus', () => {
      if (canAutoCloudSync()) {
        triggerCloudSync(true);
      }
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
      } else if (mod && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        createNewNote();
      } else if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        const note = getActiveNote();
        if (note) {
          state.storage.addRevision({
            revId: utils.generateId('rev'),
            noteId: note.id,
            title: note.title,
            content: note.content,
            folder: note.folder,
            savedAt: new Date().toISOString(),
            reason: '手動保存'
          });
          showToast('ローカル保存＆スナップショットを記録しました。', 'success');
          if (canAutoCloudSync()) triggerCloudSync(true);
        }
      } else if (e.key === 'Escape') {
        closeModals();
        $('lightbox').classList.add('hidden');
      }
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})(typeof window !== 'undefined' ? window : globalThis);

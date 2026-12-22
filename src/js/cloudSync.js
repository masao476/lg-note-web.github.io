(function (root) {
  'use strict';

  const LGMemo = (root.LGMemo = root.LGMemo || {});

  const GIST_FILENAME = 'lgwan-md-memo-cloud.json';
  const E2EE_CLOUD_FORMAT = 'lgwan-md-memo-e2ee-v1';

  function ensureInternetAllowed(env) {
    if (env !== 'internet') {
      throw new Error('LGWANモードでは外部への自動同期通信は安全のため無効化されています。');
    }
  }

  /**
   * Encodes notes for cloud storage.
   * When E2EE is enabled (default), fails closed if passphrase is missing and NEVER sends plaintext or passphrase.
   */
  async function encodeCloudPayload(notes, config, deviceId) {
    const encrypt = config.encryptCloud !== false;
    if (encrypt) {
      const passphrase = config.effectivePassphrase || config.passphrase || '';
      if (!passphrase || passphrase.length < 4) {
        throw new Error(
          'クラウド暗号化（E2EE）が有効ですが、パスフレーズが未設定です。設定画面またはLGWAN連携画面で4文字以上のパスフレーズを設定してください。'
        );
      }
      const enc = await LGMemo.syncEngine.createEncryptedSyncText(notes, passphrase, {
        sourceEnv: 'internet',
        sourceDevice: deviceId,
        mode: 'full',
        iterations: config.iterations
      });
      const wrapper = {
        format: E2EE_CLOUD_FORMAT,
        cipher: 'PBKDF2-HMAC-SHA256+ChaCha20+HMAC-SHA256',
        updatedAt: enc.envelope.payload.exportedAt,
        data: enc.armored
      };
      return {
        text: JSON.stringify(wrapper, null, 2),
        exportedAt: enc.envelope.payload.exportedAt,
        noteCount: enc.noteCount,
        encrypted: true
      };
    }

    const bundle = LGMemo.syncEngine.createSyncBundle(notes, {
      sourceEnv: 'internet',
      sourceDevice: deviceId,
      mode: 'full',
      wrapAsText: false
    });
    return {
      text: bundle.text,
      exportedAt: bundle.envelope.payload.exportedAt,
      noteCount: bundle.noteCount,
      encrypted: false
    };
  }

  /**
   * Decodes cloud storage payload (supports E2EE envelope, raw armored text, and legacy plaintext bundle).
   */
  async function decodeCloudPayload(rawText, config) {
    const trimmed = String(rawText || '').trim();
    if (!trimmed || trimmed === '{}') {
      return { exists: false, notes: [], remoteMeta: null, wasEncrypted: false };
    }

    let jsonObj = null;
    try {
      jsonObj = JSON.parse(trimmed);
    } catch {
      jsonObj = null;
    }

    const passphrase = config.effectivePassphrase || config.passphrase || '';

    // E2EE JSON envelope
    if (jsonObj && jsonObj.format === E2EE_CLOUD_FORMAT && typeof jsonObj.data === 'string') {
      if (!passphrase) {
        throw new Error(
          'クラウド上のデータは暗号化（E2EE）されています。設定画面で同じ共有パスフレーズを入力してください。'
        );
      }
      const parsed = await LGMemo.syncEngine.parseEncryptedSyncText(jsonObj.data, passphrase);
      return {
        exists: true,
        notes: parsed.payload.notes || [],
        remoteMeta: {
          exportedAt: parsed.payload.exportedAt,
          sourceDevice: parsed.payload.sourceDevice
        },
        wasEncrypted: true
      };
    }

    // Raw armored encrypted text
    if (LGMemo.crypto && LGMemo.crypto.inspectEncryptedText(trimmed).kind === 'single') {
      if (!passphrase) {
        throw new Error(
          'クラウド上のデータは暗号化（E2EE）されています。設定画面で同じ共有パスフレーズを入力してください。'
        );
      }
      const parsed = await LGMemo.syncEngine.parseEncryptedSyncText(trimmed, passphrase);
      return {
        exists: true,
        notes: parsed.payload.notes || [],
        remoteMeta: {
          exportedAt: parsed.payload.exportedAt,
          sourceDevice: parsed.payload.sourceDevice
        },
        wasEncrypted: true
      };
    }

    // Legacy plaintext bundle (automatically upgraded to E2EE on next push when E2EE is enabled)
    const parsed = LGMemo.syncEngine.parseSyncBundle(trimmed);
    return {
      exists: true,
      notes: parsed.payload.notes || [],
      remoteMeta: {
        exportedAt: parsed.payload.exportedAt,
        sourceDevice: parsed.payload.sourceDevice
      },
      wasEncrypted: false
    };
  }

  async function fetchJsonOrError(url, options) {
    let resp;
    try {
      resp = await fetch(url, options);
    } catch (err) {
      throw new Error(`ネットワーク接続に失敗しました (${err.message})`);
    }
    const text = await resp.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!resp.ok) {
      const detail = (json && (json.message || json.error)) || text.slice(0, 160) || resp.statusText;
      const err = new Error(`HTTP ${resp.status}: ${detail}`);
      err.status = resp.status;
      throw err;
    }
    return { status: resp.status, json, text };
  }

  function normalizeGistId(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    // Allow pasting full Gist URL like https://gist.github.com/user/abcdef123456...
    const urlMatch = s.match(/gist\.github\.com\/(?:[^/\s]+\/)?([0-9a-fA-F]{16,})/);
    if (urlMatch) return urlMatch[1];
    return s.replace(/^\/+|\/+$/g, '');
  }

  // ---- GitHub Private Gist Adapter ----
  const gistAdapter = {
    async testConnection(config) {
      if (!config.token) throw new Error('GitHub Personal Access Tokenを入力してください。');
      const headers = {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${config.token.trim()}`
      };
      const userRes = await fetchJsonOrError('https://api.github.com/user', { headers });
      const username = userRes.json && userRes.json.login ? userRes.json.login : '認証OK';

      const gistId = normalizeGistId(config.gistId);
      if (gistId) {
        await fetchJsonOrError(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, { headers });
        return { ok: true, message: `接続成功 (${username} / 既存Gistを確認)` };
      }
      return { ok: true, message: `認証成功 (${username} / 初回同期時に非公開Gistを自動作成します)` };
    },

    async pull(config) {
      if (!config.token) throw new Error('GitHubトークンが未設定です。');
      const gistId = normalizeGistId(config.gistId);
      if (!gistId) {
        return { exists: false, notes: [], remoteMeta: null, wasEncrypted: false };
      }
      const headers = {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${config.token.trim()}`
      };
      const res = await fetchJsonOrError(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
        headers,
        cache: 'no-store'
      });
      const files = (res.json && res.json.files) || {};
      const file = files[GIST_FILENAME] || Object.values(files)[0];
      if (!file) {
        return { exists: true, notes: [], remoteMeta: { gistId }, wasEncrypted: false };
      }
      let rawContent = file.content || '';
      if (file.truncated && file.raw_url) {
        const rawResp = await fetch(file.raw_url);
        rawContent = await rawResp.text();
      }
      if (!rawContent.trim()) {
        return { exists: true, notes: [], remoteMeta: { gistId }, wasEncrypted: false };
      }
      const decoded = await decodeCloudPayload(rawContent, config);
      return {
        ...decoded,
        remoteMeta: {
          ...(decoded.remoteMeta || {}),
          gistId
        }
      };
    },

    async push(config, notes, deviceId) {
      if (!config.token) throw new Error('GitHubトークンが未設定です。');
      const gistId = normalizeGistId(config.gistId);
      const encoded = await encodeCloudPayload(notes, config, deviceId);

      const headers = {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${config.token.trim()}`,
        'Content-Type': 'application/json'
      };

      const body = {
        description: encoded.encrypted
          ? 'LG-Note Private Sync Vault (E2EE Encrypted)'
          : 'LG-Note Private Sync Vault',
        files: {
          [GIST_FILENAME]: { content: encoded.text }
        }
      };

      if (!gistId) {
        body.public = false;
        const created = await fetchJsonOrError('https://api.github.com/gists', {
          method: 'POST',
          headers,
          body: JSON.stringify(body)
        });
        return {
          gistId: created.json.id,
          pushedAt: encoded.exportedAt,
          noteCount: encoded.noteCount,
          encrypted: encoded.encrypted
        };
      }

      const updated = await fetchJsonOrError(
        `https://api.github.com/gists/${encodeURIComponent(gistId)}`,
        {
          method: 'PATCH',
          headers,
          body: JSON.stringify(body)
        }
      );
      return {
        gistId: updated.json.id || gistId,
        pushedAt: encoded.exportedAt,
        noteCount: encoded.noteCount,
        encrypted: encoded.encrypted
      };
    }
  };

  // ---- Custom HTTP Sync API Adapter (Cloudflare Worker / Python server) ----
  const customApiAdapter = {
    async testConnection(config) {
      if (!config.endpointUrl || !config.endpointUrl.trim()) {
        throw new Error('同期APIのエンドポイントURLを入力してください。');
      }
      const headers = {};
      if (config.apiToken && config.apiToken.trim()) {
        headers.Authorization = `Bearer ${config.apiToken.trim()}`;
      }
      try {
        await fetchJsonOrError(config.endpointUrl.trim(), { method: 'GET', headers, cache: 'no-store' });
        return { ok: true, message: '同期サーバーへの接続に成功しました。' };
      } catch (err) {
        if (err.status === 404) {
          return { ok: true, message: '接続成功（初回同期時にデータを作成します）' };
        }
        throw err;
      }
    },

    async pull(config) {
      if (!config.endpointUrl || !config.endpointUrl.trim()) {
        throw new Error('同期APIのURLが未設定です。');
      }
      const headers = {};
      if (config.apiToken && config.apiToken.trim()) {
        headers.Authorization = `Bearer ${config.apiToken.trim()}`;
      }
      try {
        const res = await fetchJsonOrError(config.endpointUrl.trim(), {
          method: 'GET',
          headers,
          cache: 'no-store'
        });
        if (!res.text || !res.text.trim() || res.text.trim() === '{}') {
          return { exists: false, notes: [], remoteMeta: null, wasEncrypted: false };
        }
        return await decodeCloudPayload(res.text, config);
      } catch (err) {
        if (err.status === 404) {
          return { exists: false, notes: [], remoteMeta: null, wasEncrypted: false };
        }
        throw err;
      }
    },

    async push(config, notes, deviceId) {
      if (!config.endpointUrl || !config.endpointUrl.trim()) {
        throw new Error('同期APIのURLが未設定です。');
      }
      const encoded = await encodeCloudPayload(notes, config, deviceId);
      const headers = { 'Content-Type': 'application/json' };
      if (config.apiToken && config.apiToken.trim()) {
        headers.Authorization = `Bearer ${config.apiToken.trim()}`;
      }
      await fetchJsonOrError(config.endpointUrl.trim(), {
        method: 'PUT',
        headers,
        body: encoded.text
      });
      return {
        pushedAt: encoded.exportedAt,
        noteCount: encoded.noteCount,
        encrypted: encoded.encrypted
      };
    }
  };

  function getAdapter(provider) {
    if (provider === 'github_gist') return gistAdapter;
    if (provider === 'custom_api') return customApiAdapter;
    return null;
  }

  async function testCloudConnection(env, cloudConfig) {
    ensureInternetAllowed(env);
    const adapter = getAdapter(cloudConfig.provider);
    if (!adapter) throw new Error('同期プロバイダーが選択されていません。');
    return adapter.testConnection(cloudConfig);
  }

  /**
   * Full bidirectional Internet Cloud Sync:
   * 1) Pull remote notes
   * 2) 3-way merge with local notes
   * 3) Push merged result if local has newer/additional notes
   */
  async function syncWithCloud(env, cloudConfig, localNotes, deviceId) {
    ensureInternetAllowed(env);
    const adapter = getAdapter(cloudConfig.provider);
    if (!adapter) {
      return { skipped: true, reason: 'クラウド同期がオフです' };
    }

    const pullRes = await adapter.pull(cloudConfig);
    const remoteNotes = pullRes.notes || [];

    const analysis = LGMemo.syncEngine.analyzeSync(localNotes, remoteNotes, {
      localEnv: 'internet',
      remoteEnv: 'internet',
      remoteDevice: (pullRes.remoteMeta && pullRes.remoteMeta.sourceDevice) || 'cloud',
      channel: 'cloud'
    });

    // Build merged note map
    const noteMap = new Map();
    for (const n of localNotes) {
      noteMap.set(n.id, LGMemo.utils.deepClone(n));
    }
    const snapshots = [];
    for (const item of analysis.items) {
      if (item.previousLocal && (item.action === 'updated' || item.action === 'autoMerged' || item.action === 'conflict')) {
        snapshots.push({
          revId: LGMemo.utils.generateId('rev'),
          noteId: item.previousLocal.id,
          title: item.previousLocal.title,
          content: item.previousLocal.content,
          folder: item.previousLocal.folder,
          savedAt: new Date().toISOString(),
          reason: `クラウド同期前 (${item.action})`
        });
      }
      noteMap.set(item.mergedNote.id, item.mergedNote);
    }

    const mergedNotes = Array.from(noteMap.values());

    // Decide whether we need to push back to remote
    // Also force push if remote was legacy plaintext and E2EE is now enabled!
    const wantEncrypted = cloudConfig.encryptCloud !== false;
    const remoteMap = new Map(remoteNotes.map((n) => [n.id, n]));
    let needsPush = !pullRes.exists || (wantEncrypted && !pullRes.wasEncrypted);
    if (!needsPush) {
      if (mergedNotes.length !== remoteNotes.length) {
        needsPush = true;
      } else {
        for (const n of mergedNotes) {
          const r = remoteMap.get(n.id);
          if (!r || !LGMemo.syncEngine.noteDataEquals(n, r)) {
            needsPush = true;
            break;
          }
        }
      }
    }

    let pushRes = null;
    if (needsPush) {
      pushRes = await adapter.push(cloudConfig, mergedNotes, deviceId);
      // After successful push, advance ONLY cloudSyncBase for non-conflicted notes (preserve bridgeSyncBase!)
      for (const n of mergedNotes) {
        if (!n.conflict) {
          n.cloudSyncBase = LGMemo.syncEngine.snapshotForSyncBase(n);
        }
      }
    }

    return {
      skipped: false,
      mergedNotes,
      snapshots,
      stats: analysis.stats,
      pushed: needsPush,
      encrypted: wantEncrypted,
      newGistId: pushRes && pushRes.gistId ? pushRes.gistId : cloudConfig.gistId || '',
      syncedAt: new Date().toISOString()
    };
  }

  LGMemo.cloudSync = {
    E2EE_CLOUD_FORMAT,
    normalizeGistId,
    encodeCloudPayload,
    decodeCloudPayload,
    testCloudConnection,
    syncWithCloud
  };
})(typeof window !== 'undefined' ? window : globalThis);

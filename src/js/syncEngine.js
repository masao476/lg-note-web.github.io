(function (root) {
  'use strict';

  const LGMemo = (root.LGMemo = root.LGMemo || {});

  const BUNDLE_FORMAT = 'lgwan-md-memo-sync-v1';
  const BUNDLE_HEADER = '===== LGWAN-MD-MEMO SYNC BUNDLE v1 =====';
  const BUNDLE_FOOTER = '===== END LGWAN-MD-MEMO SYNC BUNDLE =====';

  function createEmptyNote(overrides = {}, env = 'lgwan', deviceId = 'local') {
    const now = new Date().toISOString();
    return {
      id: LGMemo.utils.generateId('note'),
      title: '新しいメモ',
      content: '',
      folder: '',
      tags: [],
      pinned: false,
      assets: {},
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      revision: 1,
      lastModifiedEnv: env,
      lastModifiedDevice: deviceId,
      syncBase: null,
      conflict: null,
      ...overrides
    };
  }

  function snapshotForSyncBase(note) {
    return {
      title: note.title || '',
      content: LGMemo.utils.normalizeLineEndings(note.content || ''),
      folder: LGMemo.utils.normalizeFolderPath(note.folder || ''),
      tags: [...(note.tags || [])].sort(),
      pinned: !!note.pinned,
      deletedAt: note.deletedAt || null,
      assetIds: Object.keys(note.assets || {}).sort(),
      revision: note.revision || 1,
      updatedAt: note.updatedAt || ''
    };
  }

  function serializeNoteForTransfer(note) {
    return {
      id: note.id,
      title: note.title || '',
      content: LGMemo.utils.normalizeLineEndings(note.content || ''),
      folder: LGMemo.utils.normalizeFolderPath(note.folder || ''),
      tags: [...(note.tags || [])].sort(),
      pinned: !!note.pinned,
      assets: LGMemo.utils.deepClone(note.assets || {}),
      createdAt: note.createdAt || new Date().toISOString(),
      updatedAt: note.updatedAt || new Date().toISOString(),
      deletedAt: note.deletedAt || null,
      revision: note.revision || 1,
      lastModifiedEnv: note.lastModifiedEnv || 'unknown',
      lastModifiedDevice: note.lastModifiedDevice || 'unknown'
    };
  }

  function noteDataEquals(a, b) {
    if (!a || !b) return false;
    if ((a.title || '') !== (b.title || '')) return false;
    if (LGMemo.utils.normalizeLineEndings(a.content || '') !== LGMemo.utils.normalizeLineEndings(b.content || '')) return false;
    if (LGMemo.utils.normalizeFolderPath(a.folder || '') !== LGMemo.utils.normalizeFolderPath(b.folder || '')) return false;
    if (!!a.pinned !== !!b.pinned) return false;
    if ((a.deletedAt || null) !== (b.deletedAt || null)) return false;

    const tagsA = [...(a.tags || [])].sort();
    const tagsB = [...(b.tags || [])].sort();
    if (tagsA.length !== tagsB.length || tagsA.some((t, idx) => t !== tagsB[idx])) return false;

    const assetsA = a.assetIds ? [...a.assetIds].sort() : Object.keys(a.assets || {}).sort();
    const assetsB = b.assetIds ? [...b.assetIds].sort() : Object.keys(b.assets || {}).sort();
    if (assetsA.length !== assetsB.length || assetsA.some((id, idx) => id !== assetsB[idx])) return false;

    return true;
  }

  function getChannelBase(note, channel = 'bridge') {
    if (!note) return null;
    if (channel === 'cloud') {
      return note.cloudSyncBase !== undefined ? note.cloudSyncBase : (note.syncBase || null);
    }
    return note.bridgeSyncBase !== undefined ? note.bridgeSyncBase : (note.syncBase || null);
  }

  function setChannelBase(note, channel, baseSnapshot) {
    if (channel === 'cloud') {
      note.cloudSyncBase = baseSnapshot;
    } else {
      note.bridgeSyncBase = baseSnapshot;
      note.syncBase = baseSnapshot;
    }
    return note;
  }

  function isNoteDirtySinceBridgeSync(note, lastBridgeExportAt) {
    const base = getChannelBase(note, 'bridge');
    if (!base) return true;
    if (!noteDataEquals(note, base)) return true;
    if (lastBridgeExportAt && note.updatedAt && note.updatedAt > lastBridgeExportAt) return true;
    return false;
  }

  function mergeAssets(baseAssetIds, localAssets = {}, remoteAssets = {}) {
    const merged = {};
    const baseSet = new Set(baseAssetIds || []);
    const allIds = new Set([...Object.keys(localAssets), ...Object.keys(remoteAssets)]);
    for (const id of allIds) {
      const inLocal = id in localAssets;
      const inRemote = id in remoteAssets;
      if (inLocal && inRemote) {
        merged[id] = localAssets[id];
      } else if (inLocal && !inRemote) {
        // Keep unless it existed in base and remote explicitly removed it
        if (!baseSet.has(id)) {
          merged[id] = localAssets[id];
        }
      } else if (!inLocal && inRemote) {
        if (!baseSet.has(id)) {
          merged[id] = remoteAssets[id];
        }
      }
    }
    return merged;
  }

  function mergeTagArrays(baseTags, localTags, remoteTags) {
    const baseSet = new Set(baseTags || []);
    const localSet = new Set(localTags || []);
    const remoteSet = new Set(remoteTags || []);
    const result = new Set();

    // Add items present in local unless remote explicitly removed from base
    for (const t of localSet) {
      if (!(baseSet.has(t) && !remoteSet.has(t))) {
        result.add(t);
      }
    }
    // Add items present in remote unless local explicitly removed from base
    for (const t of remoteSet) {
      if (!(baseSet.has(t) && !localSet.has(t))) {
        result.add(t);
      }
    }
    return Array.from(result).sort((a, b) => a.localeCompare(b, 'ja'));
  }

  /**
   * Builds a sanitization-safe UTF-8 Sync Bundle string (.txt or .json).
   */
  function createSyncBundle(notes, options = {}) {
    const {
      sourceEnv = 'lgwan',
      sourceDevice = 'device',
      mode = 'delta', // 'delta' | 'full'
      lastBridgeSyncAt = null,
      wrapAsText = true,
      excludeAssets = false,
      compact = false
    } = options;

    let selectedNotes;
    if (mode === 'full' || !lastBridgeSyncAt) {
      selectedNotes = notes.map(serializeNoteForTransfer);
    } else {
      selectedNotes = notes
        .filter((n) => isNoteDirtySinceBridgeSync(n, lastBridgeSyncAt))
        .map(serializeNoteForTransfer);
    }

    if (excludeAssets) {
      selectedNotes = selectedNotes.map((n) => ({ ...n, assets: {} }));
    }

    const payload = {
      format: BUNDLE_FORMAT,
      appVersion: LGMemo.APP_VERSION || '1.0.0',
      exportedAt: new Date().toISOString(),
      sourceEnv,
      sourceDevice,
      mode: !lastBridgeSyncAt ? 'full' : mode,
      assetsExcluded: !!excludeAssets,
      noteCount: selectedNotes.length,
      notes: selectedNotes
    };

    const canonicalPayloadJson = LGMemo.utils.normalizeLineEndings(JSON.stringify(payload, null, 2));
    const checksum = LGMemo.utils.sha256(canonicalPayloadJson);

    const envelope = {
      format: BUNDLE_FORMAT,
      checksum,
      payload
    };

    const jsonText = compact ? JSON.stringify(envelope) : JSON.stringify(envelope, null, 2);
    if (!wrapAsText) {
      return { text: jsonText, envelope, noteCount: selectedNotes.length, checksum };
    }

    const wrapped = [
      BUNDLE_HEADER,
      `# Source: ${sourceEnv.toUpperCase()} (${sourceDevice})`,
      `# ExportedAt: ${payload.exportedAt}`,
      `# Mode: ${payload.mode} / Notes: ${selectedNotes.length}`,
      `# SHA256: ${checksum}`,
      jsonText,
      BUNDLE_FOOTER
    ].join('\n');

    return { text: wrapped, envelope, noteCount: selectedNotes.length, checksum };
  }

  /**
   * Builds an encrypted, optionally compressed & chunked copy-paste sync string.
   */
  async function createEncryptedSyncText(notes, passphrase, options = {}) {
    if (!LGMemo.crypto) {
      throw new Error('暗号化モジュールが読み込まれていません。');
    }
    const bundle = createSyncBundle(notes, {
      ...options,
      wrapAsText: false,
      compact: true
    });
    const enc = await LGMemo.crypto.encryptText(bundle.text, passphrase, {
      maxChunkChars: options.maxChunkChars || 0,
      iterations: options.iterations
    });
    return {
      ...enc,
      envelope: bundle.envelope,
      noteCount: bundle.noteCount,
      checksum: bundle.checksum
    };
  }

  /**
   * Decrypts and parses an encrypted copy-paste sync string.
   */
  async function parseEncryptedSyncText(rawText, passphrase) {
    if (!LGMemo.crypto) {
      throw new Error('暗号化モジュールが読み込まれていません。');
    }
    const decrypted = await LGMemo.crypto.decryptText(rawText, passphrase);
    const parsed = parseSyncBundle(decrypted.plaintext);
    return {
      ...parsed,
      encrypted: true,
      compressed: decrypted.compressed,
      iterations: decrypted.iterations
    };
  }

  /**
   * Parses & verifies an imported LGWAN sync bundle (resilient to BOM & CRLF conversion).
   */
  function parseSyncBundle(rawText) {
    if (!rawText || typeof rawText !== 'string') {
      throw new Error('ファイルの内容が空です。');
    }
    // Remove UTF-8 BOM and normalize CRLF -> LF (sanitization gateways often normalize newlines)
    const cleaned = LGMemo.utils.normalizeLineEndings(rawText.replace(/^\uFEFF/, '')).trim();

    let jsonString = cleaned;
    if (cleaned.includes(BUNDLE_HEADER)) {
      const startBrace = cleaned.indexOf('{');
      const endBrace = cleaned.lastIndexOf('}');
      if (startBrace === -1 || endBrace === -1 || endBrace <= startBrace) {
        throw new Error('同期バンドルのJSONデータが見つかりません。無害化処理で破損した可能性があります。');
      }
      jsonString = cleaned.slice(startBrace, endBrace + 1);
    }

    let envelope;
    try {
      envelope = JSON.parse(jsonString);
    } catch (err) {
      throw new Error(`同期データのJSON解析に失敗しました: ${err.message}`);
    }

    if (!envelope || envelope.format !== BUNDLE_FORMAT || !envelope.payload || !Array.isArray(envelope.payload.notes)) {
      throw new Error('対応していない同期ファイル形式です。');
    }

    // Verify checksum over canonical LF-normalized payload
    const canonicalPayloadJson = LGMemo.utils.normalizeLineEndings(JSON.stringify(envelope.payload, null, 2));
    const computedChecksum = LGMemo.utils.sha256(canonicalPayloadJson);
    const checksumValid = !envelope.checksum || envelope.checksum === computedChecksum;

    return {
      payload: envelope.payload,
      checksumValid,
      expectedChecksum: envelope.checksum,
      computedChecksum
    };
  }

  /**
   * Analyzes incoming remote notes against local notes using true 3-way merge.
   * Does not mutate inputs.
   */
  function analyzeSync(localNotes, remoteNotes, options = {}) {
    const {
      localEnv = 'lgwan',
      remoteEnv = 'internet',
      remoteDevice = 'remote',
      assetsExcluded = false,
      channel = 'bridge' // 'bridge' | 'cloud'
    } = options;

    const localMap = new Map();
    for (const n of localNotes) {
      localMap.set(n.id, n);
    }

    const envName = (e) => (e === 'lgwan' ? 'LGWAN' : e === 'internet' ? 'インターネット' : e);
    const labels = {
      local: `ローカル (${envName(localEnv)})`,
      remote: `相手側 (${envName(remoteEnv)})`
    };

    const items = [];
    const stats = {
      added: 0,
      updated: 0,
      autoMerged: 0,
      conflict: 0,
      deleted: 0,
      unchanged: 0
    };

    for (const rawRemote of remoteNotes) {
      const local = localMap.get(rawRemote.id);
      // If sender exported in text-only lightweight mode, preserve local attached images!
      const remote =
        assetsExcluded && local && local.assets
          ? { ...rawRemote, assets: LGMemo.utils.deepClone(local.assets) }
          : rawRemote;

      // Case 1: New note from remote
      if (!local) {
        if (remote.deletedAt) {
          // Remote already deleted a note we never had — record tombstone quietly
          stats.unchanged++;
          const tomb = setChannelBase(
            {
              ...serializeNoteForTransfer(remote),
              conflict: null
            },
            channel,
            snapshotForSyncBase(remote)
          );
          items.push({
            id: remote.id,
            title: remote.title,
            action: 'tombstone_only',
            mergedNote: tomb
          });
          continue;
        }
        stats.added++;
        const newNote = setChannelBase(
          {
            ...serializeNoteForTransfer(remote),
            conflict: null
          },
          channel,
          snapshotForSyncBase(remote)
        );
        items.push({ id: remote.id, title: remote.title, action: 'added', mergedNote: newNote });
        continue;
      }

      // Case 2: Already identical data
      if (noteDataEquals(local, remote)) {
        stats.unchanged++;
        // Advance this channel's syncBase so future syncs know we're in sync
        const syncedLocal = setChannelBase(
          {
            ...LGMemo.utils.deepClone(local),
            revision: Math.max(local.revision || 1, remote.revision || 1)
          },
          channel,
          snapshotForSyncBase(local)
        );
        items.push({ id: local.id, title: local.title, action: 'unchanged', mergedNote: syncedLocal });
        continue;
      }

      const base = getChannelBase(local, channel);
      const localChanged = !base || !noteDataEquals(local, base);
      const remoteChanged = !base || !noteDataEquals(remote, base);

      // Case 3: Only local changed since last sync -> keep local!
      if (localChanged && !remoteChanged) {
        stats.unchanged++;
        const kept = setChannelBase(LGMemo.utils.deepClone(local), channel, snapshotForSyncBase(remote));
        items.push({ id: local.id, title: local.title, action: 'keep_local', mergedNote: kept });
        continue;
      }

      // Case 3b: No prior base for this channel, but BOTH sides were edited by the exact same device
      // (e.g., migrating from single syncBase or resuming after interrupted push) -> prefer newer revision without self-conflict
      if (
        !base &&
        local.lastModifiedDevice &&
        remote.lastModifiedDevice &&
        local.lastModifiedDevice === remote.lastModifiedDevice
      ) {
        const localIsNewer =
          (local.revision || 1) > (remote.revision || 1) ||
          ((local.revision || 1) === (remote.revision || 1) && (local.updatedAt || '') >= (remote.updatedAt || ''));
        if (localIsNewer) {
          stats.unchanged++;
          const kept = setChannelBase(LGMemo.utils.deepClone(local), channel, snapshotForSyncBase(remote));
          items.push({ id: local.id, title: local.title, action: 'keep_local', mergedNote: kept });
          continue;
        }
      }

      // Case 4: Only remote changed since last sync -> fast-forward!
      if (!localChanged && remoteChanged) {
        const isDeletion = !local.deletedAt && !!remote.deletedAt;
        if (isDeletion) stats.deleted++;
        else stats.updated++;

        const updatedNote = setChannelBase(
          {
            ...LGMemo.utils.deepClone(local),
            ...serializeNoteForTransfer(remote),
            revision: Math.max(local.revision || 1, remote.revision || 1),
            conflict: null
          },
          channel,
          snapshotForSyncBase(remote)
        );
        items.push({
          id: local.id,
          title: updatedNote.title,
          action: isDeletion ? 'deleted' : 'updated',
          mergedNote: updatedNote,
          previousLocal: LGMemo.utils.deepClone(local)
        });
        continue;
      }

      // Case 5: Both local AND remote changed! Perform true 3-way merge.
      const baseTitle = base ? base.title : '';
      const baseContent = base ? base.content : '';
      const baseFolder = base ? base.folder : '';
      const baseTags = base ? base.tags : [];
      const basePinned = base ? base.pinned : false;
      const baseDeletedAt = base ? base.deletedAt : null;
      const baseAssetIds = base ? base.assetIds : [];

      const fieldConflicts = [];

      // Delete vs Edit conflict
      if ((local.deletedAt || null) !== (remote.deletedAt || null)) {
        fieldConflicts.push('delete');
      }

      // Title 3-way
      let mergedTitle = local.title;
      if (local.title !== remote.title) {
        if (local.title === baseTitle) mergedTitle = remote.title;
        else if (remote.title === baseTitle) mergedTitle = local.title;
        else {
          fieldConflicts.push('title');
          mergedTitle = local.title;
        }
      }

      // Folder 3-way
      let mergedFolder = local.folder || '';
      if ((local.folder || '') !== (remote.folder || '')) {
        if ((local.folder || '') === baseFolder) mergedFolder = remote.folder || '';
        else if ((remote.folder || '') === baseFolder) mergedFolder = local.folder || '';
        else {
          fieldConflicts.push('folder');
          mergedFolder = local.folder || '';
        }
      }

      // Pinned 3-way
      let mergedPinned = !!local.pinned;
      if (!!local.pinned !== !!remote.pinned) {
        if (!!local.pinned === !!basePinned) mergedPinned = !!remote.pinned;
        else if (!!remote.pinned === !!basePinned) mergedPinned = !!local.pinned;
        else mergedPinned = true; // prefer pinned if ambiguous
      }

      // Tags & Assets 3-way set merge (conflict-free!)
      const mergedTags = mergeTagArrays(baseTags, local.tags, remote.tags);
      const mergedAssets = mergeAssets(baseAssetIds, local.assets, remote.assets);

      // Content 3-way line merge
      const contentMerge = LGMemo.diff3.merge3(baseContent, local.content, remote.content, labels);
      if (contentMerge.hasConflicts) {
        fieldConflicts.push('content');
      }

      const nextRevision = Math.max(local.revision || 1, remote.revision || 1) + 1;

      if (fieldConflicts.length === 0) {
        // Clean automatic 3-way merge!
        // Set channel base to remote (what the peer currently holds) so next push cleanly sends our merged result.
        stats.autoMerged++;
        const autoMergedNote = setChannelBase(
          {
            ...LGMemo.utils.deepClone(local),
            title: mergedTitle,
            content: contentMerge.mergedText,
            folder: mergedFolder,
            tags: LGMemo.utils.mergeTagLists(mergedTags, contentMerge.mergedText),
            pinned: mergedPinned,
            assets: mergedAssets,
            deletedAt: local.deletedAt || remote.deletedAt || null,
            updatedAt: new Date().toISOString(),
            revision: nextRevision,
            lastModifiedEnv: localEnv,
            conflict: null
          },
          channel,
          snapshotForSyncBase(remote)
        );
        items.push({
          id: local.id,
          title: autoMergedNote.title,
          action: 'autoMerged',
          mergedNote: autoMergedNote,
          previousLocal: LGMemo.utils.deepClone(local)
        });
      } else {
        // Real conflict — preserve local safely and attach full remote + merged draft for interactive resolution!
        stats.conflict++;
        const conflictedNote = {
          ...LGMemo.utils.deepClone(local),
          // If local was deleted while remote edited it, restore from trash so user sees the conflict!
          deletedAt: null,
          assets: mergedAssets,
          conflict: {
            detectedAt: new Date().toISOString(),
            channel,
            remoteEnv,
            remoteDevice,
            fieldConflicts,
            remoteNote: serializeNoteForTransfer(remote),
            baseNote: base ? LGMemo.utils.deepClone(base) : null,
            mergedDraft: contentMerge.mergedText
          }
        };
        items.push({
          id: local.id,
          title: local.title || remote.title,
          action: 'conflict',
          mergedNote: conflictedNote,
          previousLocal: LGMemo.utils.deepClone(local)
        });
      }
    }

    return { items, stats, hasChanges: items.some((i) => i.action !== 'unchanged' && i.action !== 'keep_local') };
  }

  /**
   * Resolves a conflicted note using the chosen strategy.
   * Returns { resolvedNote, extraNote (only for 'keep_both') }
   */
  function resolveConflict(note, strategy, customData = {}, env = 'lgwan', deviceId = 'local') {
    if (!note || !note.conflict) {
      return { resolvedNote: note, extraNote: null };
    }
    const remote = note.conflict.remoteNote;
    const channel = note.conflict.channel || 'bridge';
    const remoteBase = snapshotForSyncBase(remote);
    const now = new Date().toISOString();
    const nextRev = Math.max(note.revision || 1, remote.revision || 1) + 1;

    if (strategy === 'keep_local') {
      const resolved = setChannelBase(
        {
          ...LGMemo.utils.deepClone(note),
          conflict: null,
          updatedAt: now,
          revision: nextRev,
          lastModifiedEnv: env,
          lastModifiedDevice: deviceId
        },
        channel,
        remoteBase
      );
      return { resolvedNote: resolved, extraNote: null };
    }

    if (strategy === 'keep_remote') {
      const resolved = setChannelBase(
        {
          ...LGMemo.utils.deepClone(note),
          ...serializeNoteForTransfer(remote),
          conflict: null,
          updatedAt: now,
          revision: nextRev,
          lastModifiedEnv: env,
          lastModifiedDevice: deviceId
        },
        channel,
        remoteBase
      );
      return { resolvedNote: resolved, extraNote: null };
    }

    if (strategy === 'keep_both') {
      const resolved = setChannelBase(
        {
          ...LGMemo.utils.deepClone(note),
          conflict: null,
          updatedAt: now,
          revision: nextRev,
          lastModifiedEnv: env,
          lastModifiedDevice: deviceId
        },
        channel,
        remoteBase
      );

      const envSuffix = note.conflict.remoteEnv === 'lgwan' ? 'LGWAN側コピー' : 'インターネット側コピー';
      const extraNote = createEmptyNote(
        {
          title: `${remote.title || '無題'} (${envSuffix})`,
          content: remote.content || '',
          folder: remote.folder || '',
          tags: [...(remote.tags || [])],
          pinned: false,
          assets: LGMemo.utils.deepClone(remote.assets || {})
        },
        env,
        deviceId
      );
      return { resolvedNote: resolved, extraNote };
    }

    // strategy === 'manual'
    const mergedContent = LGMemo.utils.normalizeLineEndings(
      customData.content != null ? customData.content : note.conflict.mergedDraft
    );
    const mergedTitle = customData.title != null ? customData.title : note.title;
    const mergedFolder = LGMemo.utils.normalizeFolderPath(
      customData.folder != null ? customData.folder : note.folder
    );
    const mergedTags = LGMemo.utils.mergeTagLists(
      customData.tags != null ? customData.tags : mergeTagArrays([], note.tags, remote.tags),
      mergedContent
    );
    const resolved = setChannelBase(
      {
        ...LGMemo.utils.deepClone(note),
        title: mergedTitle,
        content: mergedContent,
        folder: mergedFolder,
        tags: mergedTags,
        assets: { ...(remote.assets || {}), ...(note.assets || {}) },
        conflict: null,
        deletedAt: null,
        updatedAt: now,
        revision: nextRev,
        lastModifiedEnv: env,
        lastModifiedDevice: deviceId
      },
      channel,
      remoteBase
    );
    return { resolvedNote: resolved, extraNote: null };
  }

  LGMemo.syncEngine = {
    BUNDLE_FORMAT,
    createEmptyNote,
    snapshotForSyncBase,
    getChannelBase,
    setChannelBase,
    serializeNoteForTransfer,
    noteDataEquals,
    isNoteDirtySinceBridgeSync,
    createSyncBundle,
    createEncryptedSyncText,
    parseSyncBundle,
    parseEncryptedSyncText,
    analyzeSync,
    resolveConflict
  };
})(typeof window !== 'undefined' ? window : globalThis);

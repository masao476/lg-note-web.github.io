// Automated unit tests for LG-Note core modules (run with macOS JavaScriptCore `jsc`)
const BASE = '/Users/fujiwaradaisuke/.gemini/antigravity/scratch/lgwan-md-memo';

load(`${BASE}/src/js/utils.js`);
load(`${BASE}/src/js/crypto.js`);
load(`${BASE}/src/js/diff3.js`);
load(`${BASE}/src/js/syncEngine.js`);
load(`${BASE}/src/js/cloudSync.js`);
load(`${BASE}/src/js/markdown.js`);

const { utils, crypto: lgCrypto, diff3, syncEngine, cloudSync, markdown } = globalThis.LGMemo;

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message}\n  Expected: ${JSON.stringify(expected)}\n  Actual:   ${JSON.stringify(actual)}`);
  }
}

function test(name, fn) {
  try {
    fn();
    passed++;
    print(`[PASS] ${name}`);
  } catch (err) {
    failed++;
    print(`[FAIL] ${name}\n  ${err.message || err}`);
  }
}

// 1. SHA-256 test vectors
test('Pure-JS SHA-256 matches RFC vectors and UTF-8 Japanese', () => {
  assertEqual(
    utils.sha256(''),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    'empty string SHA-256'
  );
  assertEqual(
    utils.sha256('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    '"abc" SHA-256'
  );
  const jpHash = utils.sha256('LGWAN連携メモ');
  assertEqual(jpHash.length, 64, 'Japanese UTF-8 SHA-256 length');
  assertEqual(jpHash, utils.sha256('LGWAN連携メモ'), 'Deterministic Japanese SHA-256');
});

// 2. Japanese NFKC search & inline tag extraction
test('Japanese search normalization and inline tag extraction', () => {
  assertEqual(utils.normalizeSearchText('ＬＧＷＡＮ　テスト'), 'lgwan テスト', 'NFKC normalization');
  const md = [
    '# 見出しはタグにならない',
    '本文に #業務 と #会議メモ がある。',
    '```python',
    '# コード内のコメントは除外',
    '```',
    'インライン `#除外タグ` も除外。'
  ].join('\n');
  const tags = utils.extractInlineTags(md);
  assert(tags.includes('業務'), 'extracts #業務');
  assert(tags.includes('会議メモ'), 'extracts #会議メモ');
  assert(!tags.includes('コード内のコメントは除外'), 'ignores code block comments');
  assert(!tags.includes('除外タグ'), 'ignores inline code tags');
});

// 3. Frontmatter round-trip
test('Frontmatter export and parse round-trip', () => {
  const note = syncEngine.createEmptyNote({
    title: '議事録 2026',
    folder: '業務/会議',
    tags: ['議事録', '重要'],
    pinned: true,
    content: '## 決定事項\n- 実施する'
  });
  const exported = utils.buildFrontmatterMarkdown(note);
  const parsed = utils.parseFrontmatterMarkdown(exported);
  assertEqual(parsed.title, '議事録 2026', 'title preserved');
  assertEqual(parsed.folder, '業務/会議', 'folder preserved');
  assertEqual(parsed.pinned, true, 'pinned preserved');
  assert(parsed.tags.includes('議事録') && parsed.tags.includes('重要'), 'tags preserved');
  assertEqual(parsed.content.trim(), '## 決定事項\n- 実施する', 'content preserved');
});

// 4. Interactive task checkbox toggle
test('Task checkbox toggling skips code fences', () => {
  const md = [
    '- [ ] タスク1',
    '```md',
    '- [ ] コードブロック内のダミー',
    '```',
    '- [x] タスク2'
  ].join('\n');
  const toggled0 = markdown.toggleTaskCheckboxInMarkdown(md, 0);
  assert(toggled0.includes('- [x] タスク1'), 'toggles first checkbox');
  assert(toggled0.includes('- [ ] コードブロック内のダミー'), 'does not touch code fence');
  const toggled1 = markdown.toggleTaskCheckboxInMarkdown(toggled0, 1);
  assert(toggled1.includes('- [ ] タスク2'), 'toggles second real checkbox');
});

// 5. Diff3 non-overlapping auto-merge
test('diff3 automatically merges non-overlapping edits', () => {
  const base = 'line 1\nline 2\nline 3\nline 4\nline 5';
  const local = 'line 1 (LGWAN編集)\nline 2\nline 3\nline 4\nline 5';
  const remote = 'line 1\nline 2\nline 3\nline 4\nline 5 (ネット編集)';
  const res = diff3.merge3(base, local, remote);
  assertEqual(res.hasConflicts, false, 'should have zero conflicts');
  assertEqual(
    res.mergedText,
    'line 1 (LGWAN編集)\nline 2\nline 3\nline 4\nline 5 (ネット編集)',
    'both edits preserved'
  );
});

// 6. Diff3 overlapping conflict detection
test('diff3 detects overlapping edits on the same line', () => {
  const base = 'タイトル\n本文A\n末尾';
  const local = 'タイトル\n本文LGWAN\n末尾';
  const remote = 'タイトル\n本文NET\n末尾';
  const res = diff3.merge3(base, local, remote, { local: 'LGWAN', remote: 'NET' });
  assertEqual(res.hasConflicts, true, 'conflict detected');
  assertEqual(res.conflictCount, 1, '1 conflict hunk');
  assert(res.mergedText.includes('<<<<<<< LGWAN'), 'has local marker');
  assert(res.mergedText.includes('本文LGWAN'), 'has local line');
  assert(res.mergedText.includes('本文NET'), 'has remote line');
  assert(res.mergedText.includes('>>>>>>> NET'), 'has remote marker');
});

// 7. LGWAN Sanitization resilience (BOM + CRLF conversion) & tamper detection
test('LGWAN Sync Bundle survives BOM + CRLF conversion and detects tampering', () => {
  const note = syncEngine.createEmptyNote({
    title: '無害化テスト',
    content: '1行目\n2行目\n3行目'
  });
  const bundle = syncEngine.createSyncBundle([note], {
    sourceEnv: 'lgwan',
    sourceDevice: 'LGWAN-PC-01',
    mode: 'full',
    wrapAsText: true
  });

  // Simulate sanitization gateway adding BOM and converting LF to Windows CRLF
  const sanitizedText = '\uFEFF' + bundle.text.replace(/\n/g, '\r\n');
  const parsed = syncEngine.parseSyncBundle(sanitizedText);
  assertEqual(parsed.checksumValid, true, 'checksum still valid after BOM + CRLF conversion');
  assertEqual(parsed.payload.notes.length, 1, '1 note parsed');
  assertEqual(parsed.payload.notes[0].title, '無害化テスト', 'Japanese title preserved');

  // Simulate data tampering
  const tampered = sanitizedText.replace('無害化テスト', '改ざんテスト');
  const parsedTampered = syncEngine.parseSyncBundle(tampered);
  assertEqual(parsedTampered.checksumValid, false, 'tampering detected via checksum mismatch');
});

// 8. Delta Export only exports modified notes
test('Delta export selects only notes modified since last bridge sync', () => {
  const oldTime = '2026-12-10T09:00:00.000Z';
  const syncTime = '2026-12-15T09:00:00.000Z';
  const newTime = '2026-12-18T09:00:00.000Z';

  const cleanNote = syncEngine.createEmptyNote({ title: '変更なし', updatedAt: oldTime });
  cleanNote.syncBase = syncEngine.snapshotForSyncBase(cleanNote);

  const dirtyNote = syncEngine.createEmptyNote({ title: '変更あり', content: '更新後', updatedAt: newTime });
  dirtyNote.syncBase = { ...syncEngine.snapshotForSyncBase(dirtyNote), content: '更新前' };

  const delta = syncEngine.createSyncBundle([cleanNote, dirtyNote], {
    mode: 'delta',
    lastBridgeSyncAt: syncTime
  });
  assertEqual(delta.noteCount, 1, 'only 1 dirty note exported');
  assertEqual(delta.envelope.payload.notes[0].title, '変更あり', 'exported the dirty note');

  const full = syncEngine.createSyncBundle([cleanNote, dirtyNote], {
    mode: 'full',
    lastBridgeSyncAt: syncTime
  });
  assertEqual(full.noteCount, 2, 'full export includes all notes');
});

// 9. End-to-end 3-way sync analysis & conflict resolution strategies
test('Full LGWAN <-> Internet sync analysis (add, update, autoMerge, delete, conflict)', () => {
  const baseNoteAuto = syncEngine.createEmptyNote({
    id: 'note_auto',
    title: '共同編集メモ',
    content: '行1\n行2\n行3\n行4',
    tags: ['共通']
  });
  baseNoteAuto.syncBase = syncEngine.snapshotForSyncBase(baseNoteAuto);

  // Local LGWAN edits line 1 & adds #LGWAN
  const localAuto = {
    ...utils.deepClone(baseNoteAuto),
    content: '行1-LGWAN\n行2\n行3\n行4',
    tags: ['共通', 'LGWAN'],
    revision: 2
  };
  // Remote Internet edits line 4 & adds #ネット
  const remoteAuto = {
    ...syncEngine.serializeNoteForTransfer(baseNoteAuto),
    content: '行1\n行2\n行3\n行4-NET',
    tags: ['共通', 'ネット'],
    revision: 2
  };

  // Conflicting note
  const baseConflict = syncEngine.createEmptyNote({ id: 'note_conf', title: '競合メモ', content: '元の行' });
  baseConflict.syncBase = syncEngine.snapshotForSyncBase(baseConflict);
  const localConflict = { ...utils.deepClone(baseConflict), content: 'LGWANの行', revision: 2 };
  const remoteConflict = { ...syncEngine.serializeNoteForTransfer(baseConflict), content: 'ネットの行', revision: 2 };

  // Deleted remotely
  const baseDel = syncEngine.createEmptyNote({ id: 'note_del', title: '削除予定', content: 'abc' });
  baseDel.syncBase = syncEngine.snapshotForSyncBase(baseDel);
  const remoteDel = { ...syncEngine.serializeNoteForTransfer(baseDel), deletedAt: '2026-12-18T01:00:00.000Z', revision: 2 };

  // Brand new remote note
  const remoteNew = syncEngine.serializeNoteForTransfer(syncEngine.createEmptyNote({ id: 'note_new', title: 'スマホ新規' }));

  const analysis = syncEngine.analyzeSync(
    [localAuto, localConflict, baseDel],
    [remoteAuto, remoteConflict, remoteDel, remoteNew],
    { localEnv: 'lgwan', remoteEnv: 'internet' }
  );

  assertEqual(analysis.stats.added, 1, '1 added');
  assertEqual(analysis.stats.autoMerged, 1, '1 autoMerged');
  assertEqual(analysis.stats.conflict, 1, '1 conflict');
  assertEqual(analysis.stats.deleted, 1, '1 deleted');

  const autoItem = analysis.items.find((i) => i.id === 'note_auto');
  assertEqual(autoItem.mergedNote.content, '行1-LGWAN\n行2\n行3\n行4-NET', 'autoMerged content');
  assert(autoItem.mergedNote.tags.includes('LGWAN') && autoItem.mergedNote.tags.includes('ネット'), 'merged tags');

  const confItem = analysis.items.find((i) => i.id === 'note_conf');
  assert(confItem.mergedNote.conflict !== null, 'conflict metadata attached');

  // Test keep_both conflict resolution
  const bothRes = syncEngine.resolveConflict(confItem.mergedNote, 'keep_both', {}, 'lgwan', 'LG-PC');
  assertEqual(bothRes.resolvedNote.conflict, null, 'conflict cleared');
  assertEqual(bothRes.resolvedNote.content, 'LGWANの行', 'kept local');
  assert(bothRes.extraNote !== null && bothRes.extraNote.content === 'ネットの行', 'duplicated remote safely');

  // Test manual conflict resolution
  const manualRes = syncEngine.resolveConflict(
    confItem.mergedNote,
    'manual',
    { title: '統合済み', content: 'LGWANの行 + ネットの行' },
    'lgwan',
    'LG-PC'
  );
  assertEqual(manualRes.resolvedNote.conflict, null, 'manual conflict cleared');
  assertEqual(manualRes.resolvedNote.content, 'LGWANの行 + ネットの行', 'manual content saved');
});

// 10. LGWAN security gate blocks cloud sync completely
test('LGWAN mode strictly refuses any cloud sync call', () => {
  let rejected = false;
  cloudSync
    .syncWithCloud('lgwan', { provider: 'github_gist', token: 'dummy' }, [], 'dev1')
    .catch((err) => {
      rejected = String(err.message).includes('LGWANモード');
    });
  // Drain microtask queue in jsc
  if (typeof drainMicrotasks === 'function') drainMicrotasks();
  assert(rejected, 'cloudSync rejected in LGWAN mode');
});

function runAsync(promise) {
  let settled = false;
  let value;
  let error;
  promise.then(
    (v) => {
      settled = true;
      value = v;
    },
    (e) => {
      settled = true;
      error = e;
    }
  );
  if (typeof drainMicrotasks === 'function') drainMicrotasks();
  assert(settled, 'async promise settled synchronously via microtasks');
  if (error) throw error;
  return value;
}

function asciiBytes(str) {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i);
  return out;
}

// 11. Official RFC 4231 (HMAC-SHA256), PBKDF2-HMAC-SHA256, and RFC 8439 (ChaCha20) test vectors
test('RFC 4231 HMAC-SHA256, PBKDF2-SHA256, and RFC 8439 ChaCha20 test vectors', () => {
  // RFC 4231 Case 2
  const hmac = lgCrypto.hmacSha256(asciiBytes('Jefe'), asciiBytes('what do ya want for nothing?'));
  assertEqual(
    lgCrypto.bytesToHex(hmac),
    '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    'RFC 4231 HMAC-SHA256 vector'
  );

  // PBKDF2-HMAC-SHA256 vectors (c=1, c=2)
  const dk1 = lgCrypto.pbkdf2Sha256Pure(asciiBytes('password'), asciiBytes('salt'), 1, 32);
  assertEqual(
    lgCrypto.bytesToHex(dk1),
    '120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b',
    'PBKDF2-HMAC-SHA256 c=1'
  );
  const dk2 = lgCrypto.pbkdf2Sha256Pure(asciiBytes('password'), asciiBytes('salt'), 2, 32);
  assertEqual(
    lgCrypto.bytesToHex(dk2),
    'ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43',
    'PBKDF2-HMAC-SHA256 c=2'
  );

  // RFC 8439 Section 2.4.2 ChaCha20 encryption test vector
  const key = lgCrypto.hexToBytes('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f');
  const nonce = lgCrypto.hexToBytes('000000000000004a00000000');
  const pt = asciiBytes(
    "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it."
  );
  const ct = lgCrypto.chacha20Xor(key, 1, nonce, pt);
  assertEqual(
    lgCrypto.bytesToHex(ct),
    '6e2e359a2568f98041ba0728dd0d6981e97e7aec1d4360c20a27afccfd9fae0bf91b65c5524733ab8f593dabcd62b3571639d624e65152ab8f530c359f0861d807ca0dbf500d6a6156a38e088a22b65e52bc514d16ccf806818ce91ab77937365af90bbf74a35be6b40b8eedf2785e42874d',
    'RFC 8439 Section 2.4.2 ChaCha20 vector'
  );
});

// 12. Encrypted Copy-Paste Sync round-trip, semantic randomness, wrong password & tamper detection
test('Encrypted copy-paste sync round-trip, wrong password, tampering & truncation detection', () => {
  const note = syncEngine.createEmptyNote({
    title: '極秘議事録メモ',
    folder: '庁内/会議',
    tags: ['重要', '暗号化'],
    content: '# 議事録\n```mermaid\nflowchart LR\n  A[起案] --> B[決裁]\n```'
  });

  const enc1 = runAsync(
    syncEngine.createEncryptedSyncText([note], 'MySecretPass-2026', {
      sourceEnv: 'lgwan',
      sourceDevice: 'LG-PC',
      mode: 'full',
      iterations: 2000
    })
  );
  const enc2 = runAsync(
    syncEngine.createEncryptedSyncText([note], 'MySecretPass-2026', {
      sourceEnv: 'lgwan',
      sourceDevice: 'LG-PC',
      mode: 'full',
      iterations: 2000
    })
  );

  assert(enc1.armored.includes('-----BEGIN LGNOTE SYNC-----'), 'has armor header');
  assert(enc1.armored.includes('-----END LGNOTE SYNC-----'), 'has armor footer');
  assert(!enc1.armored.includes('極秘議事録メモ'), 'plaintext is hidden');
  assert(enc1.armored !== enc2.armored, 'unique salt/nonce produces distinct ciphertext every time');

  // Decrypt with correct passphrase
  const parsed = runAsync(syncEngine.parseEncryptedSyncText(enc1.armored, 'MySecretPass-2026'));
  assertEqual(parsed.encrypted, true, 'marked as encrypted');
  assertEqual(parsed.checksumValid, true, 'checksum valid');
  assertEqual(parsed.payload.notes[0].title, '極秘議事録メモ', 'Japanese title decrypted cleanly');

  // Wrong passphrase fails
  let wrongFailed = false;
  try {
    runAsync(syncEngine.parseEncryptedSyncText(enc1.armored, 'WrongPass-0000'));
  } catch (e) {
    wrongFailed = String(e.message).includes('パスフレーズ');
  }
  assert(wrongFailed, 'wrong passphrase rejected');

  // 1-char tamper in base64 payload fails HMAC authentication
  const lines = enc1.armored.split('\n');
  lines[1] = (lines[1][0] === 'A' ? 'B' : 'A') + lines[1].slice(1);
  let tamperFailed = false;
  try {
    runAsync(syncEngine.parseEncryptedSyncText(lines.join('\n'), 'MySecretPass-2026'));
  } catch (e) {
    tamperFailed = true;
  }
  assert(tamperFailed, '1-char ciphertext tamper rejected by HMAC-SHA256');

  // Truncated clipboard paste detected
  const truncated = enc1.armored.slice(0, enc1.armored.length - 40);
  assertEqual(lgCrypto.inspectEncryptedText(truncated).kind, 'truncated', 'truncation detected');
});

// 13. Multi-part VDI clipboard chunking & out-of-order reassembly
test('Multi-part VDI chunking detects missing parts and reassembles out-of-order pastes', () => {
  const bigNote = syncEngine.createEmptyNote({
    title: '長文メモテスト',
    content: 'あいうえおかきくけこ会議メモのサンプル本文です。\n'.repeat(60)
  });

  const enc = runAsync(
    syncEngine.createEncryptedSyncText([bigNote], 'VDI-Pass-9999', {
      sourceEnv: 'lgwan',
      mode: 'full',
      maxChunkChars: 700,
      iterations: 2000
    })
  );
  assert(enc.chunks.length >= 2, `split into multiple chunks (got ${enc.chunks.length})`);

  // Only first chunk pasted -> incomplete
  const partialInfo = lgCrypto.inspectEncryptedText(enc.chunks[0]);
  assertEqual(partialInfo.kind, 'multipart', 'detected multipart');
  assertEqual(partialInfo.complete, false, 'incomplete with only 1 chunk');
  assert(partialInfo.missing.includes(2), 'reports missing part 2');

  // All chunks pasted in REVERSE order -> still reassembles and decrypts cleanly!
  const reversedPaste = [...enc.chunks].reverse().join('\n\n');
  const fullInfo = lgCrypto.inspectEncryptedText(reversedPaste);
  assertEqual(fullInfo.complete, true, 'complete after all chunks pasted');

  const decrypted = runAsync(syncEngine.parseEncryptedSyncText(reversedPaste, 'VDI-Pass-9999'));
  assertEqual(decrypted.payload.notes[0].title, '長文メモテスト', 'reassembled & decrypted accurately');
});

// 14. Lightweight text-only copy-paste (excludeAssets) preserves local images on receiver
test('excludeAssets text-only sync updates text without wiping receiver images', () => {
  const localNote = syncEngine.createEmptyNote({
    id: 'note_with_img',
    title: '図入りメモ',
    content: '![図](asset:img_01)\n元の本文',
    assets: { img_01: { id: 'img_01', dataUrl: 'data:image/webp;base64,AAA', size: 100 } }
  });
  localNote.syncBase = syncEngine.snapshotForSyncBase(localNote);

  const remoteEdited = {
    ...utils.deepClone(localNote),
    content: '![図](asset:img_01)\n相手側で追記した本文',
    revision: 2
  };

  const enc = runAsync(
    syncEngine.createEncryptedSyncText([remoteEdited], 'ImgPass-1234', {
      sourceEnv: 'internet',
      mode: 'full',
      excludeAssets: true,
      iterations: 2000
    })
  );
  const parsed = runAsync(syncEngine.parseEncryptedSyncText(enc.armored, 'ImgPass-1234'));
  assertEqual(parsed.payload.assetsExcluded, true, 'payload flags assetsExcluded');
  assertEqual(Object.keys(parsed.payload.notes[0].assets).length, 0, 'transfer payload stripped image bytes');

  const analysis = syncEngine.analyzeSync([localNote], parsed.payload.notes, {
    localEnv: 'lgwan',
    remoteEnv: 'internet',
    assetsExcluded: parsed.payload.assetsExcluded
  });
  assertEqual(analysis.stats.updated, 1, 'text update applied');
  assert(
    analysis.items[0].mergedNote.assets && analysis.items[0].mergedNote.assets.img_01,
    'local attached image preserved intact!'
  );
});

// 15. Cloud Sync E2EE (GitHub Gist / Custom API): never leaks plaintext or passphrase, fail-closed
test('Cloud E2EE encrypts remote payload, omits passphrase, fails closed, and decodes cleanly', () => {
  const secretPass = 'Cloud-Only-Passphrase-9876';
  const note = syncEngine.createEmptyNote({
    title: 'クラウド極秘メモ',
    content: 'これはGitHub Gist上に平文で出てはいけない本文です。'
  });

  // Fail-closed: E2EE enabled with no passphrase MUST throw (never silently send plaintext!)
  let failClosed = false;
  try {
    runAsync(
      cloudSync.encodeCloudPayload([note], { encryptCloud: true, effectivePassphrase: '' }, 'Net-PC')
    );
  } catch (err) {
    failClosed = String(err.message).includes('パスフレーズ');
  }
  assert(failClosed, 'E2EE fails closed when passphrase is missing');

  // Encrypt for cloud upload
  const encoded = runAsync(
    cloudSync.encodeCloudPayload(
      [note],
      { encryptCloud: true, effectivePassphrase: secretPass, iterations: 2000 },
      'Net-PC'
    )
  );
  assertEqual(encoded.encrypted, true, 'marked as encrypted');
  assert(!encoded.text.includes('クラウド極秘メモ'), 'title is NOT in cloud payload');
  assert(!encoded.text.includes('平文で出てはいけない'), 'content is NOT in cloud payload');
  assert(!encoded.text.includes(secretPass), 'passphrase is NEVER stored in cloud payload');

  const wrapper = JSON.parse(encoded.text);
  assertEqual(wrapper.format, cloudSync.E2EE_CLOUD_FORMAT, 'uses E2EE cloud JSON envelope');

  // Decode with correct passphrase
  const decoded = runAsync(
    cloudSync.decodeCloudPayload(encoded.text, { encryptCloud: true, effectivePassphrase: secretPass })
  );
  assertEqual(decoded.wasEncrypted, true, 'detected as encrypted');
  assertEqual(decoded.notes.length, 1, 'decoded 1 note');
  assertEqual(decoded.notes[0].title, 'クラウド極秘メモ', 'decrypted title matches');

  // Wrong passphrase fails on cloud pull
  let wrongCloudPassFailed = false;
  try {
    runAsync(
      cloudSync.decodeCloudPayload(encoded.text, { encryptCloud: true, effectivePassphrase: 'WrongPass-0000' })
    );
  } catch {
    wrongCloudPassFailed = true;
  }
  assert(wrongCloudPassFailed, 'wrong passphrase rejected on cloud pull');

  // Legacy plaintext bundle still readable (so existing users upgrade cleanly on next push)
  const legacyPlain = syncEngine.createSyncBundle([note], { wrapAsText: false, mode: 'full' }).text;
  const decodedLegacy = runAsync(
    cloudSync.decodeCloudPayload(legacyPlain, { encryptCloud: true, effectivePassphrase: secretPass })
  );
  assertEqual(decodedLegacy.wasEncrypted, false, 'legacy plaintext flagged for E2EE upgrade');
  assertEqual(decodedLegacy.notes[0].title, 'クラウド極秘メモ', 'legacy plaintext parsed');
});

// 16. Direct copy-paste from GitHub Gist JSON (full JSON or escaped \n snippet) & Gist URL normalization
test('Direct paste of GitHub Gist JSON or escaped \\n snippet decrypts cleanly, and Gist URL normalizes', () => {
  const secretPass = 'Gist-Paste-Pass-5555';
  const note = syncEngine.createEmptyNote({ title: 'Gist直接貼付テスト', content: '本文OK' });
  const encoded = runAsync(
    cloudSync.encodeCloudPayload(
      [note],
      { encryptCloud: true, effectivePassphrase: secretPass, iterations: 2000 },
      'Net-PC'
    )
  );

  // Case A: User copies entire lgwan-md-memo-cloud.json from GitHub Gist and pastes into bridge paste box
  const fromFullJson = runAsync(syncEngine.parseEncryptedSyncText(encoded.text, secretPass));
  assertEqual(fromFullJson.payload.notes[0].title, 'Gist直接貼付テスト', 'full Gist JSON pasted directly works');

  // Case B: User copies only the JSON-escaped "data" value containing literal \n characters
  const escapedSnippetMatch = encoded.text.match(/"data":\s*("-----BEGIN LGNOTE SYNC-----[\s\S]*?-----END LGNOTE SYNC-----")/);
  assert(!!escapedSnippetMatch, 'found JSON-escaped data string in Gist JSON');
  const fromEscapedSnippet = runAsync(syncEngine.parseEncryptedSyncText(escapedSnippetMatch[1], secretPass));
  assertEqual(fromEscapedSnippet.payload.notes[0].title, 'Gist直接貼付テスト', 'escaped \\n snippet pasted directly works');

  // Case C: Full Gist URL normalized to bare hex ID
  assertEqual(
    cloudSync.normalizeGistId('https://gist.github.com/octocat/aa5a315d61ae9438b18d'),
    'aa5a315d61ae9438b18d',
    'extracts Gist ID from full URL'
  );
  assertEqual(cloudSync.normalizeGistId('  aa5a315d61ae9438b18d  '), 'aa5a315d61ae9438b18d', 'trims raw Gist ID');
});

// 17. Continuous editing during in-flight cloud push MUST NOT self-conflict on next sync
test('Continuous typing while cloud push is in flight causes zero self-conflicts', () => {
  const note = syncEngine.createEmptyNote({ id: 'n_live', title: '編集中', content: 'A' }, 'internet', 'Net-PC');
  note.cloudSyncBase = syncEngine.snapshotForSyncBase(note);

  // User types "B" -> Sync 1 snapshots "AB" and pushes "AB" to Gist
  const pushedVersion = { ...utils.deepClone(note), content: 'AB', revision: 2 };
  const gistAfterPush = syncEngine.serializeNoteForTransfer(pushedVersion);
  const pushedCloudBase = syncEngine.snapshotForSyncBase(pushedVersion);

  // Meanwhile user kept typing "C", and app preserves live note WHILE adopting pushedCloudBase
  const liveNote = {
    ...utils.deepClone(note),
    content: 'ABC',
    revision: 3,
    cloudSyncBase: pushedCloudBase
  };

  // Sync 2 pulls Gist ("AB") against liveNote ("ABC")
  const sync2 = syncEngine.analyzeSync([liveNote], [gistAfterPush], {
    localEnv: 'internet',
    remoteEnv: 'internet',
    channel: 'cloud'
  });
  assertEqual(sync2.stats.conflict, 0, 'zero conflicts');
  assertEqual(sync2.items[0].action, 'keep_local', 'keeps newer local ABC to push next');
  assertEqual(sync2.items[0].mergedNote.content, 'ABC', 'ABC preserved');
});

// 18. Resolving a conflict must not re-conflict or roll back on the very next cloud sync
test('Resolving conflict sets channel base to remote so next sync cleanly pushes resolved note', () => {
  const base = syncEngine.createEmptyNote({ id: 'n_res', title: '議事録', content: '元テキスト' }, 'internet', 'PC-A');
  base.cloudSyncBase = syncEngine.snapshotForSyncBase(base);

  const local = { ...utils.deepClone(base), content: 'PC-Aの編集', revision: 2 };
  const remote = { ...syncEngine.serializeNoteForTransfer(base), content: 'PC-Bの編集', revision: 2, lastModifiedDevice: 'PC-B' };

  const first = syncEngine.analyzeSync([local], [remote], { localEnv: 'internet', remoteEnv: 'internet', channel: 'cloud' });
  assertEqual(first.stats.conflict, 1, 'initial real conflict detected');

  // User resolves with keep_local
  const { resolvedNote } = syncEngine.resolveConflict(first.items[0].mergedNote, 'keep_local', {}, 'internet', 'PC-A');
  assertEqual(resolvedNote.conflict, null, 'conflict cleared');

  // Next sync runs while Gist STILL has remote ("PC-Bの編集")
  const next = syncEngine.analyzeSync([resolvedNote], [remote], { localEnv: 'internet', remoteEnv: 'internet', channel: 'cloud' });
  assertEqual(next.stats.conflict, 0, 'NO re-conflict');
  assertEqual(next.items[0].action, 'keep_local', 'keeps resolved local instead of rolling back to remote');
  assertEqual(next.items[0].mergedNote.content, 'PC-Aの編集', 'resolved content preserved for push');
});

// 19. Dual-channel isolation: LGWAN bridge import must not corrupt Cloud syncBase
test('Importing LGWAN changes preserves cloudSyncBase so cloud auto-sync pushes without conflict', () => {
  const note = syncEngine.createEmptyNote({ id: 'n_dual', title: '連携メモ', content: '初期版' }, 'internet', 'Work-Net');
  const initSnap = syncEngine.snapshotForSyncBase(note);
  note.cloudSyncBase = initSnap;
  note.bridgeSyncBase = initSnap;
  const gistOld = syncEngine.serializeNoteForTransfer(note);

  // LGWAN edits note and sends via copy-paste bridge
  const fromLgwan = {
    ...syncEngine.serializeNoteForTransfer(note),
    content: 'LGWANで更新した版',
    revision: 2,
    lastModifiedEnv: 'lgwan',
    lastModifiedDevice: 'LG-PC'
  };
  const bridgeAnalysis = syncEngine.analyzeSync([note], [fromLgwan], {
    localEnv: 'internet',
    remoteEnv: 'lgwan',
    channel: 'bridge'
  });
  assertEqual(bridgeAnalysis.stats.updated, 1, 'LGWAN update applied');
  const afterBridge = bridgeAnalysis.items[0].mergedNote;
  assertEqual(afterBridge.content, 'LGWANで更新した版', 'content updated from LGWAN');

  // Immediately after, Internet PC auto-syncs with Gist (which still has '初期版')
  const cloudAnalysis = syncEngine.analyzeSync([afterBridge], [gistOld], {
    localEnv: 'internet',
    remoteEnv: 'internet',
    channel: 'cloud'
  });
  assertEqual(cloudAnalysis.stats.conflict, 0, 'zero cloud conflicts after LGWAN import');
  assertEqual(cloudAnalysis.items[0].action, 'keep_local', 'keeps LGWAN update to push to Gist');
  assertEqual(cloudAnalysis.items[0].mergedNote.content, 'LGWANで更新した版', 'NOT overwritten back to old Gist version');
});

print(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  throw new Error(`${failed} test(s) failed`);
}

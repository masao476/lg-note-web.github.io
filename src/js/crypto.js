(function (root) {
  'use strict';

  const LGMemo = (root.LGMemo = root.LGMemo || {});

  const MAGIC = [0x4c, 0x47, 0x4e, 0x31]; // "LGN1"
  const HEADER_LEN = 36; // 4 magic + 1 flags + 3 iterK + 16 salt + 12 nonce
  const TAG_LEN = 32; // HMAC-SHA256
  const DEFAULT_ITERATIONS = 60000;

  const ARMOR_BEGIN = '-----BEGIN LGNOTE SYNC-----';
  const ARMOR_END = '-----END LGNOTE SYNC-----';
  const PART_HEADER_RE = /-----BEGIN LGNOTE SYNC PART (\d+)\/(\d+) ID:([0-9a-fA-F]+)-----([\s\S]*?)-----END LGNOTE SYNC PART \1\/\2 ID:\3-----/g;

  const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  function utf8Encode(str) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str);
    }
    const bytes = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c < 0x80) bytes.push(c);
      else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else if ((c & 0xfc00) === 0xd800 && i + 1 < str.length && (str.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
        c = 0x10000 + ((c & 0x3ff) << 10) + (str.charCodeAt(++i) & 0x3ff);
        bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      } else {
        bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return new Uint8Array(bytes);
  }

  function utf8Decode(bytes) {
    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    }
    let out = '';
    let i = 0;
    while (i < bytes.length) {
      const c = bytes[i++];
      if (c < 0x80) {
        out += String.fromCharCode(c);
      } else if ((c & 0xe0) === 0xc0) {
        out += String.fromCharCode(((c & 0x1f) << 6) | (bytes[i++] & 0x3f));
      } else if ((c & 0xf0) === 0xe0) {
        out += String.fromCharCode(((c & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f));
      } else {
        const cp =
          (((c & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f)) -
          0x10000;
        out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
      }
    }
    return out;
  }

  function bytesToHex(bytes) {
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  }

  function hexToBytes(hex) {
    const clean = hex.replace(/\s+/g, '');
    const out = new Uint8Array(clean.length / 2);
    for (let i = 0; i < out.length; i++) {
      out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }

  const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const B64_LOOKUP = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_CHARS.length; i++) B64_LOOKUP[B64_CHARS.charCodeAt(i)] = i;

  function bytesToBase64(bytes) {
    let out = '';
    const len = bytes.length;
    for (let i = 0; i < len; i += 3) {
      const a = bytes[i];
      const b = i + 1 < len ? bytes[i + 1] : 0;
      const c = i + 2 < len ? bytes[i + 2] : 0;
      const triplet = (a << 16) | (b << 8) | c;
      out += B64_CHARS[(triplet >> 18) & 63];
      out += B64_CHARS[(triplet >> 12) & 63];
      out += i + 1 < len ? B64_CHARS[(triplet >> 6) & 63] : '=';
      out += i + 2 < len ? B64_CHARS[triplet & 63] : '=';
    }
    return out;
  }

  function base64ToBytes(b64) {
    const clean = b64.replace(/\s+/g, '');
    if (!clean || clean.length % 4 !== 0) {
      throw new Error('Base64データの長さが不正です（コピー時に途中で切れた可能性があります）。');
    }
    let pad = 0;
    if (clean.endsWith('==')) pad = 2;
    else if (clean.endsWith('=')) pad = 1;
    const outLen = (clean.length / 4) * 3 - pad;
    const out = new Uint8Array(outLen);
    let o = 0;
    for (let i = 0; i < clean.length; i += 4) {
      const c0 = clean.charCodeAt(i);
      const c1 = clean.charCodeAt(i + 1);
      const c2 = clean.charCodeAt(i + 2);
      const c3 = clean.charCodeAt(i + 3);
      const v0 = c0 < 128 ? B64_LOOKUP[c0] : -1;
      const v1 = c1 < 128 ? B64_LOOKUP[c1] : -1;
      const v2 = c2 === 61 ? 0 : c2 < 128 ? B64_LOOKUP[c2] : -1;
      const v3 = c3 === 61 ? 0 : c3 < 128 ? B64_LOOKUP[c3] : -1;
      if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
        throw new Error('暗号化テキストに不正な文字が含まれています。');
      }
      const triplet = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
      if (o < outLen) out[o++] = (triplet >> 16) & 0xff;
      if (o < outLen) out[o++] = (triplet >> 8) & 0xff;
      if (o < outLen) out[o++] = triplet & 0xff;
    }
    return out;
  }

  function randomBytes(length) {
    const buf = new Uint8Array(length);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      crypto.getRandomValues(buf);
    } else {
      for (let i = 0; i < length; i++) {
        buf[i] = (Math.random() * 256) | 0;
      }
    }
    return buf;
  }

  // ---- Pure-JS SHA-256 on Uint8Array ----
  const _shaW = new Uint32Array(64);
  function sha256Bytes(data) {
    const len = data.length;
    const bitLen = len * 8;
    const paddedLen = (((len + 9 + 63) >> 6) << 6);
    const buf = new Uint8Array(paddedLen);
    buf.set(data, 0);
    buf[len] = 0x80;
    const hiBits = Math.floor(bitLen / 0x100000000);
    const loBits = bitLen >>> 0;
    buf[paddedLen - 8] = (hiBits >>> 24) & 0xff;
    buf[paddedLen - 7] = (hiBits >>> 16) & 0xff;
    buf[paddedLen - 6] = (hiBits >>> 8) & 0xff;
    buf[paddedLen - 5] = hiBits & 0xff;
    buf[paddedLen - 4] = (loBits >>> 24) & 0xff;
    buf[paddedLen - 3] = (loBits >>> 16) & 0xff;
    buf[paddedLen - 2] = (loBits >>> 8) & 0xff;
    buf[paddedLen - 1] = loBits & 0xff;

    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const W = _shaW;
    const K = SHA256_K;

    for (let offset = 0; offset < paddedLen; offset += 64) {
      for (let i = 0; i < 16; i++) {
        const j = offset + (i << 2);
        W[i] = ((buf[j] << 24) | (buf[j + 1] << 16) | (buf[j + 2] << 8) | buf[j + 3]) >>> 0;
      }
      for (let i = 16; i < 64; i++) {
        const w15 = W[i - 15];
        const w2 = W[i - 2];
        const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
        const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }

      let a = h0, b = h1, c = h2, d = h3;
      let e = h4, f = h5, g = h6, h = h7;

      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;

        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }

      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }

    const out = new Uint8Array(32);
    const H = [h0, h1, h2, h3, h4, h5, h6, h7];
    for (let i = 0; i < 8; i++) {
      out[i * 4] = (H[i] >>> 24) & 0xff;
      out[i * 4 + 1] = (H[i] >>> 16) & 0xff;
      out[i * 4 + 2] = (H[i] >>> 8) & 0xff;
      out[i * 4 + 3] = H[i] & 0xff;
    }
    return out;
  }

  // ---- HMAC-SHA256 (RFC 2104 / RFC 4231) ----
  function hmacSha256(keyBytes, dataBytes) {
    const k = keyBytes.length > 64 ? sha256Bytes(keyBytes) : keyBytes;
    const inner = new Uint8Array(64 + dataBytes.length);
    const outer = new Uint8Array(64 + 32);
    for (let i = 0; i < 64; i++) {
      const kb = i < k.length ? k[i] : 0;
      inner[i] = kb ^ 0x36;
      outer[i] = kb ^ 0x5c;
    }
    inner.set(dataBytes, 64);
    outer.set(sha256Bytes(inner), 64);
    return sha256Bytes(outer);
  }

  // ---- PBKDF2-HMAC-SHA256 (RFC 2898 / RFC 6070) ----
  function pbkdf2Sha256Pure(passwordBytes, saltBytes, iterations, dkLen) {
    const k = passwordBytes.length > 64 ? sha256Bytes(passwordBytes) : passwordBytes;
    const ipad = new Uint8Array(64);
    const opad = new Uint8Array(64);
    for (let i = 0; i < 64; i++) {
      const kb = i < k.length ? k[i] : 0;
      ipad[i] = kb ^ 0x36;
      opad[i] = kb ^ 0x5c;
    }

    const outerBuf = new Uint8Array(96);
    outerBuf.set(opad, 0);
    const innerFixed = new Uint8Array(96);
    innerFixed.set(ipad, 0);

    const blocks = Math.ceil(dkLen / 32);
    const dk = new Uint8Array(blocks * 32);

    for (let blockIdx = 1; blockIdx <= blocks; blockIdx++) {
      const initInner = new Uint8Array(64 + saltBytes.length + 4);
      initInner.set(ipad, 0);
      initInner.set(saltBytes, 64);
      initInner[64 + saltBytes.length] = (blockIdx >>> 24) & 0xff;
      initInner[64 + saltBytes.length + 1] = (blockIdx >>> 16) & 0xff;
      initInner[64 + saltBytes.length + 2] = (blockIdx >>> 8) & 0xff;
      initInner[64 + saltBytes.length + 3] = blockIdx & 0xff;

      outerBuf.set(sha256Bytes(initInner), 64);
      let u = sha256Bytes(outerBuf);
      const t = new Uint8Array(u);

      for (let iter = 1; iter < iterations; iter++) {
        innerFixed.set(u, 64);
        outerBuf.set(sha256Bytes(innerFixed), 64);
        u = sha256Bytes(outerBuf);
        for (let j = 0; j < 32; j++) t[j] ^= u[j];
      }

      dk.set(t, (blockIdx - 1) * 32);
    }

    return dk.subarray(0, dkLen);
  }

  async function pbkdf2Sha256(passwordBytes, saltBytes, iterations, dkLen) {
    // Use native WebCrypto PBKDF2 when available (HTTPS/localhost), otherwise identical pure-JS
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.deriveBits === 'function') {
      try {
        const keyMaterial = await crypto.subtle.importKey('raw', passwordBytes, 'PBKDF2', false, ['deriveBits']);
        const bits = await crypto.subtle.deriveBits(
          { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
          keyMaterial,
          dkLen * 8
        );
        return new Uint8Array(bits);
      } catch {
        // Fall back transparently to pure JS (e.g., restricted file:// context)
      }
    }
    return pbkdf2Sha256Pure(passwordBytes, saltBytes, iterations, dkLen);
  }

  // ---- ChaCha20 (RFC 8439 Section 2.3 & 2.4) ----
  function readU32LE(bytes, offset) {
    return (
      bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)
    ) >>> 0;
  }

  function rotl32(v, n) {
    return ((v << n) | (v >>> (32 - n))) >>> 0;
  }

  function chacha20Block(key32, counter, nonce12) {
    const state = new Uint32Array(16);
    state[0] = 0x61707865;
    state[1] = 0x3320646e;
    state[2] = 0x79622d32;
    state[3] = 0x6b206574;
    for (let i = 0; i < 8; i++) state[4 + i] = readU32LE(key32, i * 4);
    state[12] = counter >>> 0;
    state[13] = readU32LE(nonce12, 0);
    state[14] = readU32LE(nonce12, 4);
    state[15] = readU32LE(nonce12, 8);

    const w = new Uint32Array(state);
    const qr = (a, b, c, d) => {
      w[a] = (w[a] + w[b]) >>> 0; w[d] = rotl32(w[d] ^ w[a], 16);
      w[c] = (w[c] + w[d]) >>> 0; w[b] = rotl32(w[b] ^ w[c], 12);
      w[a] = (w[a] + w[b]) >>> 0; w[d] = rotl32(w[d] ^ w[a], 8);
      w[c] = (w[c] + w[d]) >>> 0; w[b] = rotl32(w[b] ^ w[c], 7);
    };

    for (let r = 0; r < 10; r++) {
      // Column rounds
      qr(0, 4, 8, 12);
      qr(1, 5, 9, 13);
      qr(2, 6, 10, 14);
      qr(3, 7, 11, 15);
      // Diagonal rounds
      qr(0, 5, 10, 15);
      qr(1, 6, 11, 12);
      qr(2, 7, 8, 13);
      qr(3, 4, 9, 14);
    }

    const out = new Uint8Array(64);
    for (let i = 0; i < 16; i++) {
      const val = (w[i] + state[i]) >>> 0;
      out[i * 4] = val & 0xff;
      out[i * 4 + 1] = (val >>> 8) & 0xff;
      out[i * 4 + 2] = (val >>> 16) & 0xff;
      out[i * 4 + 3] = (val >>> 24) & 0xff;
    }
    return out;
  }

  function chacha20Xor(key32, initialCounter, nonce12, dataBytes) {
    const out = new Uint8Array(dataBytes.length);
    let counter = initialCounter >>> 0;
    for (let offset = 0; offset < dataBytes.length; offset += 64) {
      const ks = chacha20Block(key32, counter, nonce12);
      counter = (counter + 1) >>> 0;
      const chunkLen = Math.min(64, dataBytes.length - offset);
      for (let i = 0; i < chunkLen; i++) {
        out[offset + i] = dataBytes[offset + i] ^ ks[i];
      }
    }
    return out;
  }

  function constantTimeEqual(a, b) {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
      diff |= a[i] ^ b[i];
    }
    return diff === 0;
  }

  // ---- Optional Deflate-Raw Compression (native browser stream with transparent fallback) ----
  async function tryCompress(bytes) {
    if (typeof CompressionStream === 'undefined' || typeof Response === 'undefined' || typeof Blob === 'undefined' || bytes.length < 128) {
      return { bytes, compressed: false };
    }
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
      const buf = await new Response(stream).arrayBuffer();
      const merged = new Uint8Array(buf);
      if (merged.length >= bytes.length) {
        return { bytes, compressed: false };
      }
      return { bytes: merged, compressed: true };
    } catch {
      return { bytes, compressed: false };
    }
  }

  async function tryDecompress(bytes) {
    if (typeof DecompressionStream === 'undefined' || typeof Response === 'undefined' || typeof Blob === 'undefined') {
      throw new Error('このブラウザは圧縮データの展開（DecompressionStream）に対応していません。');
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }

  function wrapLines(str, width = 76) {
    const lines = [];
    for (let i = 0; i < str.length; i += width) {
      lines.push(str.slice(i, i + width));
    }
    return lines.join('\n');
  }

  /**
   * Encrypts a UTF-8 plaintext string with passphrase using:
   *   PBKDF2-HMAC-SHA256 + ChaCha20 (RFC 8439) + HMAC-SHA256 (Encrypt-then-MAC)
   * Returns { armored, chunks, transferId, charLength, compressed, rawBytes, encryptedBytes }
   */
  async function encryptText(plaintext, passphrase, options = {}) {
    if (!passphrase || passphrase.length < 4) {
      throw new Error('パスフレーズは4文字以上で入力してください。');
    }
    const iterations = options.iterations || DEFAULT_ITERATIONS;
    const maxChunkChars = options.maxChunkChars || 0; // 0 = single block
    const rawUtf8 = utf8Encode(String(plaintext));
    const { bytes: payloadBytes, compressed } =
      options.compress === false ? { bytes: rawUtf8, compressed: false } : await tryCompress(rawUtf8);

    const salt = randomBytes(16);
    const nonce = randomBytes(12);
    const passBytes = utf8Encode(passphrase);

    const dk = await pbkdf2Sha256(passBytes, salt, iterations, 64);
    const encKey = dk.subarray(0, 32);
    const macKey = dk.subarray(32, 64);

    const iterK = Math.max(1, Math.min(0xffffff, Math.round(iterations / 1000)));
    const header = new Uint8Array(HEADER_LEN);
    header.set(MAGIC, 0);
    header[4] = compressed ? 1 : 0;
    header[5] = (iterK >>> 16) & 0xff;
    header[6] = (iterK >>> 8) & 0xff;
    header[7] = iterK & 0xff;
    header.set(salt, 8);
    header.set(nonce, 24);

    const ciphertext = chacha20Xor(encKey, 1, nonce, payloadBytes);

    const macInput = new Uint8Array(HEADER_LEN + ciphertext.length);
    macInput.set(header, 0);
    macInput.set(ciphertext, HEADER_LEN);
    const tag = hmacSha256(macKey, macInput);

    const packet = new Uint8Array(HEADER_LEN + ciphertext.length + TAG_LEN);
    packet.set(macInput, 0);
    packet.set(tag, HEADER_LEN + ciphertext.length);

    const b64 = bytesToBase64(packet);
    const transferId = bytesToHex(tag.subarray(0, 4));
    const armored = `${ARMOR_BEGIN}\n${wrapLines(b64, 76)}\n${ARMOR_END}`;

    let chunks = [armored];
    if (maxChunkChars > 0 && armored.length > maxChunkChars) {
      const overhead = 140;
      const bodyLimit = Math.max(400, maxChunkChars - overhead);
      const rawParts = [];
      for (let i = 0; i < b64.length; i += bodyLimit) {
        rawParts.push(b64.slice(i, i + bodyLimit));
      }
      const total = rawParts.length;
      chunks = rawParts.map(
        (part, idx) =>
          `-----BEGIN LGNOTE SYNC PART ${idx + 1}/${total} ID:${transferId}-----\n${wrapLines(part, 76)}\n-----END LGNOTE SYNC PART ${idx + 1}/${total} ID:${transferId}-----`
      );
    }

    return {
      armored,
      chunks,
      transferId,
      charLength: armored.length,
      compressed,
      rawBytes: rawUtf8.length,
      encryptedBytes: packet.length
    };
  }

  /**
   * Inspects pasted text to detect single encrypted block, Gist E2EE JSON, or multi-part chunks.
   */
  function inspectEncryptedText(rawText) {
    let text = LGMemo.utils.normalizeLineEndings(String(rawText || '')).trim();
    if (!text) return { kind: 'empty' };

    // Auto-unwrap if user pasted full Gist E2EE JSON (lgwan-md-memo-e2ee-v1)
    if (text.startsWith('{') && text.endsWith('}')) {
      try {
        const obj = JSON.parse(text);
        if (obj && obj.format === 'lgwan-md-memo-e2ee-v1' && typeof obj.data === 'string') {
          text = LGMemo.utils.normalizeLineEndings(obj.data).trim();
        }
      } catch {
        // Not valid JSON, continue raw inspection
      }
    }

    // Handle JSON-escaped newlines (\n / \r\n) when user copied the "data" value directly from GitHub Gist!
    if (text.includes('-----BEGIN LGNOTE SYNC') && /\\[rn]/.test(text)) {
      text = text.replace(/\\r\\n|\\n|\\r/g, '\n');
    }

    // Check for multi-part chunks first
    const parts = new Map();
    let totalExpected = 0;
    let transferId = null;
    let idMismatch = false;
    PART_HEADER_RE.lastIndex = 0;
    let m;
    while ((m = PART_HEADER_RE.exec(text)) !== null) {
      const idx = Number(m[1]);
      const total = Number(m[2]);
      const id = m[3].toLowerCase();
      const body = m[4].replace(/\s+/g, '');
      if (transferId === null) {
        transferId = id;
        totalExpected = total;
      } else if (transferId !== id || totalExpected !== total) {
        idMismatch = true;
      }
      parts.set(idx, body);
    }

    if (parts.size > 0) {
      const missing = [];
      for (let i = 1; i <= totalExpected; i++) {
        if (!parts.has(i)) missing.push(i);
      }
      let combinedB64 = '';
      if (missing.length === 0 && !idMismatch) {
        for (let i = 1; i <= totalExpected; i++) combinedB64 += parts.get(i);
      }
      return {
        kind: 'multipart',
        transferId,
        receivedCount: parts.size,
        totalExpected,
        missing,
        idMismatch,
        complete: missing.length === 0 && !idMismatch,
        base64: combinedB64
      };
    }

    // Check for single armored block
    const beginIdx = text.indexOf(ARMOR_BEGIN);
    const endIdx = text.indexOf(ARMOR_END);
    if (beginIdx !== -1 && endIdx !== -1 && endIdx > beginIdx) {
      const b64 = text.slice(beginIdx + ARMOR_BEGIN.length, endIdx).replace(/\s+/g, '');
      return { kind: 'single', complete: true, base64: b64 };
    }
    if (beginIdx !== -1 && endIdx === -1) {
      return { kind: 'truncated', complete: false };
    }

    // Check if it looks like a legacy plaintext bundle
    if (text.includes('LGWAN-MD-MEMO SYNC BUNDLE') || text.includes('"lgwan-md-memo-sync-v1"')) {
      return { kind: 'plaintext_bundle', complete: true };
    }

    return { kind: 'unknown', complete: false };
  }

  /**
   * Decrypts armored (single or reassembled multi-part) encrypted sync text.
   */
  async function decryptText(rawText, passphrase) {
    if (!passphrase) {
      throw new Error('復号用のパスフレーズを入力してください。');
    }
    const info = inspectEncryptedText(rawText);
    if (info.kind === 'truncated') {
      throw new Error('暗号化テキストの末尾（-----END LGNOTE SYNC-----）が見つかりません。コピー時に途中で切れた可能性があります。');
    }
    if (info.kind === 'multipart') {
      if (info.idMismatch) {
        throw new Error('異なる同期セッションの分割テキストが混在しています。入力欄をクリアして貼り付け直してください。');
      }
      if (!info.complete) {
        throw new Error(`分割テキストが不足しています（残りパート: ${info.missing.join(', ')} / 全${info.totalExpected}パート）。`);
      }
    }
    if (!info.base64) {
      throw new Error('LG-Noteの暗号化同期テキスト（-----BEGIN LGNOTE SYNC-----）が見つかりません。');
    }

    const packet = base64ToBytes(info.base64);
    if (packet.length < HEADER_LEN + TAG_LEN + 1) {
      throw new Error('暗号化データが短すぎるか破損しています。');
    }

    // Verify magic
    for (let i = 0; i < 4; i++) {
      if (packet[i] !== MAGIC[i]) {
        throw new Error('対応していない暗号化バージョン、または不正なデータです。');
      }
    }

    const flags = packet[4];
    const compressed = (flags & 1) === 1;
    const iterK = (packet[5] << 16) | (packet[6] << 8) | packet[7];
    const iterations = Math.max(1000, iterK * 1000);
    const salt = packet.subarray(8, 24);
    const nonce = packet.subarray(24, 36);
    const macInput = packet.subarray(0, packet.length - TAG_LEN);
    const ciphertext = packet.subarray(HEADER_LEN, packet.length - TAG_LEN);
    const expectedTag = packet.subarray(packet.length - TAG_LEN);

    const passBytes = utf8Encode(passphrase);
    const dk = await pbkdf2Sha256(passBytes, salt, iterations, 64);
    const encKey = dk.subarray(0, 32);
    const macKey = dk.subarray(32, 64);

    const actualTag = hmacSha256(macKey, macInput);
    if (!constantTimeEqual(actualTag, expectedTag)) {
      throw new Error('復号に失敗しました。パスフレーズが違うか、テキストの一部が欠落・改変されています。');
    }

    const decryptedBytes = chacha20Xor(encKey, 1, nonce, ciphertext);
    const plainBytes = compressed ? await tryDecompress(decryptedBytes) : decryptedBytes;

    return {
      plaintext: utf8Decode(plainBytes),
      compressed,
      iterations
    };
  }

  /**
   * Generates a strong, human-readable random passphrase (no ambiguous 0/O/1/I/l).
   */
  function generatePassphrase(groups = 4, groupLen = 5) {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const total = groups * groupLen;
    const rnd = randomBytes(total);
    const parts = [];
    for (let g = 0; g < groups; g++) {
      let seg = '';
      for (let i = 0; i < groupLen; i++) {
        seg += alphabet[rnd[g * groupLen + i] % alphabet.length];
      }
      parts.push(seg);
    }
    return parts.join('-');
  }

  LGMemo.crypto = {
    DEFAULT_ITERATIONS,
    ARMOR_BEGIN,
    ARMOR_END,
    sha256Bytes,
    hmacSha256,
    pbkdf2Sha256Pure,
    pbkdf2Sha256,
    chacha20Xor,
    bytesToHex,
    hexToBytes,
    bytesToBase64,
    base64ToBytes,
    encryptText,
    decryptText,
    inspectEncryptedText,
    generatePassphrase
  };
})(typeof window !== 'undefined' ? window : globalThis);

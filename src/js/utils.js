(function (root) {
  'use strict';

  const LGMemo = (root.LGMemo = root.LGMemo || {});
  LGMemo.APP_VERSION = '1.0.0';

  function generateId(prefix = '') {
    let hex = '';
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const parts = [];
      for (let i = 0; i < 16; i++) {
        parts.push(bytes[i].toString(16).padStart(2, '0'));
      }
      hex = `${parts.slice(0, 4).join('')}-${parts.slice(4, 6).join('')}-${parts.slice(6, 8).join('')}-${parts.slice(8, 10).join('')}-${parts.slice(10, 16).join('')}`;
    } else {
      hex = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        const v = c === 'x' ? r : (r & 0x3) | 0x8;
        return v.toString(16);
      });
    }
    return prefix ? `${prefix}_${hex}` : hex;
  }

  // Pure-JS UTF-8 SHA-256 (works reliably on file:// and restricted LGWAN browsers)
  function sha256(message) {
    const str = String(message == null ? '' : message);
    const bytes = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c < 0x80) {
        bytes.push(c);
      } else if (c < 0x800) {
        bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      } else if ((c & 0xfc00) === 0xd800 && i + 1 < str.length && (str.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
        c = 0x10000 + ((c & 0x3ff) << 10) + (str.charCodeAt(++i) & 0x3ff);
        bytes.push(
          0xf0 | (c >> 18),
          0x80 | ((c >> 12) & 0x3f),
          0x80 | ((c >> 6) & 0x3f),
          0x80 | (c & 0x3f)
        );
      } else {
        bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }

    const K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];

    const H = [
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
    ];

    const bitLen = bytes.length * 8;
    bytes.push(0x80);
    while ((bytes.length % 64) !== 56) {
      bytes.push(0);
    }
    const hiBits = Math.floor(bitLen / 0x100000000);
    const loBits = bitLen >>> 0;
    bytes.push(
      (hiBits >>> 24) & 0xff, (hiBits >>> 16) & 0xff, (hiBits >>> 8) & 0xff, hiBits & 0xff,
      (loBits >>> 24) & 0xff, (loBits >>> 16) & 0xff, (loBits >>> 8) & 0xff, loBits & 0xff
    );

    const W = new Array(64);
    const rotr = (n, x) => (x >>> n) | (x << (32 - n));

    for (let offset = 0; offset < bytes.length; offset += 64) {
      for (let i = 0; i < 16; i++) {
        const j = offset + i * 4;
        W[i] = ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
      }
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(7, W[i - 15]) ^ rotr(18, W[i - 15]) ^ (W[i - 15] >>> 3);
        const s1 = rotr(17, W[i - 2]) ^ rotr(19, W[i - 2]) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }

      let a = H[0], b = H[1], c = H[2], d = H[3];
      let e = H[4], f = H[5], g = H[6], h = H[7];

      for (let i = 0; i < 64; i++) {
        const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
        const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;

        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }

      H[0] = (H[0] + a) >>> 0;
      H[1] = (H[1] + b) >>> 0;
      H[2] = (H[2] + c) >>> 0;
      H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0;
      H[5] = (H[5] + f) >>> 0;
      H[6] = (H[6] + g) >>> 0;
      H[7] = (H[7] + h) >>> 0;
    }

    return H.map((v) => v.toString(16).padStart(8, '0')).join('');
  }

  function normalizeLineEndings(text) {
    return String(text == null ? '' : text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  }

  function normalizeSearchText(text) {
    const s = String(text == null ? '' : text);
    return (s.normalize ? s.normalize('NFKC') : s).toLowerCase().trim();
  }

  function escapeHtml(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function deepClone(obj) {
    return obj == null ? obj : JSON.parse(JSON.stringify(obj));
  }

  function debounce(fn, waitMs) {
    let timer = null;
    const wrapped = function (...args) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        fn.apply(this, args);
      }, waitMs);
    };
    wrapped.cancel = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    return wrapped;
  }

  function formatDate(iso) {
    if (!iso) return '-';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function formatFilenameTimestamp(date = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  }

  function formatRelativeTime(iso) {
    if (!iso) return '未同期';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '-';
    const diffSec = Math.floor((Date.now() - d.getTime()) / 1000);
    if (diffSec < 10) return 'たった今';
    if (diffSec < 60) return `${diffSec}秒前`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}分前`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}時間前`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 7) return `${diffDay}日前`;
    return formatDate(iso);
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let idx = 0;
    let val = bytes;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return `${val >= 10 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
  }

  function extractInlineTags(markdown) {
    const text = normalizeLineEndings(markdown);
    // Strip fenced code blocks and inline code so #comments don't become tags
    const stripped = text
      .replace(/```[\s\S]*?```/g, '')
      .replace(/~~~[\s\S]*?~~~/g, '')
      .replace(/`[^`\n]+`/g, '');
    const tags = new Set();
    const regex = /(?:^|[\s\u3000(（[【])#([A-Za-z0-9_\-\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF\u3400-\u4DBF]{1,32})/g;
    let m;
    while ((m = regex.exec(stripped)) !== null) {
      const candidate = m[1];
      if (!/^\d+$/.test(candidate)) {
        tags.add(candidate);
      }
    }
    return Array.from(tags);
  }

  function mergeTagLists(explicitTags, markdown) {
    const set = new Set();
    (explicitTags || []).forEach((t) => {
      const clean = String(t || '').trim().replace(/^#/, '');
      if (clean) set.add(clean);
    });
    extractInlineTags(markdown).forEach((t) => set.add(t));
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'ja'));
  }

  function normalizeFolderPath(folder) {
    return String(folder || '')
      .replace(/\\/g, '/')
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean)
      .join('/');
  }

  function buildFrontmatterMarkdown(note) {
    const lines = ['---'];
    lines.push(`title: "${String(note.title || '無題のメモ').replace(/"/g, '\\"')}"`);
    if (note.folder) {
      lines.push(`folder: "${String(note.folder).replace(/"/g, '\\"')}"`);
    }
    if (note.tags && note.tags.length > 0) {
      lines.push(`tags: [${note.tags.map((t) => `"${String(t).replace(/"/g, '\\"')}"`).join(', ')}]`);
    }
    if (note.pinned) {
      lines.push('pinned: true');
    }
    lines.push(`createdAt: "${note.createdAt || ''}"`);
    lines.push(`updatedAt: "${note.updatedAt || ''}"`);
    lines.push('---', '');

    let body = normalizeLineEndings(note.content || '');
    // Replace asset: references with data URLs when exporting standalone .md
    if (note.assets) {
      body = body.replace(/!\[([^\]]*)\]\(asset:([^)]+)\)/g, (match, alt, assetId) => {
        const asset = note.assets[assetId];
        return asset && asset.dataUrl ? `![${alt}](${asset.dataUrl})` : match;
      });
    }
    return lines.join('\n') + body;
  }

  function parseFrontmatterMarkdown(rawText, fallbackTitle = 'インポートしたメモ') {
    const text = normalizeLineEndings(rawText);
    const result = {
      title: fallbackTitle,
      folder: '',
      tags: [],
      pinned: false,
      content: text
    };
    const fmMatch = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
    if (fmMatch) {
      const fmBlock = fmMatch[1];
      result.content = fmMatch[2];
      fmBlock.split('\n').forEach((line) => {
        const idx = line.indexOf(':');
        if (idx === -1) return;
        const key = line.slice(0, idx).trim();
        let val = line.slice(idx + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1).replace(/\\"/g, '"');
        }
        if (key === 'title' && val) result.title = val;
        if (key === 'folder') result.folder = normalizeFolderPath(val);
        if (key === 'pinned') result.pinned = val === 'true';
        if (key === 'tags') {
          if (val.startsWith('[') && val.endsWith(']')) {
            result.tags = val
              .slice(1, -1)
              .split(',')
              .map((s) => s.trim().replace(/^["']|["']$/g, '').replace(/^#/, ''))
              .filter(Boolean);
          } else if (val) {
            result.tags = val.split(',').map((s) => s.trim().replace(/^#/, '')).filter(Boolean);
          }
        }
      });
    } else {
      const headingMatch = text.match(/^#\s+(.+)$/m);
      if (headingMatch) {
        result.title = headingMatch[1].trim();
      }
    }
    return result;
  }

  function sanitizeFilename(name) {
    return String(name || 'memo')
      .replace(/[\\/:*?"<>|]/g, '_')
      .replace(/\s+/g, '_')
      .slice(0, 80) || 'memo';
  }

  LGMemo.utils = {
    generateId,
    sha256,
    normalizeLineEndings,
    normalizeSearchText,
    escapeHtml,
    deepClone,
    debounce,
    formatDate,
    formatFilenameTimestamp,
    formatRelativeTime,
    formatBytes,
    extractInlineTags,
    mergeTagLists,
    normalizeFolderPath,
    buildFrontmatterMarkdown,
    parseFrontmatterMarkdown,
    sanitizeFilename
  };
})(typeof window !== 'undefined' ? window : globalThis);

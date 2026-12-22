(function (root) {
  'use strict';

  const LGMemo = (root.LGMemo = root.LGMemo || {});

  function splitLines(text) {
    const normalized = LGMemo.utils.normalizeLineEndings(text || '');
    if (normalized === '') return [];
    return normalized.split('\n');
  }

  /**
   * Computes LCS-based line diff between array A and array B.
   * Returns operations: { type: 'equal' | 'delete' | 'insert', aStart, aEnd, bStart, bEnd, lines }
   */
  function computeLineDiff(oldText, newText) {
    const a = splitLines(oldText);
    const b = splitLines(newText);

    // Trim common prefix and suffix for speed on large notes
    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
      prefix++;
    }
    let suffix = 0;
    while (
      suffix < a.length - prefix &&
      suffix < b.length - prefix &&
      a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
    ) {
      suffix++;
    }

    const aMid = a.slice(prefix, a.length - suffix);
    const bMid = b.slice(prefix, b.length - suffix);
    const m = aMid.length;
    const n = bMid.length;

    const ops = [];
    if (prefix > 0) {
      for (let i = 0; i < prefix; i++) {
        ops.push({ type: 'equal', line: a[i], oldLineNo: i + 1, newLineNo: i + 1 });
      }
    }

    // If middle is huge (> 1500 lines each), fall back to coarse replacement to keep UI responsive
    if (m * n > 2250000) {
      for (let i = 0; i < m; i++) {
        ops.push({ type: 'delete', line: aMid[i], oldLineNo: prefix + i + 1, newLineNo: null });
      }
      for (let j = 0; j < n; j++) {
        ops.push({ type: 'insert', line: bMid[j], oldLineNo: null, newLineNo: prefix + j + 1 });
      }
    } else if (m > 0 || n > 0) {
      // DP table for LCS
      const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
      for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
          if (aMid[i] === bMid[j]) {
            dp[i][j] = dp[i + 1][j + 1] + 1;
          } else {
            dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
          }
        }
      }

      let i = 0;
      let j = 0;
      while (i < m && j < n) {
        if (aMid[i] === bMid[j]) {
          ops.push({ type: 'equal', line: aMid[i], oldLineNo: prefix + i + 1, newLineNo: prefix + j + 1 });
          i++;
          j++;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
          ops.push({ type: 'delete', line: aMid[i], oldLineNo: prefix + i + 1, newLineNo: null });
          i++;
        } else {
          ops.push({ type: 'insert', line: bMid[j], oldLineNo: null, newLineNo: prefix + j + 1 });
          j++;
        }
      }
      while (i < m) {
        ops.push({ type: 'delete', line: aMid[i], oldLineNo: prefix + i + 1, newLineNo: null });
        i++;
      }
      while (j < n) {
        ops.push({ type: 'insert', line: bMid[j], oldLineNo: null, newLineNo: prefix + j + 1 });
        j++;
      }
    }

    if (suffix > 0) {
      for (let k = 0; k < suffix; k++) {
        const ai = a.length - suffix + k;
        const bi = b.length - suffix + k;
        ops.push({ type: 'equal', line: a[ai], oldLineNo: ai + 1, newLineNo: bi + 1 });
      }
    }

    return ops;
  }

  /**
   * Converts diff ops (base -> target) into edit regions anchored to base line indices [start, end).
   */
  function extractEditRegions(baseText, targetText) {
    const ops = computeLineDiff(baseText, targetText);
    const regions = [];
    let baseIdx = 0;
    let cur = null;

    for (const op of ops) {
      if (op.type === 'equal') {
        if (cur) {
          regions.push(cur);
          cur = null;
        }
        baseIdx++;
      } else {
        if (!cur) {
          cur = { start: baseIdx, end: baseIdx, lines: [] };
        }
        if (op.type === 'delete') {
          baseIdx++;
          cur.end = baseIdx;
        } else if (op.type === 'insert') {
          cur.lines.push(op.line);
        }
      }
    }
    if (cur) {
      regions.push(cur);
    }
    return regions;
  }

  function arraysEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  /**
   * True 3-way line merge.
   * Returns { mergedText, hasConflicts, conflictCount, chunks }
   */
  function merge3(baseText, localText, remoteText, labels = {}) {
    const baseNorm = LGMemo.utils.normalizeLineEndings(baseText || '');
    const localNorm = LGMemo.utils.normalizeLineEndings(localText || '');
    const remoteNorm = LGMemo.utils.normalizeLineEndings(remoteText || '');

    const localLabel = labels.local || 'ローカル';
    const remoteLabel = labels.remote || '相手側';

    // Fast paths
    if (localNorm === remoteNorm) {
      return { mergedText: localNorm, hasConflicts: false, conflictCount: 0, chunks: [] };
    }
    if (localNorm === baseNorm) {
      return { mergedText: remoteNorm, hasConflicts: false, conflictCount: 0, chunks: [] };
    }
    if (remoteNorm === baseNorm) {
      return { mergedText: localNorm, hasConflicts: false, conflictCount: 0, chunks: [] };
    }

    const baseLines = splitLines(baseNorm);
    const localEdits = extractEditRegions(baseNorm, localNorm);
    const remoteEdits = extractEditRegions(baseNorm, remoteNorm);

    const outLines = [];
    const chunks = [];
    let conflictCount = 0;

    let pos = 0;
    let li = 0;
    let ri = 0;

    const regionsOverlap = (a, b) => {
      // Pure insertions at exact same point overlap
      if (a.start === a.end && b.start === b.end) {
        return a.start === b.start;
      }
      if (a.start === a.end) {
        return a.start >= b.start && a.start <= b.end;
      }
      if (b.start === b.end) {
        return b.start >= a.start && b.start <= a.end;
      }
      return Math.max(a.start, b.start) < Math.min(a.end, b.end);
    };

    while (li < localEdits.length || ri < remoteEdits.length) {
      const lEdit = li < localEdits.length ? localEdits[li] : null;
      const rEdit = ri < remoteEdits.length ? remoteEdits[ri] : null;

      if (lEdit && (!rEdit || (lEdit.end <= rEdit.start && !regionsOverlap(lEdit, rEdit)))) {
        // Local edit only
        while (pos < lEdit.start) {
          outLines.push(baseLines[pos++]);
        }
        outLines.push(...lEdit.lines);
        chunks.push({ type: 'local', lines: lEdit.lines });
        pos = lEdit.end;
        li++;
      } else if (rEdit && (!lEdit || (rEdit.end <= lEdit.start && !regionsOverlap(lEdit, rEdit)))) {
        // Remote edit only
        while (pos < rEdit.start) {
          outLines.push(baseLines[pos++]);
        }
        outLines.push(...rEdit.lines);
        chunks.push({ type: 'remote', lines: rEdit.lines });
        pos = rEdit.end;
        ri++;
      } else {
        // Overlapping cluster: expand until no further edits overlap the combined [spanStart, spanEnd]
        let spanStart = Math.min(lEdit.start, rEdit.start);
        let spanEnd = Math.max(lEdit.end, rEdit.end);
        const lGroup = [lEdit];
        const rGroup = [rEdit];
        li++;
        ri++;

        let expanded = true;
        while (expanded) {
          expanded = false;
          while (li < localEdits.length && localEdits[li].start <= spanEnd) {
            spanEnd = Math.max(spanEnd, localEdits[li].end);
            lGroup.push(localEdits[li++]);
            expanded = true;
          }
          while (ri < remoteEdits.length && remoteEdits[ri].start <= spanEnd) {
            spanEnd = Math.max(spanEnd, remoteEdits[ri].end);
            rGroup.push(remoteEdits[ri++]);
            expanded = true;
          }
        }

        while (pos < spanStart) {
          outLines.push(baseLines[pos++]);
        }

        // Reconstruct local & remote outputs over [spanStart, spanEnd]
        const buildSpan = (group) => {
          const res = [];
          let cur = spanStart;
          for (const ed of group) {
            while (cur < ed.start) {
              res.push(baseLines[cur++]);
            }
            res.push(...ed.lines);
            cur = ed.end;
          }
          while (cur < spanEnd) {
            res.push(baseLines[cur++]);
          }
          return res;
        };

        const localSpan = buildSpan(lGroup);
        const remoteSpan = buildSpan(rGroup);
        const baseSpan = baseLines.slice(spanStart, spanEnd);

        if (arraysEqual(localSpan, remoteSpan)) {
          // Both sides made the exact same change!
          outLines.push(...localSpan);
          chunks.push({ type: 'both_identical', lines: localSpan });
        } else {
          conflictCount++;
          outLines.push(`<<<<<<< ${localLabel}`);
          outLines.push(...localSpan);
          outLines.push('=======');
          outLines.push(...remoteSpan);
          outLines.push(`>>>>>>> ${remoteLabel}`);
          chunks.push({
            type: 'conflict',
            base: baseSpan,
            local: localSpan,
            remote: remoteSpan
          });
        }

        pos = spanEnd;
      }
    }

    while (pos < baseLines.length) {
      outLines.push(baseLines[pos++]);
    }

    return {
      mergedText: outLines.join('\n'),
      hasConflicts: conflictCount > 0,
      conflictCount,
      chunks
    };
  }

  LGMemo.diff3 = {
    computeLineDiff,
    merge3
  };
})(typeof window !== 'undefined' ? window : globalThis);

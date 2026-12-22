(function (root) {
  'use strict';

  const LGMemo = (root.LGMemo = root.LGMemo || {});

  const mermaidSvgCache = new Map();
  let lastMermaidTheme = null;
  let mermaidRenderSeq = 0;

  const MERMAID_TEMPLATES = [
    {
      id: 'flowchart',
      label: 'フローチャート（業務フロー）',
      code: `\`\`\`mermaid
flowchart TD
    A[起案・メモ作成] --> B{LGWAN⇔ネット連携?}
    B -- はい --> C[差分ファイル出力 .txt]
    C --> D[無害化・ファイル授受]
    D --> E[取り込み＆自動マージ]
    B -- いいえ --> F[ローカル保存完了]
\`\`\``
    },
    {
      id: 'sequence',
      label: 'シーケンス図（連携手順）',
      code: `\`\`\`mermaid
sequenceDiagram
    participant L as LGWAN端末
    participant G as 無害化システム
    participant I as ネット端末
    participant C as クラウド同期
    L->>G: 差分ファイル (.txt) 持ち出し
    G->>I: 無害化済みファイル受領
    I->>I: 3-way自動マージ
    I->>C: 自動同期（自宅PC・スマホへ反映）
\`\`\``
    },
    {
      id: 'gantt',
      label: 'ガントチャート（工程表）',
      code: `\`\`\`mermaid
gantt
    title プロジェクト工程
    dateFormat YYYY-MM-DD
    section 企画・準備
    要件整理       :a1, 2026-12-18, 5d
    関係課調整     :after a1, 4d
    section 実施
    試行運用       :2026-12-28, 7d
    本格導入       :2027-01-06, 5d
\`\`\``
    },
    {
      id: 'mindmap',
      label: 'マインドマップ',
      code: `\`\`\`mermaid
mindmap
  root((会議テーマ))
    現状課題
      情報共有の遅延
      ファイル管理の煩雑さ
    改善案
      Markdown標準化
      自動マージ導入
    次のアクション
      今週中に試行
\`\`\``
    },
    {
      id: 'pie',
      label: '円グラフ',
      code: `\`\`\`mermaid
pie title 作業時間配分
    "資料作成" : 40
    "会議・調整" : 30
    "調査・検討" : 20
    "その他" : 10
\`\`\``
    }
  ];

  // Lightweight offline code highlighter (zero external dependencies)
  function highlightCode(code, lang) {
    const escaped = LGMemo.utils.escapeHtml(code);
    const l = String(lang || '').toLowerCase();
    if (!l || l === 'text' || l === 'txt' || l === 'plain') return escaped;

    // Token-based single-pass regex to avoid corrupting inserted HTML spans
    const tokenPatterns = [];
    if (['js', 'javascript', 'ts', 'typescript', 'java', 'c', 'cpp', 'go', 'rust'].includes(l)) {
      tokenPatterns.push(
        '(?<comment>//[^\\n]*|/\\*[\\s\\S]*?\\*/)',
        '(?<string>"(?:\\\\.|[^"\\\\])*"|\'(?:\\\\.|[^\'\\\\])*\'|`(?:\\\\.|[^`\\\\])*`)',
        '(?<keyword>\\b(?:const|let|var|function|return|if|else|for|while|switch|case|break|continue|class|extends|new|try|catch|finally|throw|async|await|import|export|from|default|typeof|interface|type|public|private|true|false|null|undefined)\\b)',
        '(?<number>\\b\\d+(?:\\.\\d+)?\\b)'
      );
    } else if (['py', 'python'].includes(l)) {
      tokenPatterns.push(
        '(?<comment>#[^\\n]*)',
        '(?<string>"""[\\s\\S]*?"""|\'\'\'[\\s\\S]*?\'\'\'|"(?:\\\\.|[^"\\\\])*"|\'(?:\\\\.|[^\'\\\\])*\')',
        '(?<keyword>\\b(?:def|class|return|if|elif|else|for|while|in|not|and|or|import|from|as|try|except|finally|with|lambda|yield|pass|break|continue|True|False|None|async|await)\\b)',
        '(?<number>\\b\\d+(?:\\.\\d+)?\\b)'
      );
    } else if (['sql'].includes(l)) {
      tokenPatterns.push(
        '(?<comment>--[^\\n]*|/\\*[\\s\\S]*?\\*/)',
        '(?<string>\'(?:\\\\.|[^\'\\\\])*\')',
        '(?<keyword>\\b(?:SELECT|FROM|WHERE|JOIN|LEFT|RIGHT|INNER|OUTER|ON|GROUP|BY|ORDER|ASC|DESC|LIMIT|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|AS|AND|OR|NOT|NULL|DISTINCT|COUNT|SUM|AVG)\\b)',
        '(?<number>\\b\\d+(?:\\.\\d+)?\\b)'
      );
    } else if (['json'].includes(l)) {
      tokenPatterns.push(
        '(?<key>"(?:\\\\.|[^"\\\\])*"(?=\\s*:))',
        '(?<string>"(?:\\\\.|[^"\\\\])*")',
        '(?<keyword>\\b(?:true|false|null)\\b)',
        '(?<number>-?\\b\\d+(?:\\.\\d+)?\\b)'
      );
    } else if (['sh', 'bash', 'zsh', 'shell'].includes(l)) {
      tokenPatterns.push(
        '(?<comment>#[^\\n]*)',
        '(?<string>"(?:\\\\.|[^"\\\\])*"|\'[^\']*\')',
        '(?<keyword>\\b(?:if|then|else|fi|for|do|done|while|case|esac|echo|export|cd|ls|grep|awk|sed|curl|python3|git|mkdir|rm|cp|mv)\\b)'
      );
    } else {
      return escaped;
    }

    try {
      const master = new RegExp(tokenPatterns.join('|'), l === 'sql' ? 'gi' : 'g');
      return escaped.replace(master, (...args) => {
        const groups = args[args.length - 1];
        if (groups.comment) return `<span class="tok-comment">${groups.comment}</span>`;
        if (groups.key) return `<span class="tok-key">${groups.key}</span>`;
        if (groups.string) return `<span class="tok-string">${groups.string}</span>`;
        if (groups.keyword) return `<span class="tok-keyword">${groups.keyword}</span>`;
        if (groups.number) return `<span class="tok-number">${groups.number}</span>`;
        return args[0];
      });
    } catch {
      return escaped;
    }
  }

  /**
   * Renders Markdown into sanitized HTML, extracting Mermaid blocks for post-DOM rendering.
   */
  function renderMarkdownToHtml(markdown, assets = {}) {
    const text = LGMemo.utils.normalizeLineEndings(markdown || '');
    const mermaidBlocks = [];

    // Replace mermaid fenced blocks with clean placeholders before marked/DOMPurify
    const withPlaceholders = text.replace(/```mermaid[ \t]*\n([\s\S]*?)```/g, (_match, code) => {
      const idx = mermaidBlocks.length;
      mermaidBlocks.push(code.trim());
      return `\n<div class="mermaid-placeholder" data-mermaid-idx="${idx}"></div>\n`;
    });

    let rawHtml = '';
    if (typeof root.marked !== 'undefined') {
      const renderer = new root.marked.Renderer();

      // Custom code block renderer with offline syntax highlight
      renderer.code = function (codeArg, infostring) {
        // Support both marked v12 (code, lang) and object token signatures
        const code = typeof codeArg === 'object' && codeArg !== null ? codeArg.text : codeArg;
        const lang = typeof codeArg === 'object' && codeArg !== null ? (codeArg.lang || '') : (infostring || '');
        const cleanLang = String(lang).trim().split(/\s+/)[0] || '';
        const highlighted = highlightCode(code, cleanLang);
        const langBadge = cleanLang ? `<span class="code-lang">${LGMemo.utils.escapeHtml(cleanLang)}</span>` : '';
        return `<div class="code-block-wrap">${langBadge}<pre><code class="language-${LGMemo.utils.escapeHtml(cleanLang)}">${highlighted}</code></pre></div>`;
      };

      // Custom image renderer to resolve asset:img_xxx references cleanly
      renderer.image = function (hrefArg, titleArg, textArg) {
        const href = typeof hrefArg === 'object' && hrefArg !== null ? hrefArg.href : hrefArg;
        const title = typeof hrefArg === 'object' && hrefArg !== null ? hrefArg.title : titleArg;
        const alt = typeof hrefArg === 'object' && hrefArg !== null ? hrefArg.text : textArg;

        let resolvedSrc = href || '';
        let assetMeta = '';
        if (resolvedSrc.startsWith('asset:')) {
          const assetId = resolvedSrc.slice(6);
          const asset = assets && assets[assetId];
          if (asset && asset.dataUrl) {
            resolvedSrc = asset.dataUrl;
            assetMeta = ` data-asset-id="${LGMemo.utils.escapeHtml(assetId)}"`;
          } else {
            return `<span class="missing-asset">[画像未検出: ${LGMemo.utils.escapeHtml(assetId)}]</span>`;
          }
        }
        const safeAlt = LGMemo.utils.escapeHtml(alt || '');
        const safeTitle = title ? ` title="${LGMemo.utils.escapeHtml(title)}"` : '';
        return `<img src="${LGMemo.utils.escapeHtml(resolvedSrc)}" alt="${safeAlt}"${safeTitle}${assetMeta} class="md-image" loading="lazy" />`;
      };

      // Open external links safely in new tab
      renderer.link = function (hrefArg, titleArg, textArg) {
        const href = typeof hrefArg === 'object' && hrefArg !== null ? hrefArg.href : hrefArg;
        const title = typeof hrefArg === 'object' && hrefArg !== null ? hrefArg.title : titleArg;
        const linkText = typeof hrefArg === 'object' && hrefArg !== null ? hrefArg.text : textArg;
        const safeHref = LGMemo.utils.escapeHtml(href || '#');
        const safeTitle = title ? ` title="${LGMemo.utils.escapeHtml(title)}"` : '';
        return `<a href="${safeHref}"${safeTitle} target="_blank" rel="noopener noreferrer">${linkText}</a>`;
      };

      rawHtml = root.marked.parse(withPlaceholders, {
        gfm: true,
        breaks: true,
        renderer
      });
    } else {
      rawHtml = `<pre>${LGMemo.utils.escapeHtml(text)}</pre>`;
    }

    // Sanitize HTML via DOMPurify (allowing data:image/ and checkboxes)
    let safeHtml = rawHtml;
    if (typeof root.DOMPurify !== 'undefined') {
      safeHtml = root.DOMPurify.sanitize(rawHtml, {
        ADD_ATTR: ['target', 'rel', 'data-mermaid-idx', 'data-asset-id', 'data-checkbox-idx', 'checked', 'disabled'],
        ADD_TAGS: ['input'],
        ALLOW_DATA_ATTR: true,
        ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|asset):|data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml);base64,|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i
      });
    }

    return { html: safeHtml, mermaidBlocks };
  }

  /**
   * Renders preview into containerEl, wires interactive checkboxes, and renders offline Mermaid diagrams.
   */
  async function renderIntoElement(containerEl, markdown, assets, options = {}) {
    const theme = options.theme === 'dark' ? 'dark' : 'default';
    const { html, mermaidBlocks } = renderMarkdownToHtml(markdown, assets);
    containerEl.innerHTML = html || '<p class="preview-empty">プレビューする内容がありません。</p>';

    // Enable interactive GFM task checkboxes
    const checkboxes = containerEl.querySelectorAll('input[type="checkbox"]');
    checkboxes.forEach((cb, idx) => {
      cb.disabled = false;
      cb.dataset.checkboxIdx = String(idx);
      cb.classList.add('md-task-checkbox');
    });

    // Render Mermaid diagrams completely offline
    if (mermaidBlocks.length > 0) {
      const placeholders = containerEl.querySelectorAll('.mermaid-placeholder');
      if (typeof root.mermaid === 'undefined') {
        placeholders.forEach((el) => {
          const idx = Number(el.dataset.mermaidIdx);
          el.innerHTML = `<div class="mermaid-error">Mermaidライブラリが読み込まれていません。<pre>${LGMemo.utils.escapeHtml(mermaidBlocks[idx] || '')}</pre></div>`;
        });
        return;
      }

      if (lastMermaidTheme !== theme) {
        root.mermaid.initialize({
          startOnLoad: false,
          theme,
          securityLevel: 'strict',
          fontFamily: 'system-ui, -apple-system, "Hiragino Kaku Gothic ProN", "Yu Gothic UI", Meiryo, sans-serif'
        });
        lastMermaidTheme = theme;
      }

      for (const el of placeholders) {
        const idx = Number(el.dataset.mermaidIdx);
        const source = mermaidBlocks[idx] || '';
        if (!source) {
          el.innerHTML = '<div class="mermaid-error">Mermaidコードが空です</div>';
          continue;
        }
        const cacheKey = `${theme}:${LGMemo.utils.sha256(source)}`;
        if (mermaidSvgCache.has(cacheKey)) {
          el.innerHTML = `<div class="mermaid-diagram">${mermaidSvgCache.get(cacheKey)}</div>`;
          continue;
        }

        try {
          const renderId = `mmd_${++mermaidRenderSeq}`;
          const rendered = await root.mermaid.render(renderId, source);
          const svg = rendered && rendered.svg ? rendered.svg : String(rendered);
          // Limit cache size
          if (mermaidSvgCache.size > 80) {
            const firstKey = mermaidSvgCache.keys().next().value;
            mermaidSvgCache.delete(firstKey);
          }
          mermaidSvgCache.set(cacheKey, svg);
          el.innerHTML = `<div class="mermaid-diagram">${svg}</div>`;
        } catch (err) {
          // Clean up any stray error SVG mermaid inserts in body
          const stray = document.getElementById(`d${mermaidRenderSeq}`);
          if (stray && stray.parentNode) stray.parentNode.removeChild(stray);
          el.innerHTML = `<div class="mermaid-error"><strong>Mermaid構文エラー:</strong> ${LGMemo.utils.escapeHtml(err.message || String(err))}<pre>${LGMemo.utils.escapeHtml(source)}</pre></div>`;
        }
      }
    }
  }

  /**
   * Toggles the N-th Markdown task checkbox (- [ ] / - [x]) outside fenced code blocks.
   */
  function toggleTaskCheckboxInMarkdown(markdown, targetIdx) {
    const lines = LGMemo.utils.normalizeLineEndings(markdown).split('\n');
    let inFence = false;
    let count = 0;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*(?:```|~~~)/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const m = line.match(/^(\s*(?:[-*+]|\d+\.)\s+\[)([ xX])(\]\s*.*)$/);
      if (m) {
        if (count === targetIdx) {
          const nextMark = m[2] === ' ' ? 'x' : ' ';
          lines[i] = `${m[1]}${nextMark}${m[3]}`;
          return lines.join('\n');
        }
        count++;
      }
    }
    return markdown;
  }

  LGMemo.markdown = {
    MERMAID_TEMPLATES,
    renderMarkdownToHtml,
    renderIntoElement,
    toggleTaskCheckboxInMarkdown
  };
})(typeof window !== 'undefined' ? window : globalThis);

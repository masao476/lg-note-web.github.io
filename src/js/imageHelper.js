(function (root) {
  'use strict';

  const LGMemo = (root.LGMemo = root.LGMemo || {});

  let cachedWebpSupport = null;

  function supportsWebpEncode() {
    if (cachedWebpSupport !== null) return cachedWebpSupport;
    try {
      const c = document.createElement('canvas');
      c.width = 2;
      c.height = 2;
      cachedWebpSupport = c.toDataURL('image/webp').startsWith('data:image/webp');
    } catch {
      cachedWebpSupport = false;
    }
    return cachedWebpSupport;
  }

  function loadImageFromFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('画像ファイルの読み込みに失敗しました。'));
      reader.onload = () => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('画像として解釈できませんでした。'));
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  /**
   * Automatically resizes and compresses an image File/Blob for lightweight sync.
   */
  async function compressImageFile(file, options = {}) {
    const maxWidth = options.maxWidth || 1200;
    const maxHeight = options.maxHeight || 1200;
    const quality = options.quality || 0.78;

    const img = await loadImageFromFile(file);
    let targetW = img.naturalWidth || img.width;
    let targetH = img.naturalHeight || img.height;

    const scale = Math.min(1, maxWidth / targetW, maxHeight / targetH);
    targetW = Math.max(1, Math.round(targetW * scale));
    targetH = Math.max(1, Math.round(targetH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    // Fill white background for JPEG fallback when source PNG has transparency
    const useWebp = supportsWebpEncode();
    const mimeType = useWebp ? 'image/webp' : 'image/jpeg';
    if (!useWebp) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetW, targetH);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, targetW, targetH);

    let dataUrl = canvas.toDataURL(mimeType, quality);
    // Estimate binary size from base64 payload
    const approxSize = Math.round((dataUrl.length * 3) / 4);

    // If still very large (> 350KB), re-compress more aggressively
    if (approxSize > 350 * 1024) {
      dataUrl = canvas.toDataURL(mimeType, 0.58);
    }

    const finalSize = Math.round((dataUrl.length * 3) / 4);
    const assetId = LGMemo.utils.generateId('img').slice(0, 16);

    return {
      id: assetId,
      dataUrl,
      mimeType,
      width: targetW,
      height: targetH,
      size: finalSize,
      originalSize: file.size || finalSize,
      name: file.name || `image_${new Date().toISOString().slice(11, 19).replace(/:/g, '')}`
    };
  }

  /**
   * Finds image assets in note.assets that are no longer referenced in note.content.
   */
  function findUnusedAssetIds(note) {
    if (!note || !note.assets) return [];
    const content = note.content || '';
    return Object.keys(note.assets).filter((id) => !content.includes(`asset:${id}`));
  }

  LGMemo.imageHelper = {
    compressImageFile,
    findUnusedAssetIds
  };
})(typeof window !== 'undefined' ? window : globalThis);

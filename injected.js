(function () {
  'use strict';
  if (window.__AUDIO_CATCHER_INSTALLED__) return;
  window.__AUDIO_CATCHER_INSTALLED__ = true;

  const CHANNEL = '__AUDIO_CATCHER_V2__';
  const MAX_BLOBS = 40;
  const blobStore = new Map();
  let blobSeq = 0;

  function storeBlob(blob) {
    if (!(blob instanceof Blob)) return null;
    blobSeq += 1;
    const id = `ac_blob_${Date.now()}_${blobSeq}`;
    if (blobStore.size >= MAX_BLOBS) {
      const oldestKey = blobStore.keys().next().value;
      if (oldestKey) blobStore.delete(oldestKey);
    }
    blobStore.set(id, blob);
    return id;
  }

  function postToContent(kind, payload) {
    try {
      window.postMessage({ channel: CHANNEL, kind, payload }, '*');
    } catch {
      // Ignore postMessage failures in restricted frames
    }
  }

  function readMediaSession() {
    try {
      const ms = navigator.mediaSession;
      if (!ms || !ms.metadata) return null;
      const md = ms.metadata;
      const title = [md.artist, md.title].filter(Boolean).join(' - ') || md.title || '';
      const artwork = Array.isArray(md.artwork) && md.artwork[0] ? md.artwork[0].src : '';
      if (!title) return null;
      return { title, artwork, album: md.album || '' };
    } catch {
      return null;
    }
  }

  function emitMediaSession() {
    const ms = readMediaSession();
    if (ms) {
      postToContent('MEDIA_SESSION_UPDATE', ms);
    }
  }

  function looksLikeAudioMagic(bytes) {
    if (!bytes || bytes.length < 12) return null;
    if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return 'audio/mpeg';
    if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return 'audio/mpeg';
    if (
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45
    ) {
      return 'audio/wav';
    }
    if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) return 'audio/ogg';
    if (bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43) return 'audio/flac';
    if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) return 'audio/mp4';
    return null;
  }

  function guessTitleFromElement(el) {
    const ms = readMediaSession();
    if (ms && ms.title) return ms.title;
    if (!el) return '';
    return (
      el.getAttribute('data-title') ||
      el.getAttribute('aria-label') ||
      el.getAttribute('title') ||
      ''
    ).trim();
  }

  function hasAudioPathExt(url) {
    try {
      const pathname = new URL(url, location.href).pathname;
      return /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|aif|aiff|m3u8)$/i.test(pathname);
    } catch {
      return /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|aif|aiff|m3u8)$/i.test(String(url).split(/[?#]/)[0]);
    }
  }

  function reportMediaElement(el) {
    if (!el) return;
    const src = el.currentSrc || el.src;
    if (!src || src.startsWith('data:')) return;
    const isAudioTag = el.tagName === 'AUDIO';
    const isAudioExt = hasAudioPathExt(src);
    if (!isAudioTag && !isAudioExt) return;
    postToContent('TRACK_DETECTED', {
      url: src,
      title: guessTitleFromElement(el),
      source: isAudioTag ? 'audio_element' : 'media_element'
    });
  }

  // 1. Hook HTMLMediaElement.prototype.play
  try {
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      try {
        reportMediaElement(this);
        setTimeout(emitMediaSession, 250);
      } catch {
        // Never interfere with playback
      }
      return origPlay.apply(this, arguments);
    };
  } catch {
    // Ignore
  }

  // 2. Hook HTMLMediaElement.prototype.src setter
  try {
    const srcDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
    if (srcDesc && srcDesc.set && srcDesc.get) {
      Object.defineProperty(HTMLMediaElement.prototype, 'src', {
        configurable: true,
        enumerable: srcDesc.enumerable,
        get() {
          return srcDesc.get.call(this);
        },
        set(val) {
          srcDesc.set.call(this, val);
          try {
            reportMediaElement(this);
          } catch {
            // Ignore
          }
        }
      });
    }
  } catch {
    // Ignore
  }

  // 3. Hook window.Audio
  try {
    const OrigAudio = window.Audio;
    if (typeof OrigAudio === 'function') {
      const WrappedAudio = function (src) {
        const instance = arguments.length > 0 ? new OrigAudio(src) : new OrigAudio();
        try {
          if (src) {
            postToContent('TRACK_DETECTED', {
              url: new URL(src, location.href).href,
              title: guessTitleFromElement(instance),
              source: 'audio_constructor'
            });
          }
        } catch {
          // Ignore
        }
        return instance;
      };
      WrappedAudio.prototype = OrigAudio.prototype;
      Object.setPrototypeOf(WrappedAudio, OrigAudio);
      window.Audio = WrappedAudio;
    }
  } catch {
    // Ignore
  }

  // 4. Hook URL.createObjectURL
  try {
    const origCreateObjectURL = URL.createObjectURL.bind(URL);
    const blobUrlToId = new Map();
    URL.createObjectURL = function (obj) {
      const blobUrl = origCreateObjectURL(obj);
      try {
        if (obj instanceof Blob && obj.size >= 4096) {
          const mime = (obj.type || '').toLowerCase();
          if (mime.startsWith('audio/')) {
            const blobId = storeBlob(obj);
            blobUrlToId.set(blobUrl, blobId);
            const ms = readMediaSession();
            postToContent('TRACK_DETECTED', {
              url: blobUrl,
              blobId,
              size: obj.size,
              mimeType: mime,
              title: (ms && ms.title) || '',
              source: 'object_url'
            });
          } else if (!mime || mime === 'application/octet-stream' || mime === 'binary/octet-stream') {
            obj.slice(0, 16).arrayBuffer().then((buf) => {
              const detectedMime = looksLikeAudioMagic(new Uint8Array(buf));
              if (detectedMime) {
                const blobId = storeBlob(obj);
                blobUrlToId.set(blobUrl, blobId);
                const ms = readMediaSession();
                postToContent('TRACK_DETECTED', {
                  url: blobUrl,
                  blobId,
                  size: obj.size,
                  mimeType: detectedMime,
                  title: (ms && ms.title) || '',
                  source: 'object_url'
                });
              }
            }).catch(() => {});
          }
        }
      } catch {
        // Ignore
      }
      return blobUrl;
    };
    window.__AC_BLOB_URL_MAP__ = blobUrlToId;
  } catch {
    // Ignore
  }

  // 5. Hook AudioContext.prototype.decodeAudioData
  try {
    const patchDecode = (Ctx) => {
      if (!Ctx || !Ctx.prototype || !Ctx.prototype.decodeAudioData) return;
      const origDecode = Ctx.prototype.decodeAudioData;
      if (origDecode.__acPatched) return;
      const wrappedDecode = function (audioData, successCb, errorCb) {
        try {
          if (audioData instanceof ArrayBuffer && audioData.byteLength >= 8192) {
            const clone = audioData.slice(0);
            const detectedMime = looksLikeAudioMagic(new Uint8Array(clone, 0, Math.min(16, clone.byteLength)));
            if (detectedMime) {
              const blob = new Blob([clone], { type: detectedMime });
              const blobId = storeBlob(blob);
              const ms = readMediaSession();
              postToContent('TRACK_DETECTED', {
                url: `webaudio://${blobId}`,
                blobId,
                size: blob.size,
                mimeType: detectedMime,
                title: (ms && ms.title) || '',
                source: 'webaudio_decode'
              });
            }
          }
        } catch {
          // Ignore
        }
        return origDecode.apply(this, arguments);
      };
      wrappedDecode.__acPatched = true;
      Ctx.prototype.decodeAudioData = wrappedDecode;
    };
    patchDecode(window.AudioContext);
    patchDecode(window.webkitAudioContext);
  } catch {
    // Ignore
  }

  // 6. Listen for blob fetch requests from content.js
  window.addEventListener('message', async (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.channel !== CHANNEL || data.kind !== 'FETCH_BLOB_REQUEST') return;

    const { requestId, url, blobId } = data.payload || {};
    try {
      let blob = null;
      if (blobId && blobStore.has(blobId)) {
        blob = blobStore.get(blobId);
      } else if (url && window.__AC_BLOB_URL_MAP__ && window.__AC_BLOB_URL_MAP__.has(url)) {
        const mappedId = window.__AC_BLOB_URL_MAP__.get(url);
        blob = blobStore.get(mappedId) || null;
      }

      if (!blob && url && url.startsWith('blob:')) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        blob = await res.blob();
      }

      if (!blob) {
        throw new Error('Audio blob is no longer in page memory. Please replay the audio.');
      }

      const reader = new FileReader();
      reader.onload = () => {
        postToContent('FETCH_BLOB_RESPONSE', {
          requestId,
          ok: true,
          dataUrl: reader.result,
          mimeType: blob.type || 'audio/mpeg'
        });
      };
      reader.onerror = () => {
        postToContent('FETCH_BLOB_RESPONSE', {
          requestId,
          ok: false,
          error: 'Failed to serialize audio blob.'
        });
      };
      reader.readAsDataURL(blob);
    } catch (err) {
      postToContent('FETCH_BLOB_RESPONSE', {
        requestId,
        ok: false,
        error: err && err.message ? err.message : 'Failed to read blob'
      });
    }
  });
})();

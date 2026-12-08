(function () {
  'use strict';
  if (window.__AUDIO_CATCHER_CS__) return;
  window.__AUDIO_CATCHER_CS__ = true;

  const CHANNEL = '__AUDIO_CATCHER_V2__';
  const AUDIO_PATH_EXT_RE = /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|aif|aiff|m3u8)$/i;

  function hasAudioPathExt(url) {
    try {
      return AUDIO_PATH_EXT_RE.test(new URL(url, location.href).pathname);
    } catch {
      return AUDIO_PATH_EXT_RE.test(String(url).split(/[?#]/)[0]);
    }
  }
  const reportedUrls = new Set();
  const pendingBlobRequests = new Map();
  let reqSeq = 0;

  function safeSendMessage(msg) {
    try {
      chrome.runtime.sendMessage(msg, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // Extension context invalidated on reload
    }
  }

  function getMediaSessionTitle() {
    try {
      const md = navigator.mediaSession && navigator.mediaSession.metadata;
      if (!md) return '';
      return [md.artist, md.title].filter(Boolean).join(' - ') || md.title || '';
    } catch {
      return '';
    }
  }

  function guessTitleForElement(el) {
    const msTitle = getMediaSessionTitle();
    if (msTitle) return msTitle;
    if (el) {
      const direct = (
        el.getAttribute('data-title') ||
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        ''
      ).trim();
      if (direct) return direct;

      const container = el.closest('[data-title], article, .track, .audio-item, .player');
      if (container) {
        const heading = container.querySelector('h1, h2, h3, h4, .title, .track-title, [data-testid*="title"]');
        if (heading && heading.textContent) {
          const text = heading.textContent.trim();
          if (text && text.length < 140) return text;
        }
      }
    }
    return document.title || '';
  }

  function resolveUrl(raw) {
    try {
      return new URL(raw, location.href).href;
    } catch {
      return '';
    }
  }

  function emitTrack(info) {
    if (!info || !info.url || info.url.startsWith('data:')) return;
    const key = `${info.url}|${info.blobId || ''}`;
    if (reportedUrls.has(key)) return;
    reportedUrls.add(key);
    safeSendMessage({
      type: 'TRACK_DETECTED',
      track: {
        url: info.url,
        blobId: info.blobId || null,
        size: Number(info.size) || 0,
        mimeType: info.mimeType || '',
        title: (info.title || '').trim() || getMediaSessionTitle() || document.title || '',
        pageUrl: location.href,
        pageTitle: document.title || '',
        source: info.source || 'dom'
      }
    });
  }

  function scanMediaElements(rootNode = document) {
    try {
      const audios = rootNode.querySelectorAll ? rootNode.querySelectorAll('audio, video') : [];
      audios.forEach((el) => {
        const isAudioTag = el.tagName === 'AUDIO';
        const candidates = [];
        if (el.currentSrc) candidates.push(el.currentSrc);
        if (el.src) candidates.push(el.src);
        el.querySelectorAll('source').forEach((s) => {
          if (s.src) candidates.push(s.src);
        });
        for (const raw of candidates) {
          const full = resolveUrl(raw);
          if (!full) continue;
          if (isAudioTag || hasAudioPathExt(full)) {
            emitTrack({
              url: full,
              title: guessTitleForElement(el),
              source: isAudioTag ? 'dom_audio' : 'dom_media'
            });
          }
        }
      });
    } catch {
      // Ignore DOM scan errors
    }
  }

  function scanPerformanceResources() {
    try {
      const entries = performance.getEntriesByType('resource') || [];
      for (const entry of entries) {
        if (entry && entry.name && hasAudioPathExt(entry.name)) {
          emitTrack({
            url: entry.name,
            size: entry.transferSize || entry.encodedBodySize || 0,
            title: getMediaSessionTitle() || '',
            source: 'perf_resource'
          });
        }
      }
    } catch {
      // Ignore
    }
  }

  function runFullScan() {
    scanMediaElements(document);
    scanPerformanceResources();
    const msTitle = getMediaSessionTitle();
    if (msTitle) {
      safeSendMessage({
        type: 'MEDIA_SESSION_UPDATE',
        metadata: { title: msTitle },
        pageUrl: location.href
      });
    }
  }

  // Bridge messages from injected.js (MAIN world)
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.channel !== CHANNEL) return;

    if (data.kind === 'TRACK_DETECTED' && data.payload) {
      emitTrack(data.payload);
    } else if (data.kind === 'MEDIA_SESSION_UPDATE' && data.payload) {
      safeSendMessage({
        type: 'MEDIA_SESSION_UPDATE',
        metadata: data.payload,
        pageUrl: location.href
      });
    } else if (data.kind === 'FETCH_BLOB_RESPONSE' && data.payload) {
      const { requestId } = data.payload;
      const resolver = pendingBlobRequests.get(requestId);
      if (resolver) {
        pendingBlobRequests.delete(requestId);
        resolver(data.payload);
      }
    }
  });

  // Listen for commands from background.js / sidepanel.js
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return false;

    if (msg.type === 'SCAN_PAGE') {
      reportedUrls.clear();
      runFullScan();
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === 'FETCH_IN_PAGE') {
      const { url, blobId } = msg;
      if (blobId || (url && (url.startsWith('blob:') || url.startsWith('webaudio://')))) {
        reqSeq += 1;
        const requestId = `req_${Date.now()}_${reqSeq}`;
        const timer = setTimeout(() => {
          if (pendingBlobRequests.has(requestId)) {
            pendingBlobRequests.delete(requestId);
            sendResponse({ ok: false, error: 'Timed out reading audio blob from page.' });
          }
        }, 25000);

        pendingBlobRequests.set(requestId, (payload) => {
          clearTimeout(timer);
          sendResponse(payload);
        });

        window.postMessage(
          {
            channel: CHANNEL,
            kind: 'FETCH_BLOB_REQUEST',
            payload: { requestId, url, blobId }
          },
          '*'
        );
        return true;
      }

      // Standard HTTP(S) fetch inside page context (preserves cookies & Referer)
      fetch(url, { credentials: 'include' })
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.blob();
        })
        .then((blob) => {
          const reader = new FileReader();
          reader.onload = () => {
            sendResponse({
              ok: true,
              dataUrl: reader.result,
              mimeType: blob.type || 'audio/mpeg'
            });
          };
          reader.onerror = () => {
            sendResponse({ ok: false, error: 'Failed to encode fetched audio.' });
          };
          reader.readAsDataURL(blob);
        })
        .catch((err) => {
          sendResponse({
            ok: false,
            error: err && err.message ? err.message : 'In-page fetch failed'
          });
        });
      return true;
    }

    return false;
  });

  // Initial scan + MutationObserver for dynamically added <audio> elements
  let scanTimer = null;
  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scanMediaElements(document);
    }, 600);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', runFullScan, { once: true });
  } else {
    runFullScan();
  }

  try {
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.addedNodes && m.addedNodes.length > 0) {
          scheduleScan();
          break;
        }
      }
    });
    observer.observe(document.documentElement || document, {
      childList: true,
      subtree: true
    });
  } catch {
    // Ignore observer failures
  }
})();

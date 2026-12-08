importScripts('lib/utils.js');

const {
  DEFAULT_SETTINGS,
  hasAudioPathnameExt,
  detectFormat,
  parseContentRangeTotal,
  getHostname,
  extractTitleFromUrl
} = self.ACUtils;

const MAX_TRACKS = 300;
const TRACKS_SESSION_KEY = 'ac_tracks';
const SETTINGS_LOCAL_KEY = 'ac_settings';

const VOLATILE_QUERY_PARAMS = new Set([
  'range', 'bytestart', 'byteend', '_', 't', 'cb', 'rn', 'rbuf', 'rand', 'cachebuster'
]);

let cachedSettings = { ...DEFAULT_SETTINGS };
let tracks = []; // Most recent first
const mediaSessionByTab = new Map(); // tabId -> { title, artwork, updatedAt }
let persistTimer = null;

function enableSidePanelBehavior() {
  if (chrome.sidePanel && typeof chrome.sidePanel.setPanelBehavior === 'function') {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
}

enableSidePanelBehavior();

chrome.runtime.onInstalled.addListener(() => {
  enableSidePanelBehavior();
  loadInitialState();
});

chrome.runtime.onStartup.addListener(() => {
  enableSidePanelBehavior();
  loadInitialState();
});

async function loadInitialState() {
  try {
    const [localData, sessionData] = await Promise.all([
      chrome.storage.local.get(SETTINGS_LOCAL_KEY),
      chrome.storage.session.get(TRACKS_SESSION_KEY)
    ]);
    if (localData && localData[SETTINGS_LOCAL_KEY]) {
      cachedSettings = { ...DEFAULT_SETTINGS, ...localData[SETTINGS_LOCAL_KEY] };
    }
    if (sessionData && Array.isArray(sessionData[TRACKS_SESSION_KEY])) {
      tracks = sessionData[TRACKS_SESSION_KEY];
    }
  } catch {
    // Ignore init read errors
  }
}

const initPromise = loadInitialState();

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && changes[SETTINGS_LOCAL_KEY]) {
    cachedSettings = { ...DEFAULT_SETTINGS, ...(changes[SETTINGS_LOCAL_KEY].newValue || {}) };
  }
});

function persistTracksSoon() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    chrome.storage.session.set({ [TRACKS_SESSION_KEY]: tracks }).catch(() => {});
  }, 150);
}

function broadcastTracksUpdated() {
  chrome.runtime.sendMessage({ type: 'TRACKS_UPDATED', tracks }).catch(() => {});
}

async function updateBadgeForTab(tabId) {
  if (typeof tabId !== 'number' || tabId < 0) return;
  try {
    const count = tracks.filter((t) => t.tabId === tabId).length;
    await chrome.action.setBadgeText({ tabId, text: count > 0 ? String(count) : '' });
    if (count > 0) {
      await chrome.action.setBadgeBackgroundColor({ tabId, color: '#0EA5E9' });
    }
  } catch {
    // Tab may have closed
  }
}

function buildDedupeKey(url, blobId) {
  if (blobId) return `blob:${blobId}`;
  try {
    const u = new URL(url);
    for (const key of Array.from(u.searchParams.keys())) {
      if (VOLATILE_QUERY_PARAMS.has(key.toLowerCase())) {
        u.searchParams.delete(key);
      }
    }
    u.hash = '';
    return u.href;
  } catch {
    return url;
  }
}

function parseContentDispositionFilename(headerValue) {
  if (!headerValue) return '';
  const utf8Match = headerValue.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (utf8Match) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ''));
    } catch {
      return utf8Match[1].trim();
    }
  }
  const plainMatch = headerValue.match(/filename\s*=\s*("?)([^";]+)\1/i);
  return plainMatch ? plainMatch[2].trim() : '';
}

function isCrypticTitle(name) {
  if (!name) return true;
  const clean = name.trim();
  if (clean.length < 3) return true;
  if (/^[a-f0-9_-]{18,}$/i.test(clean)) return true;
  if (/^(audio|stream|media|chunk|segment|playlist|master|index|track)$/i.test(clean)) return true;
  return false;
}

function chooseBestTitle(candidateTitle, url, tabTitle, tabId, dispositionName) {
  if (dispositionName) {
    const stripped = dispositionName.replace(/\.[^.]+$/, '').trim();
    if (!isCrypticTitle(stripped)) return stripped;
  }

  const ms = mediaSessionByTab.get(tabId);
  if (ms && ms.title && Date.now() - ms.updatedAt < 20000) {
    return ms.title;
  }

  if (candidateTitle && !isCrypticTitle(candidateTitle) && candidateTitle !== tabTitle) {
    return candidateTitle;
  }

  const urlTitle = extractTitleFromUrl(url);
  if (urlTitle && !isCrypticTitle(urlTitle)) {
    return urlTitle;
  }

  if (candidateTitle && !isCrypticTitle(candidateTitle)) {
    return candidateTitle;
  }

  if (tabTitle) {
    return tabTitle.slice(0, 100);
  }

  return 'Audio Track';
}

function upsertTrack(incoming) {
  const dedupeKey = buildDedupeKey(incoming.url, incoming.blobId);
  const existingIdx = tracks.findIndex((t) => t.dedupeKey === dedupeKey && t.tabId === incoming.tabId);

  if (existingIdx !== -1) {
    const existing = tracks[existingIdx];
    const updated = {
      ...existing,
      url: incoming.url || existing.url,
      size: incoming.size > (existing.size || 0) ? incoming.size : existing.size,
      format: existing.format === 'AUDIO' && incoming.format !== 'AUDIO' ? incoming.format : existing.format,
      ext: existing.format === 'AUDIO' && incoming.ext ? incoming.ext : existing.ext,
      mimeType: incoming.mimeType || existing.mimeType,
      title: existing.customRenamed
        ? existing.title
        : (isCrypticTitle(existing.title) && !isCrypticTitle(incoming.title) ? incoming.title : existing.title),
      favIconUrl: incoming.favIconUrl || existing.favIconUrl
    };
    tracks[existingIdx] = updated;
    persistTracksSoon();
    broadcastTracksUpdated();
    return updated;
  }

  const newTrack = {
    id: `trk_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    dedupeKey,
    url: incoming.url,
    blobId: incoming.blobId || null,
    tabId: incoming.tabId,
    title: incoming.title || 'Audio Track',
    format: incoming.format || 'AUDIO',
    ext: incoming.ext || 'mp3',
    mimeType: incoming.mimeType || '',
    size: incoming.size || 0,
    site: incoming.site || 'unknown',
    pageUrl: incoming.pageUrl || '',
    favIconUrl: incoming.favIconUrl || '',
    capturedAt: Date.now(),
    customRenamed: false
  };

  tracks.unshift(newTrack);
  if (tracks.length > MAX_TRACKS) {
    tracks = tracks.slice(0, MAX_TRACKS);
  }

  persistTracksSoon();
  updateBadgeForTab(incoming.tabId);
  broadcastTracksUpdated();
  return newTrack;
}

// Network audio sniffer
chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (!details || details.tabId < 0) return;
    if (details.initiator && details.initiator.startsWith('chrome-extension://')) return;
    if (details.statusCode >= 400) return;

    const headers = details.responseHeaders || [];
    let contentType = '';
    let contentLength = 0;
    let contentRangeTotal = 0;
    let contentDisposition = '';

    for (const h of headers) {
      const name = (h.name || '').toLowerCase();
      if (name === 'content-type') contentType = h.value || '';
      else if (name === 'content-length') contentLength = Number(h.value) || 0;
      else if (name === 'content-range') contentRangeTotal = parseContentRangeTotal(h.value);
      else if (name === 'content-disposition') contentDisposition = h.value || '';
    }

    const ctLower = contentType.toLowerCase().split(';')[0].trim();
    const isAudioMime =
      ctLower.startsWith('audio/') ||
      ctLower === 'application/ogg' ||
      ctLower.includes('mpegurl');
    const isAudioExt = hasAudioPathnameExt(details.url);
    const isNonAudioAsset =
      ctLower.startsWith('image/') ||
      ctLower.startsWith('text/') ||
      ctLower.includes('javascript') ||
      ctLower.includes('json') ||
      ctLower.includes('font') ||
      (ctLower.startsWith('video/') && !ctLower.includes('webm') && !isAudioExt);

    if (isNonAudioAsset) return;
    if (!isAudioMime && !isAudioExt) return;

    const totalSize = contentRangeTotal || contentLength || 0;
    const { format, ext } = detectFormat(details.url, contentType);
    const dispFilename = parseContentDispositionFilename(contentDisposition);

    initPromise.then(() => {
      const minBytes = Math.max(0, Number(cachedSettings.minFileSizeKB) || 0) * 1024;
      if (totalSize > 0 && minBytes > 0 && totalSize < minBytes && !ctLower.includes('mpegurl')) {
        return;
      }

      chrome.tabs.get(details.tabId, (tab) => {
        void chrome.runtime.lastError;
        const pageUrl = (tab && tab.url) || details.documentUrl || details.initiator || '';
        const tabTitle = (tab && tab.title) || '';
        const favIconUrl = (tab && tab.favIconUrl) || '';
        const site = getHostname(pageUrl) || getHostname(details.url) || 'web';
        const title = chooseBestTitle('', details.url, tabTitle, details.tabId, dispFilename);

        upsertTrack({
          url: details.url,
          tabId: details.tabId,
          title,
          format,
          ext,
          mimeType: ctLower,
          size: totalSize,
          site,
          pageUrl,
          favIconUrl
        });
      });
    });
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders']
);

chrome.tabs.onActivated.addListener(({ tabId }) => {
  initPromise.then(() => updateBadgeForTab(tabId));
  chrome.runtime.sendMessage({ type: 'ACTIVE_TAB_CHANGED', tabId }).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'complete') {
    initPromise.then(() => updateBadgeForTab(tabId));
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  mediaSessionByTab.delete(tabId);
  initPromise.then(() => {
    const before = tracks.length;
    tracks = tracks.filter(
      (t) => !(t.tabId === tabId && (t.url.startsWith('blob:') || t.url.startsWith('webaudio://')))
    );
    if (tracks.length !== before) {
      persistTracksSoon();
      broadcastTracksUpdated();
    }
  });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === 'GET_STATE') {
    initPromise.then(async () => {
      let activeTabId = null;
      try {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        activeTabId = tab ? tab.id : null;
      } catch {
        // Ignore
      }
      sendResponse({
        ok: true,
        tracks,
        activeTabId,
        settings: cachedSettings
      });
    });
    return true;
  }

  if (msg.type === 'TRACK_DETECTED' && msg.track) {
    initPromise.then(() => {
      const tab = sender && sender.tab;
      const tabId = tab ? tab.id : -1;
      if (tabId < 0) {
        sendResponse({ ok: false });
        return;
      }
      const tInfo = msg.track;
      const size = Number(tInfo.size) || 0;
      const minBytes = Math.max(0, Number(cachedSettings.minFileSizeKB) || 0) * 1024;
      if (size > 0 && minBytes > 0 && size < minBytes) {
        sendResponse({ ok: false, skipped: 'below_min_size' });
        return;
      }

      const { format, ext } = detectFormat(tInfo.url, tInfo.mimeType);
      const pageUrl = (tab && tab.url) || tInfo.pageUrl || '';
      const tabTitle = (tab && tab.title) || tInfo.pageTitle || '';
      const favIconUrl = (tab && tab.favIconUrl) || '';
      const site = getHostname(pageUrl) || getHostname(tInfo.url) || 'web';
      const title = chooseBestTitle(tInfo.title, tInfo.url, tabTitle, tabId, '');

      const saved = upsertTrack({
        url: tInfo.url,
        blobId: tInfo.blobId || null,
        tabId,
        title,
        format,
        ext,
        mimeType: tInfo.mimeType || '',
        size,
        site,
        pageUrl,
        favIconUrl
      });
      sendResponse({ ok: true, track: saved });
    });
    return true;
  }

  if (msg.type === 'MEDIA_SESSION_UPDATE' && msg.metadata) {
    initPromise.then(() => {
      const tabId = sender && sender.tab ? sender.tab.id : -1;
      if (tabId >= 0 && msg.metadata.title) {
        mediaSessionByTab.set(tabId, {
          title: msg.metadata.title,
          artwork: msg.metadata.artwork || '',
          updatedAt: Date.now()
        });
        // Enrich the most recent cryptic track on this tab if captured within the last 10s
        const now = Date.now();
        const recent = tracks.find(
          (t) => t.tabId === tabId && !t.customRenamed && now - t.capturedAt < 10000 && isCrypticTitle(t.title)
        );
        if (recent) {
          recent.title = msg.metadata.title;
          persistTracksSoon();
          broadcastTracksUpdated();
        }
      }
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === 'REMOVE_TRACK') {
    initPromise.then(() => {
      const target = tracks.find((t) => t.id === msg.id);
      tracks = tracks.filter((t) => t.id !== msg.id);
      persistTracksSoon();
      if (target) updateBadgeForTab(target.tabId);
      broadcastTracksUpdated();
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === 'REMOVE_ALL_TRACKS') {
    initPromise.then(async () => {
      const affectedTabs = new Set(tracks.map((t) => t.tabId));
      if (typeof msg.tabId === 'number') {
        tracks = tracks.filter((t) => t.tabId !== msg.tabId);
      } else {
        tracks = [];
      }
      persistTracksSoon();
      for (const tid of affectedTabs) {
        await updateBadgeForTab(tid);
      }
      broadcastTracksUpdated();
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === 'RENAME_TRACK') {
    initPromise.then(() => {
      const tr = tracks.find((t) => t.id === msg.id);
      if (tr && typeof msg.title === 'string' && msg.title.trim()) {
        tr.title = msg.title.trim();
        tr.customRenamed = true;
        persistTracksSoon();
        broadcastTracksUpdated();
      }
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.type === 'TRIGGER_SCAN') {
    (async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        if (!tab || !tab.id || !/^https?:/i.test(tab.url || '')) {
          sendResponse({ ok: false, error: 'Unsupported tab URL' });
          return;
        }
        try {
          await chrome.tabs.sendMessage(tab.id, { type: 'SCAN_PAGE' });
        } catch {
          // Tab was open before extension install/reload — inject scripts on demand
          await chrome.scripting.executeScript({
            target: { tabId: tab.id, allFrames: true },
            files: ['injected.js'],
            world: 'MAIN'
          });
          await chrome.scripting.executeScript({
            target: { tabId: tab.id, allFrames: true },
            files: ['content.js'],
            world: 'ISOLATED'
          });
          await chrome.tabs.sendMessage(tab.id, { type: 'SCAN_PAGE' });
        }
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: err && err.message ? err.message : 'Scan failed' });
      }
    })();
    return true;
  }

  return false;
});

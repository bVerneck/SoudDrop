(function () {
  'use strict';

  const {
    DEFAULT_SETTINGS,
    sanitizeFilename,
    sanitizeSubfolderPath,
    buildOutputFilename,
    formatBytes,
    formatTime,
    t
  } = window.ACUtils;

  const ACStorageFS = window.ACStorageFS;
  const ACAudioConverter = window.ACAudioConverter;

  const SETTINGS_LOCAL_KEY = 'ac_settings';

  // DOM References
  const el = {
    appTitle: document.getElementById('appTitle'),
    appVersion: document.getElementById('appVersion'),
    scopeToggleBtn: document.getElementById('scopeToggleBtn'),
    scopeLabel: document.getElementById('scopeLabel'),
    openSettingsBtn: document.getElementById('openSettingsBtn'),
    savingToLabel: document.getElementById('savingToLabel'),
    destValueBadge: document.getElementById('destValueBadge'),
    changeDestBtn: document.getElementById('changeDestBtn'),
    refreshBtn: document.getElementById('refreshBtn'),
    trackList: document.getElementById('trackList'),
    emptyState: document.getElementById('emptyState'),
    emptyTitle: document.getElementById('emptyTitle'),
    emptyStep1: document.getElementById('emptyStep1'),
    emptyStep2: document.getElementById('emptyStep2'),
    emptyStep3: document.getElementById('emptyStep3'),
    emptyRescanBtn: document.getElementById('emptyRescanBtn'),
    muteBtn: document.getElementById('muteBtn'),
    volumeIcon: document.getElementById('volumeIcon'),
    volumeSlider: document.getElementById('volumeSlider'),
    volumePercent: document.getElementById('volumePercent'),
    removeAllBtn: document.getElementById('removeAllBtn'),
    removeAllLabel: document.getElementById('removeAllLabel'),
    downloadAllBtn: document.getElementById('downloadAllBtn'),
    downloadAllLabel: document.getElementById('downloadAllLabel'),
    formatPopover: document.getElementById('formatPopover'),
    popoverOrigText: document.getElementById('popoverOrigText'),
    popoverOrigBadge: document.getElementById('popoverOrigBadge'),
    popoverMp3Badge: document.getElementById('popoverMp3Badge'),
    popoverWavBadge: document.getElementById('popoverWavBadge'),
    settingsModalBackdrop: document.getElementById('settingsModalBackdrop'),
    settingsHeading: document.getElementById('settingsHeading'),
    closeSettingsBtn: document.getElementById('closeSettingsBtn'),
    downloadLocationHeading: document.getElementById('downloadLocationHeading'),
    modeCustomCard: document.getElementById('modeCustomCard'),
    modeCustomRadio: document.getElementById('modeCustomRadio'),
    modeCustomTitle: document.getElementById('modeCustomTitle'),
    modeCustomDesc: document.getElementById('modeCustomDesc'),
    modeCustomDetails: document.getElementById('modeCustomDetails'),
    selectedFolderName: document.getElementById('selectedFolderName'),
    folderPermBadge: document.getElementById('folderPermBadge'),
    pickFolderBtn: document.getElementById('pickFolderBtn'),
    clearFolderBtn: document.getElementById('clearFolderBtn'),
    fsUnsupportedNotice: document.getElementById('fsUnsupportedNotice'),
    modeSubfolderCard: document.getElementById('modeSubfolderCard'),
    modeSubfolderRadio: document.getElementById('modeSubfolderRadio'),
    modeSubfolderTitle: document.getElementById('modeSubfolderTitle'),
    modeSubfolderDesc: document.getElementById('modeSubfolderDesc'),
    modeSubfolderDetails: document.getElementById('modeSubfolderDetails'),
    subfolderLabel: document.getElementById('subfolderLabel'),
    chromeSubfolderInput: document.getElementById('chromeSubfolderInput'),
    pathPreviewText: document.getElementById('pathPreviewText'),
    modeAskCard: document.getElementById('modeAskCard'),
    modeAskRadio: document.getElementById('modeAskRadio'),
    modeAskTitle: document.getElementById('modeAskTitle'),
    modeAskDesc: document.getElementById('modeAskDesc'),
    organizeBySiteCheckbox: document.getElementById('organizeBySiteCheckbox'),
    organizeBySiteLabel: document.getElementById('organizeBySiteLabel'),
    defaultFormatHeading: document.getElementById('defaultFormatHeading'),
    defaultFormatSelect: document.getElementById('defaultFormatSelect'),
    resetFormatBtn: document.getElementById('resetFormatBtn'),
    captureAndLangHeading: document.getElementById('captureAndLangHeading'),
    minFileSizeLabel: document.getElementById('minFileSizeLabel'),
    minFileSizeInput: document.getElementById('minFileSizeInput'),
    languageLabel: document.getElementById('languageLabel'),
    languageSelect: document.getElementById('languageSelect'),
    cancelSettingsBtn: document.getElementById('cancelSettingsBtn'),
    saveSettingsBtn: document.getElementById('saveSettingsBtn'),
    toast: document.getElementById('toast')
  };

  // Application State
  let settings = { ...DEFAULT_SETTINGS };
  let allTracks = [];
  let activeTabId = null;
  let quickSiteFilter = '';
  let popoverTrackId = null;
  let isBatchDownloading = false;
  let toastTimer = null;
  let activeRenameTrackId = null;
  let pendingRenderAfterRename = false;
  let pendingSeek = null; // { trackId, ratio }

  // Audio Player State
  const audioPlayer = new Audio();
  audioPlayer.preload = 'metadata';
  let playingTrackId = null;
  let isPlaying = false;
  let playingObjectUrl = null;
  const trackDurations = new Map();
  const trackPeaks = new Map();
  const trackDownloading = new Set();
  const trackDone = new Set();

  // Draft Settings inside modal
  let draftDirHandle = null;
  let draftCustomFolderName = '';
  let draftFolderCleared = false;

  function tr(key, vars) {
    return t(settings.language || 'pt-BR', key, vars);
  }

  function showToast(message, kind = 'info', duration = 3400) {
    if (toastTimer) clearTimeout(toastTimer);
    el.toast.textContent = message;
    el.toast.className = `toast ${kind}`;
    toastTimer = setTimeout(() => {
      el.toast.classList.add('hidden');
    }, duration);
  }

  function hashSeed(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function getFallbackPeaks(trackId, count = 56) {
    if (trackPeaks.has(trackId)) return trackPeaks.get(trackId);
    let seed = hashSeed(trackId);
    const bars = [];
    for (let i = 0; i < count; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const r = (seed % 1000) / 1000;
      const env = Math.sin((i / count) * Math.PI);
      bars.push(Math.max(0.16, Math.min(1, 0.2 + r * 0.55 + env * 0.25)));
    }
    trackPeaks.set(trackId, bars);
    return bars;
  }

  function drawWaveform(canvas, peaks, progressRatio) {
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || 240;
    const height = canvas.clientHeight || 26;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const count = peaks.length;
    const gap = 1.5;
    const barW = Math.max(1.5, (width - gap * (count - 1)) / count);

    for (let i = 0; i < count; i++) {
      const x = i * (barW + gap);
      const barH = Math.max(3, peaks[i] * (height - 2));
      const y = (height - barH) / 2;
      const barPos = (i + 0.5) / count;
      ctx.fillStyle = barPos <= progressRatio ? '#0EA5E9' : '#475569';
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(x, y, barW, barH, 1.5);
      } else {
        ctx.rect(x, y, barW, barH);
      }
      ctx.fill();
    }
  }

  function updateDestinationBar() {
    el.savingToLabel.textContent = tr('savingTo');
    el.changeDestBtn.textContent = tr('change');

    if (settings.downloadMode === 'custom_folder') {
      const name = settings.customFolderName || tr('noFolderSelected');
      el.destValueBadge.textContent = settings.organizeBySite && settings.customFolderName
        ? `${name} / <site>`
        : name;
    } else if (settings.downloadMode === 'ask_every_time') {
      el.destValueBadge.textContent = tr('askEveryTimeShort');
    } else {
      const sub = sanitizeSubfolderPath(settings.chromeSubfolder || '');
      const base = sub ? `${tr('downloadsRoot')} / ${sub}` : tr('downloadsRoot');
      el.destValueBadge.textContent = settings.organizeBySite ? `${base} / <site>` : base;
    }
  }

  function applyLocalization() {
    document.documentElement.lang = settings.language === 'en' ? 'en' : 'pt-BR';
    el.appTitle.textContent = tr('appTitle');
    el.appVersion.textContent = tr('version');
    el.scopeLabel.textContent = settings.scope === 'all_tabs' ? tr('scopeAllTabs') : tr('scopeCurrentTab');
    el.scopeToggleBtn.classList.toggle('all-tabs', settings.scope === 'all_tabs');
    el.refreshBtn.title = tr('refreshTitle');

    el.emptyTitle.textContent = tr('emptyTitle');
    el.emptyStep1.textContent = tr('emptyStep1');
    el.emptyStep2.textContent = tr('emptyStep2');
    el.emptyStep3.textContent = tr('emptyStep3');
    el.emptyRescanBtn.textContent = tr('rescanBtn');
    el.removeAllLabel.textContent = tr('removeAll');

    // Popover labels
    el.popoverOrigBadge.textContent = tr('formatBadgeStandard');
    el.popoverMp3Badge.textContent = 'MP3';
    el.popoverWavBadge.textContent = 'WAV';

    // Settings modal labels
    el.settingsHeading.textContent = tr('settingsTitle');
    el.downloadLocationHeading.textContent = tr('downloadLocationHeading');
    el.modeCustomTitle.textContent = tr('modeCustomFolderTitle');
    el.modeCustomDesc.textContent = tr('modeCustomFolderDesc');
    el.pickFolderBtn.textContent = tr('chooseFolder');
    el.clearFolderBtn.textContent = tr('clearFolder');
    el.modeSubfolderTitle.textContent = tr('modeChromeSubfolderTitle');
    el.modeSubfolderDesc.textContent = tr('modeChromeSubfolderDesc');
    el.subfolderLabel.textContent = tr('subfolderLabel');
    el.chromeSubfolderInput.placeholder = tr('subfolderPlaceholder');
    el.modeAskTitle.textContent = tr('modeAskTitle');
    el.modeAskDesc.textContent = tr('modeAskDesc');
    el.organizeBySiteLabel.textContent = tr('organizeBySiteLabel');
    el.defaultFormatHeading.textContent = tr('defaultFormatHeading');
    el.defaultFormatSelect.options[0].textContent = tr('formatAlwaysAsk');
    el.defaultFormatSelect.options[1].textContent = tr('formatOriginalOption');
    el.defaultFormatSelect.options[2].textContent = tr('formatMp3192Option');
    el.defaultFormatSelect.options[3].textContent = tr('formatMp3320Option');
    el.defaultFormatSelect.options[4].textContent = tr('formatWavOption');
    el.resetFormatBtn.textContent = tr('reset');
    el.captureAndLangHeading.textContent = tr('captureAndLangHeading');
    el.minFileSizeLabel.textContent = tr('minFileSizeLabel');
    el.languageLabel.textContent = tr('languageLabel');
    el.cancelSettingsBtn.textContent = tr('cancel');
    el.saveSettingsBtn.textContent = tr('saveChanges');

    updateDestinationBar();
  }

  function getVisibleTracks() {
    const filtered = allTracks.filter((track) => {
      if (settings.scope === 'current_tab' && typeof activeTabId === 'number') {
        if (track.tabId !== activeTabId) return false;
      }
      if (quickSiteFilter) {
        if (!String(track.site || '').toLowerCase().includes(quickSiteFilter)) return false;
      }
      return true;
    });

    filtered.sort((a, b) => (b.capturedAt || 0) - (a.capturedAt || 0));
    return filtered;
  }

  function renderTracks() {
    if (activeRenameTrackId) {
      pendingRenderAfterRename = true;
      return;
    }
    const visible = getVisibleTracks();

    el.trackList.innerHTML = '';
    el.emptyState.classList.toggle('hidden', visible.length > 0);
    el.trackList.classList.toggle('hidden', visible.length === 0);

    el.removeAllBtn.disabled = visible.length === 0 || isBatchDownloading;
    el.downloadAllBtn.disabled = visible.length === 0 || isBatchDownloading;

    if (!isBatchDownloading) {
      el.downloadAllLabel.textContent = visible.length > 0
        ? `${tr('downloadAll')} (${visible.length})`
        : tr('downloadAll');
    }

    for (const track of visible) {
      const card = document.createElement('article');
      card.className = 'track-card';
      if (playingTrackId === track.id && isPlaying) {
        card.classList.add('playing');
      }
      card.dataset.trackId = track.id;

      // Top row
      const top = document.createElement('div');
      top.className = 'track-top';

      const metaLeft = document.createElement('div');
      metaLeft.className = 'track-meta-left';

      if (track.favIconUrl && /^https?:/i.test(track.favIconUrl)) {
        const img = document.createElement('img');
        img.className = 'track-favicon';
        img.src = track.favIconUrl;
        img.alt = '';
        img.onerror = () => {
          const fallback = document.createElement('span');
          fallback.className = 'track-favicon-fallback';
          fallback.textContent = (track.site || 'A').charAt(0).toUpperCase();
          img.replaceWith(fallback);
        };
        metaLeft.appendChild(img);
      } else {
        const fallback = document.createElement('span');
        fallback.className = 'track-favicon-fallback';
        fallback.textContent = (track.site || 'A').charAt(0).toUpperCase();
        metaLeft.appendChild(fallback);
      }

      const titleSpan = document.createElement('span');
      titleSpan.className = 'track-title';
      titleSpan.textContent = track.title || 'Audio Track';
      titleSpan.title = `${track.title}\n${track.site || ''}\n(${tr('renameHint')})`;
      titleSpan.addEventListener('dblclick', () => startInlineRename(track, titleSpan));

      const formatPill = document.createElement('span');
      formatPill.className = 'format-pill';
      formatPill.textContent = (track.format || 'AUDIO').toUpperCase();

      const sizeSpan = document.createElement('span');
      sizeSpan.className = 'track-size';
      sizeSpan.textContent = formatBytes(track.size);

      metaLeft.appendChild(titleSpan);
      metaLeft.appendChild(formatPill);
      metaLeft.appendChild(sizeSpan);

      // Action buttons
      const actions = document.createElement('div');
      actions.className = 'track-actions';

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'sq-btn sq-btn-play';
      playBtn.title = tr('playTitle');
      const currentlyPlaying = playingTrackId === track.id && isPlaying;
      playBtn.innerHTML = currentlyPlaying
        ? '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>'
        : '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><polygon points="6,4 20,12 6,20"/></svg>';
      playBtn.addEventListener('click', () => togglePlayTrack(track));

      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = 'sq-btn sq-btn-download';
      if (trackDone.has(track.id)) dlBtn.classList.add('done');
      dlBtn.title = tr('downloadTitle');
      dlBtn.disabled = trackDownloading.has(track.id);
      if (trackDownloading.has(track.id)) {
        dlBtn.innerHTML = '<svg class="spinning" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="9" stroke-dasharray="40" stroke-dashoffset="15"/></svg>';
      } else if (trackDone.has(track.id)) {
        dlBtn.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
      } else {
        dlBtn.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
      }
      dlBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        onDownloadButtonClick(track, dlBtn);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'sq-btn sq-btn-delete';
      delBtn.title = tr('deleteTitle');
      delBtn.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>';
      delBtn.addEventListener('click', () => removeSingleTrack(track.id));

      actions.appendChild(playBtn);
      actions.appendChild(dlBtn);
      actions.appendChild(delBtn);

      top.appendChild(metaLeft);
      top.appendChild(actions);

      // Waveform + Timestamp Row
      const waveRow = document.createElement('div');
      waveRow.className = 'track-wave-row';

      const canvas = document.createElement('canvas');
      canvas.className = 'waveform-canvas';
      canvas.dataset.trackId = track.id;
      canvas.addEventListener('click', (evt) => seekOnCanvas(track, canvas, evt));

      const timeSpan = document.createElement('span');
      timeSpan.className = 'track-time';
      timeSpan.dataset.timeFor = track.id;
      const dur = trackDurations.get(track.id) || 0;
      const cur = playingTrackId === track.id ? audioPlayer.currentTime : 0;
      timeSpan.textContent = `${formatTime(cur)} / ${dur > 0 ? formatTime(dur) : '--:--'}`;

      waveRow.appendChild(canvas);
      waveRow.appendChild(timeSpan);

      card.appendChild(top);
      card.appendChild(waveRow);
      el.trackList.appendChild(card);

      const ratio = playingTrackId === track.id && audioPlayer.duration > 0
        ? audioPlayer.currentTime / audioPlayer.duration
        : 0;
      requestAnimationFrame(() => drawWaveform(canvas, getFallbackPeaks(track.id), ratio));
    }
  }

  function startInlineRename(track, titleSpan) {
    activeRenameTrackId = track.id;
    pendingRenderAfterRename = false;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'track-rename-input';
    input.value = track.title || '';
    titleSpan.replaceWith(input);
    input.focus();
    input.select();

    let committed = false;
    const finish = () => {
      activeRenameTrackId = null;
      pendingRenderAfterRename = false;
      renderTracks();
    };

    const commit = () => {
      if (committed) return;
      committed = true;
      const next = input.value.trim();
      if (next && next !== track.title) {
        track.title = next;
        track.customRenamed = true;
        chrome.runtime.sendMessage({ type: 'RENAME_TRACK', id: track.id, title: next }).catch(() => {});
      }
      finish();
    };

    input.addEventListener('blur', commit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') commit();
      if (e.key === 'Escape') {
        committed = true;
        finish();
      }
    });
  }

  function getNormalizedVolume() {
    const num = Number(settings.volume);
    const pct = Number.isFinite(num) ? Math.max(0, Math.min(100, num)) : 78;
    return pct / 100;
  }

  function cleanupPlayingObjectUrl() {
    if (playingObjectUrl) {
      URL.revokeObjectURL(playingObjectUrl);
      playingObjectUrl = null;
    }
  }

  async function togglePlayTrack(track) {
    if (playingTrackId === track.id) {
      if (isPlaying) {
        audioPlayer.pause();
        isPlaying = false;
      } else {
        try {
          await audioPlayer.play();
          isPlaying = true;
        } catch (err) {
          showToast(err.message || 'Playback error', 'error');
        }
      }
      renderTracks();
      return;
    }

    audioPlayer.pause();
    cleanupPlayingObjectUrl();
    playingTrackId = track.id;
    isPlaying = false;

    try {
      const needsBlobProxy =
        track.url.startsWith('blob:') ||
        track.url.startsWith('webaudio://') ||
        track.format === 'HLS' ||
        /\.m3u8(\?|$)/i.test(track.url);

      if (needsBlobProxy) {
        const blob = await ACAudioConverter.fetchTrackBlob(track);
        playingObjectUrl = URL.createObjectURL(blob);
        audioPlayer.src = playingObjectUrl;
        extractPeaksForTrack(track.id, blob);
      } else {
        audioPlayer.src = track.url;
        // Fetch asynchronously in background for real waveform peaks (non-blocking)
        ACAudioConverter.fetchTrackBlob(track)
          .then((blob) => extractPeaksForTrack(track.id, blob))
          .catch(() => {});
      }

      audioPlayer.volume = getNormalizedVolume();
      await audioPlayer.play();
      isPlaying = true;
    } catch (err) {
      // Fallback: try fetching via content.js inside page context
      try {
        const blob = await ACAudioConverter.fetchTrackBlob(track);
        cleanupPlayingObjectUrl();
        playingObjectUrl = URL.createObjectURL(blob);
        audioPlayer.src = playingObjectUrl;
        audioPlayer.volume = getNormalizedVolume();
        await audioPlayer.play();
        isPlaying = true;
        extractPeaksForTrack(track.id, blob);
      } catch (innerErr) {
        playingTrackId = null;
        isPlaying = false;
        showToast(innerErr.message || err.message || 'Unable to preview audio.', 'error');
      }
    }
    renderTracks();
  }

  async function extractPeaksForTrack(trackId, blob) {
    if (!blob || blob.size > 40 * 1024 * 1024) return;
    try {
      const buf = await blob.arrayBuffer();
      const peaks = await ACAudioConverter.extractWaveformPeaks(buf, 56);
      if (peaks) {
        trackPeaks.set(trackId, peaks);
        const canvas = el.trackList.querySelector(`canvas[data-track-id="${trackId}"]`);
        if (canvas) {
          const ratio = playingTrackId === trackId && audioPlayer.duration > 0
            ? audioPlayer.currentTime / audioPlayer.duration
            : 0;
          drawWaveform(canvas, peaks, ratio);
        }
      }
    } catch {
      // Keep deterministic fallback peaks
    }
  }

  function seekOnCanvas(track, canvas, evt) {
    const rect = canvas.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (evt.clientX - rect.left) / rect.width));
    if (playingTrackId !== track.id) {
      pendingSeek = { trackId: track.id, ratio: pct };
      togglePlayTrack(track).then(() => {
        if (
          pendingSeek &&
          pendingSeek.trackId === track.id &&
          Number.isFinite(audioPlayer.duration) &&
          audioPlayer.duration > 0
        ) {
          audioPlayer.currentTime = pendingSeek.ratio * audioPlayer.duration;
          pendingSeek = null;
          updateActivePlayProgress();
        }
      });
      return;
    }
    if (Number.isFinite(audioPlayer.duration) && audioPlayer.duration > 0) {
      audioPlayer.currentTime = pct * audioPlayer.duration;
      updateActivePlayProgress();
    }
  }

  function updateActivePlayProgress() {
    if (!playingTrackId) return;
    const dur = audioPlayer.duration || trackDurations.get(playingTrackId) || 0;
    if (audioPlayer.duration && Number.isFinite(audioPlayer.duration)) {
      trackDurations.set(playingTrackId, audioPlayer.duration);
    }
    const timeEl = el.trackList.querySelector(`[data-time-for="${playingTrackId}"]`);
    if (timeEl) {
      timeEl.textContent = `${formatTime(audioPlayer.currentTime)} / ${dur > 0 ? formatTime(dur) : '--:--'}`;
    }
    const canvas = el.trackList.querySelector(`canvas[data-track-id="${playingTrackId}"]`);
    if (canvas) {
      const ratio = dur > 0 ? audioPlayer.currentTime / dur : 0;
      drawWaveform(canvas, getFallbackPeaks(playingTrackId), ratio);
    }
  }

  audioPlayer.addEventListener('loadedmetadata', () => {
    if (playingTrackId && Number.isFinite(audioPlayer.duration) && audioPlayer.duration > 0) {
      trackDurations.set(playingTrackId, audioPlayer.duration);
      if (pendingSeek && pendingSeek.trackId === playingTrackId) {
        audioPlayer.currentTime = pendingSeek.ratio * audioPlayer.duration;
        pendingSeek = null;
      }
      updateActivePlayProgress();
    }
  });
  audioPlayer.addEventListener('timeupdate', updateActivePlayProgress);
  audioPlayer.addEventListener('ended', () => {
    isPlaying = false;
    renderTracks();
  });

  // Format Popover (Slide 2)
  function hideFormatPopover() {
    popoverTrackId = null;
    el.formatPopover.classList.add('hidden');
  }

  function openFormatPopover(track, anchorBtn) {
    popoverTrackId = track.id;
    el.popoverOrigText.textContent = `${tr('formatOriginal')} (${(track.format || 'AUDIO').toUpperCase()})`;
    el.formatPopover.classList.remove('hidden');

    const rect = anchorBtn.getBoundingClientRect();
    const popW = 224;
    const popH = el.formatPopover.offsetHeight || 126;
    const left = Math.max(8, Math.min(window.innerWidth - popW - 8, rect.right - popW));
    let top = rect.bottom + 6;
    if (top + popH > window.innerHeight - 10) {
      top = Math.max(8, rect.top - popH - 6);
    }
    el.formatPopover.style.left = `${left}px`;
    el.formatPopover.style.top = `${top}px`;
  }

  function onDownloadButtonClick(track, anchorBtn) {
    if (settings.defaultFormat && settings.defaultFormat !== 'ask') {
      hideFormatPopover();
      handleDownloadTrack(track, settings.defaultFormat);
      return;
    }
    if (popoverTrackId === track.id && !el.formatPopover.classList.contains('hidden')) {
      hideFormatPopover();
    } else {
      openFormatPopover(track, anchorBtn);
    }
  }

  // CRITICAL: Acquire custom folder permission inside user gesture BEFORE async fetch/encode!
  async function acquireCustomFolderHandle() {
    let dirHandle = await ACStorageFS.getDirectoryHandle();
    if (!dirHandle) {
      const picked = await ACStorageFS.pickDirectory({ persist: true });
      if (!picked || !picked.handle) {
        showToast(tr('toastNeedCustomFolder'), 'error');
        return null;
      }
      dirHandle = picked.handle;
      settings.customFolderName = picked.name;
      await chrome.storage.local.set({ [SETTINGS_LOCAL_KEY]: settings });
      updateDestinationBar();
    }

    const ok = await ACStorageFS.ensureDirectoryPermission(dirHandle);
    if (!ok) {
      showToast(tr('toastPermissionDenied'), 'error');
      return null;
    }
    return dirHandle;
  }

  function downloadViaChromeAPI(blob, relativePath, saveAs) {
    return new Promise((resolve, reject) => {
      const objectUrl = URL.createObjectURL(blob);
      chrome.downloads.download(
        {
          url: objectUrl,
          filename: relativePath,
          saveAs: Boolean(saveAs),
          conflictAction: 'uniquify'
        },
        (downloadId) => {
          if (chrome.runtime.lastError) {
            URL.revokeObjectURL(objectUrl);
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          const cleanup = (delta) => {
            if (delta.id === downloadId && delta.state && delta.state.current !== 'in_progress') {
              chrome.downloads.onChanged.removeListener(cleanup);
              URL.revokeObjectURL(objectUrl);
            }
          };
          chrome.downloads.onChanged.addListener(cleanup);
          setTimeout(() => {
            chrome.downloads.onChanged.removeListener(cleanup);
            URL.revokeObjectURL(objectUrl);
          }, 60000);
          resolve(downloadId);
        }
      );
    });
  }

  async function savePreparedBlob(track, blob, ext, customDirHandle) {
    const filename = buildOutputFilename(track.title, ext);
    const siteSubfolder = settings.organizeBySite && track.site
      ? sanitizeFilename(track.site, 'site')
      : '';

    if (settings.downloadMode === 'custom_folder') {
      const res = await ACStorageFS.writeBlobToDirectory(customDirHandle, blob, filename, siteSubfolder);
      return `${res.folderPath}/${res.savedFilename}`;
    }

    if (settings.downloadMode === 'ask_every_time') {
      const target = siteSubfolder ? `${siteSubfolder}/${filename}` : filename;
      await downloadViaChromeAPI(blob, target, true);
      return target;
    }

    // Default: chrome_subfolder
    const sub = sanitizeSubfolderPath(settings.chromeSubfolder || '');
    const parts = [sub, siteSubfolder, filename].filter(Boolean);
    const fullRelPath = parts.join('/');
    await downloadViaChromeAPI(blob, fullRelPath, false);
    return `${tr('downloadsRoot')}/${fullRelPath}`;
  }

  async function handleDownloadTrack(track, targetFormat, preAuthorizedDirHandle = null, silentToast = false) {
    if (!track || trackDownloading.has(track.id)) return false;

    let customDirHandle = preAuthorizedDirHandle;
    if (settings.downloadMode === 'custom_folder' && !customDirHandle) {
      customDirHandle = await acquireCustomFolderHandle();
      if (!customDirHandle) return false;
    }

    trackDownloading.add(track.id);
    trackDone.delete(track.id);
    renderTracks();

    try {
      const { blob, ext } = await ACAudioConverter.prepareDownloadBlob(track, targetFormat);
      const savedPath = await savePreparedBlob(track, blob, ext, customDirHandle);
      trackDone.add(track.id);
      if (!silentToast) {
        showToast(tr('toastSavedIn', { path: savedPath }), 'success');
      }
      setTimeout(() => {
        trackDone.delete(track.id);
        renderTracks();
      }, 3000);
      return true;
    } catch (err) {
      if (!silentToast) {
        showToast(
          tr('toastDownloadError', {
            title: track.title || 'audio',
            error: err && err.message ? err.message : 'Error'
          }),
          'error',
          4500
        );
      }
      return false;
    } finally {
      trackDownloading.delete(track.id);
      renderTracks();
    }
  }

  async function handleDownloadAll() {
    const visible = getVisibleTracks();
    if (visible.length === 0) {
      showToast(tr('toastNoTracksToDownload'), 'error');
      return;
    }

    let customDirHandle = null;
    if (settings.downloadMode === 'custom_folder') {
      customDirHandle = await acquireCustomFolderHandle();
      if (!customDirHandle) return;
    }

    const fmt = settings.defaultFormat && settings.defaultFormat !== 'ask'
      ? settings.defaultFormat
      : 'original';

    isBatchDownloading = true;
    renderTracks();

    let okCount = 0;
    let failCount = 0;
    for (let i = 0; i < visible.length; i++) {
      el.downloadAllLabel.textContent = tr('downloadingProgress', {
        current: i + 1,
        total: visible.length
      });
      const success = await handleDownloadTrack(visible[i], fmt, customDirHandle, true);
      if (success) okCount += 1;
      else failCount += 1;
    }

    isBatchDownloading = false;
    renderTracks();
    if (okCount > 0 && failCount === 0) {
      showToast(tr('toastBatchDone', { count: okCount }), 'success');
    } else if (okCount > 0 && failCount > 0) {
      showToast(tr('toastBatchPartial', { ok: okCount, fail: failCount }), 'info', 4200);
    } else {
      showToast(tr('toastBatchFailed'), 'error', 4200);
    }
  }

  function removeSingleTrack(id) {
    if (playingTrackId === id) {
      audioPlayer.pause();
      cleanupPlayingObjectUrl();
      playingTrackId = null;
      isPlaying = false;
    }
    chrome.runtime.sendMessage({ type: 'REMOVE_TRACK', id }).catch(() => {});
  }

  function removeAllVisibleTracks() {
    audioPlayer.pause();
    cleanupPlayingObjectUrl();
    playingTrackId = null;
    isPlaying = false;

    const payload = settings.scope === 'current_tab' && typeof activeTabId === 'number'
      ? { type: 'REMOVE_ALL_TRACKS', tabId: activeTabId }
      : { type: 'REMOVE_ALL_TRACKS' };

    chrome.runtime.sendMessage(payload).catch(() => {});
  }

  // Settings Modal
  function refreshModalModeStyles() {
    const mode = el.modeCustomRadio.checked
      ? 'custom_folder'
      : el.modeAskRadio.checked
        ? 'ask_every_time'
        : 'chrome_subfolder';

    el.modeCustomCard.classList.toggle('active', mode === 'custom_folder');
    el.modeSubfolderCard.classList.toggle('active', mode === 'chrome_subfolder');
    el.modeAskCard.classList.toggle('active', mode === 'ask_every_time');

    const rawSub = sanitizeSubfolderPath(el.chromeSubfolderInput.value || '');
    const orgPart = el.organizeBySiteCheckbox.checked ? '/artlist.io' : '';
    const base = rawSub ? `${tr('downloadsRoot')}/${rawSub}` : tr('downloadsRoot');
    el.pathPreviewText.textContent = `${tr('pathPreviewPrefix')} ${base}${orgPart}/musica.mp3`;
  }

  async function updateModalFolderStatus() {
    const supported = ACStorageFS.isSupported();
    el.pickFolderBtn.disabled = !supported;
    el.fsUnsupportedNotice.classList.toggle('hidden', supported);
    if (!supported) {
      el.fsUnsupportedNotice.textContent = tr('folderUnsupported');
    }

    el.selectedFolderName.textContent = draftCustomFolderName || tr('noFolderSelected');
    if (draftDirHandle) {
      const perm = await ACStorageFS.queryDirectoryPermission(draftDirHandle);
      el.folderPermBadge.classList.remove('hidden', 'prompt');
      if (perm === 'granted') {
        el.folderPermBadge.textContent = tr('permissionGranted');
      } else {
        el.folderPermBadge.textContent = tr('permissionPrompt');
        el.folderPermBadge.classList.add('prompt');
      }
    } else {
      el.folderPermBadge.classList.add('hidden');
    }
  }

  async function openSettingsModal() {
    draftFolderCleared = false;
    draftDirHandle = await ACStorageFS.getDirectoryHandle().catch(() => null);
    draftCustomFolderName = (draftDirHandle && draftDirHandle.name) || settings.customFolderName || '';

    el.modeCustomRadio.checked = settings.downloadMode === 'custom_folder';
    el.modeSubfolderRadio.checked = settings.downloadMode === 'chrome_subfolder';
    el.modeAskRadio.checked = settings.downloadMode === 'ask_every_time';
    if (!el.modeCustomRadio.checked && !el.modeSubfolderRadio.checked && !el.modeAskRadio.checked) {
      el.modeSubfolderRadio.checked = true;
    }

    el.chromeSubfolderInput.value = settings.chromeSubfolder ?? 'SoundDrop';
    el.organizeBySiteCheckbox.checked = Boolean(settings.organizeBySite);
    el.defaultFormatSelect.value = settings.defaultFormat || 'ask';
    el.minFileSizeInput.value = String(settings.minFileSizeKB ?? 10);
    el.languageSelect.value = settings.language || 'pt-BR';

    await updateModalFolderStatus();
    refreshModalModeStyles();
    el.settingsModalBackdrop.classList.remove('hidden');
  }

  function closeSettingsModal() {
    el.settingsModalBackdrop.classList.add('hidden');
  }

  async function saveSettingsFromModal() {
    const nextMode = el.modeCustomRadio.checked
      ? 'custom_folder'
      : el.modeAskRadio.checked
        ? 'ask_every_time'
        : 'chrome_subfolder';

    if (nextMode === 'custom_folder' && !draftDirHandle) {
      showToast(tr('toastNeedCustomFolder'), 'error');
      return;
    }

    if (draftFolderCleared) {
      await ACStorageFS.clearDirectoryHandle().catch(() => {});
      draftCustomFolderName = '';
    } else if (draftDirHandle) {
      await ACStorageFS.saveDirectoryHandle(draftDirHandle).catch(() => {});
    }

    settings = {
      ...settings,
      downloadMode: nextMode,
      chromeSubfolder: sanitizeSubfolderPath(el.chromeSubfolderInput.value || ''),
      customFolderName: draftCustomFolderName || '',
      organizeBySite: el.organizeBySiteCheckbox.checked,
      defaultFormat: el.defaultFormatSelect.value || 'ask',
      minFileSizeKB: Math.max(0, Number(el.minFileSizeInput.value) || 0),
      language: el.languageSelect.value || 'pt-BR'
    };

    await chrome.storage.local.set({ [SETTINGS_LOCAL_KEY]: settings });
    applyLocalization();
    renderTracks();
    closeSettingsModal();
    showToast(tr('toastSettingsSaved'), 'success');
  }

  function updateVolumeUI() {
    const raw = Number(settings.volume);
    const val = Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : 78;
    el.volumeSlider.value = String(val);
    el.volumePercent.textContent = `${val}%`;
    el.volumeSlider.style.background = `linear-gradient(to right, #0EA5E9 0%, #0EA5E9 ${val}%, #1E293B ${val}%, #1E293B 100%)`;
    audioPlayer.volume = val / 100;

    if (val === 0) {
      el.volumeIcon.innerHTML =
        '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>' +
        '<line x1="23" y1="9" x2="17" y2="15"></line>' +
        '<line x1="17" y1="9" x2="23" y2="15"></line>';
    } else if (val < 50) {
      el.volumeIcon.innerHTML =
        '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>' +
        '<path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>';
    } else {
      el.volumeIcon.innerHTML =
        '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>' +
        '<path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>' +
        '<path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>';
    }
  }

  // Event Wiring
  function bindEvents() {
    el.scopeToggleBtn.addEventListener('click', async () => {
      settings.scope = settings.scope === 'current_tab' ? 'all_tabs' : 'current_tab';
      await chrome.storage.local.set({ [SETTINGS_LOCAL_KEY]: settings });
      applyLocalization();
      renderTracks();
    });

    el.openSettingsBtn.addEventListener('click', openSettingsModal);
    el.changeDestBtn.addEventListener('click', openSettingsModal);
    el.closeSettingsBtn.addEventListener('click', closeSettingsModal);
    el.cancelSettingsBtn.addEventListener('click', closeSettingsModal);
    el.saveSettingsBtn.addEventListener('click', saveSettingsFromModal);

    el.settingsModalBackdrop.addEventListener('click', (e) => {
      if (e.target === el.settingsModalBackdrop) closeSettingsModal();
    });

    [
      [el.modeCustomCard, el.modeCustomRadio],
      [el.modeSubfolderCard, el.modeSubfolderRadio],
      [el.modeAskCard, el.modeAskRadio]
    ].forEach(([card, radio]) => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('button, input')) return;
        radio.checked = true;
        refreshModalModeStyles();
      });
    });

    el.chromeSubfolderInput.addEventListener('focus', () => {
      el.modeSubfolderRadio.checked = true;
      refreshModalModeStyles();
    });

    [el.modeCustomRadio, el.modeSubfolderRadio, el.modeAskRadio].forEach((r) => {
      r.addEventListener('change', refreshModalModeStyles);
    });
    el.chromeSubfolderInput.addEventListener('input', refreshModalModeStyles);
    el.organizeBySiteCheckbox.addEventListener('change', refreshModalModeStyles);

    el.pickFolderBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      try {
        const res = await ACStorageFS.pickDirectory({ persist: false });
        if (res && res.handle) {
          draftDirHandle = res.handle;
          draftCustomFolderName = res.name;
          draftFolderCleared = false;
          el.modeCustomRadio.checked = true;
          refreshModalModeStyles();
          await updateModalFolderStatus();
          showToast(tr('toastFolderSelected', { name: res.name }), 'success');
        }
      } catch (err) {
        showToast(err && err.message ? err.message : 'Folder picker error', 'error');
      }
    });

    el.clearFolderBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      draftDirHandle = null;
      draftCustomFolderName = '';
      draftFolderCleared = true;
      await updateModalFolderStatus();
    });

    el.resetFormatBtn.addEventListener('click', () => {
      el.defaultFormatSelect.value = 'ask';
    });

    // Quick scan / refresh
    const triggerScan = () => {
      el.refreshBtn.classList.add('spinning');
      showToast(tr('toastRescanStarted'), 'info', 1600);
      chrome.runtime.sendMessage({ type: 'TRIGGER_SCAN' }, () => {
        void chrome.runtime.lastError;
        setTimeout(() => el.refreshBtn.classList.remove('spinning'), 700);
      });
    };
    el.refreshBtn.addEventListener('click', triggerScan);
    el.emptyRescanBtn.addEventListener('click', triggerScan);

    // Quick site pills
    document.querySelectorAll('.site-pill').forEach((pill) => {
      pill.addEventListener('click', () => {
        const siteDomain = pill.dataset.site || '';
        const siteUrl = pill.dataset.url || '';
        const hasTracks = allTracks.some((trItem) =>
          (trItem.site || '').toLowerCase().includes(siteDomain)
        );
        if (hasTracks) {
          quickSiteFilter = quickSiteFilter === siteDomain ? '' : siteDomain;
          document.querySelectorAll('.site-pill').forEach((p) => {
            p.classList.toggle('active', p.dataset.site === quickSiteFilter);
          });
          renderTracks();
        } else if (siteUrl) {
          chrome.tabs.create({ url: siteUrl });
        }
      });
    });

    // Volume slider
    let prevVolume = 78;
    el.volumeSlider.addEventListener('input', () => {
      settings.volume = Number(el.volumeSlider.value);
      if (settings.volume > 0) prevVolume = settings.volume;
      updateVolumeUI();
    });
    el.volumeSlider.addEventListener('change', () => {
      chrome.storage.local.set({ [SETTINGS_LOCAL_KEY]: settings }).catch(() => {});
    });
    el.muteBtn.addEventListener('click', () => {
      if (settings.volume > 0) {
        prevVolume = settings.volume;
        settings.volume = 0;
      } else {
        settings.volume = prevVolume || 78;
      }
      updateVolumeUI();
      chrome.storage.local.set({ [SETTINGS_LOCAL_KEY]: settings }).catch(() => {});
    });

    // Batch actions
    el.removeAllBtn.addEventListener('click', removeAllVisibleTracks);
    el.downloadAllBtn.addEventListener('click', handleDownloadAll);

    // Format popover options
    el.formatPopover.querySelectorAll('.format-option').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fmt = btn.dataset.format || 'original';
        const targetTrack = allTracks.find((trItem) => trItem.id === popoverTrackId);
        hideFormatPopover();
        if (targetTrack) {
          handleDownloadTrack(targetTrack, fmt);
        }
      });
    });

    document.addEventListener('click', (e) => {
      if (!el.formatPopover.classList.contains('hidden') && !el.formatPopover.contains(e.target)) {
        hideFormatPopover();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        hideFormatPopover();
        if (!el.settingsModalBackdrop.classList.contains('hidden')) {
          closeSettingsModal();
        }
      }
    });

    // Background live updates
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg || !msg.type) return;
      if (msg.type === 'TRACKS_UPDATED' && Array.isArray(msg.tracks)) {
        allTracks = msg.tracks;
        renderTracks();
      } else if (msg.type === 'ACTIVE_TAB_CHANGED' && typeof msg.tabId === 'number') {
        activeTabId = msg.tabId;
        renderTracks();
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        chrome.runtime.sendMessage({ type: 'GET_STATE' }, (resp) => {
          void chrome.runtime.lastError;
          if (resp && resp.ok) {
            allTracks = Array.isArray(resp.tracks) ? resp.tracks : [];
            if (typeof resp.activeTabId === 'number') {
              activeTabId = resp.activeTabId;
            }
            renderTracks();
          }
        });
      }
    });
  }

  async function init() {
    bindEvents();

    try {
      const localData = await chrome.storage.local.get(SETTINGS_LOCAL_KEY);
      if (localData && localData[SETTINGS_LOCAL_KEY]) {
        settings = { ...DEFAULT_SETTINGS, ...localData[SETTINGS_LOCAL_KEY] };
      }
    } catch {
      // Use default settings
    }

    // Sync customFolderName from IndexedDB if available
    try {
      const handle = await ACStorageFS.getDirectoryHandle();
      if (handle && handle.name && settings.customFolderName !== handle.name) {
        settings.customFolderName = handle.name;
      }
    } catch {
      // Ignore IndexedDB error on startup
    }

    applyLocalization();
    updateVolumeUI();

    chrome.runtime.sendMessage({ type: 'GET_STATE' }, (resp) => {
      void chrome.runtime.lastError;
      if (resp && resp.ok) {
        allTracks = Array.isArray(resp.tracks) ? resp.tracks : [];
        if (typeof resp.activeTabId === 'number') {
          activeTabId = resp.activeTabId;
        }
      }
      renderTracks();

      const params = new URLSearchParams(window.location.search);
      if (params.get('view') === 'settings') {
        openSettingsModal();
      }
    });
  }

  init();
})();

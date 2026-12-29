/* ==========================================================================
   Japan 2027 — app.js
   Core application controller:
   - Versioned localStorage state manager (saveState() returns true/false)
   - Persistent Theme manager (Auto / Light / Dark via jhb2027_theme_v1)
   - Rolling Change History & Undo stack (12 snapshots, attachment-safe)
   - Lock/Unlock flow via TripCrypto.decryptFromUrl('./data.enc.json')
     * Auto-configures Google Sheet Sync if _syncConfig is bundled in vault
   - Secret ?demo=1 Interactive Sandbox (loads ./demo.json in memory only;
     never reads/writes localStorage trip data, Sync tokens, or Gemini API)
   - Shared Modal, Toast (with inline Undo action), Clipboard, and Tab Router
   - Top-bar Allergy Card, Alerts, Ask Gemini, Sync, and Lock
   - Tab 5 PWA / Sync (Appearance + Sync + History + Export + Reset)
   Zero plaintext trip data in source.
   ========================================================================== */

(function (global) {
  'use strict';

  const STATE_STORAGE_KEY = 'jhb2027_state_v8';
  const STATE_SCHEMA_VERSION = 8;
  const HISTORY_STORAGE_KEY = 'jhb2027_history_v1';
  const THEME_STORAGE_KEY = 'jhb2027_theme_v1';
  const MAX_HISTORY_ENTRIES = 12;

  const runtime = {
    unlocked: false,
    demoMode: false,
    demoHistory: [],
    activeTab: 'itinerary',
    state: null,
    lastSavedState: null,
    lastHistoryId: null,
    vaultSnapshot: null,
    activeSlotLabel: '',
    modalCleanup: null,
    booted: false,
    swStatus: 'Checking…',
    themePref: 'auto',
    resolvedTheme: 'light'
  };

  let dom = {};
  let themeMediaQuery = null;

  function qs(id) {
    return document.getElementById(id);
  }

  function isDemoUrl() {
    try {
      const params = new URLSearchParams(global.location.search || '');
      return params.get('demo') === '1';
    } catch (_) {
      return false;
    }
  }

  /* ------------------------------------------------------------------------
     Theme Manager (Auto / Light / Dark) — persists across vault resets
     ------------------------------------------------------------------------ */
  function normalizeThemePref(val) {
    return val === 'light' || val === 'dark' || val === 'auto' ? val : 'auto';
  }

  function loadThemePreference() {
    try {
      return normalizeThemePref(localStorage.getItem(THEME_STORAGE_KEY));
    } catch (_) {
      return 'auto';
    }
  }

  function resolveTheme(pref) {
    if (pref === 'light' || pref === 'dark') return pref;
    if (global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
    return 'light';
  }

  function formatThemeBadgeText(pref, resolved) {
    const capResolved = resolved === 'dark' ? 'Dark' : 'Light';
    if (pref === 'auto') return 'Auto (' + capResolved + ')';
    return capResolved;
  }

  function updateThemeControlsUi() {
    const badge = qs('themeActiveBadge');
    if (badge) {
      badge.textContent = formatThemeBadgeText(runtime.themePref, runtime.resolvedTheme);
    }
    document.querySelectorAll('[data-theme-choice]').forEach(function (btn) {
      const choice = btn.getAttribute('data-theme-choice');
      const isAct = choice === runtime.themePref;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
    });
  }

  function applyTheme(pref, options) {
    const opts = options || {};
    const normalized = normalizeThemePref(pref);
    const resolved = resolveTheme(normalized);

    runtime.themePref = normalized;
    runtime.resolvedTheme = resolved;

    if (opts.persist !== false && !runtime.demoMode) {
      try {
        localStorage.setItem(THEME_STORAGE_KEY, normalized);
      } catch (_) {}
    }

    if (document.documentElement) {
      document.documentElement.setAttribute('data-theme', resolved);
      document.documentElement.setAttribute('data-theme-pref', normalized);
    }

    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute('content', resolved === 'dark' ? '#0f172a' : '#3730A3');
    }

    updateThemeControlsUi();
    return resolved;
  }

  function initTheme() {
    applyTheme(loadThemePreference(), { persist: false });

    if (!themeMediaQuery && global.matchMedia) {
      themeMediaQuery = global.matchMedia('(prefers-color-scheme: dark)');
      const onSystemChange = function () {
        if (runtime.themePref === 'auto') {
          applyTheme('auto', { persist: false });
        }
      };
      if (typeof themeMediaQuery.addEventListener === 'function') {
        themeMediaQuery.addEventListener('change', onSystemChange);
      } else if (typeof themeMediaQuery.addListener === 'function') {
        themeMediaQuery.addListener(onSystemChange);
      }
    }
  }

  initTheme();

  /* ------------------------------------------------------------------------
     Shared Utilities
     ------------------------------------------------------------------------ */
  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function uid(prefix) {
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  }

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function toast(message, kind, opts) {
    if (!dom.toastHost || !message) return;
    const options = opts || {};
    const hasAction = Boolean(options.actionLabel && typeof options.onAction === 'function');
    const duration = Number(options.duration || (hasAction ? 6500 : 3200));

    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' is-' + kind : '');

    if (hasAction) {
      el.style.display = 'flex';
      el.style.alignItems = 'center';
      el.style.justifyContent = 'space-between';
      el.style.gap = '10px';
      el.style.pointerEvents = 'auto';

      const msgSpan = document.createElement('span');
      msgSpan.textContent = String(message);
      el.appendChild(msgSpan);

      const actBtn = document.createElement('button');
      actBtn.type = 'button';
      actBtn.className = 'btn btn-secondary btn-xs';
      actBtn.style.flexShrink = '0';
      actBtn.style.pointerEvents = 'auto';
      actBtn.textContent = String(options.actionLabel);
      actBtn.addEventListener('click', function () {
        el.remove();
        try { options.onAction(); } catch (_) {}
      });
      el.appendChild(actBtn);
    } else {
      el.textContent = String(message);
    }

    dom.toastHost.appendChild(el);

    setTimeout(function () {
      if (!el.parentNode) return;
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.2s ease';
      setTimeout(function () {
        if (el.parentNode) el.remove();
      }, 220);
    }, duration);
  }

  function toastUndo(message, historyId) {
    const targetId = historyId || runtime.lastHistoryId;
    if (!targetId) {
      toast(message, 'success');
      return;
    }
    toast(message, 'success', {
      actionLabel: '↩️ Undo',
      duration: 6500,
      onAction: function () {
        restoreHistory(targetId);
      }
    });
  }

  function copyText(text, successMsg) {
    if (!text) return;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(text).then(
        function () {
          toast(successMsg || 'Copied to clipboard.', 'success');
        },
        function () {
          fallbackCopy(text, successMsg);
        }
      );
    } else {
      fallbackCopy(text, successMsg);
    }
  }

  function fallbackCopy(text, successMsg) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      toast(ok ? (successMsg || 'Copied to clipboard.') : 'Copy failed.', ok ? 'success' : 'error');
    } catch (_) {
      toast('Clipboard unavailable.', 'error');
    }
  }

  function downloadBlob(content, filename, mimeType) {
    const blob = new Blob([content], { type: mimeType || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1500);
    return blob.size;
  }

  function formatBytes(bytes) {
    if (global.TripCrypto && typeof global.TripCrypto.formatBytes === 'function') {
      return global.TripCrypto.formatBytes(bytes);
    }
    if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1048576).toFixed(2) + ' MB';
  }

  function formatHistoryTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString([], {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  }

  /* ------------------------------------------------------------------------
     Rolling Change History & Undo Stack (in-memory during Demo Mode)
     Strips heavy attachment dataUrls so history never hits storage quota.
     ------------------------------------------------------------------------ */
  function stripHeavyData(stateObj) {
    const copy = deepClone(stateObj);
    if (Array.isArray(copy.days)) {
      for (let i = 0; i < copy.days.length; i += 1) {
        const stops = copy.days[i] && copy.days[i].stops;
        if (!Array.isArray(stops)) continue;
        for (let j = 0; j < stops.length; j += 1) {
          if (stops[j] && Array.isArray(stops[j].attachments) && stops[j].attachments.length) {
            delete stops[j].attachments;
          }
        }
      }
    }
    return copy;
  }

  function collectStopAttachments(stateObj) {
    const map = new Map();
    if (!stateObj || !Array.isArray(stateObj.days)) return map;
    for (let i = 0; i < stateObj.days.length; i += 1) {
      const stops = stateObj.days[i] && stateObj.days[i].stops;
      if (!Array.isArray(stops)) continue;
      for (let j = 0; j < stops.length; j += 1) {
        const st = stops[j];
        if (st && st.id && Array.isArray(st.attachments) && st.attachments.length) {
          map.set(String(st.id), deepClone(st.attachments));
        }
      }
    }
    return map;
  }

  function reapplyStopAttachments(stateObj, attMap) {
    if (!stateObj || !Array.isArray(stateObj.days) || !attMap || !attMap.size) return;
    for (let i = 0; i < stateObj.days.length; i += 1) {
      const stops = stateObj.days[i] && stateObj.days[i].stops;
      if (!Array.isArray(stops)) continue;
      for (let j = 0; j < stops.length; j += 1) {
        const st = stops[j];
        if (st && st.id && attMap.has(String(st.id))) {
          st.attachments = attMap.get(String(st.id));
        }
      }
    }
  }

  function detectChangeLabel(prev, next) {
    if (!prev || !next) return 'Local edit';
    try {
      const pLug = JSON.stringify([prev.luggageData, prev.takkyubinChecks]);
      const nLug = JSON.stringify([next.luggageData, next.takkyubinChecks]);
      if (pLug !== nLug) return 'Updated Luggage / Takkyubin';

      const pEv = Array.isArray(prev.events) ? prev.events : [];
      const nEv = Array.isArray(next.events) ? next.events : [];
      if (JSON.stringify(pEv) !== JSON.stringify(nEv)) {
        if (nEv.length > pEv.length) return 'Added Event';
        if (nEv.length < pEv.length) return 'Deleted Event';
        return 'Updated Event';
      }

      if (JSON.stringify(prev.alerts) !== JSON.stringify(next.alerts)) return 'Updated Alerts';

      const pExp = Array.isArray(prev.onTripExpenses) ? prev.onTripExpenses : [];
      const nExp = Array.isArray(next.onTripExpenses) ? next.onTripExpenses : [];
      if (JSON.stringify(pExp) !== JSON.stringify(nExp)) {
        if (nExp.length > pExp.length) return 'Logged On-Trip Expense';
        if (nExp.length < pExp.length) return 'Deleted On-Trip Expense';
        return 'Updated On-Trip Expense';
      }

      if (JSON.stringify(prev.budgetItems) !== JSON.stringify(next.budgetItems)) return 'Updated Budget Item';
      if (JSON.stringify(prev.days) !== JSON.stringify(next.days)) return 'Updated Itinerary Stop';
      if (JSON.stringify(prev.hotels) !== JSON.stringify(next.hotels) ||
          JSON.stringify(prev.customMapLinks) !== JSON.stringify(next.customMapLinks)) {
        return 'Updated Booking / Map Link';
      }
    } catch (_) {}
    return 'Local edit';
  }

  function loadHistory() {
    if (runtime.demoMode) {
      return runtime.demoHistory.slice();
    }
    try {
      const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function saveHistory(list) {
    let items = Array.isArray(list) ? list.slice(0, MAX_HISTORY_ENTRIES) : [];
    if (runtime.demoMode) {
      runtime.demoHistory = items;
      return true;
    }
    while (items.length >= 0) {
      try {
        localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(items));
        return true;
      } catch (_) {
        if (items.length <= 1) return false;
        items = items.slice(0, Math.floor(items.length / 2));
      }
    }
    return false;
  }

  function pushHistorySnapshot(prevState, label) {
    if (!prevState || typeof prevState !== 'object') return null;
    const entry = {
      id: uid('hist'),
      at: new Date().toISOString(),
      label: String(label || 'Local edit'),
      snapshot: stripHeavyData(prevState)
    };
    const list = loadHistory();
    list.unshift(entry);
    if (list.length > MAX_HISTORY_ENTRIES) {
      list.length = MAX_HISTORY_ENTRIES;
    }
    if (saveHistory(list)) {
      runtime.lastHistoryId = entry.id;
      return entry.id;
    }
    return null;
  }

  function restoreHistory(historyId) {
    const list = loadHistory();
    const entry = list.find(function (item) { return item && item.id === historyId; });
    if (!entry || !entry.snapshot) {
      toast('History snapshot no longer available.', 'warn');
      return false;
    }

    const attMap = collectStopAttachments(runtime.state);
    const restored = deepClone(entry.snapshot);
    reapplyStopAttachments(restored, attMap);

    const prev = runtime.state;
    runtime.state = restored;
    if (!saveState({ changeLabel: 'Undid: ' + entry.label })) {
      runtime.state = prev;
      toast('Could not restore snapshot (storage quota exceeded).', 'error');
      return false;
    }

    renderAllModules();
    toast('Restored state from before "' + entry.label + '".', 'success');
    return true;
  }

  function clearHistory() {
    if (runtime.demoMode) {
      runtime.demoHistory = [];
    } else {
      try {
        localStorage.removeItem(HISTORY_STORAGE_KEY);
      } catch (_) {}
    }
    runtime.lastHistoryId = null;
    if (runtime.activeTab === 'sync') renderSyncTab();
  }

  function getLastHistoryId() {
    return runtime.lastHistoryId;
  }

  /* ------------------------------------------------------------------------
     Versioned localStorage State Manager
     saveState() strictly returns true on success, false on QuotaExceededError
     In Demo Mode: stays strictly in memory (zero localStorage or Sync writes)
     ------------------------------------------------------------------------ */
  function getState() {
    return runtime.state;
  }

  function saveState(options) {
    const opts = options || {};
    if (!runtime.state || typeof runtime.state !== 'object') return false;

    if (runtime.demoMode) {
      const demoLabel = opts.changeLabel || detectChangeLabel(runtime.lastSavedState, runtime.state);
      if (!opts.skipHistory && runtime.lastSavedState) {
        pushHistorySnapshot(runtime.lastSavedState, demoLabel);
      }
      runtime.lastSavedState = deepClone(runtime.state);
      updateAlertBadge();
      return true;
    }

    const envelope = {
      schemaVersion: STATE_SCHEMA_VERSION,
      savedAt: new Date().toISOString(),
      data: runtime.state
    };
    const serialized = JSON.stringify(envelope);

    function writeWithQuotaFallback() {
      try {
        localStorage.setItem(STATE_STORAGE_KEY, serialized);
        return true;
      } catch (_) {
        /* Quota exceeded: shed oldest Change History snapshots and retry */
        let hist = loadHistory();
        while (hist.length > 0) {
          hist = hist.slice(0, Math.floor(hist.length / 2));
          try {
            if (hist.length === 0) localStorage.removeItem(HISTORY_STORAGE_KEY);
            else localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(hist));
          } catch (__) {
            try { localStorage.removeItem(HISTORY_STORAGE_KEY); } catch (___) {}
            hist = [];
          }
          try {
            localStorage.setItem(STATE_STORAGE_KEY, serialized);
            return true;
          } catch (__) {
            /* keep trimming */
          }
        }
        return false;
      }
    }

    if (!writeWithQuotaFallback()) return false;

    const label = opts.changeLabel || detectChangeLabel(runtime.lastSavedState, runtime.state);
    if (!opts.skipHistory && runtime.lastSavedState) {
      pushHistorySnapshot(runtime.lastSavedState, label);
    }
    runtime.lastSavedState = deepClone(runtime.state);

    updateAlertBadge();
    if (!opts.skipSync && global.TripSync && typeof global.TripSync.markLocalChange === 'function') {
      global.TripSync.markLocalChange(label);
    }
    return true;
  }

  function applyRemoteState(nextState) {
    if (runtime.demoMode) return false;
    if (!nextState || typeof nextState !== 'object') return false;
    const clean = deepClone(nextState);
    if ('_syncConfig' in clean) delete clean._syncConfig;
    runtime.state = clean;
    const ok = saveState({ skipSync: true, changeLabel: 'Synced from Google Sheet' });
    renderAllModules();
    return ok;
  }

  function loadStoredState() {
    try {
      const raw = localStorage.getItem(STATE_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (
        parsed &&
        parsed.schemaVersion === STATE_SCHEMA_VERSION &&
        parsed.data &&
        typeof parsed.data === 'object'
      ) {
        return parsed;
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  function clearStoredState() {
    try {
      localStorage.removeItem(STATE_STORAGE_KEY);
      return true;
    } catch (_) {
      return false;
    }
  }

  function getStoredBytes() {
    if (runtime.demoMode) return 0;
    try {
      const raw = localStorage.getItem(STATE_STORAGE_KEY);
      return raw ? new Blob([raw]).size : 0;
    } catch (_) {
      return 0;
    }
  }

  /* ------------------------------------------------------------------------
     Shared Modal Manager
     ------------------------------------------------------------------------ */
  function closeModal() {
    if (!dom.modalBackdrop || !dom.modalDialog) return;
    dom.modalBackdrop.classList.add('hidden');
    dom.modalDialog.classList.remove('fs-mode', 'modal-lg', 'is-allergy-modal');
    if (dom.modalHead) dom.modalHead.classList.remove('is-allergy');
    if (dom.modalHeadActions) dom.modalHeadActions.innerHTML = '';
    if (dom.modalBody) dom.modalBody.innerHTML = '';
    if (dom.modalFoot) {
      dom.modalFoot.innerHTML = '';
      dom.modalFoot.classList.add('hidden');
    }
    if (typeof runtime.modalCleanup === 'function') {
      try { runtime.modalCleanup(); } catch (_) {}
      runtime.modalCleanup = null;
    }
  }

  function openModal(options) {
    const opts = options || {};
    if (!dom.modalBackdrop || !dom.modalDialog) return;

    closeModal();

    if (dom.modalTitle) dom.modalTitle.textContent = opts.title || 'Details';
    if (dom.modalHead) dom.modalHead.classList.toggle('is-allergy', Boolean(opts.isAllergy));
    if (dom.modalDialog) {
      dom.modalDialog.classList.toggle('is-allergy-modal', Boolean(opts.isAllergy));
      dom.modalDialog.classList.toggle('fs-mode', Boolean(opts.fullScreen));
      dom.modalDialog.classList.toggle('modal-lg', opts.size === 'lg');
    }
    if (dom.modalHeadActions) {
      dom.modalHeadActions.innerHTML = opts.headActionsHtml || '';
    }
    if (dom.modalBody) {
      dom.modalBody.innerHTML = opts.bodyHtml || '';
      dom.modalBody.scrollTop = 0;
    }
    if (dom.modalFoot) {
      if (opts.footHtml) {
        dom.modalFoot.innerHTML = opts.footHtml;
        dom.modalFoot.classList.remove('hidden');
      } else {
        dom.modalFoot.innerHTML = '';
        dom.modalFoot.classList.add('hidden');
      }
    }

    dom.modalBackdrop.classList.remove('hidden');

    dom.modalDialog.querySelectorAll('[data-modal-close]').forEach(function (btn) {
      btn.addEventListener('click', closeModal);
    });

    if (typeof opts.onOpen === 'function') {
      const cleanup = opts.onOpen();
      if (typeof cleanup === 'function') {
        runtime.modalCleanup = cleanup;
      }
    }
  }

  /* ------------------------------------------------------------------------
     Top-Bar: Allergy Card (JP + EN, Full-Screen toggle, Copy JP, Waiter Phrases)
     ------------------------------------------------------------------------ */
  function getAllergyData(st) {
    const src = (st && (st.allergyCard || st.allergy)) || {};
    const jpText =
      src.jp ||
      src.jpText ||
      src.japanese ||
      '食物アレルギーと食事制限があります。対象食材が入っていないか確認をお願いします。';
    const enText =
      src.en ||
      src.enText ||
      src.english ||
      'Dietary restriction & allergy notice loaded from your encrypted trip vault.';
    const items = Array.isArray(src.items)
      ? src.items
      : Array.isArray(src.restrictions)
        ? src.restrictions
        : [];
    const phrases = Array.isArray(src.waiterPhrases)
      ? src.waiterPhrases
      : Array.isArray(src.phrases)
        ? src.phrases
        : [
            {
              jp: 'これに該当の食材やだしは入っていますか？',
              en: 'Does this dish contain any of the listed ingredients or broth?'
            },
            {
              jp: '抜いて作ることはできますか？',
              en: 'Is it possible to prepare this without those ingredients?'
            },
            {
              jp: 'しっかり火を通してください。',
              en: 'Please make sure it is cooked thoroughly.'
            }
          ];

    return {
      title: src.title || '🇯🇵 Allergy & Dietary Card',
      jp: jpText,
      en: enText,
      items: items,
      phrases: phrases,
      note: src.note || src.notes || ''
    };
  }

  function openAllergyCardModal() {
    const card = getAllergyData(runtime.state);

    let itemsHtml = '';
    if (card.items.length) {
      itemsHtml = '<div class="row-wrap" style="margin-bottom:14px;">' +
        card.items.map(function (it) {
          const text = typeof it === 'string'
            ? it
            : [it.jp || it.japanese, it.en || it.english || it.name].filter(Boolean).join(' / ');
          return '<span class="pill status-allergy" style="font-size:0.84rem;padding:4px 11px;">🚫 ' + escapeHtml(text) + '</span>';
        }).join('') +
      '</div>';
    }

    const phrasesHtml = card.phrases.map(function (ph, idx) {
      const jp = typeof ph === 'string' ? ph : (ph.jp || ph.japanese || ph.text || '');
      const en = typeof ph === 'string' ? '' : (ph.en || ph.english || ph.meaning || '');
      const romaji = typeof ph === 'object' && ph && ph.romaji ? ph.romaji : '';
      return (
        '<div class="waiter-phrase">' +
          '<div style="min-width:0;">' +
            '<div class="waiter-jp">' + escapeHtml(jp) + '</div>' +
            (romaji ? ('<div class="small muted">' + escapeHtml(romaji) + '</div>') : '') +
            (en ? ('<div class="waiter-en">' + escapeHtml(en) + '</div>') : '') +
          '</div>' +
          '<button type="button" class="btn btn-secondary btn-xs" data-copy-phrase="' + idx + '">📋 Copy</button>' +
        '</div>'
      );
    }).join('');

    const bodyHtml =
      '<div class="allergy-banner">' +
        '<div class="allergy-hero-jp">' + escapeHtml(card.jp) + '</div>' +
        '<div class="allergy-hero-en">' + escapeHtml(card.en) + '</div>' +
      '</div>' +
      itemsHtml +
      (card.note ? ('<div class="stop-callout" style="margin-bottom:14px;">' + escapeHtml(card.note) + '</div>') : '') +
      '<div class="section-title" style="margin-top:4px;"><span>🗣️ Waiter Phrases</span></div>' +
      '<div class="waiter-list">' + phrasesHtml + '</div>';

    const headActionsHtml =
      '<button type="button" id="allergyFsBtn" class="btn btn-secondary btn-xs">⛶ Full Screen</button>';

    const footHtml =
      '<button type="button" id="allergyCopyJpBtn" class="btn btn-danger btn-sm">📋 Copy JP Card</button>' +
      '<button type="button" class="btn btn-secondary btn-sm" data-modal-close="1">Close</button>';

    openModal({
      title: card.title,
      isAllergy: true,
      fullScreen: false,
      headActionsHtml: headActionsHtml,
      bodyHtml: bodyHtml,
      footHtml: footHtml,
      onOpen: function () {
        const fsBtn = qs('allergyFsBtn');
        if (fsBtn && dom.modalDialog) {
          fsBtn.addEventListener('click', function () {
            const isFs = dom.modalDialog.classList.toggle('fs-mode');
            fsBtn.textContent = isFs ? '⛶ Exit Full Screen' : '⛶ Full Screen';
          });
        }

        const copyJpBtn = qs('allergyCopyJpBtn');
        if (copyJpBtn) {
          copyJpBtn.addEventListener('click', function () {
            const itemLine = card.items.map(function (it) {
              return typeof it === 'string' ? it : (it.jp || it.japanese || it.name || '');
            }).filter(Boolean).join('、');
            const fullJp = itemLine ? (card.jp + '\n\n対象: ' + itemLine) : card.jp;
            copyText(fullJp, 'Japanese allergy card copied.');
          });
        }

        if (dom.modalBody) {
          dom.modalBody.querySelectorAll('[data-copy-phrase]').forEach(function (btn) {
            btn.addEventListener('click', function () {
              const ph = card.phrases[Number(btn.getAttribute('data-copy-phrase'))];
              const jp = typeof ph === 'string' ? ph : (ph && (ph.jp || ph.japanese || ph.text));
              if (jp) copyText(jp, 'Japanese phrase copied.');
            });
          });
        }
      }
    });
  }

  /* ------------------------------------------------------------------------
     Top-Bar: Alerts (Deferred Sorting Snapshot, Notification Test, .ics Export)
     ------------------------------------------------------------------------ */
  function getAlertsArray(st) {
    if (!st) return [];
    if (Array.isArray(st.alerts)) return st.alerts;
    if (Array.isArray(st.reminders)) {
      st.alerts = st.reminders;
      return st.alerts;
    }
    if (Array.isArray(st.deadlines)) {
      st.alerts = st.deadlines;
      return st.alerts;
    }
    return [];
  }

  function ensureAlertId(alert, idx) {
    if (!alert || typeof alert !== 'object') return 'al-' + idx;
    if (alert.id != null && String(alert.id).trim()) return String(alert.id);
    alert.id = uid('al');
    return alert.id;
  }

  function isAlertDone(a) {
    if (!a || typeof a !== 'object') return false;
    if (typeof a.done === 'boolean') return a.done;
    if (typeof a.checked === 'boolean') return a.checked;
    const s = String(a.status || '').toLowerCase();
    return s === 'done' || s === 'completed' || s === 'dismissed';
  }

  function parseAlertTimestamp(a) {
    const raw = (a && (a.date || a.dueDate || a.when || a.datetime)) || '';
    if (!raw) return Number.MAX_SAFE_INTEGER;
    const ts = Date.parse(raw);
    return Number.isFinite(ts) ? ts : Number.MAX_SAFE_INTEGER;
  }

  function updateAlertBadge() {
    if (!dom.alertCountBadge) return;
    const alerts = getAlertsArray(runtime.state);
    const activeCount = alerts.filter(function (a) { return !isAlertDone(a); }).length;
    dom.alertCountBadge.setAttribute('data-count', String(activeCount));
    dom.alertCountBadge.textContent = activeCount > 0 ? String(activeCount) : '';
  }

  function escapeIcsText(str) {
    return String(str == null ? '' : str)
      .replace(/\\/g, '\\\\')
      .replace(/\r?\n/g, '\\n')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,');
  }

  function formatIcsDate(rawDate) {
    const m = String(rawDate || '').match(/(\d{4})-(\d{2})-(\d{2})/);
    if (m) return m[1] + m[2] + m[3];
    const d = new Date(rawDate);
    if (!Number.isNaN(d.getTime())) {
      const y = d.getFullYear();
      const mo = String(d.getMonth() + 1).padStart(2, '0');
      const da = String(d.getDate()).padStart(2, '0');
      return y + mo + da;
    }
    return null;
  }

  function exportAlertsToIcs(alerts) {
    const nowStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Japan2027Vault//TripAlerts//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH'
    ];

    let exported = 0;
    for (let i = 0; i < alerts.length; i += 1) {
      const a = alerts[i];
      if (!a || isAlertDone(a)) continue;
      const dt = formatIcsDate(a.date || a.dueDate || a.when);
      if (!dt) continue;

      const summary = a.title || a.label || a.text || ('Trip Alert #' + (i + 1));
      const desc = a.notes || a.note || a.detail || a.description || '';
      lines.push('BEGIN:VEVENT');
      lines.push('UID:' + escapeIcsText(ensureAlertId(a, i)) + '@japan2027.local');
      lines.push('DTSTAMP:' + nowStamp);
      lines.push('DTSTART;VALUE=DATE:' + dt);
      lines.push('SUMMARY:' + escapeIcsText(summary));
      if (desc) lines.push('DESCRIPTION:' + escapeIcsText(desc));
      lines.push('END:VEVENT');
      exported += 1;
    }

    lines.push('END:VCALENDAR');

    if (exported === 0) {
      toast('No active dated alerts to export.', 'warn');
      return;
    }

    downloadBlob(lines.join('\r\n') + '\r\n', 'japan-2027-alerts.ics', 'text/calendar;charset=utf-8');
    toast('Exported ' + exported + ' alert' + (exported === 1 ? '' : 's') + ' to japan-2027-alerts.ics.', 'success');
  }

  async function testBrowserNotification() {
    if (typeof global.Notification === 'undefined') {
      toast('Browser Notifications are not supported on this device.', 'warn');
      return;
    }

    let perm = global.Notification.permission;
    if (perm === 'default') {
      try {
        perm = await global.Notification.requestPermission();
      } catch (_) {
        toast('Notification permission request failed.', 'error');
        return;
      }
    }

    if (perm !== 'granted') {
      toast('Notifications are blocked in browser settings.', 'warn');
      return;
    }

    const activeCount = getAlertsArray(runtime.state).filter(function (a) { return !isAlertDone(a); }).length;
    const title = 'Japan 2027 Vault — Alert Test';
    const body = activeCount + ' active trip alert' + (activeCount === 1 ? '' : 's') + ' ready offline.';

    try {
      if (navigator.serviceWorker && navigator.serviceWorker.ready) {
        const reg = await navigator.serviceWorker.ready;
        if (reg && typeof reg.showNotification === 'function') {
          await reg.showNotification(title, { body: body, tag: 'jhb2027-test' });
          toast('Test notification sent via Service Worker.', 'success');
          return;
        }
      }
      new global.Notification(title, { body: body });
      toast('Test notification sent.', 'success');
    } catch (_) {
      toast('Could not display notification.', 'error');
    }
  }

  function openAlertsModal() {
    const alerts = getAlertsArray(runtime.state);

    const snapshotIds = alerts
      .map(function (a, idx) {
        return {
          id: ensureAlertId(a, idx),
          done: isAlertDone(a),
          urgent: Boolean(a && (a.urgent || a.priority === 'high')),
          ts: parseAlertTimestamp(a),
          origIdx: idx
        };
      })
      .sort(function (x, y) {
        if (x.done !== y.done) return x.done ? 1 : -1;
        if (x.urgent !== y.urgent) return x.urgent ? -1 : 1;
        if (x.ts !== y.ts) return x.ts - y.ts;
        return x.origIdx - y.origIdx;
      })
      .map(function (row) { return row.id; });

    function renderSnapshotList() {
      const host = qs('alertsSnapshotHost');
      if (!host) return;
      if (!snapshotIds.length) {
        host.innerHTML = '<div class="muted small" style="text-align:center;padding:16px;">No alerts or deadlines stored in vault.</div>';
        return;
      }

      const now = Date.now();
      const sevenDays = 7 * 24 * 3600 * 1000;

      const rows = snapshotIds.map(function (id) {
        const alert = alerts.find(function (a, idx) { return ensureAlertId(a, idx) === id; });
        if (!alert) return '';
        const done = isAlertDone(alert);
        const ts = parseAlertTimestamp(alert);
        const isUrgent = !done && (alert.urgent || alert.priority === 'high' || ts < now);
        const isSoon = !done && !isUrgent && ts !== Number.MAX_SAFE_INTEGER && ts - now <= sevenDays;
        const cls = 'alert-item' + (done ? ' is-done' : isUrgent ? ' is-urgent' : isSoon ? ' is-soon' : '');
        const title = alert.title || alert.label || alert.text || 'Reminder';
        const dateStr = alert.date || alert.dueDate || alert.when || 'TBD';
        const detail = alert.notes || alert.note || alert.detail || alert.description || '';

        return (
          '<label class="' + cls + '" style="cursor:pointer;">' +
            '<input type="checkbox" data-alert-toggle="' + escapeHtml(id) + '"' + (done ? ' checked' : '') + ' style="width:18px;height:18px;margin-top:2px;accent-color:var(--indigo);flex-shrink:0;" />' +
            '<div class="alert-date">' + escapeHtml(dateStr) + '</div>' +
            '<div class="alert-body">' +
              '<div style="font-weight:700;' + (done ? 'text-decoration:line-through;' : '') + '">' + escapeHtml(title) + '</div>' +
              (detail ? ('<div class="small muted" style="margin-top:2px;">' + escapeHtml(detail) + '</div>') : '') +
            '</div>' +
          '</label>'
        );
      }).join('');

      host.innerHTML = '<div class="alert-list">' + rows + '</div>';
    }

    const bodyHtml =
      '<div class="row-wrap" style="margin-bottom:12px;">' +
        '<button type="button" id="alertTestNotifBtn" class="btn btn-soft btn-xs">🔔 Test Notification</button>' +
        '<button type="button" id="alertExportIcsBtn" class="btn btn-secondary btn-xs">📅 Export .ics Calendar</button>' +
        '<span class="small muted" style="margin-left:auto;">Order stays locked while ticking</span>' +
      '</div>' +
      '<div id="alertsSnapshotHost"></div>';

    const footHtml =
      '<button type="button" class="btn btn-primary btn-sm" data-modal-close="1">Done</button>';

    openModal({
      title: '🔔 Trip Alerts & Deadlines',
      bodyHtml: bodyHtml,
      footHtml: footHtml,
      onOpen: function () {
        renderSnapshotList();

        const host = qs('alertsSnapshotHost');
        if (host) {
          host.addEventListener('change', function (e) {
            const cb = e.target;
            if (!cb || !cb.getAttribute) return;
            const id = cb.getAttribute('data-alert-toggle');
            if (!id) return;
            const alert = alerts.find(function (a, idx) { return ensureAlertId(a, idx) === id; });
            if (!alert) return;

            const prevDone = alert.done;
            const prevChecked = alert.checked;
            alert.done = Boolean(cb.checked);
            if ('checked' in alert) alert.checked = alert.done;

            if (!saveState({ changeLabel: 'Toggled alert: ' + (alert.title || 'Reminder').slice(0, 36) })) {
              alert.done = prevDone;
              if ('checked' in alert) alert.checked = prevChecked;
              cb.checked = !cb.checked;
              toast('Could not save alert state.', 'error');
              return;
            }
            renderSnapshotList();
          });
        }

        const testBtn = qs('alertTestNotifBtn');
        if (testBtn) testBtn.addEventListener('click', testBrowserNotification);

        const icsBtn = qs('alertExportIcsBtn');
        if (icsBtn) {
          icsBtn.addEventListener('click', function () {
            exportAlertsToIcs(alerts);
          });
        }
      }
    });
  }

  /* ------------------------------------------------------------------------
     Tab 5: GitHub PWA / Sync (Appearance + Sync + History + Export + Reset)
     ------------------------------------------------------------------------ */
  function renderAppearanceCardHtml() {
    const pref = runtime.themePref;
    const badgeText = formatThemeBadgeText(pref, runtime.resolvedTheme);

    function btnHtml(choice, icon, label) {
      const isAct = pref === choice;
      return (
        '<button type="button" class="theme-seg-btn' + (isAct ? ' active' : '') + '" ' +
          'data-theme-choice="' + choice + '" aria-pressed="' + (isAct ? 'true' : 'false') + '">' +
          '<span aria-hidden="true">' + icon + '</span>' +
          '<span>' + label + '</span>' +
        '</button>'
      );
    }

    return (
      '<section class="card" style="margin-bottom:12px;">' +
        '<div class="card-head">' +
          '<h3 class="card-title">🎨 Appearance &amp; Theme</h3>' +
          '<span id="themeActiveBadge" class="pill pill-indigo">' + escapeHtml(badgeText) + '</span>' +
        '</div>' +
        '<div class="card-body">' +
          '<div class="theme-seg" role="group" aria-label="Color theme">' +
            btnHtml('auto', '🖥️', 'Auto') +
            btnHtml('light', '☀️', 'Light') +
            btnHtml('dark', '🌙', 'Dark') +
          '</div>' +
          '<p class="small muted" style="margin-top:9px;">Saved separately from trip data so it persists across vault resets and applies on the lock screen. Allergy &amp; Taxi cards always stay high-contrast light/red for readability.</p>' +
        '</div>' +
      '</section>'
    );
  }

  function renderHistoryCardHtml() {
    const history = loadHistory();
    let bodyInner = '';

    if (!history.length) {
      bodyInner = '<p class="small muted">No edits recorded yet. Every edit automatically saves a restorable snapshot here (up to ' + MAX_HISTORY_ENTRIES + ' steps).</p>';
    } else {
      const rows = history.map(function (entry) {
        return (
          '<div class="row-between" style="gap:10px;padding:8px 0;border-bottom:1px solid var(--border);">' +
            '<div style="min-width:0;">' +
              '<div style="font-weight:700;font-size:0.86rem;">' + escapeHtml(entry.label || 'Local edit') + '</div>' +
              '<div class="small muted">Before edit · ' + escapeHtml(formatHistoryTime(entry.at)) + '</div>' +
            '</div>' +
            '<button type="button" class="btn btn-soft btn-xs" data-restore-hist="' + escapeHtml(entry.id) + '" style="flex-shrink:0;">↩️ Restore</button>' +
          '</div>'
        );
      }).join('');

      bodyInner =
        '<p class="small muted" style="margin-bottom:8px;">Tap <strong>Restore</strong> on any change to roll back to the state immediately before that edit. Photos/PDFs attached to stops are preserved.</p>' +
        '<div style="max-height:280px;overflow:auto;">' + rows + '</div>' +
        '<div class="row-wrap" style="margin-top:10px;">' +
          '<button type="button" id="syncClearHistBtn" class="btn btn-ghost btn-xs">🗑️ Clear History</button>' +
        '</div>';
    }

    return (
      '<section class="card">' +
        '<div class="card-head">' +
          '<h3 class="card-title">🕒 Change History &amp; Undo</h3>' +
          '<span class="pill pill-indigo">' + history.length + ' / ' + MAX_HISTORY_ENTRIES + '</span>' +
        '</div>' +
        '<div class="card-body">' + bodyInner + '</div>' +
      '</section>'
    );
  }

  function renderSyncTab() {
    const host = qs('syncRoot');
    if (!host) return;

    const summary = global.TripCrypto ? global.TripCrypto.summarizePayload(runtime.state) : { keys: 0, items: [] };
    const summaryPills = summary.items.map(function (it) {
      return '<span class="pill pill-indigo">' + escapeHtml(it.label) + ': ' + it.count + '</span>';
    }).join(' ');

    if (runtime.demoMode) {
      host.innerHTML =
        '<div class="view-head">' +
          '<div>' +
            '<h2 class="view-title">Interactive Demo Sandbox</h2>' +
            '<p class="view-sub">Safe preview using sample data — edits stay in temporary memory only</p>' +
          '</div>' +
        '</div>' +

        '<div class="stop-callout" style="margin-bottom:14px;">' +
          '🧪 <strong>Demo Mode Active:</strong> Feel free to explore the map, switch Light/Dark mode, add stops, check off alerts, or log sample yen expenses. ' +
          'Nothing is saved to disk, and Google Sheet Sync, Vault Export, and Ask Gemini are disabled so private data stays locked.' +
        '</div>' +

        (summaryPills ? ('<div class="row-wrap" style="margin-bottom:14px;">' + summaryPills + '</div>') : '') +

        renderAppearanceCardHtml() +

        renderHistoryCardHtml() +

        '<section class="card">' +
          '<div class="card-head">' +
            '<h3 class="card-title">🔒 Demo Session Controls</h3>' +
            '<span class="pill pill-gray">Sandbox</span>' +
          '</div>' +
          '<div class="card-body">' +
            '<div class="row-wrap">' +
              '<button id="syncResetBtn" type="button" class="btn btn-secondary btn-sm">🔄 Reset Sample Edits</button>' +
              '<button id="syncLockBtn" type="button" class="btn btn-primary btn-sm">🔒 Exit Demo to Lock Screen</button>' +
            '</div>' +
          '</div>' +
        '</section>';

      host.querySelectorAll('[data-theme-choice]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          const choice = btn.getAttribute('data-theme-choice');
          const resolved = applyTheme(choice, { persist: false });
          toast('Theme set to ' + formatThemeBadgeText(choice, resolved) + '.', 'success');
        });
      });

      host.querySelectorAll('[data-restore-hist]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          const hid = btn.getAttribute('data-restore-hist');
          if (hid) restoreHistory(hid);
        });
      });

      const clearHistBtn = qs('syncClearHistBtn');
      if (clearHistBtn) {
        clearHistBtn.addEventListener('click', function () {
          clearHistory();
          toast('Demo history cleared.', 'success');
        });
      }

      const resetBtn = qs('syncResetBtn');
      if (resetBtn) {
        resetBtn.addEventListener('click', function () {
          if (!runtime.vaultSnapshot) return;
          runtime.state = deepClone(runtime.vaultSnapshot);
          runtime.lastSavedState = deepClone(runtime.state);
          runtime.demoHistory = [];
          renderAllModules();
          toast('Reset demo back to clean sample data.', 'success');
        });
      }

      const lockBtn = qs('syncLockBtn');
      if (lockBtn) lockBtn.addEventListener('click', lockApp);
      return;
    }

    const storedBytes = getStoredBytes();
    const storedMeta = loadStoredState();
    const savedAtStr = storedMeta && storedMeta.savedAt
      ? new Date(storedMeta.savedAt).toLocaleString()
      : 'Not modified locally';
    const syncConfigured = Boolean(global.TripSync && typeof global.TripSync.isConfigured === 'function' && global.TripSync.isConfigured());

    host.innerHTML =
      '<div class="view-head">' +
        '<div>' +
          '<h2 class="view-title">PWA, Vault &amp; Sync</h2>' +
          '<p class="view-sub">Theme settings, two-way Google Sheet sync, change history undo, encrypted vault export &amp; backups</p>' +
        '</div>' +
      '</div>' +

      '<div class="kpi-grid">' +
        '<div class="kpi-card is-accent">' +
          '<div class="kpi-label">Local Storage</div>' +
          '<div class="kpi-value">' + formatBytes(storedBytes) + '</div>' +
          '<div class="kpi-sub">Schema v' + STATE_SCHEMA_VERSION + '</div>' +
        '</div>' +
        '<div class="kpi-card is-ok">' +
          '<div class="kpi-label">Service Worker</div>' +
          '<div class="kpi-value" style="font-size:1rem;">' + escapeHtml(runtime.swStatus) + '</div>' +
          '<div class="kpi-sub">' + (navigator.onLine ? 'Online' : 'Offline') + '</div>' +
        '</div>' +
        '<div class="kpi-card">' +
          '<div class="kpi-label">Unlock Slot</div>' +
          '<div class="kpi-value" style="font-size:1rem;">' + escapeHtml(runtime.activeSlotLabel || 'Active') + '</div>' +
          '<div class="kpi-sub">AES-256-GCM Vault</div>' +
        '</div>' +
        '<div class="kpi-card">' +
          '<div class="kpi-label">Last Local Save</div>' +
          '<div class="kpi-value" style="font-size:0.86rem;">' + escapeHtml(savedAtStr) + '</div>' +
          '<div class="kpi-sub">Auto-saved on edits</div>' +
        '</div>' +
      '</div>' +

      (summaryPills ? ('<div class="row-wrap" style="margin-bottom:14px;">' + summaryPills + '</div>') : '') +

      renderAppearanceCardHtml() +

      '<div id="syncBridgeHost"></div>' +

      renderHistoryCardHtml() +

      '<section class="card">' +
        '<div class="card-head">' +
          '<h3 class="card-title">🔐 Export Encrypted data.enc.json (GitHub Pages Ready)</h3>' +
          '<span class="pill pill-indigo">PBKDF2 200k</span>' +
        '</div>' +
        '<div class="card-body">' +
          '<p class="small muted" style="margin-bottom:12px;">Re-encrypts your current live state (including edits, expenses, notes, and attachments) into a fresh <code>data.enc.json</code> and self-verifies decryption before downloading. Passcodes are never stored.</p>' +
          '<form id="syncEncryptForm" class="form-grid" novalidate autocomplete="off">' +
            '<div class="form-grid form-grid-2">' +
              '<div class="field">' +
                '<label class="field-label" for="syncPw1">Passcode 1 (required)</label>' +
                '<input id="syncPw1" class="input" type="password" autocomplete="new-password" placeholder="Enter primary passcode" required />' +
              '</div>' +
              '<div class="field">' +
                '<label class="field-label" for="syncPw2">Passcode 2 (optional second key)</label>' +
                '<input id="syncPw2" class="input" type="password" autocomplete="new-password" placeholder="Leave blank for single passcode" />' +
              '</div>' +
            '</div>' +
            '<label class="check-row">' +
              '<input id="syncBundleCfg" type="checkbox"' + (syncConfigured ? ' checked' : ' disabled') + ' />' +
              '<span>Bundle Google Sheet Sync URL &amp; SYNC_TOKEN inside encrypted vault' + (syncConfigured ? ' (auto-configures second devices on unlock)' : ' (configure Sync above first)') + '</span>' +
            '</label>' +
            '<div class="row-wrap">' +
              '<button id="syncExportEncBtn" type="submit" class="btn btn-primary btn-sm">🔒 Encrypt &amp; Download data.enc.json</button>' +
            '</div>' +
          '</form>' +
        '</div>' +
      '</section>' +

      '<section class="card">' +
        '<div class="card-head">' +
          '<h3 class="card-title">💾 Plaintext JSON Backup &amp; Import</h3>' +
          '<span class="pill pill-amber">Keep Private</span>' +
        '</div>' +
        '<div class="card-body">' +
          '<p class="small muted" style="margin-bottom:12px;">Download a local unencrypted JSON backup for safekeeping or import a previously saved backup JSON into this device.</p>' +
          '<div class="row-wrap">' +
            '<button id="syncExportJsonBtn" type="button" class="btn btn-secondary btn-sm">⬇️ Export JSON Backup</button>' +
            '<button id="syncImportJsonBtn" type="button" class="btn btn-soft btn-sm">⬆️ Import JSON Backup</button>' +
            '<input id="syncImportFile" type="file" accept=".json,application/json" class="sr-only" />' +
          '</div>' +
        '</div>' +
      '</section>' +

      '<section class="card danger-zone">' +
        '<div class="card-head" style="background:transparent;border-bottom-color:var(--crimson-border);">' +
          '<h3 class="card-title" style="color:var(--crimson-dark);">⚠️ Reset &amp; Session Controls</h3>' +
        '</div>' +
        '<div class="card-body">' +
          '<p class="small" style="color:var(--crimson-dark);margin-bottom:12px;">Reset discards local browser edits and reloads the clean state from your decrypted <code>data.enc.json</code>. Your theme preference and Google Sheet sync URL/token will remain saved.</p>' +
          '<div class="row-wrap">' +
            '<button id="syncResetBtn" type="button" class="btn btn-danger-soft btn-sm">🔄 Reset Local Edits to Vault</button>' +
            '<button id="syncLockBtn" type="button" class="btn btn-danger btn-sm">🔒 Lock App Now</button>' +
          '</div>' +
        '</div>' +
      '</section>';

    host.querySelectorAll('[data-theme-choice]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const choice = btn.getAttribute('data-theme-choice');
        const resolved = applyTheme(choice, { persist: true });
        toast('Theme set to ' + formatThemeBadgeText(choice, resolved) + '.', 'success');
      });
    });

    if (global.TripSync && typeof global.TripSync.mountPanel === 'function') {
      global.TripSync.mountPanel(qs('syncBridgeHost'));
    }

    host.querySelectorAll('[data-restore-hist]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const hid = btn.getAttribute('data-restore-hist');
        if (!hid) return;
        if (!window.confirm('Restore trip data to this earlier snapshot? Your current state will also be saved in history so you can undo if needed.')) {
          return;
        }
        restoreHistory(hid);
      });
    });

    const clearHistBtn = qs('syncClearHistBtn');
    if (clearHistBtn) {
      clearHistBtn.addEventListener('click', function () {
        if (!window.confirm('Clear all saved Change History snapshots on this device?')) return;
        clearHistory();
        toast('Change history cleared.', 'success');
      });
    }

    const encForm = qs('syncEncryptForm');
    if (encForm) {
      encForm.addEventListener('submit', async function (e) {
        e.preventDefault();
        const pw1 = qs('syncPw1') ? qs('syncPw1').value : '';
        const pw2 = qs('syncPw2') ? qs('syncPw2').value : '';
        if (!pw1 || !pw1.trim()) {
          toast('Enter Passcode 1 to encrypt.', 'warn');
          return;
        }
        const passcodes = [pw1];
        const labels = ['Passcode 1'];
        if (pw2 && pw2.trim()) {
          if (pw2 === pw1) {
            toast('Passcode 2 must differ from Passcode 1.', 'warn');
            return;
          }
          passcodes.push(pw2);
          labels.push('Passcode 2');
        }

        const bundleCfg = Boolean(qs('syncBundleCfg') && qs('syncBundleCfg').checked);
        const payloadToEncrypt = deepClone(runtime.state);
        if ('_syncConfig' in payloadToEncrypt) delete payloadToEncrypt._syncConfig;
        if (
          bundleCfg &&
          global.TripSync &&
          typeof global.TripSync.isConfigured === 'function' &&
          global.TripSync.isConfigured() &&
          typeof global.TripSync.getConfig === 'function'
        ) {
          payloadToEncrypt._syncConfig = global.TripSync.getConfig();
        }

        const btn = qs('syncExportEncBtn');
        if (btn) btn.disabled = true;
        toast('Encrypting & self-checking vault…');

        try {
          const res = await global.TripCrypto.exportEncryptedFile(
            payloadToEncrypt,
            passcodes,
            'data.enc.json',
            { labels: labels }
          );
          if (qs('syncPw1')) qs('syncPw1').value = '';
          if (qs('syncPw2')) qs('syncPw2').value = '';
          toast(
            'Downloaded verified data.enc.json (' + formatBytes(res.bytes) + ')' +
            (payloadToEncrypt._syncConfig ? ' with Sync bundled.' : '.'),
            'success'
          );
        } catch (err) {
          toast(err && err.message ? err.message : 'Encryption failed.', 'error');
        } finally {
          if (btn) btn.disabled = false;
        }
      });
    }

    const expJsonBtn = qs('syncExportJsonBtn');
    if (expJsonBtn) {
      expJsonBtn.addEventListener('click', function () {
        const stamp = new Date().toISOString().slice(0, 10);
        const bytes = global.TripCrypto.downloadJson(
          runtime.state,
          'japan_2027_backup_' + stamp + '.json',
          true
        );
        toast('Exported JSON backup (' + formatBytes(bytes) + ').', 'success');
      });
    }

    const impJsonBtn = qs('syncImportJsonBtn');
    const impFile = qs('syncImportFile');
    if (impJsonBtn && impFile) {
      impJsonBtn.addEventListener('click', function () {
        impFile.click();
      });
      impFile.addEventListener('change', async function () {
        const file = impFile.files && impFile.files[0];
        impFile.value = '';
        if (!file) return;
        try {
          const loaded = await global.TripCrypto.readJsonFile(file);
          if (!loaded.data || typeof loaded.data !== 'object' || Array.isArray(loaded.data)) {
            throw new Error('Backup JSON must be an object.');
          }
          if (!window.confirm('Replace current local trip state with "' + loaded.name + '"?')) return;

          const prev = runtime.state;
          const clean = deepClone(loaded.data);
          if ('_syncConfig' in clean) delete clean._syncConfig;
          runtime.state = clean;
          if (!saveState({ changeLabel: 'Imported JSON backup' })) {
            runtime.state = prev;
            toast('Import failed: data exceeds browser storage quota.', 'error');
            return;
          }
          renderAllModules();
          toast('Imported ' + loaded.name + ' successfully.', 'success');
        } catch (err) {
          toast(err && err.message ? err.message : 'Failed to import JSON.', 'error');
        }
      });
    }

    const resetBtn = qs('syncResetBtn');
    if (resetBtn) {
      resetBtn.addEventListener('click', function () {
        if (!runtime.vaultSnapshot) return;
        if (!window.confirm('Discard all local browser edits and restore the original decrypted data.enc.json?')) return;
        if (runtime.state) {
          pushHistorySnapshot(runtime.state, 'Reset Local Edits to Vault');
        }
        clearStoredState();
        if (global.TripSync && typeof global.TripSync.clearPendingQueue === 'function') {
          global.TripSync.clearPendingQueue();
        }
        runtime.state = deepClone(runtime.vaultSnapshot);
        runtime.lastSavedState = deepClone(runtime.state);
        renderAllModules();
        toastUndo('Restored encrypted vault snapshot.', runtime.lastHistoryId);
      });
    }

    const lockBtn = qs('syncLockBtn');
    if (lockBtn) {
      lockBtn.addEventListener('click', lockApp);
    }
  }

  /* ------------------------------------------------------------------------
     Tab Router & Module Hydration
     ------------------------------------------------------------------------ */
  function updateHeaderFromState() {
    const st = runtime.state || {};
    const meta = st.meta || st.trip || st.tripMeta || {};
    if (dom.topbarTitle) {
      dom.topbarTitle.textContent = meta.title || st.tripTitle || 'Japan 2027';
    }
    if (dom.topbarSub) {
      const subParts = [meta.dates || st.dates, meta.travelers || st.travelers].filter(Boolean);
      dom.topbarSub.textContent = subParts.length ? subParts.join(' · ') : 'Offline Itinerary & Vault';
    }
  }

  function renderAllModules() {
    updateHeaderFromState();
    updateAlertBadge();

    if (global.TripMap && typeof global.TripMap.init === 'function') {
      global.TripMap.init();
    }
    if (global.UIItinerary && typeof global.UIItinerary.init === 'function') {
      global.UIItinerary.init();
    }
    if (global.UIBookings && typeof global.UIBookings.init === 'function') {
      global.UIBookings.init();
    }
    if (global.UIBudget && typeof global.UIBudget.init === 'function') {
      global.UIBudget.init();
    }
    if (global.UIEvents && typeof global.UIEvents.init === 'function') {
      global.UIEvents.init();
    }
    renderSyncTab();
  }

  function switchTab(tabId) {
    const valid = ['itinerary', 'bookings', 'budget', 'events', 'sync'];
    const next = valid.indexOf(tabId) !== -1 ? tabId : 'itinerary';
    runtime.activeTab = next;

    document.querySelectorAll('.view[data-view]').forEach(function (sec) {
      sec.classList.toggle('active', sec.getAttribute('data-view') === next);
    });

    if (dom.bottomNav) {
      dom.bottomNav.querySelectorAll('.bnav-btn[data-tab]').forEach(function (btn) {
        const isAct = btn.getAttribute('data-tab') === next;
        btn.classList.toggle('active', isAct);
        if (isAct) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
      });
    }

    if (next === 'itinerary' && global.TripMap) {
      setTimeout(function () {
        global.TripMap.invalidateSize();
      }, 45);
    } else if (next === 'sync') {
      renderSyncTab();
    } else if (next === 'budget' && global.UIBudget) {
      global.UIBudget.render();
    } else if (next === 'bookings' && global.UIBookings) {
      global.UIBookings.render();
    } else if (next === 'events' && global.UIEvents) {
      global.UIEvents.render();
    }

    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  /* ------------------------------------------------------------------------
     Unlock, Demo Sandbox & Lock Flows
     ------------------------------------------------------------------------ */
  function setLockError(msg) {
    if (!dom.lockError) return;
    if (!msg) {
      dom.lockError.textContent = '';
      dom.lockError.classList.add('hidden');
      return;
    }
    dom.lockError.textContent = msg;
    dom.lockError.classList.remove('hidden');
  }

  function setLockStatus(msg) {
    if (dom.lockStatus) dom.lockStatus.textContent = msg || '';
  }

  async function enterDemoMode() {
    setLockError('');
    setLockStatus('Loading interactive demo sandbox…');
    try {
      const res = await fetch('./demo.json', { cache: 'no-store' });
      if (!res.ok) throw new Error('Demo file unavailable');
      const data = await res.json();
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('Invalid demo payload');
      }
      if ('_syncConfig' in data) delete data._syncConfig;

      runtime.demoMode = true;
      runtime.demoHistory = [];
      runtime.unlocked = true;
      runtime.activeSlotLabel = 'Demo Sandbox';
      runtime.vaultSnapshot = deepClone(data);
      runtime.state = deepClone(data);
      runtime.lastSavedState = deepClone(data);

      if (dom.lockScreen) dom.lockScreen.classList.add('hidden');
      if (dom.appShell) dom.appShell.classList.remove('hidden');

      setLockStatus('');
      renderAllModules();
      switchTab('itinerary');

      const syncBadge = qs('syncCountBadge');
      if (syncBadge) {
        syncBadge.setAttribute('data-count', '0');
        syncBadge.textContent = '';
      }
      if (dom.syncTopBtn) {
        dom.syncTopBtn.title = 'Sync disabled in Demo Mode';
      }

      toast('🧪 Demo Mode active — explore freely! Edits stay in temporary memory only.', 'success', { duration: 4800 });
    } catch (_) {
      /* If demo.json is deleted, gracefully fall back to the normal Lock Screen */
      runtime.demoMode = false;
      setLockStatus('');
      if (dom.passcodeInput) dom.passcodeInput.focus();
    }
  }

  async function handleUnlockSubmit(e) {
    e.preventDefault();
    if (!dom.passcodeInput || !global.TripCrypto) return;

    const passcode = dom.passcodeInput.value;
    if (!passcode) {
      setLockError('Please enter your passcode.');
      dom.passcodeInput.focus();
      return;
    }

    setLockError('');
    setLockStatus('Deriving key (PBKDF2 200,000 iterations) & decrypting vault…');
    if (dom.unlockBtn) dom.unlockBtn.disabled = true;

    try {
      const unlocked = await global.TripCrypto.decryptFromUrl(passcode, './data.enc.json');
      dom.passcodeInput.value = '';

      /* Extract bundled Sync credentials (if present) and strip from trip state */
      let autoConfiguredSync = false;
      if (unlocked.data && unlocked.data._syncConfig && typeof unlocked.data._syncConfig === 'object') {
        if (global.TripSync && typeof global.TripSync.applyBundledConfig === 'function') {
          autoConfiguredSync = Boolean(global.TripSync.applyBundledConfig(unlocked.data._syncConfig));
        }
        delete unlocked.data._syncConfig;
      }

      runtime.demoMode = false;
      runtime.vaultSnapshot = deepClone(unlocked.data);
      runtime.activeSlotLabel = unlocked.slotLabel || 'Passcode';

      const stored = loadStoredState();
      runtime.state = stored ? stored.data : deepClone(unlocked.data);
      if (runtime.state && '_syncConfig' in runtime.state) {
        delete runtime.state._syncConfig;
      }
      runtime.lastSavedState = deepClone(runtime.state);
      runtime.unlocked = true;

      if (dom.lockScreen) dom.lockScreen.classList.add('hidden');
      if (dom.appShell) dom.appShell.classList.remove('hidden');

      setLockStatus('');
      renderAllModules();
      switchTab('itinerary');

      const syncNote = autoConfiguredSync ? ' · Sync auto-configured ☁️' : '';
      toast(
        (stored
          ? 'Unlocked (' + runtime.activeSlotLabel + ') with local edits restored.'
          : 'Vault unlocked (' + runtime.activeSlotLabel + ').') + syncNote,
        'success'
      );

      if (global.TripSync && typeof global.TripSync.onUnlock === 'function') {
        global.TripSync.onUnlock();
      }
    } catch (err) {
      setLockStatus('');
      setLockError(err && err.message ? err.message : 'Unlock failed.');
    } finally {
      if (dom.unlockBtn) dom.unlockBtn.disabled = false;
    }
  }

  function lockApp() {
    closeModal();
    if (global.UIAssistant && typeof global.UIAssistant.clearSession === 'function') {
      global.UIAssistant.clearSession();
    }
    if (!runtime.demoMode && global.TripSync && typeof global.TripSync.onLock === 'function') {
      global.TripSync.onLock();
    }
    const wasDemo = runtime.demoMode;
    runtime.demoMode = false;
    runtime.demoHistory = [];
    runtime.unlocked = false;
    runtime.state = null;
    runtime.lastSavedState = null;
    runtime.vaultSnapshot = null;
    runtime.activeSlotLabel = '';

    if (wasDemo && global.history && typeof global.history.replaceState === 'function') {
      try {
        const cleanUrl = global.location.pathname + global.location.hash;
        global.history.replaceState({}, '', cleanUrl);
      } catch (_) {}
    }

    if (dom.appShell) dom.appShell.classList.add('hidden');
    if (dom.lockScreen) dom.lockScreen.classList.remove('hidden');
    if (dom.passcodeInput) {
      dom.passcodeInput.value = '';
      dom.passcodeInput.type = 'password';
      dom.passcodeInput.focus();
    }
    setLockError('');
    setLockStatus(wasDemo ? 'Exited Demo Mode.' : 'Vault locked.');
  }

  /* ------------------------------------------------------------------------
     Service Worker Registration & App Bootstrap
     ------------------------------------------------------------------------ */
  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) {
      runtime.swStatus = 'Unsupported';
      return;
    }
    navigator.serviceWorker.register('./sw.js', { scope: './' }).then(
      function (reg) {
        runtime.swStatus = reg.active ? 'Active (Offline Ready)' : 'Installed';
        if (runtime.activeTab === 'sync') renderSyncTab();
      },
      function () {
        runtime.swStatus = 'Inactive';
        if (runtime.activeTab === 'sync') renderSyncTab();
      }
    );
  }

  function bootApp() {
    if (runtime.booted) return;
    runtime.booted = true;

    initTheme();

    dom = {
      lockScreen: qs('lockScreen'),
      unlockForm: qs('unlockForm'),
      passcodeInput: qs('passcodeInput'),
      togglePasscodeBtn: qs('togglePasscodeBtn'),
      unlockBtn: qs('unlockBtn'),
      lockError: qs('lockError'),
      lockStatus: qs('lockStatus'),

      appShell: qs('appShell'),
      topbarTitle: qs('topbarTitle'),
      topbarSub: qs('topbarSub'),
      allergyCardBtn: qs('allergyCardBtn'),
      alertsBtn: qs('alertsBtn'),
      alertCountBadge: qs('alertCountBadge'),
      askGeminiBtn: qs('askGeminiBtn'),
      syncTopBtn: qs('syncTopBtn'),
      lockAppBtn: qs('lockAppBtn'),
      bottomNav: qs('bottomNav'),

      modalBackdrop: qs('modalBackdrop'),
      modalDialog: qs('modalDialog'),
      modalHead: qs('modalHead'),
      modalTitle: qs('modalTitle'),
      modalHeadActions: qs('modalHeadActions'),
      modalCloseBtn: qs('modalCloseBtn'),
      modalBody: qs('modalBody'),
      modalFoot: qs('modalFoot'),

      toastHost: qs('toastHost')
    };

    if (dom.unlockForm) {
      dom.unlockForm.addEventListener('submit', handleUnlockSubmit);
    }

    if (dom.togglePasscodeBtn && dom.passcodeInput) {
      dom.togglePasscodeBtn.addEventListener('click', function () {
        dom.passcodeInput.type = dom.passcodeInput.type === 'password' ? 'text' : 'password';
      });
    }

    if (dom.allergyCardBtn) {
      dom.allergyCardBtn.addEventListener('click', openAllergyCardModal);
    }

    if (dom.alertsBtn) {
      dom.alertsBtn.addEventListener('click', openAlertsModal);
    }

    if (dom.askGeminiBtn) {
      dom.askGeminiBtn.addEventListener('click', function () {
        if (runtime.demoMode) {
          toast('✨ Ask Gemini (Voice & Text) is disabled in Demo Mode.', 'warn');
          return;
        }
        if (global.UIAssistant && typeof global.UIAssistant.openModal === 'function') {
          global.UIAssistant.openModal();
        }
      });
    }

    if (dom.syncTopBtn) {
      dom.syncTopBtn.addEventListener('click', function () {
        if (runtime.demoMode) {
          toast('☁️ Google Sheet Two-Way Sync is disabled in Demo Mode.', 'warn');
          return;
        }
        if (global.TripSync && typeof global.TripSync.handleTopBarClick === 'function') {
          global.TripSync.handleTopBarClick();
        } else {
          switchTab('sync');
        }
      });
    }

    if (dom.lockAppBtn) {
      dom.lockAppBtn.addEventListener('click', lockApp);
    }

    if (dom.bottomNav) {
      dom.bottomNav.addEventListener('click', function (e) {
        const btn = e.target && e.target.closest ? e.target.closest('.bnav-btn[data-tab]') : null;
        if (!btn) return;
        switchTab(btn.getAttribute('data-tab'));
      });
    }

    if (dom.modalCloseBtn) {
      dom.modalCloseBtn.addEventListener('click', closeModal);
    }

    if (dom.modalBackdrop) {
      dom.modalBackdrop.addEventListener('click', function (e) {
        if (e.target === dom.modalBackdrop) {
          closeModal();
        }
      });
    }

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && dom.modalBackdrop && !dom.modalBackdrop.classList.contains('hidden')) {
        closeModal();
      }
    });

    if (global.TripSync && typeof global.TripSync.init === 'function') {
      global.TripSync.init();
    }

    registerServiceWorker();

    if (isDemoUrl()) {
      enterDemoMode();
    } else if (dom.passcodeInput) {
      dom.passcodeInput.focus();
    }
  }

  global.App = {
    STATE_STORAGE_KEY: STATE_STORAGE_KEY,
    STATE_SCHEMA_VERSION: STATE_SCHEMA_VERSION,
    THEME_STORAGE_KEY: THEME_STORAGE_KEY,
    isDemoMode: function () { return runtime.demoMode; },
    getState: getState,
    saveState: saveState,
    applyRemoteState: applyRemoteState,
    refreshAll: renderAllModules,
    getTheme: function () { return runtime.themePref; },
    getResolvedTheme: function () { return runtime.resolvedTheme; },
    setTheme: function (pref) { return applyTheme(pref, { persist: !runtime.demoMode }); },
    getHistory: loadHistory,
    getLastHistoryId: getLastHistoryId,
    restoreHistory: restoreHistory,
    clearHistory: clearHistory,
    escapeHtml: escapeHtml,
    uid: uid,
    toast: toast,
    toastUndo: toastUndo,
    copyText: copyText,
    downloadBlob: downloadBlob,
    openModal: openModal,
    closeModal: closeModal,
    switchTab: switchTab,
    lockApp: lockApp,
    openAllergyCardModal: openAllergyCardModal,
    openAlertsModal: openAlertsModal,
    bootApp: bootApp
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootApp);
  } else {
    bootApp();
  }
})(window);

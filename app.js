/* ==========================================================================
   Japan 2027 — app.js
   Core application controller:
   - Versioned localStorage state manager (saveState() returns true/false)
   - Lock/Unlock flow via TripCrypto.decryptFromUrl('./data.enc.json')
   - Shared Modal, Toast, Clipboard, and Tab Router
   - Top-bar Allergy Card (JP + EN, Full-Screen toggle, Copy JP, waiter phrases)
   - Top-bar Alerts (deferred sorting snapshot, Browser Notification test, .ics export)
   - Top-bar Sync hook & PWA / Sync tab (Google Sheet Sync + export/import + Reset)
   - Service Worker registration and bootApp()
   Zero plaintext trip data in source.
   ========================================================================== */

(function (global) {
  'use strict';

  const STATE_STORAGE_KEY = 'jhb2027_state_v8';
  const STATE_SCHEMA_VERSION = 8;

  const runtime = {
    unlocked: false,
    activeTab: 'itinerary',
    state: null,
    vaultSnapshot: null,
    activeSlotLabel: '',
    modalCleanup: null,
    booted: false,
    swStatus: 'Checking…'
  };

  let dom = {};

  function qs(id) {
    return document.getElementById(id);
  }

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

  function toast(message, kind) {
    if (!dom.toastHost || !message) return;
    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' is-' + kind : '');
    el.textContent = String(message);
    dom.toastHost.appendChild(el);

    setTimeout(function () {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.2s ease';
      setTimeout(function () {
        el.remove();
      }, 220);
    }, 3200);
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

  /* ------------------------------------------------------------------------
     Versioned localStorage State Manager
     saveState() strictly returns true on success, false on QuotaExceededError
     ------------------------------------------------------------------------ */
  function getState() {
    return runtime.state;
  }

  function saveState(options) {
    const opts = options || {};
    if (!runtime.state || typeof runtime.state !== 'object') return false;
    try {
      const envelope = {
        schemaVersion: STATE_SCHEMA_VERSION,
        savedAt: new Date().toISOString(),
        data: runtime.state
      };
      const serialized = JSON.stringify(envelope);
      localStorage.setItem(STATE_STORAGE_KEY, serialized);
      updateAlertBadge();
      if (!opts.skipSync && global.TripSync && typeof global.TripSync.markLocalChange === 'function') {
        global.TripSync.markLocalChange(opts.changeLabel || 'Local edit');
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function applyRemoteState(nextState) {
    if (!nextState || typeof nextState !== 'object') return false;
    runtime.state = deepClone(nextState);
    const ok = saveState({ skipSync: true });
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
    dom.modalDialog.classList.remove('fs-mode', 'modal-lg');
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

    /* Deferred sorting snapshot: freeze display order on modal open so
       checking items off never jumps rows under the user's finger. */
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

            if (!saveState({ changeLabel: 'Alert toggled' })) {
              alert.done = prevDone;
              if ('checked' in alert) alert.checked = prevChecked;
              cb.checked = !cb.checked;
              toast('Could not save alert state.', 'error');
              return;
            }
            /* Re-render using the SAME snapshot order so row does not jump */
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
     Tab 5: GitHub PWA / Sync (Google Sheet Sync + Export + Backup + Reset)
     ------------------------------------------------------------------------ */
  function renderSyncTab() {
    const host = qs('syncRoot');
    if (!host) return;

    const storedBytes = getStoredBytes();
    const storedMeta = loadStoredState();
    const savedAtStr = storedMeta && storedMeta.savedAt
      ? new Date(storedMeta.savedAt).toLocaleString()
      : 'Not modified locally';
    const summary = global.TripCrypto ? global.TripCrypto.summarizePayload(runtime.state) : { keys: 0, items: [] };

    const summaryPills = summary.items.map(function (it) {
      return '<span class="pill pill-indigo">' + escapeHtml(it.label) + ': ' + it.count + '</span>';
    }).join(' ');

    host.innerHTML =
      '<div class="view-head">' +
        '<div>' +
          '<h2 class="view-title">PWA, Vault &amp; Sync</h2>' +
          '<p class="view-sub">Two-way Google Sheet sync, encrypted vault export, JSON backups &amp; local reset</p>' +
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

      /* Card 0: Google Sheet Two-Way Sync (mounted by sync.js) */
      '<div id="syncBridgeHost"></div>' +

      /* Card 1: Export Encrypted data.enc.json */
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
            '<div class="row-wrap">' +
              '<button id="syncExportEncBtn" type="submit" class="btn btn-primary btn-sm">🔒 Encrypt &amp; Download data.enc.json</button>' +
            '</div>' +
          '</form>' +
        '</div>' +
      '</section>' +

      /* Card 2: Plaintext JSON Backup & Import */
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

      /* Card 3: Danger Zone (Reset & Lock) */
      '<section class="card danger-zone">' +
        '<div class="card-head" style="background:transparent;border-bottom-color:var(--crimson-border);">' +
          '<h3 class="card-title" style="color:var(--crimson-dark);">⚠️ Reset &amp; Session Controls</h3>' +
        '</div>' +
        '<div class="card-body">' +
          '<p class="small" style="color:var(--crimson-dark);margin-bottom:12px;">Reset discards local browser edits and reloads the clean state from your decrypted <code>data.enc.json</code>. Your Google Sheet sync URL/token will remain saved.</p>' +
          '<div class="row-wrap">' +
            '<button id="syncResetBtn" type="button" class="btn btn-danger-soft btn-sm">🔄 Reset Local Edits to Vault</button>' +
            '<button id="syncLockBtn" type="button" class="btn btn-danger btn-sm">🔒 Lock App Now</button>' +
          '</div>' +
        '</div>' +
      '</section>';

    if (global.TripSync && typeof global.TripSync.mountPanel === 'function') {
      global.TripSync.mountPanel(qs('syncBridgeHost'));
    }

    /* Bind Sync Tab actions */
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

        const btn = qs('syncExportEncBtn');
        if (btn) btn.disabled = true;
        toast('Encrypting & self-checking vault…');

        try {
          const res = await global.TripCrypto.exportEncryptedFile(
            runtime.state,
            passcodes,
            'data.enc.json',
            { labels: labels }
          );
          if (qs('syncPw1')) qs('syncPw1').value = '';
          if (qs('syncPw2')) qs('syncPw2').value = '';
          toast('Downloaded verified data.enc.json (' + formatBytes(res.bytes) + ').', 'success');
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
          runtime.state = loaded.data;
          if (!saveState({ changeLabel: 'JSON backup imported' })) {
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
        clearStoredState();
        if (global.TripSync && typeof global.TripSync.clearPendingQueue === 'function') {
          global.TripSync.clearPendingQueue();
        }
        runtime.state = deepClone(runtime.vaultSnapshot);
        renderAllModules();
        toast('Local edits cleared. Restored encrypted vault snapshot.', 'success');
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
     Unlock & Lock Flows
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

      runtime.vaultSnapshot = deepClone(unlocked.data);
      runtime.activeSlotLabel = unlocked.slotLabel || 'Passcode';

      const stored = loadStoredState();
      runtime.state = stored ? stored.data : deepClone(unlocked.data);
      runtime.unlocked = true;

      if (dom.lockScreen) dom.lockScreen.classList.add('hidden');
      if (dom.appShell) dom.appShell.classList.remove('hidden');

      setLockStatus('');
      renderAllModules();
      switchTab('itinerary');

      toast(
        stored
          ? 'Unlocked (' + runtime.activeSlotLabel + ') with local edits restored.'
          : 'Vault unlocked (' + runtime.activeSlotLabel + ').',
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
    if (global.TripSync && typeof global.TripSync.onLock === 'function') {
      global.TripSync.onLock();
    }
    runtime.unlocked = false;
    runtime.state = null;
    runtime.vaultSnapshot = null;
    runtime.activeSlotLabel = '';

    if (dom.appShell) dom.appShell.classList.add('hidden');
    if (dom.lockScreen) dom.lockScreen.classList.remove('hidden');
    if (dom.passcodeInput) {
      dom.passcodeInput.value = '';
      dom.passcodeInput.type = 'password';
      dom.passcodeInput.focus();
    }
    setLockError('');
    setLockStatus('Vault locked.');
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

    if (dom.syncTopBtn) {
      dom.syncTopBtn.addEventListener('click', function () {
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

    if (dom.passcodeInput) {
      dom.passcodeInput.focus();
    }
  }

  global.App = {
    STATE_STORAGE_KEY: STATE_STORAGE_KEY,
    STATE_SCHEMA_VERSION: STATE_SCHEMA_VERSION,
    getState: getState,
    saveState: saveState,
    applyRemoteState: applyRemoteState,
    escapeHtml: escapeHtml,
    uid: uid,
    toast: toast,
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

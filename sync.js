/* ==========================================================================
   Japan 2027 — sync.js
   Two-way Google Sheet sync (Apps Script Web App bridge), offline queue,
   reconnect auto-sync, and per-item Conflict Resolver modal.
   Zero hardcoded URLs, tokens, or trip data.
   ========================================================================== */

(function (global) {
  'use strict';

  const SYNC_CFG_KEY = 'jhb2027_sync_cfg_v1';
  const SYNC_META_KEY = 'jhb2027_sync_meta_v1';
  const AUTO_SYNC_DEBOUNCE_MS = 2500;
  const RECONNECT_DELAY_MS = 1200;
  const FETCH_TIMEOUT_MS = 25000;
  const MAX_QUEUE_ENTRIES = 50;
  const LARGE_PAYLOAD_WARN_BYTES = Math.floor(2.5 * 1024 * 1024); /* 2.5 MB */

  const runtime = {
    initialized: false,
    inFlight: false,
    debounceTimer: null,
    pendingConflict: null, /* kept in memory so localStorage never overflows */
    statusText: 'Not configured',
    statusTone: 'pill-gray'
  };

  /* ------------------------------------------------------------------------
     Helpers
     ------------------------------------------------------------------------ */
  function escapeHtml(str) {
    if (global.App && typeof global.App.escapeHtml === 'function') {
      return global.App.escapeHtml(str);
    }
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toast(msg, kind) {
    if (global.App && typeof global.App.toast === 'function') {
      global.App.toast(msg, kind);
    }
  }

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function stableStringify(val) {
    if (val === null || typeof val !== 'object') {
      return JSON.stringify(val);
    }
    if (Array.isArray(val)) {
      return '[' + val.map(function (item) {
        return item === undefined ? 'null' : stableStringify(item);
      }).join(',') + ']';
    }
    const keys = Object.keys(val).filter(function (k) {
      return val[k] !== undefined;
    }).sort();
    return '{' + keys.map(function (k) {
      return JSON.stringify(k) + ':' + stableStringify(val[k]);
    }).join(',') + '}';
  }

  function formatShortTime(iso) {
    if (!iso) return 'Never';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString([], {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1048576).toFixed(2) + ' MB';
  }

  /* ------------------------------------------------------------------------
     Config & Metadata Storage (kept separate from vault/trip state)
     ------------------------------------------------------------------------ */
  function makeDeviceId() {
    const isMobile = /android|iphone|ipad|mobile/i.test(navigator.userAgent || '');
    const prefix = isMobile ? 'mobile' : 'desktop';
    return prefix + '-' + Math.random().toString(36).slice(2, 8);
  }

  function loadConfig() {
    try {
      const raw = localStorage.getItem(SYNC_CFG_KEY);
      if (!raw) return { webAppUrl: '', token: '', autoSync: true };
      const p = JSON.parse(raw);
      return {
        webAppUrl: String((p && p.webAppUrl) || '').trim(),
        token: String((p && p.token) || '').trim(),
        autoSync: p && typeof p.autoSync === 'boolean' ? p.autoSync : true
      };
    } catch (_) {
      return { webAppUrl: '', token: '', autoSync: true };
    }
  }

  function saveConfig(cfg) {
    try {
      localStorage.setItem(SYNC_CFG_KEY, JSON.stringify({
        webAppUrl: String(cfg.webAppUrl || '').trim(),
        token: String(cfg.token || '').trim(),
        autoSync: Boolean(cfg.autoSync)
      }));
      return true;
    } catch (_) {
      return false;
    }
  }

  function clearConfig() {
    try {
      localStorage.removeItem(SYNC_CFG_KEY);
      return true;
    } catch (_) {
      return false;
    }
  }

  function isConfigured(cfg) {
    const c = cfg || loadConfig();
    return Boolean(c.webAppUrl && /^https:\/\//i.test(c.webAppUrl) && c.token);
  }

  function loadMeta() {
    try {
      const raw = localStorage.getItem(SYNC_META_KEY);
      if (!raw) {
        const fresh = {
          deviceId: makeDeviceId(),
          baseRevision: 0,
          lastSyncedAt: '',
          dirty: false,
          editSeq: 0,
          queue: [],
          hasConflict: false,
          lastError: ''
        };
        saveMeta(fresh);
        return fresh;
      }
      const p = JSON.parse(raw) || {};
      return {
        deviceId: p.deviceId || makeDeviceId(),
        baseRevision: Number(p.baseRevision || 0),
        lastSyncedAt: String(p.lastSyncedAt || ''),
        dirty: Boolean(p.dirty),
        editSeq: Number(p.editSeq || 0),
        queue: Array.isArray(p.queue) ? p.queue : [],
        hasConflict: Boolean(p.hasConflict),
        lastError: String(p.lastError || '')
      };
    } catch (_) {
      return {
        deviceId: makeDeviceId(),
        baseRevision: 0,
        lastSyncedAt: '',
        dirty: false,
        editSeq: 0,
        queue: [],
        hasConflict: false,
        lastError: ''
      };
    }
  }

  function saveMeta(meta) {
    try {
      localStorage.setItem(SYNC_META_KEY, JSON.stringify(meta));
      return true;
    } catch (_) {
      return false;
    }
  }

  function deriveStatus() {
    const cfg = loadConfig();
    const meta = loadMeta();
    if (!isConfigured(cfg)) {
      runtime.statusText = 'Not configured';
      runtime.statusTone = 'pill-gray';
    } else if (runtime.inFlight) {
      runtime.statusText = 'Syncing…';
      runtime.statusTone = 'pill-sky';
    } else if (meta.hasConflict || runtime.pendingConflict) {
      runtime.statusText = 'Conflict — review needed';
      runtime.statusTone = 'status-urgent';
    } else if (meta.dirty && !navigator.onLine) {
      runtime.statusText = 'Offline — ' + Math.max(1, meta.queue.length) + ' queued';
      runtime.statusTone = 'status-pending';
    } else if (meta.dirty) {
      runtime.statusText = meta.queue.length + ' local edit' + (meta.queue.length === 1 ? '' : 's') + ' pending';
      runtime.statusTone = 'status-pending';
    } else if (meta.lastError) {
      runtime.statusText = 'Last sync failed';
      runtime.statusTone = 'status-urgent';
    } else if (meta.baseRevision > 0) {
      runtime.statusText = 'Synced (rev ' + meta.baseRevision + ')';
      runtime.statusTone = 'status-confirmed';
    } else {
      runtime.statusText = 'Connected (not yet synced)';
      runtime.statusTone = 'pill-indigo';
    }
  }

  /* ------------------------------------------------------------------------
     Top-Bar Badge & Tab 5 Panel Refresh
     ------------------------------------------------------------------------ */
  function updateTopBarUI() {
    deriveStatus();
    const badge = document.getElementById('syncCountBadge');
    const btn = document.getElementById('syncTopBtn');
    const meta = loadMeta();
    const cfg = loadConfig();

    if (badge) {
      if (meta.hasConflict || runtime.pendingConflict) {
        badge.setAttribute('data-count', '1');
        badge.textContent = '!';
      } else if (isConfigured(cfg) && meta.dirty) {
        const count = Math.max(1, meta.queue.length);
        badge.setAttribute('data-count', String(count));
        badge.textContent = count > 9 ? '9+' : String(count);
      } else {
        badge.setAttribute('data-count', '0');
        badge.textContent = '';
      }
    }

    if (btn) {
      btn.title = 'Google Sheet Sync: ' + runtime.statusText;
    }
  }

  function safeRefreshPanel() {
    updateTopBarUI();
    const host = document.getElementById('syncBridgeHost');
    if (!host) return;
    /* Keyboard guard: never re-render while typing URL or token */
    const active = document.activeElement;
    if (active && host.contains(active) && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) {
      return;
    }
    mountPanel(host);
  }

  /* ------------------------------------------------------------------------
     HTTP Helpers for Google Apps Script Web App
     POST uses text/plain to stay a CORS simple request (no OPTIONS preflight)
     ------------------------------------------------------------------------ */
  async function parseGasResponse(res) {
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch (_) {
      throw new Error(
        'Apps Script returned non-JSON (HTTP ' + res.status + '). Verify the URL ends in /exec and deployment access is set to "Anyone".'
      );
    }
    if (!res.ok || !json || json.ok === false) {
      throw new Error((json && json.error) || ('Sync error (HTTP ' + res.status + ')'));
    }
    return json;
  }

  async function gasGet(action) {
    const cfg = loadConfig();
    if (!isConfigured(cfg)) throw new Error('Sync URL and token are not configured.');
    const sep = cfg.webAppUrl.indexOf('?') === -1 ? '?' : '&';
    const url = cfg.webAppUrl + sep +
      'token=' + encodeURIComponent(cfg.token) +
      '&action=' + encodeURIComponent(action || 'pull') +
      '&_=' + Date.now();

    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(function () { ctrl.abort(); }, FETCH_TIMEOUT_MS) : null;
    try {
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        signal: ctrl ? ctrl.signal : undefined
      });
      return await parseGasResponse(res);
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error('Google Sheet request timed out. Try again when signal improves.');
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function gasPost(payloadObj) {
    const cfg = loadConfig();
    if (!isConfigured(cfg)) throw new Error('Sync URL and token are not configured.');
    const body = JSON.stringify(Object.assign({}, payloadObj, { token: cfg.token }));
    if (body.length > LARGE_PAYLOAD_WARN_BYTES) {
      toast('Large payload (' + formatBytes(body.length) + ') — upload may take longer or hit Sheet limits.', 'warn');
    }

    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(function () { ctrl.abort(); }, FETCH_TIMEOUT_MS) : null;
    try {
      const res = await fetch(cfg.webAppUrl, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: body,
        signal: ctrl ? ctrl.signal : undefined
      });
      return await parseGasResponse(res);
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error('Google Sheet upload timed out. Your edits remain queued locally.');
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /* ------------------------------------------------------------------------
     Dirty Queue & Auto-Sync Scheduling
     ------------------------------------------------------------------------ */
  function markLocalChange(label) {
    const meta = loadMeta();
    meta.dirty = true;
    meta.editSeq = (meta.editSeq || 0) + 1;
    meta.lastError = '';
    meta.queue.push({
      at: new Date().toISOString(),
      label: String(label || 'Local edit')
    });
    if (meta.queue.length > MAX_QUEUE_ENTRIES) {
      meta.queue = meta.queue.slice(meta.queue.length - MAX_QUEUE_ENTRIES);
    }
    saveMeta(meta);
    safeRefreshPanel();

    const cfg = loadConfig();
    if (isConfigured(cfg) && cfg.autoSync && navigator.onLine && !runtime.pendingConflict && !meta.hasConflict) {
      scheduleAutoSync(AUTO_SYNC_DEBOUNCE_MS);
    }
  }

  function scheduleAutoSync(delayMs) {
    clearTimeout(runtime.debounceTimer);
    runtime.debounceTimer = setTimeout(function () {
      const state = global.App && global.App.getState ? global.App.getState() : null;
      if (!state || !navigator.onLine || runtime.inFlight) return;
      const cfg = loadConfig();
      if (!isConfigured(cfg) || !cfg.autoSync) return;
      syncNow({ silent: true, reason: 'auto' });
    }, delayMs || AUTO_SYNC_DEBOUNCE_MS);
  }

  function clearPendingQueue() {
    const meta = loadMeta();
    meta.dirty = false;
    meta.queue = [];
    meta.hasConflict = false;
    meta.lastError = '';
    runtime.pendingConflict = null;
    saveMeta(meta);
    safeRefreshPanel();
  }

  /* ------------------------------------------------------------------------
     Diff Engine & Per-Item Conflict Resolver
     ------------------------------------------------------------------------ */
  function summarizeItem(group, item) {
    if (!item || typeof item !== 'object') return String(item == null ? '—' : item);
    if (group === 'events') {
      const parts = [item.status || 'No status'];
      if (item.notes) parts.push('Notes: ' + String(item.notes).slice(0, 80));
      if (item.runDates || item.dates) parts.push(item.runDates || item.dates);
      return parts.join(' | ');
    }
    if (group === 'budgetItems') {
      return [
        item.status || (item.paid ? 'Prepaid' : 'Unpaid'),
        item.amount != null ? ((item.currency || '') + ' ' + item.amount) : '',
        item.notes ? String(item.notes).slice(0, 60) : ''
      ].filter(Boolean).join(' | ');
    }
    if (group === 'alerts') {
      return [item.done || item.checked ? 'Done ✓' : 'Open', item.date || '', item.title || ''].filter(Boolean).join(' | ');
    }
    if (group === 'stops') {
      return [item.time || '', item.title || item.name || '', item.done ? 'Done ✓' : ''].filter(Boolean).join(' · ');
    }
    if (group === 'onTripExpenses') {
      return [item.date || '', item.item || item.title || item.name || '', item.amount != null ? ((item.currency || 'JPY') + ' ' + item.amount) : ''].filter(Boolean).join(' | ');
    }
    return stableStringify(item).slice(0, 120);
  }

  function itemKey(group, item, idx) {
    if (item && typeof item === 'object') {
      if (item.id != null && String(item.id).trim()) return 'id:' + String(item.id).trim();
      const nm = item.name || item.title || item.label || item.code || '';
      if (nm) return 'name:' + String(nm).trim().toLowerCase();
    }
    return 'idx:' + idx;
  }

  function itemLabel(group, item, fallbackKey) {
    if (item && typeof item === 'object') {
      return String(item.name || item.title || item.label || item.item || item.code || fallbackKey);
    }
    return String(fallbackKey);
  }

  function diffArraySection(diffs, localState, serverState, prop, groupLabel) {
    const lArr = Array.isArray(localState[prop]) ? localState[prop] : [];
    const sArr = Array.isArray(serverState[prop]) ? serverState[prop] : [];
    const lMap = new Map();
    const sMap = new Map();

    lArr.forEach(function (it, idx) { lMap.set(itemKey(prop, it, idx), it); });
    sArr.forEach(function (it, idx) { sMap.set(itemKey(prop, it, idx), it); });

    const seen = new Set();
    function addKey(k) {
      if (seen.has(k)) return;
      seen.add(k);
      const hasL = lMap.has(k);
      const hasS = sMap.has(k);
      const lItem = hasL ? lMap.get(k) : null;
      const sItem = hasS ? sMap.get(k) : null;

      if (hasL && hasS) {
        if (stableStringify(lItem) === stableStringify(sItem)) return;
        diffs.push({
          id: prop + '::' + k,
          group: groupLabel,
          label: itemLabel(prop, lItem, k),
          kind: 'modified',
          localSummary: summarizeItem(prop, lItem),
          serverSummary: summarizeItem(prop, sItem),
          defaultPick: 'local',
          apply: function (target, pick) {
            if (!Array.isArray(target[prop])) target[prop] = [];
            const chosen = pick === 'local' ? deepClone(lItem) : deepClone(sItem);
            const idx = target[prop].findIndex(function (x, i) { return itemKey(prop, x, i) === k; });
            if (idx >= 0) target[prop][idx] = chosen;
            else target[prop].push(chosen);
          }
        });
      } else if (hasL) {
        diffs.push({
          id: prop + '::' + k,
          group: groupLabel,
          label: itemLabel(prop, lItem, k),
          kind: 'local-only',
          localSummary: 'Added on Phone: ' + summarizeItem(prop, lItem),
          serverSummary: 'Not on Sheet',
          defaultPick: 'local',
          apply: function (target, pick) {
            if (pick !== 'local') return;
            if (!Array.isArray(target[prop])) target[prop] = [];
            const exists = target[prop].some(function (x, i) { return itemKey(prop, x, i) === k; });
            if (!exists) target[prop].push(deepClone(lItem));
          }
        });
      } else if (hasS) {
        diffs.push({
          id: prop + '::' + k,
          group: groupLabel,
          label: itemLabel(prop, sItem, k),
          kind: 'server-only',
          localSummary: 'Not on Phone',
          serverSummary: 'On Sheet: ' + summarizeItem(prop, sItem),
          defaultPick: 'server',
          apply: function (target, pick) {
            if (pick === 'server') return;
            if (!Array.isArray(target[prop])) return;
            target[prop] = target[prop].filter(function (x, i) { return itemKey(prop, x, i) !== k; });
          }
        });
      }
    }

    lMap.forEach(function (_, k) { addKey(k); });
    sMap.forEach(function (_, k) { addKey(k); });
  }

  function diffDaysStops(diffs, localState, serverState) {
    const lDays = Array.isArray(localState.days) ? localState.days : [];
    const sDays = Array.isArray(serverState.days) ? serverState.days : [];
    const lDayMap = new Map();
    const sDayMap = new Map();

    lDays.forEach(function (d, i) { lDayMap.set(String(d && d.day != null ? d.day : (i + 1)), d); });
    sDays.forEach(function (d, i) { sDayMap.set(String(d && d.day != null ? d.day : (i + 1)), d); });

    const allDayKeys = [];
    lDayMap.forEach(function (_, k) { if (allDayKeys.indexOf(k) === -1) allDayKeys.push(k); });
    sDayMap.forEach(function (_, k) { if (allDayKeys.indexOf(k) === -1) allDayKeys.push(k); });

    allDayKeys.forEach(function (dk) {
      const ld = lDayMap.get(dk);
      const sd = sDayMap.get(dk);
      if (!ld && sd) {
        diffs.push({
          id: 'day::' + dk,
          group: 'Itinerary',
          label: 'Day ' + dk,
          kind: 'server-only',
          localSummary: 'Missing on Phone',
          serverSummary: 'Present on Sheet',
          defaultPick: 'server',
          apply: function (target, pick) {
            if (pick === 'server') return;
            target.days = (target.days || []).filter(function (d, i) {
              return String(d && d.day != null ? d.day : (i + 1)) !== dk;
            });
          }
        });
        return;
      }
      if (ld && !sd) {
        diffs.push({
          id: 'day::' + dk,
          group: 'Itinerary',
          label: 'Day ' + dk,
          kind: 'local-only',
          localSummary: 'Present on Phone',
          serverSummary: 'Missing on Sheet',
          defaultPick: 'local',
          apply: function (target, pick) {
            if (pick !== 'local') return;
            if (!Array.isArray(target.days)) target.days = [];
            target.days.push(deepClone(ld));
          }
        });
        return;
      }

      const lStops = Array.isArray(ld.stops) ? ld.stops : [];
      const sStops = Array.isArray(sd.stops) ? sd.stops : [];
      const lMap = new Map();
      const sMap = new Map();
      lStops.forEach(function (st, idx) { lMap.set(itemKey('stops', st, idx), st); });
      sStops.forEach(function (st, idx) { sMap.set(itemKey('stops', st, idx), st); });

      const seen = new Set();
      function checkStop(sk) {
        if (seen.has(sk)) return;
        seen.add(sk);
        const hasL = lMap.has(sk);
        const hasS = sMap.has(sk);
        const ls = hasL ? lMap.get(sk) : null;
        const ss = hasS ? sMap.get(sk) : null;

        function ensureTargetDay(target) {
          if (!Array.isArray(target.days)) target.days = [];
          let found = target.days.find(function (d, i) {
            return String(d && d.day != null ? d.day : (i + 1)) === dk;
          });
          if (!found) {
            found = deepClone(sd);
            target.days.push(found);
          }
          if (!Array.isArray(found.stops)) found.stops = [];
          return found;
        }

        if (hasL && hasS) {
          if (stableStringify(ls) === stableStringify(ss)) return;
          diffs.push({
            id: 'stop::' + dk + '::' + sk,
            group: 'Itinerary Stops',
            label: 'Day ' + dk + ': ' + itemLabel('stops', ls, sk),
            kind: 'modified',
            localSummary: summarizeItem('stops', ls),
            serverSummary: summarizeItem('stops', ss),
            defaultPick: 'local',
            apply: function (target, pick) {
              const td = ensureTargetDay(target);
              const chosen = pick === 'local' ? deepClone(ls) : deepClone(ss);
              const idx = td.stops.findIndex(function (x, i) { return itemKey('stops', x, i) === sk; });
              if (idx >= 0) td.stops[idx] = chosen;
              else td.stops.push(chosen);
            }
          });
        } else if (hasL) {
          diffs.push({
            id: 'stop::' + dk + '::' + sk,
            group: 'Itinerary Stops',
            label: 'Day ' + dk + ': ' + itemLabel('stops', ls, sk),
            kind: 'local-only',
            localSummary: 'Added on Phone: ' + summarizeItem('stops', ls),
            serverSummary: 'Not on Sheet',
            defaultPick: 'local',
            apply: function (target, pick) {
              if (pick !== 'local') return;
              const td = ensureTargetDay(target);
              const exists = td.stops.some(function (x, i) { return itemKey('stops', x, i) === sk; });
              if (!exists) td.stops.push(deepClone(ls));
            }
          });
        } else if (hasS) {
          diffs.push({
            id: 'stop::' + dk + '::' + sk,
            group: 'Itinerary Stops',
            label: 'Day ' + dk + ': ' + itemLabel('stops', ss, sk),
            kind: 'server-only',
            localSummary: 'Not on Phone',
            serverSummary: 'On Sheet: ' + summarizeItem('stops', ss),
            defaultPick: 'server',
            apply: function (target, pick) {
              if (pick === 'server') return;
              const td = ensureTargetDay(target);
              td.stops = td.stops.filter(function (x, i) { return itemKey('stops', x, i) !== sk; });
            }
          });
        }
      }

      lMap.forEach(function (_, sk) { checkStop(sk); });
      sMap.forEach(function (_, sk) { checkStop(sk); });
    });
  }

  function diffObjectMap(diffs, localState, serverState, prop, groupLabel) {
    const lObj = localState[prop] && typeof localState[prop] === 'object' && !Array.isArray(localState[prop]) ? localState[prop] : {};
    const sObj = serverState[prop] && typeof serverState[prop] === 'object' && !Array.isArray(serverState[prop]) ? serverState[prop] : {};
    const keys = [];
    Object.keys(lObj).forEach(function (k) { if (keys.indexOf(k) === -1) keys.push(k); });
    Object.keys(sObj).forEach(function (k) { if (keys.indexOf(k) === -1) keys.push(k); });

    keys.forEach(function (k) {
      if (stableStringify(lObj[k]) === stableStringify(sObj[k])) return;
      diffs.push({
        id: 'map::' + prop + '::' + k,
        group: groupLabel,
        label: k,
        kind: (k in lObj && k in sObj) ? 'modified' : (k in lObj ? 'local-only' : 'server-only'),
        localSummary: k in lObj ? String(lObj[k]) : 'Not set',
        serverSummary: k in sObj ? String(sObj[k]) : 'Not set',
        defaultPick: k in lObj ? 'local' : 'server',
        apply: function (target, pick) {
          if (!target[prop] || typeof target[prop] !== 'object') target[prop] = {};
          const src = pick === 'local' ? lObj : sObj;
          if (k in src) target[prop][k] = deepClone(src[k]);
          else delete target[prop][k];
        }
      });
    });
  }

  function computeConflictDiff(localState, serverState) {
    const diffs = [];
    const l = localState || {};
    const s = serverState || {};

    const arrayGroups = [
      ['events', 'Events'],
      ['budgetItems', 'Budget'],
      ['onTripExpenses', 'On-Trip Expenses'],
      ['alerts', 'Alerts'],
      ['hotels', 'Hotels'],
      ['flights', 'Flights'],
      ['rails', 'Rail & Bus']
    ];
    const handledKeys = {
      updatedAt: true,
      days: true,
      takkyubinChecks: true,
      customMapLinks: true,
      luggageData: true
    };

    arrayGroups.forEach(function (pair) {
      handledKeys[pair[0]] = true;
      diffArraySection(diffs, l, s, pair[0], pair[1]);
    });

    diffDaysStops(diffs, l, s);
    diffObjectMap(diffs, l, s, 'takkyubinChecks', 'Takkyubin Checklist');
    diffObjectMap(diffs, l, s, 'customMapLinks', 'Custom Map Links');

    /* Luggage checklist items */
    const lLug = l.luggageData && typeof l.luggageData === 'object' ? l.luggageData : {};
    const sLug = s.luggageData && typeof s.luggageData === 'object' ? s.luggageData : {};
    if (stableStringify(lLug.checklist) !== stableStringify(sLug.checklist)) {
      diffs.push({
        id: 'lug::checklist',
        group: 'Luggage Checklist',
        label: 'Checklist items',
        kind: 'modified',
        localSummary: (Array.isArray(lLug.checklist) ? lLug.checklist.length : 0) + ' item(s)',
        serverSummary: (Array.isArray(sLug.checklist) ? sLug.checklist.length : 0) + ' item(s)',
        defaultPick: 'local',
        apply: function (target, pick) {
          if (!target.luggageData || typeof target.luggageData !== 'object') target.luggageData = {};
          const src = pick === 'local' ? lLug : sLug;
          target.luggageData.checklist = deepClone(Array.isArray(src.checklist) ? src.checklist : []);
        }
      });
    }

    /* Any remaining top-level fields (exchangeRateJpyToAud, tripMeta, guidelines, etc.) */
    const allTopKeys = [];
    Object.keys(l).forEach(function (k) { if (!handledKeys[k] && allTopKeys.indexOf(k) === -1) allTopKeys.push(k); });
    Object.keys(s).forEach(function (k) { if (!handledKeys[k] && allTopKeys.indexOf(k) === -1) allTopKeys.push(k); });

    allTopKeys.forEach(function (k) {
      if (stableStringify(l[k]) === stableStringify(s[k])) return;
      diffs.push({
        id: 'top::' + k,
        group: 'Trip Settings',
        label: k,
        kind: (k in l && k in s) ? 'modified' : (k in l ? 'local-only' : 'server-only'),
        localSummary: k in l ? stableStringify(l[k]).slice(0, 100) : 'Not set',
        serverSummary: k in s ? stableStringify(s[k]).slice(0, 100) : 'Not set',
        defaultPick: k in l ? 'local' : 'server',
        apply: function (target, pick) {
          const src = pick === 'local' ? l : s;
          if (k in src) target[k] = deepClone(src[k]);
          else delete target[k];
        }
      });
    });

    return diffs;
  }

  function openConflictModal() {
    const conflict = runtime.pendingConflict;
    if (!conflict || !global.App || typeof global.App.openModal !== 'function') return;

    const localState = global.App.getState();
    const serverState = conflict.serverState;
    const meta = loadMeta();
    const diffs = computeConflictDiff(localState, serverState);

    /* If somehow identical, auto-resolve */
    if (!diffs.length) {
      meta.baseRevision = conflict.serverRevision;
      meta.dirty = false;
      meta.queue = [];
      meta.hasConflict = false;
      meta.lastSyncedAt = conflict.serverUpdatedAt || new Date().toISOString();
      meta.lastError = '';
      runtime.pendingConflict = null;
      saveMeta(meta);
      safeRefreshPanel();
      toast('Already in sync with Google Sheet (rev ' + conflict.serverRevision + ').', 'success');
      return;
    }

    const choices = {};
    diffs.forEach(function (d) { choices[d.id] = d.defaultPick; });

    const rowsHtml = diffs.map(function (d) {
      const kindBadge = d.kind === 'local-only'
        ? '<span class="pill pill-indigo">Phone Only</span>'
        : d.kind === 'server-only'
          ? '<span class="pill pill-sky">Sheet Only</span>'
          : '<span class="pill status-pending">Changed on Both</span>';

      const pChk = choices[d.id] === 'local' ? ' checked' : '';
      const sChk = choices[d.id] === 'server' ? ' checked' : '';
      const nameAttr = 'cf-' + d.id.replace(/[^a-zA-Z0-9_-]/g, '_');

      return (
        '<div class="card card-pad" style="margin-bottom:8px;">' +
          '<div class="row-between" style="gap:8px;margin-bottom:6px;">' +
            '<div>' +
              '<div class="small muted">' + escapeHtml(d.group) + '</div>' +
              '<div style="font-weight:700;font-size:0.9rem;">' + escapeHtml(d.label) + '</div>' +
            '</div>' +
            kindBadge +
          '</div>' +
          '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">' +
            '<label class="check-row" style="align-items:flex-start;padding:8px;border:1px solid var(--border);border-radius:8px;cursor:pointer;">' +
              '<input type="radio" name="' + escapeHtml(nameAttr) + '" data-cf-id="' + escapeHtml(d.id) + '" value="local"' + pChk + ' />' +
              '<span style="font-size:0.8rem;"><strong>📱 Phone</strong><br/><span class="muted">' + escapeHtml(d.localSummary) + '</span></span>' +
            '</label>' +
            '<label class="check-row" style="align-items:flex-start;padding:8px;border:1px solid var(--border);border-radius:8px;cursor:pointer;">' +
              '<input type="radio" name="' + escapeHtml(nameAttr) + '" data-cf-id="' + escapeHtml(d.id) + '" value="server"' + sChk + ' />' +
              '<span style="font-size:0.8rem;"><strong>☁️ Sheet</strong><br/><span class="muted">' + escapeHtml(d.serverSummary) + '</span></span>' +
            '</label>' +
          '</div>' +
        '</div>'
      );
    }).join('');

    const bodyHtml =
      '<div class="stop-callout is-allergy" style="margin-bottom:12px;">' +
        '<strong>Sync conflict detected:</strong> Your phone was based on <strong>rev ' + meta.baseRevision +
        '</strong>, while Google Sheet is now at <strong>rev ' + conflict.serverRevision +
        '</strong> (updated ' + escapeHtml(formatShortTime(conflict.serverUpdatedAt)) +
        ' by <code>' + escapeHtml(conflict.serverDeviceId || 'sheet') + '</code>). ' +
        'Apps Script automatically snapshots the previous Sheet state to <code>_SYNC_BACKUP</code> before overwriting.' +
      '</div>' +
      '<div class="row-wrap" style="margin-bottom:10px;">' +
        '<button type="button" id="cfBackupPhoneBtn" class="btn btn-secondary btn-xs">💾 Save Phone Copy (.json)</button>' +
        '<button type="button" id="cfSelectAllPhoneBtn" class="btn btn-soft btn-xs">Select All Phone</button>' +
        '<button type="button" id="cfSelectAllSheetBtn" class="btn btn-soft btn-xs">Select All Sheet</button>' +
      '</div>' +
      '<div style="max-height:46dvh;overflow:auto;">' + rowsHtml + '</div>';

    const footHtml =
      '<button type="button" id="cfKeepSheetBtn" class="btn btn-secondary btn-sm">☁️ Replace Phone w/ Sheet</button>' +
      '<button type="button" id="cfMergeBtn" class="btn btn-primary btn-sm">🔀 Apply Selected Merge (' + diffs.length + ')</button>';

    global.App.openModal({
      title: '⚠️ Resolve Sync Conflict',
      size: 'lg',
      bodyHtml: bodyHtml,
      footHtml: footHtml,
      onOpen: function () {
        const body = document.getElementById('modalBody');
        if (body) {
          body.addEventListener('change', function (e) {
            const el = e.target;
            if (!el || !el.getAttribute) return;
            const cid = el.getAttribute('data-cf-id');
            if (cid) choices[cid] = el.value;
          });
        }

        function setAll(side) {
          diffs.forEach(function (d) { choices[d.id] = side; });
          if (body) {
            body.querySelectorAll('input[type="radio"][data-cf-id]').forEach(function (r) {
              r.checked = r.value === side;
            });
          }
        }

        const btnAllPhone = document.getElementById('cfSelectAllPhoneBtn');
        const btnAllSheet = document.getElementById('cfSelectAllSheetBtn');
        const btnBackup = document.getElementById('cfBackupPhoneBtn');
        const btnKeepSheet = document.getElementById('cfKeepSheetBtn');
        const btnMerge = document.getElementById('cfMergeBtn');

        if (btnAllPhone) btnAllPhone.addEventListener('click', function () { setAll('local'); });
        if (btnAllSheet) btnAllSheet.addEventListener('click', function () { setAll('server'); });

        if (btnBackup && global.TripCrypto) {
          btnBackup.addEventListener('click', function () {
            const stamp = new Date().toISOString().slice(0, 10);
            global.TripCrypto.downloadJson(localState, 'japan_2027_phone_conflict_' + stamp + '.json', true);
            toast('Saved phone backup JSON.', 'success');
          });
        }

        if (btnKeepSheet) {
          btnKeepSheet.addEventListener('click', function () {
            if (!window.confirm('Discard your conflicting local edits and replace phone data with Google Sheet rev ' + conflict.serverRevision + '?')) {
              return;
            }
            applyRemoteStateAndMeta(conflict.serverState, conflict.serverRevision, conflict.serverUpdatedAt);
            global.App.closeModal();
            toast('Loaded Google Sheet rev ' + conflict.serverRevision + '.', 'success');
          });
        }

        if (btnMerge) {
          btnMerge.addEventListener('click', async function () {
            const merged = deepClone(serverState);
            diffs.forEach(function (d) {
              d.apply(merged, choices[d.id] || d.defaultPick);
            });
            btnMerge.disabled = true;
            if (btnKeepSheet) btnKeepSheet.disabled = true;
            try {
              const ok = await forcePushState(merged);
              if (ok) {
                global.App.closeModal();
              }
            } finally {
              if (btnMerge) btnMerge.disabled = false;
              if (btnKeepSheet) btnKeepSheet.disabled = false;
            }
          });
        }
      }
    });
  }

  function applyRemoteStateAndMeta(nextState, revision, updatedAt) {
    if (global.App && typeof global.App.applyRemoteState === 'function') {
      global.App.applyRemoteState(nextState);
    }
    const meta = loadMeta();
    meta.baseRevision = Number(revision || 0);
    meta.lastSyncedAt = updatedAt || new Date().toISOString();
    meta.dirty = false;
    meta.queue = [];
    meta.hasConflict = false;
    meta.lastError = '';
    runtime.pendingConflict = null;
    saveMeta(meta);
    safeRefreshPanel();
  }

  /* ------------------------------------------------------------------------
     Core Sync Actions: Ping, Pull, Push, Force Push, Smart Sync
     ------------------------------------------------------------------------ */
  async function ping() {
    if (!isConfigured()) {
      toast('Enter your Apps Script Web App URL and SYNC_TOKEN first.', 'warn');
      return false;
    }
    runtime.inFlight = true;
    safeRefreshPanel();
    try {
      const res = await gasGet('ping');
      const meta = loadMeta();
      meta.lastError = '';
      saveMeta(meta);
      toast('Connected! Sheet revision: ' + res.revision + (res.updatedAt ? ' (' + formatShortTime(res.updatedAt) + ')' : ''), 'success');
      return res;
    } catch (err) {
      const meta = loadMeta();
      meta.lastError = err && err.message ? err.message : 'Ping failed';
      saveMeta(meta);
      toast(meta.lastError, 'error');
      return false;
    } finally {
      runtime.inFlight = false;
      safeRefreshPanel();
    }
  }

  async function pullNow(opts) {
    const options = opts || {};
    if (runtime.inFlight) return false;
    if (!isConfigured()) {
      if (!options.silent) toast('Configure Google Sheet Sync in Tab 5 first.', 'warn');
      return false;
    }
    if (!navigator.onLine) {
      if (!options.silent) toast('Offline — cannot pull from Google Sheet right now.', 'warn');
      return false;
    }

    runtime.inFlight = true;
    safeRefreshPanel();
    try {
      const res = await gasGet('pull');
      const meta = loadMeta();

      if (res.status === 'empty' || !res.state) {
        meta.lastError = '';
        saveMeta(meta);
        if (!options.silent) {
          toast('Google Sheet sync tab is empty. Click "Push to Sheet" to initialize it.', 'warn');
        }
        return true;
      }

      if (meta.dirty && res.revision > meta.baseRevision) {
        runtime.pendingConflict = {
          serverRevision: res.revision,
          serverUpdatedAt: res.updatedAt,
          serverDeviceId: 'google-sheet',
          serverState: res.state
        };
        meta.hasConflict = true;
        saveMeta(meta);
        safeRefreshPanel();
        openConflictModal();
        return false;
      }

      if (meta.dirty && res.revision <= meta.baseRevision && !options.forcePull) {
        if (!options.silent) {
          toast('You have unsynced local edits and no newer Sheet edits. Click "Push to Sheet" or "Sync Now".', 'warn');
        }
        return false;
      }

      if (!meta.dirty && res.revision === meta.baseRevision && !options.forcePull) {
        meta.lastSyncedAt = new Date().toISOString();
        meta.lastError = '';
        saveMeta(meta);
        if (!options.silent) {
          toast('Already up to date (rev ' + res.revision + ').', 'success');
        }
        return true;
      }

      applyRemoteStateAndMeta(res.state, res.revision, res.updatedAt);
      if (!options.silent || res.revision > meta.baseRevision) {
        toast('Pulled latest trip data from Google Sheet (rev ' + res.revision + ').', 'success');
      }
      return true;
    } catch (err) {
      const meta = loadMeta();
      meta.lastError = err && err.message ? err.message : 'Pull failed';
      saveMeta(meta);
      if (!options.silent) toast(meta.lastError, 'error');
      return false;
    } finally {
      runtime.inFlight = false;
      safeRefreshPanel();
    }
  }

  async function pushNow(opts) {
    const options = opts || {};
    if (runtime.inFlight) return false;
    if (!isConfigured()) {
      if (!options.silent) toast('Configure Google Sheet Sync in Tab 5 first.', 'warn');
      return false;
    }
    if (!navigator.onLine) {
      if (!options.silent) toast('Offline — your edits are safely queued and will sync when back online.', 'warn');
      return false;
    }
    const currentState = global.App && global.App.getState ? global.App.getState() : null;
    if (!currentState) return false;

    const meta = loadMeta();
    const pushEditSeq = meta.editSeq;

    runtime.inFlight = true;
    safeRefreshPanel();
    try {
      const res = await gasPost({
        action: 'push',
        baseRevision: meta.baseRevision,
        deviceId: meta.deviceId,
        state: currentState
      });

      const latestMeta = loadMeta();
      if (res.status === 'conflict') {
        const diffs = computeConflictDiff(currentState, res.serverState);
        if (!diffs.length) {
          latestMeta.baseRevision = res.serverRevision;
          if (latestMeta.editSeq === pushEditSeq) {
            latestMeta.dirty = false;
            latestMeta.queue = [];
          }
          latestMeta.hasConflict = false;
          latestMeta.lastSyncedAt = res.serverUpdatedAt || new Date().toISOString();
          latestMeta.lastError = '';
          runtime.pendingConflict = null;
          saveMeta(latestMeta);
          if (!options.silent) toast('Synced with Google Sheet (rev ' + res.serverRevision + ').', 'success');
          return true;
        }
        runtime.pendingConflict = {
          serverRevision: res.serverRevision,
          serverUpdatedAt: res.serverUpdatedAt,
          serverDeviceId: res.serverDeviceId || 'google-sheet',
          serverState: res.serverState
        };
        latestMeta.hasConflict = true;
        latestMeta.lastError = '';
        saveMeta(latestMeta);
        safeRefreshPanel();
        openConflictModal();
        return false;
      }

      latestMeta.baseRevision = Number(res.revision || latestMeta.baseRevision + 1);
      latestMeta.lastSyncedAt = res.updatedAt || new Date().toISOString();
      latestMeta.hasConflict = false;
      latestMeta.lastError = '';
      runtime.pendingConflict = null;
      if (latestMeta.editSeq === pushEditSeq) {
        latestMeta.dirty = false;
        latestMeta.queue = [];
      }
      saveMeta(latestMeta);

      if (!options.silent) {
        toast('Synced to Google Sheet (rev ' + latestMeta.baseRevision + ').', 'success');
      }
      if (latestMeta.dirty) {
        scheduleAutoSync(800);
      }
      return true;
    } catch (err) {
      const latestMeta = loadMeta();
      latestMeta.lastError = err && err.message ? err.message : 'Push failed';
      saveMeta(latestMeta);
      if (!options.silent) toast(latestMeta.lastError, 'error');
      return false;
    } finally {
      runtime.inFlight = false;
      safeRefreshPanel();
    }
  }

  async function forcePushState(stateToWrite) {
    if (runtime.inFlight) return false;
    const meta = loadMeta();
    const pushEditSeq = meta.editSeq;

    runtime.inFlight = true;
    safeRefreshPanel();
    try {
      const res = await gasPost({
        action: 'force_push',
        baseRevision: meta.baseRevision,
        deviceId: meta.deviceId,
        state: stateToWrite
      });
      if (global.App && typeof global.App.applyRemoteState === 'function') {
        global.App.applyRemoteState(stateToWrite);
      }
      const latestMeta = loadMeta();
      latestMeta.baseRevision = Number(res.revision || latestMeta.baseRevision + 1);
      latestMeta.lastSyncedAt = res.updatedAt || new Date().toISOString();
      latestMeta.hasConflict = false;
      latestMeta.lastError = '';
      runtime.pendingConflict = null;
      if (latestMeta.editSeq === pushEditSeq) {
        latestMeta.dirty = false;
        latestMeta.queue = [];
      }
      saveMeta(latestMeta);
      toast('Merged and synced to Google Sheet (rev ' + latestMeta.baseRevision + ').', 'success');
      return true;
    } catch (err) {
      toast(err && err.message ? err.message : 'Merge push failed.', 'error');
      return false;
    } finally {
      runtime.inFlight = false;
      safeRefreshPanel();
    }
  }

  async function syncNow(opts) {
    const options = opts || {};
    if (runtime.pendingConflict) {
      openConflictModal();
      return false;
    }
    if (!isConfigured()) {
      if (!options.silent) toast('Configure Google Sheet Sync in Tab 5 first.', 'warn');
      return false;
    }
    if (!navigator.onLine) {
      if (!options.silent) toast('Offline — queued edits will sync once reconnected.', 'warn');
      return false;
    }
    const meta = loadMeta();
    if (meta.dirty || meta.baseRevision === 0) {
      return await pushNow(options);
    }
    return await pullNow(options);
  }

  function handleTopBarClick() {
    if (runtime.pendingConflict) {
      openConflictModal();
      return;
    }
    if (!isConfigured()) {
      if (global.App && typeof global.App.switchTab === 'function') {
        global.App.switchTab('sync');
      }
      toast('Paste your Apps Script Web App URL and SYNC_TOKEN below to enable sync.', 'warn');
      return;
    }
    syncNow({ silent: false, reason: 'topbar' });
  }

  function onUnlock() {
    updateTopBarUI();
    const cfg = loadConfig();
    if (isConfigured(cfg) && cfg.autoSync && navigator.onLine) {
      setTimeout(function () {
        syncNow({ silent: true, reason: 'unlock' });
      }, 600);
    }
  }

  function onLock() {
    clearTimeout(runtime.debounceTimer);
    runtime.pendingConflict = null;
    updateTopBarUI();
  }

  /* ------------------------------------------------------------------------
     Tab 5 UI Card: Google Sheet Two-Way Sync Settings & Queue
     ------------------------------------------------------------------------ */
  function mountPanel(host) {
    if (!host) return;
    deriveStatus();
    const cfg = loadConfig();
    const meta = loadMeta();
    const configured = isConfigured(cfg);

    const queueHtml = meta.queue.length
      ? '<div class="small muted" style="margin-top:8px;"><strong>Queued edits (' + meta.queue.length + '):</strong> ' +
          escapeHtml(meta.queue.slice(-4).map(function (q) {
            return formatShortTime(q.at) + ' (' + q.label + ')';
          }).join(' · ')) +
        '</div>'
      : '';

    const errorHtml = meta.lastError
      ? '<div class="stop-callout is-allergy" style="margin-bottom:10px;">⚠️ ' + escapeHtml(meta.lastError) + '</div>'
      : '';

    const conflictHtml = (meta.hasConflict || runtime.pendingConflict)
      ? '<div class="stop-callout is-allergy" style="margin-bottom:10px;">' +
          '<strong>⚠️ Unresolved sync conflict.</strong> Tap below to compare Phone vs. Google Sheet.' +
          '<div style="margin-top:6px;"><button type="button" id="syncReviewConflictBtn" class="btn btn-danger btn-xs">Review Conflict</button></div>' +
        '</div>'
      : '';

    host.innerHTML =
      '<section class="card" style="margin-bottom:14px;">' +
        '<div class="card-head">' +
          '<h3 class="card-title">☁️ Google Sheet Two-Way Sync</h3>' +
          '<span class="pill ' + runtime.statusTone + '">' + escapeHtml(runtime.statusText) + '</span>' +
        '</div>' +
        '<div class="card-body">' +
          conflictHtml +
          errorHtml +
          '<div class="row-wrap" style="gap:10px;margin-bottom:10px;">' +
            '<span class="pill pill-gray">Rev: <strong>' + meta.baseRevision + '</strong></span>' +
            '<span class="pill pill-gray">Last sync: <strong>' + escapeHtml(formatShortTime(meta.lastSyncedAt)) + '</strong></span>' +
            '<span class="pill pill-gray mono">Device: ' + escapeHtml(meta.deviceId) + '</span>' +
          '</div>' +
          '<div class="row-wrap" style="margin-bottom:12px;">' +
            '<button type="button" id="syncNowBtn" class="btn btn-primary btn-sm"' + (!configured || runtime.inFlight ? ' disabled' : '') + '>🔄 Sync Now</button>' +
            '<button type="button" id="syncPushBtn" class="btn btn-secondary btn-sm"' + (!configured || runtime.inFlight ? ' disabled' : '') + '>⬆️ Push to Sheet</button>' +
            '<button type="button" id="syncPullBtn" class="btn btn-secondary btn-sm"' + (!configured || runtime.inFlight ? ' disabled' : '') + '>⬇️ Pull from Sheet</button>' +
            '<button type="button" id="syncPingBtn" class="btn btn-soft btn-sm"' + (!configured || runtime.inFlight ? ' disabled' : '') + '>📶 Test Connection</button>' +
          '</div>' +
          queueHtml +
          '<hr style="border:none;border-top:1px solid var(--border);margin:14px 0;" />' +
          '<form id="syncCfgForm" class="form-grid" novalidate autocomplete="off">' +
            '<div class="field">' +
              '<label class="field-label" for="syncCfgUrl">Apps Script Web App URL (ends in /exec)</label>' +
              '<input id="syncCfgUrl" class="input" type="url" placeholder="https://script.google.com/macros/s/.../exec" value="' + escapeHtml(cfg.webAppUrl) + '" />' +
            '</div>' +
            '<div class="field">' +
              '<label class="field-label" for="syncCfgToken">Private SYNC_TOKEN</label>' +
              '<div class="row-wrap" style="gap:6px;">' +
                '<input id="syncCfgToken" class="input" type="password" autocomplete="new-password" placeholder="Paste token from Apps Script log" value="' + escapeHtml(cfg.token) + '" style="flex:1 1 200px;" />' +
                '<button type="button" id="syncTokenToggleBtn" class="btn btn-secondary btn-sm" aria-label="Show or hide token">👁️</button>' +
              '</div>' +
              '<span class="field-hint">Stored only in this browser&apos;s localStorage. Never committed to GitHub.</span>' +
            '</div>' +
            '<label class="check-row">' +
              '<input id="syncCfgAuto" type="checkbox"' + (cfg.autoSync ? ' checked' : '') + ' />' +
              '<span>Auto-sync on unlock, after edits, and when back online</span>' +
            '</label>' +
            '<div class="row-wrap">' +
              '<button type="submit" class="btn btn-primary btn-sm">💾 Save Sync Settings</button>' +
              (configured ? '<button type="button" id="syncDisconnectBtn" class="btn btn-ghost btn-sm">Disconnect</button>' : '') +
            '</div>' +
          '</form>' +
        '</div>' +
      '</section>';

    const reviewBtn = document.getElementById('syncReviewConflictBtn');
    if (reviewBtn) {
      reviewBtn.addEventListener('click', function () {
        if (runtime.pendingConflict) openConflictModal();
        else pushNow({ silent: false });
      });
    }

    const nowBtn = document.getElementById('syncNowBtn');
    if (nowBtn) nowBtn.addEventListener('click', function () { syncNow({ silent: false }); });

    const pushBtn = document.getElementById('syncPushBtn');
    if (pushBtn) pushBtn.addEventListener('click', function () { pushNow({ silent: false }); });

    const pullBtn = document.getElementById('syncPullBtn');
    if (pullBtn) pullBtn.addEventListener('click', function () { pullNow({ silent: false, forcePull: false }); });

    const pingBtn = document.getElementById('syncPingBtn');
    if (pingBtn) pingBtn.addEventListener('click', ping);

    const toggleBtn = document.getElementById('syncTokenToggleBtn');
    const tokenInput = document.getElementById('syncCfgToken');
    if (toggleBtn && tokenInput) {
      toggleBtn.addEventListener('click', function () {
        tokenInput.type = tokenInput.type === 'password' ? 'text' : 'password';
      });
    }

    const form = document.getElementById('syncCfgForm');
    if (form) {
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        const urlVal = (document.getElementById('syncCfgUrl').value || '').trim();
        const tokVal = (document.getElementById('syncCfgToken').value || '').trim();
        const autoVal = Boolean(document.getElementById('syncCfgAuto') && document.getElementById('syncCfgAuto').checked);

        if (urlVal && !/^https:\/\/script\.google\.com\//i.test(urlVal)) {
          toast('Web App URL should start with https://script.google.com/', 'warn');
          return;
        }
        if ((urlVal && !tokVal) || (!urlVal && tokVal)) {
          toast('Provide both Web App URL and SYNC_TOKEN.', 'warn');
          return;
        }

        saveConfig({ webAppUrl: urlVal, token: tokVal, autoSync: autoVal });
        toast(urlVal ? 'Sync settings saved locally.' : 'Sync settings cleared.', 'success');
        safeRefreshPanel();
      });
    }

    const discBtn = document.getElementById('syncDisconnectBtn');
    if (discBtn) {
      discBtn.addEventListener('click', function () {
        if (!window.confirm('Clear the Google Sheet URL and SYNC_TOKEN from this browser? Local trip data will NOT be deleted.')) return;
        clearConfig();
        runtime.pendingConflict = null;
        const m = loadMeta();
        m.hasConflict = false;
        m.lastError = '';
        saveMeta(m);
        safeRefreshPanel();
        toast('Disconnected from Google Sheet on this device.', 'success');
      });
    }
  }

  function init() {
    if (runtime.initialized) {
      updateTopBarUI();
      return;
    }
    runtime.initialized = true;

    window.addEventListener('online', function () {
      updateTopBarUI();
      const cfg = loadConfig();
      const meta = loadMeta();
      const state = global.App && global.App.getState ? global.App.getState() : null;
      if (state && isConfigured(cfg) && cfg.autoSync && !meta.hasConflict && !runtime.pendingConflict) {
        scheduleAutoSync(RECONNECT_DELAY_MS);
      }
    });

    window.addEventListener('offline', function () {
      clearTimeout(runtime.debounceTimer);
      safeRefreshPanel();
    });

    updateTopBarUI();
  }

  global.TripSync = {
    init: init,
    onUnlock: onUnlock,
    onLock: onLock,
    markLocalChange: markLocalChange,
    clearPendingQueue: clearPendingQueue,
    syncNow: syncNow,
    pushNow: pushNow,
    pullNow: pullNow,
    ping: ping,
    handleTopBarClick: handleTopBarClick,
    mountPanel: mountPanel,
    openConflictModal: openConflictModal,
    isConfigured: isConfigured
  };
})(window);

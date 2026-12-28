/* ==========================================================================
   Japan 2027 — ui-events.js
   Sub-tabs:
   1. Events Directory (dynamic KPIs, + Add / Edit / Delete Event modal,
      search & filters, live Status dropdown, inline Notes, allergy warnings,
      Map / Set Exact Link / official URL)
   2. Luggage & Takkyubin (dynamic Golden Rule banner from state.hotels,
      editable interactive checklist with delete confirmation + Undo toast,
      Scenarios A/B/C, routing matrix, station lockers, prohibited items,
      and carrier/option comparison)
   Zero hardcoded trip data — all records read dynamically from state.
   ========================================================================== */

(function (global) {
  'use strict';

  const DEFAULT_EVENT_STATUSES = [
    'High Priority',
    'Confirmed',
    'Booked',
    'Pending',
    'Lottery',
    'Tracking',
    'Watch',
    'Planned',
    'Optional',
    'Low Priority',
    'Done',
    'Skip'
  ];

  const ui = {
    initialized: false,
    activeTab: 'events', /* 'events' | 'luggage' */
    searchQuery: '',
    filterStatus: 'all',
    filterCity: 'all',
    allergyOnly: false
  };

  let rootEl = null;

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

  function toastUndo(msg) {
    if (global.App && typeof global.App.toastUndo === 'function') {
      global.App.toastUndo(msg);
    } else {
      toast(msg, 'success');
    }
  }

  function getState() {
    return global.App && typeof global.App.getState === 'function'
      ? global.App.getState()
      : null;
  }

  function persistState(changeLabel) {
    if (global.App && typeof global.App.saveState === 'function') {
      return Boolean(global.App.saveState(changeLabel ? { changeLabel: changeLabel } : undefined));
    }
    return false;
  }

  function makeId(prefix) {
    if (global.App && typeof global.App.uid === 'function') {
      return global.App.uid(prefix || 'ev');
    }
    return (prefix || 'ev') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  }

  /* ------------------------------------------------------------------------
     State Accessors
     ------------------------------------------------------------------------ */
  function getEventsList(st) {
    if (!st) return [];
    if (Array.isArray(st.events)) return st.events;
    if (Array.isArray(st.eventsDirectory)) {
      st.events = st.eventsDirectory;
      return st.events;
    }
    st.events = [];
    return st.events;
  }

  function getHotelsList(st) {
    if (!st) return [];
    if (Array.isArray(st.hotels)) return st.hotels;
    if (Array.isArray(st.stays)) return st.stays;
    if (st.bookings && Array.isArray(st.bookings.hotels)) return st.bookings.hotels;
    return [];
  }

  function getLuggageRoot(st) {
    if (!st) return {};
    if (st.luggageData && typeof st.luggageData === 'object' && !Array.isArray(st.luggageData)) return st.luggageData;
    if (st.luggage && typeof st.luggage === 'object' && !Array.isArray(st.luggage)) return st.luggage;
    if (st.takkyubin && typeof st.takkyubin === 'object' && !Array.isArray(st.takkyubin)) return st.takkyubin;
    return {};
  }

  function getChecklistRef(st) {
    if (!st) return [];
    const lug = getLuggageRoot(st);
    if (Array.isArray(lug.checklist)) return lug.checklist;
    if (Array.isArray(lug.checks)) return lug.checks;
    if (Array.isArray(lug.items)) return lug.items;
    if (Array.isArray(st.luggageChecklist)) return st.luggageChecklist;
    if (Array.isArray(st.takkyubinChecklist)) return st.takkyubinChecklist;
    if (Array.isArray(st.takkyubinChecks)) return st.takkyubinChecks;
    if (!st.luggageData || typeof st.luggageData !== 'object') st.luggageData = {};
    st.luggageData.checklist = [];
    return st.luggageData.checklist;
  }

  function isChecklistItemChecked(st, item, idx) {
    if (item && typeof item === 'object' && (typeof item.checked === 'boolean' || typeof item.done === 'boolean')) {
      return Boolean(item.checked || item.done);
    }
    const map = st && st.takkyubinChecks && !Array.isArray(st.takkyubinChecks) ? st.takkyubinChecks : null;
    if (map) {
      const key = (item && item.id) || String(idx);
      if (typeof map[key] === 'boolean') return map[key];
    }
    return false;
  }

  function ensureId(item, prefix, idx) {
    if (!item || typeof item !== 'object') return prefix + '-' + idx;
    if (item.id != null && String(item.id).trim()) return String(item.id);
    item.id = makeId(prefix);
    return item.id;
  }

  function statusBucket(status) {
    const s = String(status || '').toLowerCase();
    if (s.includes('confirm') || s.includes('book') || s.includes('paid') || s.includes('ticket') || s.includes('done')) {
      return 'confirmed';
    }
    if (s.includes('pend') || s.includes('lotter') || s.includes('watch') || s.includes('wait') || s.includes('due') || s.includes('open') || s.includes('track')) {
      return 'pending';
    }
    if (s.includes('skip') || s.includes('cancel') || s.includes('drop') || s.includes('closed')) {
      return 'skipped';
    }
    return 'planned';
  }

  function statusPillClass(status) {
    const b = statusBucket(status);
    if (b === 'confirmed') return 'status-confirmed';
    if (b === 'pending') return 'status-pending';
    if (b === 'skipped') return 'status-skipped';
    const s = String(status || '').toLowerCase();
    if (s.includes('high')) return 'status-urgent';
    if (s.includes('opt') || s.includes('info')) return 'status-optional';
    return 'pill-gray';
  }

  function parseCoords(obj) {
    if (!obj || typeof obj !== 'object') return null;
    let lat = null;
    let lng = null;
    if (Array.isArray(obj.coords) && obj.coords.length >= 2) {
      lat = Number(obj.coords[0]);
      lng = Number(obj.coords[1]);
    } else if (obj.location && typeof obj.location === 'object') {
      lat = Number(obj.location.lat);
      lng = Number(obj.location.lng != null ? obj.location.lng : obj.location.lon);
    } else {
      lat = Number(obj.lat != null ? obj.lat : obj.latitude);
      lng = Number(obj.lng != null ? obj.lng : obj.lon != null ? obj.lon : obj.longitude);
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return null;
    return { lat: lat, lng: lng };
  }

  function getCustomEventLink(ev) {
    if (!ev) return '';
    if (ev.exactLink) return ev.exactLink;
    if (ev.mapUrl) return ev.mapUrl;
    if (ev.googleMapsUrl) return ev.googleMapsUrl;
    const st = getState();
    if (st && st.customMapLinks && typeof st.customMapLinks === 'object' && ev.id) {
      const saved = st.customMapLinks[ev.id] || st.customMapLinks['event:' + ev.id];
      if (typeof saved === 'string' && saved.trim()) return saved.trim();
    }
    return '';
  }

  function buildEventMapUrl(ev) {
    const custom = getCustomEventLink(ev);
    if (custom) return custom;
    const q = [ev.venue || ev.locationName || ev.title || ev.name || '', ev.addressJp || ev.address || '', ev.city || ev.area || 'Japan']
      .filter(Boolean)
      .join(' ')
      .trim();
    if (q) {
      return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
    }
    const c = parseCoords(ev);
    return c
      ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(c.lat + ',' + c.lng)
      : 'https://www.google.com/maps';
  }

  /* ------------------------------------------------------------------------
     Sub-Tab 1: Events Directory
     ------------------------------------------------------------------------ */
  function computeEventKpis(events) {
    let confirmed = 0;
    let pending = 0;
    let allergy = 0;
    let skipped = 0;

    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i];
      if (!ev) continue;
      const b = statusBucket(ev.status);
      if (b === 'confirmed') confirmed += 1;
      else if (b === 'pending') pending += 1;
      else if (b === 'skipped') skipped += 1;
      if (ev.allergyWarning || ev.allergy) allergy += 1;
    }

    return {
      total: events.length,
      confirmed: confirmed,
      pending: pending,
      allergy: allergy,
      active: Math.max(0, events.length - skipped)
    };
  }

  function renderEventsKpisHtml(events) {
    const k = computeEventKpis(events);
    return (
      '<div class="kpi-grid">' +
        '<div class="kpi-card is-accent">' +
          '<div class="kpi-label">Tracked Events</div>' +
          '<div class="kpi-value">' + k.total + '</div>' +
          '<div class="kpi-sub">' + k.active + ' active in directory</div>' +
        '</div>' +
        '<div class="kpi-card is-ok">' +
          '<div class="kpi-label">Confirmed / Booked</div>' +
          '<div class="kpi-value">' + k.confirmed + '</div>' +
          '<div class="kpi-sub">Secured slots &amp; tickets</div>' +
        '</div>' +
        '<div class="kpi-card is-warn">' +
          '<div class="kpi-label">Pending / Watch</div>' +
          '<div class="kpi-value">' + k.pending + '</div>' +
          '<div class="kpi-sub">Lotteries &amp; upcoming drops</div>' +
        '</div>' +
        '<div class="kpi-card is-danger">' +
          '<div class="kpi-label">Allergy Flags</div>' +
          '<div class="kpi-value">' + k.allergy + '</div>' +
          '<div class="kpi-sub">Menu &amp; cafe checks</div>' +
        '</div>' +
      '</div>'
    );
  }

  function renderEventCardsHtml(events) {
    const q = ui.searchQuery.trim().toLowerCase();
    const filtered = [];

    for (let i = 0; i < events.length; i += 1) {
      const ev = events[i];
      if (!ev) continue;
      const id = ensureId(ev, 'ev', i);
      const city = String(ev.city || ev.area || ev.region || '').trim();
      const bucket = statusBucket(ev.status);

      if (ui.filterStatus !== 'all' && bucket !== ui.filterStatus) continue;
      if (ui.filterCity !== 'all' && city.toLowerCase() !== ui.filterCity.toLowerCase()) continue;
      if (ui.allergyOnly && !(ev.allergyWarning || ev.allergy)) continue;

      if (q) {
        const hay = [
          ev.title || ev.name || '',
          ev.franchise || ev.series || '',
          city,
          ev.venue || ev.locationName || '',
          ev.runDates || ev.dates || ev.date || '',
          ev.status || '',
          ev.notes || ev.note || '',
          ev.allergyWarning || ev.allergy || ''
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) continue;
      }

      filtered.push({ ev: ev, id: id, index: i });
    }

    if (!filtered.length) {
      return '<div class="card card-pad muted" style="text-align:center;">No events match the current filters.</div>';
    }

    const cards = filtered.map(function (row) {
      const ev = row.ev;
      const id = row.id;
      const title = ev.title || ev.name || ('Event #' + (row.index + 1));
      const status = ev.status || 'Planned';
      const allergy = ev.allergyWarning || ev.allergy || '';
      const city = ev.city || ev.area || ev.region || '';
      const venue = ev.venue || ev.locationName || '';
      const dates = ev.runDates || ev.dates || ev.date || ev.schedule || '';
      const officialUrl = ev.officialUrl || ev.url || ev.link || '';
      const hasExactLink = Boolean(getCustomEventLink(ev));
      const notesVal = ev.notes != null ? ev.notes : (ev.note || '');

      const statusOptions = DEFAULT_EVENT_STATUSES.slice();
      if (status && !statusOptions.some(function (s) { return s.toLowerCase() === status.toLowerCase(); })) {
        statusOptions.unshift(status);
      }

      const optsHtml = statusOptions.map(function (s) {
        const sel = s.toLowerCase() === status.toLowerCase() ? ' selected' : '';
        return '<option value="' + escapeHtml(s) + '"' + sel + '>' + escapeHtml(s) + '</option>';
      }).join('');

      const metaBadges = [];
      if (city) metaBadges.push('<span class="pill pill-indigo">📍 ' + escapeHtml(city) + '</span>');
      if (ev.category || ev.type) metaBadges.push('<span class="pill pill-sky">' + escapeHtml(ev.category || ev.type) + '</span>');
      if (ev.day != null) metaBadges.push('<span class="pill pill-day">Day ' + escapeHtml(ev.day) + '</span>');
      if (ev.bookingRef || ev.ref) metaBadges.push('<span class="pill pill-gray mono">Ref: ' + escapeHtml(ev.bookingRef || ev.ref) + '</span>');

      return (
        '<article class="event-card' + (allergy ? ' has-allergy' : '') + '" data-event-id="' + escapeHtml(id) + '">' +
          '<div class="booking-head">' +
            '<div style="min-width:0;">' +
              '<div class="booking-title">' + escapeHtml(title) + '</div>' +
              (venue || dates
                ? ('<div class="booking-sub">' + escapeHtml([dates, venue].filter(Boolean).join(' · ')) + '</div>')
                : '') +
            '</div>' +
            '<span class="pill ' + statusPillClass(status) + '" data-ev-pill="' + escapeHtml(id) + '">' + escapeHtml(status) + '</span>' +
          '</div>' +

          (metaBadges.length ? ('<div class="row-wrap" style="gap:5px;">' + metaBadges.join('') + '</div>') : '') +

          (allergy ? ('<div class="event-allergy">⚠️ <strong>Allergy Warning:</strong> ' + escapeHtml(allergy) + '</div>') : '') +

          '<div class="row-between" style="gap:8px;">' +
            '<label class="small muted" for="evStatus-' + escapeHtml(id) + '" style="font-weight:700;">Status</label>' +
            '<select id="evStatus-' + escapeHtml(id) + '" class="select" data-action="ev-status" data-id="' + escapeHtml(id) + '" style="max-width:170px;min-height:34px;padding:4px 8px;font-size:0.82rem;">' +
              optsHtml +
            '</select>' +
          '</div>' +

          '<div class="field">' +
            '<label class="small muted" for="evNotes-' + escapeHtml(id) + '" style="font-weight:700;">Inline Notes</label>' +
            '<textarea id="evNotes-' + escapeHtml(id) + '" class="event-notes" data-action="ev-notes" data-id="' + escapeHtml(id) + '" placeholder="Add lottery times, merch targets, seat/entry reminders…">' + escapeHtml(notesVal) + '</textarea>' +
          '</div>' +

          '<div class="booking-actions">' +
            '<a class="btn btn-soft btn-xs" href="' + escapeHtml(buildEventMapUrl(ev)) + '" target="_blank" rel="noopener noreferrer">🗺️ Map' + (hasExactLink ? ' ✓' : '') + '</a>' +
            '<button type="button" class="btn btn-secondary btn-xs" data-action="edit-event" data-id="' + escapeHtml(id) + '">✏️ Edit</button>' +
            '<button type="button" class="btn btn-secondary btn-xs" data-action="set-event-link" data-id="' + escapeHtml(id) + '">🔗 Set Exact Link</button>' +
            (officialUrl
              ? ('<a class="btn btn-secondary btn-xs" href="' + escapeHtml(officialUrl) + '" target="_blank" rel="noopener noreferrer">🌐 Official Site</a>')
              : '') +
          '</div>' +
        '</article>'
      );
    });

    return '<div class="card-grid">' + cards.join('') + '</div>';
  }

  function renderEventsTab(st) {
    const events = getEventsList(st);

    const citySet = [];
    for (let i = 0; i < events.length; i += 1) {
      const c = String((events[i] && (events[i].city || events[i].area || events[i].region)) || '').trim();
      if (c && citySet.indexOf(c) === -1) citySet.push(c);
    }

    const cityOptions = '<option value="all">All Cities (' + events.length + ')</option>' +
      citySet.map(function (c) {
        return '<option value="' + escapeHtml(c) + '"' + (ui.filterCity.toLowerCase() === c.toLowerCase() ? ' selected' : '') + '>' + escapeHtml(c) + '</option>';
      }).join('');

    return (
      '<div id="eventsKpiHost">' + renderEventsKpisHtml(events) + '</div>' +
      '<div class="filter-bar">' +
        '<div class="search-box">' +
          '<input id="eventsSearchInput" class="input" type="search" placeholder="Search events, venues, franchises, notes…" value="' + escapeHtml(ui.searchQuery) + '" />' +
        '</div>' +
        '<select id="eventsCitySelect" class="select" aria-label="Filter by city" style="width:auto;min-width:140px;">' +
          cityOptions +
        '</select>' +
      '</div>' +
      '<div class="filter-bar">' +
        '<div class="filter-chips" role="group" aria-label="Filter by event status">' +
          '<button type="button" class="filter-chip' + (ui.filterStatus === 'all' ? ' active' : '') + '" data-action="ev-filter" data-status="all">All</button>' +
          '<button type="button" class="filter-chip' + (ui.filterStatus === 'confirmed' ? ' active' : '') + '" data-action="ev-filter" data-status="confirmed">Confirmed</button>' +
          '<button type="button" class="filter-chip' + (ui.filterStatus === 'pending' ? ' active' : '') + '" data-action="ev-filter" data-status="pending">Pending / Watch</button>' +
          '<button type="button" class="filter-chip' + (ui.filterStatus === 'planned' ? ' active' : '') + '" data-action="ev-filter" data-status="planned">Planned</button>' +
          '<button type="button" class="filter-chip' + (ui.filterStatus === 'skipped' ? ' active' : '') + '" data-action="ev-filter" data-status="skipped">Skipped</button>' +
          '<button type="button" class="filter-chip' + (ui.allergyOnly ? ' active' : '') + '" data-action="ev-allergy-toggle">⚠️ Allergy Flag Only</button>' +
        '</div>' +
      '</div>' +
      '<div id="eventsListHost">' + renderEventCardsHtml(events) + '</div>'
    );
  }

  /* ------------------------------------------------------------------------
     Keyboard-Safe Add / Edit Event Modal
     ------------------------------------------------------------------------ */
  function openEventModal(eventId) {
    const st = getState();
    const events = getEventsList(st);
    if (!global.App || typeof global.App.openModal !== 'function') return;

    let foundIdx = -1;
    let ev = null;
    if (eventId) {
      for (let i = 0; i < events.length; i += 1) {
        if (ensureId(events[i], 'ev', i) === eventId) {
          foundIdx = i;
          ev = events[i];
          break;
        }
      }
    }
    const isEdit = Boolean(ev);
    const currentStatus = (ev && ev.status) || 'Optional';

    const statusOptions = DEFAULT_EVENT_STATUSES.slice();
    if (currentStatus && !statusOptions.some(function (s) { return s.toLowerCase() === currentStatus.toLowerCase(); })) {
      statusOptions.unshift(currentStatus);
    }

    const statusOptsHtml = statusOptions.map(function (s) {
      const sel = s.toLowerCase() === currentStatus.toLowerCase() ? ' selected' : '';
      return '<option value="' + escapeHtml(s) + '"' + sel + '>' + escapeHtml(s) + '</option>';
    }).join('');

    const bodyHtml =
      '<form id="eventEditorForm" class="form-grid" novalidate>' +
        '<div class="field">' +
          '<label class="field-label" for="evEdName">Event Name *</label>' +
          '<input id="evEdName" class="input" type="text" required placeholder="e.g. Frieren Pop-Up Store Akihabara" value="' + escapeHtml(ev ? (ev.name || ev.title || '') : '') + '" />' +
        '</div>' +

        '<div class="form-row">' +
          '<div class="field">' +
            '<label class="field-label" for="evEdCity">City / Area</label>' +
            '<input id="evEdCity" class="input" type="text" placeholder="Tokyo, Sapporo, Fukuoka, Nagasaki…" value="' + escapeHtml(ev ? (ev.city || ev.area || '') : '') + '" />' +
          '</div>' +
          '<div class="field">' +
            '<label class="field-label" for="evEdCategory">Category</label>' +
            '<input id="evEdCategory" class="input" type="text" placeholder="Pop-Up Shop, Collab Cafe, Exhibition…" value="' + escapeHtml(ev ? (ev.category || ev.type || '') : '') + '" />' +
          '</div>' +
        '</div>' +

        '<div class="form-row">' +
          '<div class="field">' +
            '<label class="field-label" for="evEdDates">Run Dates / Hours</label>' +
            '<input id="evEdDates" class="input" type="text" placeholder="e.g. 12 Feb – 16 Feb 2027 (10:00–20:00)" value="' + escapeHtml(ev ? (ev.runDates || ev.dates || ev.date || '') : '') + '" />' +
          '</div>' +
          '<div class="field">' +
            '<label class="field-label" for="evEdStatus">Status</label>' +
            '<select id="evEdStatus" class="select">' + statusOptsHtml + '</select>' +
          '</div>' +
        '</div>' +

        '<div class="field">' +
          '<label class="field-label" for="evEdVenue">Venue / Location</label>' +
          '<input id="evEdVenue" class="input" type="text" placeholder="Building, floor, or station exit" value="' + escapeHtml(ev ? (ev.venue || ev.locationName || '') : '') + '" />' +
        '</div>' +

        '<div class="form-row">' +
          '<div class="field">' +
            '<label class="field-label" for="evEdUrl">Official Website (optional)</label>' +
            '<input id="evEdUrl" class="input" type="url" placeholder="https://…" value="' + escapeHtml(ev ? (ev.url || ev.officialUrl || '') : '') + '" />' +
          '</div>' +
          '<div class="field">' +
            '<label class="field-label" for="evEdMapUrl">Exact Google Maps URL (optional)</label>' +
            '<input id="evEdMapUrl" class="input" type="url" placeholder="https://maps.app.goo.gl/…" value="' + escapeHtml(ev ? getCustomEventLink(ev) : '') + '" />' +
          '</div>' +
        '</div>' +

        '<div class="field">' +
          '<label class="field-label" for="evEdAllergy">⚠️ Allergy Warning (optional)</label>' +
          '<input id="evEdAllergy" class="input" type="text" placeholder="e.g. Check squid/octopus/dairy in collab menu" value="' + escapeHtml(ev ? (ev.allergy || ev.allergyWarning || '') : '') + '" />' +
        '</div>' +

        '<div class="field">' +
          '<label class="field-label" for="evEdNotes">Notes</label>' +
          '<textarea id="evEdNotes" class="textarea" placeholder="Booking rules, merch targets, walking distance…">' + escapeHtml(ev ? (ev.notes || ev.note || '') : '') + '</textarea>' +
        '</div>' +
      '</form>';

    const footHtml =
      (isEdit
        ? '<button type="button" id="evEdDeleteBtn" class="btn btn-danger-soft btn-sm" style="margin-right:auto;">🗑️ Delete</button>'
        : '') +
      '<button type="button" class="btn btn-secondary btn-sm" data-modal-close="1">Cancel</button>' +
      '<button type="button" id="evEdSaveBtn" class="btn btn-primary btn-sm">💾 ' + (isEdit ? 'Save Changes' : 'Add Event') + '</button>';

    global.App.openModal({
      title: isEdit ? '✏️ Edit Event' : '+ Add Event',
      bodyHtml: bodyHtml,
      footHtml: footHtml,
      onOpen: function () {
        const nameInput = document.getElementById('evEdName');
        const saveBtn = document.getElementById('evEdSaveBtn');
        const delBtn = document.getElementById('evEdDeleteBtn');
        const form = document.getElementById('eventEditorForm');

        if (nameInput && !isEdit) nameInput.focus();

        function save() {
          const nameVal = nameInput ? nameInput.value.trim() : '';
          if (!nameVal) {
            toast('Please enter an event name.', 'warn');
            if (nameInput) nameInput.focus();
            return;
          }

          const urlVal = (document.getElementById('evEdUrl').value || '').trim();
          const mapUrlVal = (document.getElementById('evEdMapUrl').value || '').trim();
          if (urlVal && !/^https?:\/\//i.test(urlVal)) {
            toast('Official Website must start with http:// or https://', 'warn');
            return;
          }
          if (mapUrlVal && !/^https?:\/\//i.test(mapUrlVal)) {
            toast('Google Maps URL must start with http:// or https://', 'warn');
            return;
          }

          const snapshot = events.map(function (item) { return Object.assign({}, item); });
          const target = isEdit ? ev : { id: makeId('ev') };

          target.name = nameVal;
          if ('title' in target) target.title = nameVal;
          target.city = (document.getElementById('evEdCity').value || '').trim();
          target.category = (document.getElementById('evEdCategory').value || '').trim();
          target.runDates = (document.getElementById('evEdDates').value || '').trim();
          target.status = document.getElementById('evEdStatus').value || 'Optional';
          target.venue = (document.getElementById('evEdVenue').value || '').trim();
          target.url = urlVal;
          target.exactLink = mapUrlVal;
          if ('mapUrl' in target) target.mapUrl = mapUrlVal;
          target.allergy = (document.getElementById('evEdAllergy').value || '').trim();
          if ('allergyWarning' in target) target.allergyWarning = target.allergy;
          target.notes = (document.getElementById('evEdNotes').value || '').trim();
          if ('note' in target) target.note = target.notes;

          if (!isEdit) {
            events.unshift(target);
          }

          if (!persistState((isEdit ? 'Edited event: ' : 'Added event: ') + nameVal.slice(0, 36))) {
            st.events = snapshot;
            toast('Could not save event (storage quota exceeded).', 'error');
            return;
          }

          global.App.closeModal();
          render();
          toast(isEdit ? 'Event updated.' : 'Event added to directory.', 'success');
        }

        if (saveBtn) saveBtn.addEventListener('click', save);
        if (form) {
          form.addEventListener('submit', function (e) {
            e.preventDefault();
            save();
          });
        }

        if (delBtn && isEdit && foundIdx >= 0) {
          delBtn.addEventListener('click', function () {
            const evName = ev.name || ev.title || 'this event';
            if (!window.confirm('Delete "' + evName + '"?')) return;
            const removed = events.splice(foundIdx, 1);
            if (!persistState('Deleted event: ' + evName.slice(0, 36))) {
              events.splice(foundIdx, 0, removed[0]);
              toast('Could not delete event.', 'error');
              return;
            }
            global.App.closeModal();
            render();
            toastUndo('Deleted "' + evName.slice(0, 36) + '".');
          });
        }
      }
    });
  }

  function openSetEventLinkModal(eventId) {
    const st = getState();
    const events = getEventsList(st);
    const ev = events.find(function (e, i) { return ensureId(e, 'ev', i) === eventId; });
    if (!ev || !global.App || typeof global.App.openModal !== 'function') return;

    const currentUrl = getCustomEventLink(ev);
    const bodyHtml =
      '<form id="evLinkForm" class="form-grid" novalidate>' +
        '<div class="field">' +
          '<label class="field-label" for="evLinkInput">Exact Google Maps Link for ' + escapeHtml(ev.title || ev.name || 'Event') + '</label>' +
          '<input id="evLinkInput" class="input" type="url" placeholder="https://maps.app.goo.gl/..." value="' + escapeHtml(currentUrl) + '" />' +
          '<span class="field-hint">Paste a direct Google Maps pin URL. Leave blank to use automatic venue lookup.</span>' +
        '</div>' +
      '</form>';

    const footHtml =
      '<button type="button" class="btn btn-secondary btn-sm" data-modal-close="1">Cancel</button>' +
      '<button type="button" id="evLinkSaveBtn" class="btn btn-primary btn-sm">💾 Save Link</button>';

    global.App.openModal({
      title: '🔗 Set Exact Event Map Link',
      bodyHtml: bodyHtml,
      footHtml: footHtml,
      onOpen: function () {
        const input = document.getElementById('evLinkInput');
        const saveBtn = document.getElementById('evLinkSaveBtn');
        if (input) input.focus();

        function save() {
          const val = input ? input.value.trim() : '';
          if (val && !/^https?:\/\//i.test(val)) {
            toast('Please enter a valid http:// or https:// URL.', 'warn');
            return;
          }
          const prevExact = ev.exactLink;
          const prevMap = ev.mapUrl;
          const hadCustomMap = Boolean(st && st.customMapLinks && typeof st.customMapLinks === 'object' && ev.id);
          const prevCustomVal = hadCustomMap ? st.customMapLinks[ev.id] : undefined;

          ev.exactLink = val;
          if ('mapUrl' in ev) ev.mapUrl = val;
          if (hadCustomMap) {
            if (val) st.customMapLinks[ev.id] = val;
            else delete st.customMapLinks[ev.id];
          }

          if (!persistState('Updated map link: ' + (ev.name || ev.title || 'Event').slice(0, 32))) {
            ev.exactLink = prevExact;
            if ('mapUrl' in ev) ev.mapUrl = prevMap;
            if (hadCustomMap) {
              if (prevCustomVal !== undefined) st.customMapLinks[ev.id] = prevCustomVal;
              else delete st.customMapLinks[ev.id];
            }
            toast('Could not save link (storage quota exceeded).', 'error');
            return;
          }

          global.App.closeModal();
          refreshEventsDynamic();
          toast(val ? 'Exact event map link saved.' : 'Exact event map link cleared.', 'success');
        }

        if (saveBtn) saveBtn.addEventListener('click', save);
        const form = document.getElementById('evLinkForm');
        if (form) {
          form.addEventListener('submit', function (e) {
            e.preventDefault();
            save();
          });
        }
      }
    });
  }

  function refreshEventsDynamic() {
    const events = getEventsList(getState());
    const kpiHost = document.getElementById('eventsKpiHost');
    const listHost = document.getElementById('eventsListHost');
    if (kpiHost) kpiHost.innerHTML = renderEventsKpisHtml(events);
    if (listHost) listHost.innerHTML = renderEventCardsHtml(events);
  }

  /* ------------------------------------------------------------------------
     Sub-Tab 2: Luggage & Takkyubin
     ------------------------------------------------------------------------ */
  function renderGenericTable(data, emptyMsg) {
    if (!data) {
      return '<div class="card card-pad muted small">' + escapeHtml(emptyMsg) + '</div>';
    }

    let headers = [];
    let rows = [];

    if (Array.isArray(data)) {
      if (!data.length) {
        return '<div class="card card-pad muted small">' + escapeHtml(emptyMsg) + '</div>';
      }
      if (Array.isArray(data[0])) {
        headers = data[0];
        rows = data.slice(1);
      } else if (typeof data[0] === 'object') {
        const keySet = [];
        for (let i = 0; i < data.length; i += 1) {
          if (!data[i] || typeof data[i] !== 'object') continue;
          Object.keys(data[i]).forEach(function (k) {
            if (k !== 'id' && keySet.indexOf(k) === -1) keySet.push(k);
          });
        }
        headers = keySet;
        rows = data.map(function (obj) {
          return keySet.map(function (k) { return obj && obj[k] != null ? obj[k] : '—'; });
        });
      }
    } else if (typeof data === 'object' && Array.isArray(data.rows)) {
      headers = Array.isArray(data.headers) ? data.headers : [];
      rows = data.rows;
    }

    if (!rows.length) {
      return '<div class="card card-pad muted small">' + escapeHtml(emptyMsg) + '</div>';
    }

    const headHtml = headers.length
      ? '<thead><tr>' + headers.map(function (h) {
          const pretty = String(h).replace(/([A-Z])/g, ' $1').replace(/_/g, ' ');
          return '<th>' + escapeHtml(pretty) + '</th>';
        }).join('') + '</tr></thead>'
      : '';

    const bodyHtml = rows.map(function (r) {
      const cells = Array.isArray(r)
        ? r
        : headers.map(function (h) { return r && r[h] != null ? r[h] : '—'; });
      return '<tr>' + cells.map(function (val) {
        return '<td>' + escapeHtml(Array.isArray(val) ? val.join(', ') : val) + '</td>';
      }).join('') + '</tr>';
    }).join('');

    return (
      '<div class="table-wrap">' +
        '<table class="data-table">' +
          headHtml +
          '<tbody>' + bodyHtml + '</tbody>' +
        '</table>' +
      '</div>'
    );
  }

  function renderGoldenRuleBanner(st, lug) {
    const hotels = getHotelsList(st);
    const ruleText = lug.goldenRule || st.takkyubinGoldenRule ||
      'Forward heavy luggage 1–2 days ahead via Yamato Takkyubin, matching your confirmed hotel check-in dates below and carrying an overnight daypack for transit legs.';

    const hotelChips = hotels.map(function (h) {
      const name = h.shortName || h.name || 'Hotel';
      const checkIn = h.checkIn || h.checkin || h.nightsLabel || h.dates || '';
      const tag = h.takkyubin || h.luggageTag || '';
      const parts = [name, checkIn ? ('(' + checkIn + ')') : '', tag ? ('· ' + tag) : ''].filter(Boolean);
      return '<span class="takkyubin-chip">' + escapeHtml(parts.join(' ')) + '</span>';
    }).join('');

    return (
      '<section class="takkyubin-banner" aria-label="Takkyubin Golden Rule">' +
        '<div class="takkyubin-title">✨ Golden Rule — Luggage &amp; Takkyubin</div>' +
        '<div class="takkyubin-rule">' + escapeHtml(ruleText) + '</div>' +
        (hotelChips
          ? ('<div class="takkyubin-hotels">' + hotelChips + '</div>')
          : '<div class="small" style="margin-top:8px;">Confirmed hotel stays will appear here once loaded from vault.</div>') +
      '</section>'
    );
  }

  function renderChecklistSection(st) {
    const list = getChecklistRef(st);
    const doneCount = list.filter(function (it, idx) {
      return isChecklistItemChecked(st, it, idx);
    }).length;

    let itemsHtml = '';
    if (!list.length) {
      itemsHtml = '<div class="card card-pad muted small">No luggage checklist items yet. Add one below.</div>';
    } else {
      itemsHtml = '<div class="checklist">' +
        list.map(function (it, idx) {
          const isObj = it && typeof it === 'object';
          const label = isObj ? (it.label || it.title || it.text || ('Item #' + (idx + 1))) : String(it);
          const sub = isObj ? (it.sub || it.note || it.detail || '') : '';
          const checked = isChecklistItemChecked(st, it, idx);
          return (
            '<div class="check-item' + (checked ? ' checked' : '') + '">' +
              '<input type="checkbox" data-action="toggle-check" data-check-idx="' + idx + '"' + (checked ? ' checked' : '') + ' />' +
              '<div style="flex:1 1 auto;min-width:0;">' +
                '<div class="check-label">' + escapeHtml(label) + '</div>' +
                (sub ? ('<div class="check-sub">' + escapeHtml(sub) + '</div>') : '') +
              '</div>' +
              '<button type="button" class="btn btn-ghost btn-xs" data-action="del-check" data-check-idx="' + idx + '" aria-label="Remove item">✕</button>' +
            '</div>'
          );
        }).join('') +
      '</div>';
    }

    return (
      '<div class="section-title">' +
        '<span>✅ Packing &amp; Forwarding Checklist (' + doneCount + '/' + list.length + ')</span>' +
      '</div>' +
      itemsHtml +
      '<form id="luggageAddCheckForm" class="row-wrap" style="margin-top:10px;" novalidate>' +
        '<input id="luggageNewCheckInput" class="input" type="text" placeholder="Add a packing or Takkyubin reminder…" style="flex:1 1 220px;" />' +
        '<button type="submit" class="btn btn-primary btn-sm">+ Add Item</button>' +
      '</form>'
    );
  }

  function renderScenariosSection(lug) {
    const raw = lug.scenarios || lug.plans;
    let items = [];
    if (Array.isArray(raw)) {
      items = raw;
    } else if (raw && typeof raw === 'object') {
      items = Object.keys(raw).map(function (k) {
        const val = raw[k];
        if (typeof val === 'string') return { code: k, title: 'Scenario ' + k, summary: val };
        return Object.assign({ code: k }, val);
      });
    }

    let html = '<div class="section-title"><span>🔀 Forwarding Scenarios (A / B / C)</span></div>';
    if (!items.length) {
      return html + '<div class="card card-pad muted small">No luggage scenarios loaded in vault.</div>';
    }

    html += '<div class="card-grid is-3col">';
    for (let i = 0; i < items.length; i += 1) {
      const sc = items[i] || {};
      const title = sc.title || sc.name || ('Scenario ' + (sc.code || String.fromCharCode(65 + i)));
      const badge = sc.recommended || sc.status || sc.badge || '';
      const toneCls = String(badge).toLowerCase().includes('recommend') || sc.isRecommended
        ? ' is-ok'
        : String(badge).toLowerCase().includes('backup') || String(badge).toLowerCase().includes('warn')
          ? ' is-warn'
          : '';
      const steps = Array.isArray(sc.steps) ? sc.steps : Array.isArray(sc.bullets) ? sc.bullets : [];

      html += '<article class="scenario-card' + toneCls + '">';
      html += '<div class="booking-head">';
      html += '<div class="booking-title">' + escapeHtml(title) + '</div>';
      if (badge) {
        html += '<span class="pill ' + (toneCls === ' is-ok' ? 'status-confirmed' : 'pill-indigo') + '">' + escapeHtml(badge) + '</span>';
      }
      html += '</div>';
      if (sc.summary || sc.description || sc.note) {
        html += '<p class="small muted" style="margin-top:6px;">' + escapeHtml(sc.summary || sc.description || sc.note) + '</p>';
      }
      if (steps.length) {
        html += '<ul style="margin-top:8px;font-size:0.82rem;color:var(--ink-secondary);display:flex;flex-direction:column;gap:4px;">' +
          steps.map(function (stItem) { return '<li>' + escapeHtml(stItem) + '</li>'; }).join('') +
        '</ul>';
      }
      if (sc.cost || sc.estimatedCost) {
        html += '<div class="small" style="margin-top:8px;font-weight:700;color:var(--indigo);">Est. Cost: ' + escapeHtml(sc.cost || sc.estimatedCost) + '</div>';
      }
      html += '</article>';
    }
    html += '</div>';
    return html;
  }

  function renderLockersSection(st, lug) {
    const lockers = lug.hachinoheLockers || lug.lockers || st.hachinoheLockers;
    let html = '<div class="section-title"><span>🔐 Hachinohe Station Lockers</span></div>';
    if (!lockers) {
      return html + '<div class="card card-pad muted small">No station locker details loaded in vault.</div>';
    }

    if (typeof lockers === 'string') {
      return html + '<div class="card card-pad small" style="white-space:pre-line;">' + escapeHtml(lockers) + '</div>';
    }

    if (Array.isArray(lockers)) {
      return html + renderGenericTable(lockers, 'No locker entries.');
    }

    const kv = [];
    if (lockers.location) kv.push('<span>📍 <strong>Location:</strong> ' + escapeHtml(lockers.location) + '</span>');
    if (lockers.sizes || lockers.largeCount) kv.push('<span>🧳 <strong>Sizes:</strong> ' + escapeHtml(lockers.sizes || lockers.largeCount) + '</span>');
    if (lockers.price || lockers.cost) kv.push('<span>💴 <strong>Cost:</strong> ' + escapeHtml(lockers.price || lockers.cost) + '</span>');
    if (lockers.payment) kv.push('<span>💳 <strong>Payment:</strong> ' + escapeHtml(lockers.payment) + '</span>');
    if (lockers.hours) kv.push('<span>🕒 <strong>Hours:</strong> ' + escapeHtml(lockers.hours) + '</span>');

    const tips = Array.isArray(lockers.tips) ? lockers.tips : Array.isArray(lockers.notes) ? lockers.notes : [];

    html += '<div class="card card-pad">';
    if (lockers.title) html += '<div class="booking-title" style="margin-bottom:6px;">' + escapeHtml(lockers.title) + '</div>';
    if (kv.length) html += '<div class="booking-kv" style="margin-bottom:8px;">' + kv.join('') + '</div>';
    if (typeof lockers.notes === 'string') html += '<p class="small muted" style="white-space:pre-line;">' + escapeHtml(lockers.notes) + '</p>';
    if (lockers.backup || lockers.fallback) {
      html += '<div class="stop-callout is-tip">💡 <strong>Backup option:</strong> ' + escapeHtml(lockers.backup || lockers.fallback) + '</div>';
    }
    if (tips.length) {
      html += '<ul style="margin-top:8px;font-size:0.83rem;color:var(--ink-secondary);display:flex;flex-direction:column;gap:4px;">' +
        tips.map(function (t) { return '<li>' + escapeHtml(t) + '</li>'; }).join('') +
      '</ul>';
    }
    html += '</div>';
    return html;
  }

  const DEFAULT_PROHIBITED_ITEMS = [
    'Lithium batteries / power banks (carry-on only — never in Takkyubin or checked bags)',
    'Passports, cash, credit cards & JR/rail vouchers (keep on person)',
    'Prescription medications & medical documents (carry-on only)',
    'Aerosols, flammable sprays & lighters (restricted in Takkyubin/flights)',
    'Perishables, fresh food & unsealed liquids (not accepted by Yamato Takkyubin)',
    'Fragile electronics / cameras / laptops (carry-on only)'
  ];

  function renderProhibitedSection(st, lug) {
    const raw = lug.prohibited || lug.prohibitedItems || st.prohibitedItems;
    const items = Array.isArray(raw) && raw.length ? raw : DEFAULT_PROHIBITED_ITEMS;

    let html = '<div class="section-title"><span>🚫 Prohibited Items (Carry-On / Takkyubin)</span></div>';
    html += '<div class="card card-pad"><div class="prohibited-list">';
    for (let i = 0; i < items.length; i += 1) {
      const it = items[i];
      const text = typeof it === 'string'
        ? it
        : [it.item || it.name || it.title, it.reason || it.note ? ('(' + (it.reason || it.note) + ')') : ''].filter(Boolean).join(' ');
      html += '<span class="pill status-urgent">🚫 ' + escapeHtml(text) + '</span>';
    }
    html += '</div></div>';
    return html;
  }

  function renderLuggageTab(st) {
    const lug = getLuggageRoot(st);
    return (
      renderGoldenRuleBanner(st, lug) +
      renderChecklistSection(st) +
      renderScenariosSection(lug) +
      '<div class="section-title"><span>📊 Luggage Forwarding Matrix</span></div>' +
      renderGenericTable(lug.matrix || lug.routes || lug.legs || lug.schedule || st.takkyubinMatrix, 'No forwarding matrix loaded in vault.') +
      renderLockersSection(st, lug) +
      renderProhibitedSection(st, lug) +
      '<div class="section-title"><span>⚖️ Carrier &amp; Option Comparison</span></div>' +
      renderGenericTable(lug.comparison || lug.compare || lug.carriers || lug.options || st.luggageComparison, 'No comparison table loaded in vault.')
    );
  }

  /* ------------------------------------------------------------------------
     Main Render & Delegated Events
     ------------------------------------------------------------------------ */
  function render() {
    if (!rootEl) return;
    const st = getState();
    const evCount = getEventsList(st).length;

    let html =
      '<div class="view-head">' +
        '<div>' +
          '<h2 class="view-title">Events &amp; Luggage</h2>' +
          '<p class="view-sub">Pop-culture directory, live status/notes &amp; Yamato Takkyubin logistics</p>' +
        '</div>' +
        (ui.activeTab === 'events'
          ? '<button type="button" class="btn btn-primary btn-sm" data-action="add-event">+ Add Event</button>'
          : '') +
      '</div>' +
      '<div class="subtabs" role="tablist" aria-label="Events and luggage sections">' +
        '<button type="button" class="subtab-btn' + (ui.activeTab === 'events' ? ' active' : '') + '" data-action="switch-tab" data-tab="events" role="tab" aria-selected="' + (ui.activeTab === 'events' ? 'true' : 'false') + '">🎟️ Events Directory (' + evCount + ')</button>' +
        '<button type="button" class="subtab-btn' + (ui.activeTab === 'luggage' ? ' active' : '') + '" data-action="switch-tab" data-tab="luggage" role="tab" aria-selected="' + (ui.activeTab === 'luggage' ? 'true' : 'false') + '">🧳 Luggage &amp; Takkyubin</button>' +
      '</div>';

    if (ui.activeTab === 'events') {
      html += renderEventsTab(st);
    } else {
      html += renderLuggageTab(st);
    }

    rootEl.innerHTML = html;
  }

  function handleChecklistToggle(idx, checked) {
    const st = getState();
    const list = getChecklistRef(st);
    if (!list || idx < 0 || idx >= list.length) return;

    const item = list[idx];
    const label = item && typeof item === 'object' ? (item.label || item.title || item.text || 'Checklist item') : String(item);
    if (typeof item === 'string') {
      list[idx] = { id: makeId('chk'), label: item, checked: checked };
    } else if (item && typeof item === 'object') {
      item.checked = checked;
      if ('done' in item) item.done = checked;
    }

    if (st.takkyubinChecks && !Array.isArray(st.takkyubinChecks)) {
      const key = (item && item.id) || String(idx);
      st.takkyubinChecks[key] = checked;
    }

    if (!persistState((checked ? 'Checked Takkyubin: ' : 'Unchecked Takkyubin: ') + label.slice(0, 32))) {
      toast('Could not save checklist state (storage quota exceeded).', 'error');
    }
    render();
  }

  function init() {
    rootEl = document.getElementById('eventsRoot');
    if (!rootEl) return;

    if (!ui.initialized) {
      ui.initialized = true;

      rootEl.addEventListener('click', function (e) {
        const btn = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
        if (!btn) return;
        const action = btn.getAttribute('data-action');

        if (action === 'switch-tab') {
          ui.activeTab = btn.getAttribute('data-tab') === 'luggage' ? 'luggage' : 'events';
          render();
        } else if (action === 'add-event') {
          openEventModal(null);
        } else if (action === 'edit-event') {
          openEventModal(btn.getAttribute('data-id'));
        } else if (action === 'ev-filter') {
          ui.filterStatus = btn.getAttribute('data-status') || 'all';
          rootEl.querySelectorAll('[data-action="ev-filter"]').forEach(function (el) {
            el.classList.toggle('active', el.getAttribute('data-status') === ui.filterStatus);
          });
          refreshEventsDynamic();
        } else if (action === 'ev-allergy-toggle') {
          ui.allergyOnly = !ui.allergyOnly;
          btn.classList.toggle('active', ui.allergyOnly);
          refreshEventsDynamic();
        } else if (action === 'set-event-link') {
          openSetEventLinkModal(btn.getAttribute('data-id'));
        } else if (action === 'del-check') {
          const idx = Number(btn.getAttribute('data-check-idx'));
          const list = getChecklistRef(getState());
          if (idx >= 0 && idx < list.length) {
            const target = list[idx];
            const label = target && typeof target === 'object'
              ? (target.label || target.title || target.text || ('Item #' + (idx + 1)))
              : String(target);
            if (!window.confirm('Remove "' + label + '" from the Takkyubin checklist?')) return;
            const removed = list.splice(idx, 1);
            if (!persistState('Removed Takkyubin: ' + label.slice(0, 34))) {
              list.splice(idx, 0, removed[0]);
              toast('Could not save change.', 'error');
            } else {
              render();
              toastUndo('Checklist item removed.');
            }
          }
        }
      });

      rootEl.addEventListener('input', function (e) {
        const target = e.target;
        if (!target) return;
        if (target.id === 'eventsSearchInput') {
          ui.searchQuery = target.value;
          refreshEventsDynamic();
        }
      });

      rootEl.addEventListener('change', function (e) {
        const target = e.target;
        if (!target) return;

        if (target.id === 'eventsCitySelect') {
          ui.filterCity = target.value || 'all';
          refreshEventsDynamic();
          return;
        }

        const action = target.getAttribute('data-action');
        if (action === 'ev-status') {
          const evId = target.getAttribute('data-id');
          const events = getEventsList(getState());
          const ev = events.find(function (item, idx) { return ensureId(item, 'ev', idx) === evId; });
          if (!ev) return;

          const prev = ev.status;
          ev.status = target.value;
          if (!persistState('Event status → ' + ev.status + ': ' + (ev.name || ev.title || '').slice(0, 28))) {
            ev.status = prev;
            target.value = prev || 'Planned';
            toast('Could not save event status.', 'error');
            return;
          }

          const pill = rootEl.querySelector('[data-ev-pill="' + CSS.escape(evId) + '"]');
          if (pill) {
            pill.className = 'pill ' + statusPillClass(ev.status);
            pill.textContent = ev.status;
          }
          const kpiHost = document.getElementById('eventsKpiHost');
          if (kpiHost) kpiHost.innerHTML = renderEventsKpisHtml(events);
          toast('Status updated to ' + ev.status + '.', 'success');
        } else if (action === 'ev-notes') {
          const evId = target.getAttribute('data-id');
          const events = getEventsList(getState());
          const ev = events.find(function (item, idx) { return ensureId(item, 'ev', idx) === evId; });
          if (!ev) return;

          const prev = ev.notes;
          ev.notes = target.value;
          if ('note' in ev) ev.note = target.value;
          if (!persistState('Edited event notes: ' + (ev.name || ev.title || '').slice(0, 28))) {
            ev.notes = prev;
            toast('Could not save note (storage quota exceeded).', 'error');
            return;
          }
          toast('Event note saved.', 'success');
        } else if (action === 'toggle-check') {
          handleChecklistToggle(Number(target.getAttribute('data-check-idx')), Boolean(target.checked));
        }
      });

      rootEl.addEventListener('submit', function (e) {
        if (!e.target || e.target.id !== 'luggageAddCheckForm') return;
        e.preventDefault();
        const input = document.getElementById('luggageNewCheckInput');
        const text = input ? input.value.trim() : '';
        if (!text) return;
        const list = getChecklistRef(getState());
        list.push({ id: makeId('chk'), label: text, checked: false });
        if (!persistState('Added Takkyubin: ' + text.slice(0, 34))) {
          list.pop();
          toast('Could not save item (storage quota exceeded).', 'error');
          return;
        }
        render();
        toast('Checklist item added.', 'success');
      });
    }

    render();
  }

  global.UIEvents = {
    init: init,
    render: render,
    openEventModal: openEventModal
  };
})(window);

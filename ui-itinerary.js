/* ==========================================================================
   Japan 2027 — ui-itinerary.js
   Itinerary view: 55%/45% desktop split + mobile List/Map toggle,
   scroll-preserving horizontal day strip with single global mouseup listener,
   expandable stop cards, Edit / + Add Stop with debounced Photon API
   autocomplete + manual fallback, and atomic canvas/PDF attachments.
   ========================================================================== */

(function (global) {
  'use strict';

  const MAX_IMG_DIM = 1200;
  const JPEG_QUALITY = 0.72;
  const MAX_PDF_BYTES = Math.floor(1.5 * 1024 * 1024); /* 1.5 MB */
  const PHOTON_DEBOUNCE_MS = 350;
  const PHOTON_ENDPOINT = 'https://photon.komoot.io/api/';

  const ui = {
    initialized: false,
    activeDayIdx: 0,
    mobileMode: 'list', /* 'list' | 'map' */
    expandedIds: new Set(),
    highlightedStopId: null,
    dayStripScrollLeft: 0,
    stripDrag: {
      active: false,
      moved: false,
      startX: 0,
      startScrollLeft: 0
    }
  };

  let dom = {};

  function qs(id) {
    return document.getElementById(id);
  }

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

  function getState() {
    return global.App && typeof global.App.getState === 'function'
      ? global.App.getState()
      : null;
  }

  function persistState() {
    if (global.App && typeof global.App.saveState === 'function') {
      return Boolean(global.App.saveState());
    }
    return false;
  }

  function makeId(prefix) {
    if (global.App && typeof global.App.uid === 'function') {
      return global.App.uid(prefix || 'stop');
    }
    return (prefix || 'stop') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  }

  function getDays() {
    const st = getState();
    if (!st || !Array.isArray(st.days)) return [];
    return st.days;
  }

  function getStopsArray(day) {
    if (!day || typeof day !== 'object') return [];
    if (Array.isArray(day.stops)) return day.stops;
    if (Array.isArray(day.items)) {
      day.stops = day.items;
      return day.stops;
    }
    day.stops = [];
    return day.stops;
  }

  function getStopId(stop, idx) {
    if (!stop) return 'stop-' + idx;
    if (stop.id != null && String(stop.id).trim()) return String(stop.id);
    stop.id = makeId('st');
    return stop.id;
  }

  function getStopCoords(stop) {
    if (!stop || typeof stop !== 'object') return null;
    let lat = null;
    let lng = null;
    if (Array.isArray(stop.coords) && stop.coords.length >= 2) {
      lat = Number(stop.coords[0]);
      lng = Number(stop.coords[1]);
    } else if (stop.location && typeof stop.location === 'object') {
      lat = Number(stop.location.lat);
      lng = Number(stop.location.lng != null ? stop.location.lng : stop.location.lon);
    } else {
      lat = Number(stop.lat != null ? stop.lat : stop.latitude);
      lng = Number(
        stop.lng != null
          ? stop.lng
          : stop.lon != null
            ? stop.lon
            : stop.longitude
      );
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (lat === 0 && lng === 0) return null;
    return { lat: lat, lng: lng };
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(0) + ' KB';
    return (bytes / 1048576).toFixed(2) + ' MB';
  }

  function findMatchingHotel(text) {
    if (!text) return null;
    const st = getState();
    const hotels = st && Array.isArray(st.hotels) ? st.hotels : [];
    const hay = String(text).toLowerCase();

    for (let i = 0; i < hotels.length; i += 1) {
      const h = hotels[i];
      if (!h) continue;
      const candidates = [h.name, h.shortName, h.nameJp].filter(Boolean);
      for (let j = 0; j < candidates.length; j += 1) {
        const c = String(candidates[j]).toLowerCase().trim();
        if (c.length >= 4 && (hay.includes(c) || c.includes(hay))) {
          return h;
        }
      }
      if (h.name) {
        const words = String(h.name)
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, ' ')
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        if (words.length >= 2 && hay.includes(words[0]) && hay.includes(words[1])) {
          return h;
        }
      }
    }
    return null;
  }

  function cleanPlaceQuery(rawTitle) {
    let s = String(rawTitle || '').trim();
    if (!s) return '';
    if (/[→➔➡]|->/.test(s)) {
      const parts = s.split(/[→➔➡]|->/);
      const last = parts[parts.length - 1].trim();
      if (last.length >= 3) s = last;
    }
    s = s.replace(/^(?:check[\s-]*in|check[\s-]*out|drop[\s-]*off|pick[\s-]*up|arrive(?:\s+at)?|depart(?:\s+from)?|transfer(?:\s+to)?|walk(?:\s+to)?|taxi(?:\s+to)?|train(?:\s+to)?|bus(?:\s+to)?|subway(?:\s+to)?|breakfast|lunch|dinner|cafe|coffee|visit)\s*[:–—-]?\s*/i, '');
    s = s.replace(/\s*\([^)]*\)/g, '');
    s = s.replace(/\s*[:–—-]?\s*(?:check[\s-]*in|check[\s-]*out)\b.*$/i, '');
    return s.trim();
  }

  function cleanCityName(rawCity) {
    let c = String(rawCity || '').trim();
    if (!c) return '';
    if (/[→⇄↔➔➡]|->/.test(c)) {
      const parts = c.split(/[→⇄↔➔➡]|->/);
      c = parts[parts.length - 1].trim();
    }
    return c;
  }

  function buildHotelMapsUrl(hotel, fallbackText) {
    const st = getState();
    if (hotel) {
      if (hotel.exactLink) return hotel.exactLink;
      if (hotel.mapUrl) return hotel.mapUrl;
      if (hotel.googleMapsUrl) return hotel.googleMapsUrl;
      if (st && st.customMapLinks && typeof st.customMapLinks === 'object' && hotel.id) {
        const saved = st.customMapLinks[hotel.id] || st.customMapLinks['hotel:' + hotel.id];
        if (typeof saved === 'string' && saved.trim()) return saved.trim();
      }
      const q = [
        hotel.nameJp || hotel.jpName || hotel.name || '',
        hotel.addressJp || hotel.jpAddress || hotel.addressEn || hotel.address || hotel.city || 'Japan'
      ].filter(Boolean).join(' ').trim();
      if (q) {
        return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
      }
    }
    const cleanFallback = cleanPlaceQuery(fallbackText || '');
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent((cleanFallback || fallbackText || 'Japan') + ' Japan');
  }

  function buildMapsLink(stop) {
    if (stop.mapUrl) return stop.mapUrl;
    if (stop.exactLink) return stop.exactLink;
    if (stop.googleMapsUrl) return stop.googleMapsUrl;
    const st = getState();
    if (st && st.customMapLinks && typeof st.customMapLinks === 'object' && stop.id) {
      const saved = st.customMapLinks[stop.id] || st.customMapLinks['stop:' + stop.id];
      if (typeof saved === 'string' && saved.trim()) return saved.trim();
    }

    const rawName = stop.nameJp || stop.title || stop.name || '';
    const matchedHotel = findMatchingHotel(rawName);
    if (matchedHotel) {
      return buildHotelMapsUrl(matchedHotel, rawName);
    }

    const day = getDays()[ui.activeDayIdx] || {};
    const cleanName = cleanPlaceQuery(rawName);
    const city = stop.address || stop.area || cleanCityName(day.city || day.location) || 'Japan';
    const q = [cleanName || rawName, city].filter(Boolean).join(' ').trim();
    if (q) {
      return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
    }
    const c = getStopCoords(stop);
    return c
      ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(c.lat + ',' + c.lng)
      : 'https://www.google.com/maps';
  }

  function statusPillClass(status) {
    const s = String(status || '').toLowerCase();
    if (!s) return 'pill-gray';
    if (s.includes('confirm') || s.includes('book') || s.includes('paid') || s.includes('done')) return 'status-confirmed';
    if (s.includes('pend') || s.includes('wait') || s.includes('lottery') || s.includes('check')) return 'status-pending';
    if (s.includes('urgent') || s.includes('allerg') || s.includes('cancel')) return 'status-urgent';
    if (s.includes('opt') || s.includes('transit') || s.includes('train') || s.includes('flight')) return 'status-optional';
    return 'pill-gray';
  }

  /* ------------------------------------------------------------------------
     Mobile List / Map Toggle
     ------------------------------------------------------------------------ */
  function setMobileMode(mode) {
    ui.mobileMode = mode === 'map' ? 'map' : 'list';
    if (dom.itinLayout) {
      dom.itinLayout.classList.toggle('mode-list', ui.mobileMode === 'list');
      dom.itinLayout.classList.toggle('mode-map', ui.mobileMode === 'map');
    }
    if (dom.mobileListBtn) {
      dom.mobileListBtn.classList.toggle('active', ui.mobileMode === 'list');
    }
    if (dom.mobileMapBtn) {
      dom.mobileMapBtn.classList.toggle('active', ui.mobileMode === 'map');
    }
    if (ui.mobileMode === 'map' && global.TripMap) {
      setTimeout(function () {
        global.TripMap.invalidateSize();
        global.TripMap.fitRoute();
      }, 45);
    }
  }

  /* ------------------------------------------------------------------------
     Horizontal Day Strip (Preserving scrollLeft on every render/action)
     ------------------------------------------------------------------------ */
  function captureStripScroll() {
    if (dom.dayStrip) {
      ui.dayStripScrollLeft = dom.dayStrip.scrollLeft;
    }
  }

  function restoreStripScroll() {
    if (!dom.dayStrip) return;
    dom.dayStrip.scrollLeft = ui.dayStripScrollLeft;
    updateStripArrows();
  }

  function updateStripArrows() {
    if (!dom.dayStrip || !dom.dayScrollLeft || !dom.dayScrollRight) return;
    const maxScroll = Math.max(0, dom.dayStrip.scrollWidth - dom.dayStrip.clientWidth);
    dom.dayScrollLeft.disabled = dom.dayStrip.scrollLeft <= 2;
    dom.dayScrollRight.disabled = dom.dayStrip.scrollLeft >= maxScroll - 2;
  }

  function renderDayStrip() {
    if (!dom.dayStrip) return;
    captureStripScroll();

    const days = getDays();
    if (!days.length) {
      dom.dayStrip.innerHTML = '<div class="muted small" style="padding:8px;">No trip days loaded.</div>';
      updateStripArrows();
      return;
    }

    if (ui.activeDayIdx >= days.length) ui.activeDayIdx = days.length - 1;
    if (ui.activeDayIdx < 0) ui.activeDayIdx = 0;

    const parts = [];
    for (let i = 0; i < days.length; i += 1) {
      const d = days[i] || {};
      const dayNum = d.day != null ? d.day : i + 1;
      const dateStr = d.shortDate || d.dateLabel || d.date || '';
      const locStr = d.city || d.location || d.region || d.title || '';
      const hasPregnancy = Boolean(d.pregnancyWeek || d.pregnancyNote);
      const activeCls = i === ui.activeDayIdx ? ' active' : '';

      parts.push(
        '<button type="button" class="day-pill' + activeCls + '" data-day-idx="' + i + '" role="tab" aria-selected="' + (i === ui.activeDayIdx ? 'true' : 'false') + '">' +
          '<span class="day-pill-num"><span>Day ' + escapeHtml(dayNum) + '</span>' +
            (hasPregnancy ? '<span class="day-pill-dot" title="Pregnancy note"></span>' : '') +
          '</span>' +
          (dateStr ? '<span class="day-pill-date">' + escapeHtml(dateStr) + '</span>' : '') +
          (locStr ? '<span class="day-pill-loc">' + escapeHtml(locStr) + '</span>' : '') +
        '</button>'
      );
    }

    dom.dayStrip.innerHTML = parts.join('');
    restoreStripScroll();
  }

  /* ------------------------------------------------------------------------
     Day Hero & Expandable Stop Cards
     ------------------------------------------------------------------------ */
  function renderDayHero(day, dayIdx) {
    if (!dom.dayHero) return;
    if (!day) {
      dom.dayHero.innerHTML = '<div class="muted">No itinerary day selected.</div>';
      return;
    }

    const dayNum = day.day != null ? day.day : dayIdx + 1;
    const title = day.title || day.headline || ('Day ' + dayNum);
    const dateLine = [day.date, day.weekday, day.city || day.location].filter(Boolean).join(' · ');
    const stops = getStopsArray(day);
    const mappedCount = stops.filter(function (s) { return Boolean(getStopCoords(s)); }).length;

    let tagsHtml = '<span class="pill pill-day">Day ' + escapeHtml(dayNum) + '</span>';
    tagsHtml += '<span class="pill pill-gray">' + stops.length + ' stop' + (stops.length === 1 ? '' : 's') + ' (' + mappedCount + ' mapped)</span>';
    if (day.pregnancyWeek) {
      tagsHtml += '<span class="pill pill-blush">🤰 ' + escapeHtml(day.pregnancyWeek) + '</span>';
    }
    if (day.hotel || day.stay) {
      const hotelLabel = day.hotel || day.stay;
      const hotelUrl = buildHotelMapsUrl(findMatchingHotel(hotelLabel), hotelLabel);
      tagsHtml += '<a class="pill pill-emerald" href="' + escapeHtml(hotelUrl) + '" target="_blank" rel="noopener noreferrer" style="text-decoration:none;cursor:pointer;" title="Open hotel in Google Maps">🏨 ' + escapeHtml(hotelLabel) + ' 🗺️</a>';
    }
    if (day.luggage || day.takkyubin) {
      tagsHtml += '<span class="pill pill-amber">🧳 ' + escapeHtml(day.luggage || day.takkyubin) + '</span>';
    }

    let html = '<div class="day-hero-top">';
    html += '<div>';
    html += '<div class="day-hero-title">' + escapeHtml(title) + '</div>';
    if (dateLine) {
      html += '<div class="day-hero-meta">' + escapeHtml(dateLine) + '</div>';
    }
    html += '</div>';
    html += '</div>';
    html += '<div class="day-tags">' + tagsHtml + '</div>';

    if (day.pregnancyNote) {
      html += '<div class="stop-callout">🤰 <strong>Babymoon note:</strong> ' + escapeHtml(day.pregnancyNote) + '</div>';
    }
    if (day.summary || day.notes) {
      html += '<div class="stop-notes">' + escapeHtml(day.summary || day.notes) + '</div>';
    }

    dom.dayHero.innerHTML = html;
  }

  function renderAttachmentsHtml(stop, stopId) {
    const list = Array.isArray(stop.attachments) ? stop.attachments : [];
    if (!list.length) return '';

    const chips = list.map(function (att, idx) {
      const attId = att.id || ('att-' + idx);
      const isImg = String(att.type || '').startsWith('image/');
      const thumb = isImg && att.dataUrl
        ? '<img class="attach-thumb" src="' + escapeHtml(att.dataUrl) + '" alt="" />'
        : '<span aria-hidden="true">📄</span>';
      const sizeStr = att.size ? ' (' + formatBytes(att.size) + ')' : '';

      return (
        '<div class="attach-chip">' +
          '<button type="button" class="attach-chip-btn" data-action="view-attach" data-stop-id="' + escapeHtml(stopId) + '" data-att-id="' + escapeHtml(attId) + '">' +
            thumb +
            '<span class="attach-chip-name">' + escapeHtml(att.name || 'Attachment') + escapeHtml(sizeStr) + '</span>' +
          '</button>' +
          '<button type="button" class="attach-remove" data-action="del-attach" data-stop-id="' + escapeHtml(stopId) + '" data-att-id="' + escapeHtml(attId) + '" aria-label="Remove attachment">✕</button>' +
        '</div>'
      );
    });

    return '<div class="attach-list">' + chips.join('') + '</div>';
  }

  function renderStopList(day) {
    if (!dom.stopList) return;
    if (!day) {
      dom.stopList.innerHTML = '';
      return;
    }

    const stops = getStopsArray(day);
    if (!stops.length) {
      dom.stopList.innerHTML =
        '<div class="card card-pad muted" style="text-align:center;">No stops yet for this day. Tap <strong>+ Add Stop</strong> to add one.</div>';
      return;
    }

    const cards = [];
    for (let i = 0; i < stops.length; i += 1) {
      const stop = stops[i];
      const stopId = getStopId(stop, i);
      const num = i + 1;
      const expanded = ui.expandedIds.has(stopId);
      const highlighted = ui.highlightedStopId === stopId;
      const urgent = Boolean(stop.urgent || stop.isUrgent || stop.allergyWarning);
      const done = Boolean(stop.done || stop.completed);
      const coords = getStopCoords(stop);
      const title = stop.title || stop.name || ('Stop #' + num);
      const time = stop.time || stop.startTime || '';
      const meta = [stop.address || stop.area || stop.subtitle || stop.locationName, stop.bookingRef ? ('Ref: ' + stop.bookingRef) : '']
        .filter(Boolean)
        .join(' · ');
      const notes = stop.notes || stop.note || stop.description || '';
      const attCount = Array.isArray(stop.attachments) ? stop.attachments.length : 0;

      const cardCls = [
        'stop-card',
        expanded ? 'expanded' : '',
        highlighted ? 'is-highlighted' : '',
        urgent ? 'is-urgent' : '',
        done ? 'is-done' : ''
      ].filter(Boolean).join(' ');

      let badges = '';
      if (stop.category || stop.type) {
        badges += '<span class="pill pill-indigo">' + escapeHtml(stop.category || stop.type) + '</span>';
      }
      if (stop.status) {
        badges += '<span class="pill ' + statusPillClass(stop.status) + '">' + escapeHtml(stop.status) + '</span>';
      }
      if (stop.pregnancyNote) {
        badges += '<span class="pill pill-blush">🤰 Pregnancy</span>';
      }
      if (stop.allergyWarning) {
        badges += '<span class="pill status-allergy">⚠️ Allergy</span>';
      }
      if (coords) {
        badges += '<span class="pill pill-sky">📍 Mapped</span>';
      }
      if (attCount > 0) {
        badges += '<span class="pill pill-gray">📎 ' + attCount + '</span>';
      }

      let drawerHtml = '';
      if (notes) {
        drawerHtml += '<div class="stop-notes">' + escapeHtml(notes) + '</div>';
      }
      if (stop.allergyWarning) {
        drawerHtml += '<div class="stop-callout is-allergy">⚠️ <strong>Allergy check:</strong> ' + escapeHtml(stop.allergyWarning) + '</div>';
      }
      if (stop.pregnancyNote) {
        drawerHtml += '<div class="stop-callout">🤰 <strong>Babymoon note:</strong> ' + escapeHtml(stop.pregnancyNote) + '</div>';
      }
      if (stop.tip) {
        drawerHtml += '<div class="stop-callout is-tip">💡 ' + escapeHtml(stop.tip) + '</div>';
      }
      drawerHtml += renderAttachmentsHtml(stop, stopId);

      drawerHtml += '<div class="stop-actions">';
      if (coords) {
        drawerHtml += '<button type="button" class="btn btn-soft btn-xs" data-action="pin-map" data-stop-id="' + escapeHtml(stopId) + '">📍 Show on Map</button>';
      }
      drawerHtml += '<a class="btn btn-secondary btn-xs" href="' + escapeHtml(buildMapsLink(stop)) + '" target="_blank" rel="noopener noreferrer">🗺️ Google Maps</a>';
      if (stop.url || stop.officialUrl) {
        drawerHtml += '<a class="btn btn-secondary btn-xs" href="' + escapeHtml(stop.url || stop.officialUrl) + '" target="_blank" rel="noopener noreferrer">🔗 Link</a>';
      }
      drawerHtml += '<button type="button" class="btn btn-secondary btn-xs" data-action="edit-stop" data-stop-id="' + escapeHtml(stopId) + '">✏️ Edit</button>';
      drawerHtml += '<button type="button" class="btn btn-secondary btn-xs" data-action="attach-stop" data-stop-id="' + escapeHtml(stopId) + '">📎 Attach</button>';
      drawerHtml += '<button type="button" class="btn btn-ghost btn-xs" data-action="toggle-done" data-stop-id="' + escapeHtml(stopId) + '">' + (done ? '↩️ Undo Done' : '✅ Done') + '</button>';
      drawerHtml += '</div>';

      cards.push(
        '<article class="' + cardCls + '" data-stop-card="' + escapeHtml(stopId) + '">' +
          '<button type="button" class="stop-head" data-action="toggle-expand" data-stop-id="' + escapeHtml(stopId) + '" aria-expanded="' + (expanded ? 'true' : 'false') + '">' +
            '<span class="stop-num">' + num + '</span>' +
            '<span class="stop-main">' +
              '<span class="stop-title-row">' +
                '<span class="stop-title">' + escapeHtml(title) + '</span>' +
                (time ? '<span class="stop-time">' + escapeHtml(time) + '</span>' : '') +
              '</span>' +
              (meta ? '<div class="stop-meta">' + escapeHtml(meta) + '</div>' : '') +
              (badges ? '<div class="stop-badges">' + badges + '</div>' : '') +
            '</span>' +
            '<span class="stop-chevron" aria-hidden="true">▾</span>' +
          '</button>' +
          '<div class="stop-drawer">' + drawerHtml + '</div>' +
        '</article>'
      );
    }

    dom.stopList.innerHTML = cards.join('');
  }

  function syncMapForActiveDay() {
    if (!global.TripMap) return;
    const days = getDays();
    const day = days[ui.activeDayIdx];
    const stops = day ? getStopsArray(day) : [];
    const mapped = stops.map(function (s, idx) {
      return Object.assign({}, s, {
        id: getStopId(s, idx),
        displayNum: idx + 1,
        mapUrl: buildMapsLink(s)
      });
    });

    global.TripMap.renderStops(mapped, {
      title: day ? (day.title || ('Day ' + (ui.activeDayIdx + 1))) : '',
      onSelectStop: function (mapStop) {
        if (!mapStop) return;
        ui.highlightedStopId = mapStop.id;
        ui.expandedIds.add(mapStop.id);
        renderStopList(day);
        const cardEl = dom.stopList
          ? dom.stopList.querySelector('[data-stop-card="' + CSS.escape(mapStop.id) + '"]')
          : null;
        if (cardEl && window.innerWidth >= 960) {
          cardEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      },
      onEditStop: function (mapStop) {
        if (!mapStop) return;
        openStopModal(ui.activeDayIdx, mapStop.id);
      }
    });
  }

  function render() {
    const days = getDays();
    if (ui.activeDayIdx >= days.length) ui.activeDayIdx = Math.max(0, days.length - 1);
    const day = days[ui.activeDayIdx] || null;

    renderDayStrip();
    renderDayHero(day, ui.activeDayIdx);
    renderStopList(day);
    syncMapForActiveDay();
  }

  function selectDay(dayIdx, preserveScroll) {
    const days = getDays();
    if (!days.length) return;
    const clamped = Math.max(0, Math.min(dayIdx, days.length - 1));
    captureStripScroll();
    ui.activeDayIdx = clamped;
    ui.highlightedStopId = null;
    render();
    if (!preserveScroll && dom.dayStrip) {
      const pill = dom.dayStrip.querySelector('[data-day-idx="' + clamped + '"]');
      if (pill && pill.scrollIntoView) {
        pill.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        setTimeout(captureStripScroll, 320);
      }
    }
  }

  /* ------------------------------------------------------------------------
     Stop Actions: Expand, Done, Pin on Map
     ------------------------------------------------------------------------ */
  function findStopById(dayIdx, stopId) {
    const days = getDays();
    const day = days[dayIdx];
    if (!day) return null;
    const stops = getStopsArray(day);
    for (let i = 0; i < stops.length; i += 1) {
      if (getStopId(stops[i], i) === stopId) {
        return { day: day, stops: stops, stop: stops[i], index: i };
      }
    }
    return null;
  }

  function toggleExpand(stopId) {
    if (ui.expandedIds.has(stopId)) {
      ui.expandedIds.delete(stopId);
    } else {
      ui.expandedIds.add(stopId);
    }
    const days = getDays();
    renderStopList(days[ui.activeDayIdx]);
    restoreStripScroll();
  }

  function toggleDone(stopId) {
    const found = findStopById(ui.activeDayIdx, stopId);
    if (!found) return;
    const prev = Boolean(found.stop.done || found.stop.completed);
    found.stop.done = !prev;
    if ('completed' in found.stop) found.stop.completed = found.stop.done;

    if (!persistState()) {
      found.stop.done = prev;
      if ('completed' in found.stop) found.stop.completed = prev;
      toast('Could not save change (storage quota exceeded).', 'error');
      return;
    }
    renderStopList(found.day);
    restoreStripScroll();
  }

  function focusStopOnMap(stopId) {
    ui.highlightedStopId = stopId;
    ui.expandedIds.add(stopId);
    const days = getDays();
    renderStopList(days[ui.activeDayIdx]);

    if (window.innerWidth < 960) {
      setMobileMode('map');
    }
    if (global.TripMap) {
      setTimeout(function () {
        global.TripMap.focusStop(stopId);
      }, 60);
    }
  }

  /* ------------------------------------------------------------------------
     Attachments: Canvas JPEG Compression (<=1200px, 0.72) & PDF <=1.5MB
     Checks saveState() boolean result BEFORE retaining in memory or toasting
     ------------------------------------------------------------------------ */
  function compressImageToJpegDataUrl(file) {
    return new Promise(function (resolve, reject) {
      const objUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = function () {
        try {
          let w = img.naturalWidth || img.width;
          let h = img.naturalHeight || img.height;
          if (!w || !h) {
            throw new Error('Could not read image dimensions.');
          }
          if (w > MAX_IMG_DIM || h > MAX_IMG_DIM) {
            if (w >= h) {
              h = Math.round((h * MAX_IMG_DIM) / w);
              w = MAX_IMG_DIM;
            } else {
              w = Math.round((w * MAX_IMG_DIM) / h);
              h = MAX_IMG_DIM;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
          const approxBytes = Math.round(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4);
          resolve({
            dataUrl: dataUrl,
            type: 'image/jpeg',
            size: approxBytes
          });
        } catch (err) {
          reject(err);
        } finally {
          URL.revokeObjectURL(objUrl);
        }
      };
      img.onerror = function () {
        URL.revokeObjectURL(objUrl);
        reject(new Error('Failed to decode image file.'));
      };
      img.src = objUrl;
    });
  }

  function readFileAsDataUrl(file) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onerror = function () {
        reject(new Error('Failed to read file.'));
      };
      reader.onload = function () {
        resolve(String(reader.result || ''));
      };
      reader.readAsDataURL(file);
    });
  }

  function promptAttachFile(stopId) {
    const found = findStopById(ui.activeDayIdx, stopId);
    if (!found) return;

    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*,application/pdf,.pdf';
    input.style.display = 'none';
    document.body.appendChild(input);

    input.addEventListener('change', async function () {
      const file = input.files && input.files[0];
      input.remove();
      if (!file) return;

      const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
      const isImg = String(file.type || '').startsWith('image/');

      if (!isPdf && !isImg) {
        toast('Only images and PDF files (≤ 1.5 MB) can be attached.', 'warn');
        return;
      }

      if (isPdf && file.size > MAX_PDF_BYTES) {
        toast('PDF exceeds 1.5 MB limit (' + formatBytes(file.size) + '). Compress it before attaching.', 'error');
        return;
      }

      try {
        let payload;
        if (isImg) {
          payload = await compressImageToJpegDataUrl(file);
        } else {
          const dataUrl = await readFileAsDataUrl(file);
          payload = {
            dataUrl: dataUrl,
            type: 'application/pdf',
            size: file.size
          };
        }

        const baseName = file.name || (isPdf ? 'document.pdf' : 'photo.jpg');
        const cleanName = isImg ? baseName.replace(/\.[^.]+$/, '') + '.jpg' : baseName;
        const attachment = {
          id: makeId('att'),
          name: cleanName,
          type: payload.type,
          size: payload.size,
          dataUrl: payload.dataUrl,
          addedAt: new Date().toISOString()
        };

        /* Atomic save check: rollback immediately if localStorage quota fails */
        const hadArray = Array.isArray(found.stop.attachments);
        const prevList = hadArray ? found.stop.attachments.slice() : [];
        found.stop.attachments = prevList.concat([attachment]);

        const saved = persistState();
        if (!saved) {
          found.stop.attachments = prevList;
          toast('Storage limit reached — attachment was NOT saved. Remove an older attachment or export backup.', 'error');
          return;
        }

        ui.expandedIds.add(stopId);
        renderStopList(found.day);
        restoreStripScroll();
        toast('Attached ' + cleanName + ' (' + formatBytes(payload.size) + ').', 'success');
      } catch (err) {
        toast(err && err.message ? err.message : 'Failed to process attachment.', 'error');
      }
    });

    input.click();
  }

  function viewAttachment(stopId, attId) {
    const found = findStopById(ui.activeDayIdx, stopId);
    if (!found || !Array.isArray(found.stop.attachments)) return;
    const att = found.stop.attachments.find(function (a, i) {
      return (a.id || ('att-' + i)) === attId;
    });
    if (!att || !att.dataUrl) return;

    const isImg = String(att.type || '').startsWith('image/');
    let bodyHtml = '';
    if (isImg) {
      bodyHtml =
        '<div style="text-align:center;">' +
          '<img src="' + escapeHtml(att.dataUrl) + '" alt="' + escapeHtml(att.name || 'Attachment') + '" style="max-height:70dvh;margin:0 auto;border-radius:10px;border:1px solid var(--border);" />' +
        '</div>';
    } else {
      bodyHtml =
        '<iframe src="' + escapeHtml(att.dataUrl) + '" title="' + escapeHtml(att.name || 'PDF attachment') + '" style="width:100%;height:65dvh;border:1px solid var(--border);border-radius:10px;"></iframe>' +
        '<p class="small muted" style="margin-top:8px;">If your mobile browser does not preview embedded PDFs, use Download below.</p>';
    }

    if (global.App && typeof global.App.openModal === 'function') {
      global.App.openModal({
        title: '📎 ' + (att.name || 'Attachment'),
        size: 'lg',
        bodyHtml: bodyHtml,
        footHtml:
          '<a class="btn btn-primary btn-sm" href="' + escapeHtml(att.dataUrl) + '" download="' + escapeHtml(att.name || 'attachment') + '">⬇️ Download</a>' +
          '<button type="button" class="btn btn-secondary btn-sm" data-modal-close="1">Close</button>'
      });
    }
  }

  function deleteAttachment(stopId, attId) {
    const found = findStopById(ui.activeDayIdx, stopId);
    if (!found || !Array.isArray(found.stop.attachments)) return;
    const prevList = found.stop.attachments.slice();
    found.stop.attachments = prevList.filter(function (a, i) {
      return (a.id || ('att-' + i)) !== attId;
    });
    if (!persistState()) {
      found.stop.attachments = prevList;
      toast('Could not update storage.', 'error');
      return;
    }
    renderStopList(found.day);
    restoreStripScroll();
    toast('Attachment removed.', 'success');
  }

  /* ------------------------------------------------------------------------
     Add / Edit Stop Modal with Debounced Photon API Autocomplete
     ------------------------------------------------------------------------ */
  function formatPhotonFeature(feat) {
    const p = (feat && feat.properties) || {};
    const coords = feat && feat.geometry && Array.isArray(feat.geometry.coordinates)
      ? feat.geometry.coordinates
      : null;
    if (!coords || coords.length < 2) return null;

    const title = p.name || p.street || p.city || p.state || 'Unnamed place';
    const subParts = [p.street, p.district, p.city || p.town || p.village, p.state, p.country]
      .filter(function (v, idx, arr) {
        return v && v !== title && arr.indexOf(v) === idx;
      });
    return {
      title: title,
      subtitle: subParts.join(', '),
      lng: Number(coords[0]),
      lat: Number(coords[1])
    };
  }

  function openStopModal(dayIdx, stopId) {
    const days = getDays();
    const day = days[dayIdx];
    if (!day || !global.App || typeof global.App.openModal !== 'function') return;

    const found = stopId ? findStopById(dayIdx, stopId) : null;
    const stop = found ? found.stop : null;
    const coords = stop ? getStopCoords(stop) : null;
    const isEdit = Boolean(stop);

    const bodyHtml =
      '<form id="stopEditorForm" class="form-grid" novalidate>' +
        '<div class="field">' +
          '<label class="field-label" for="seTitle">Stop Name *</label>' +
          '<input id="seTitle" class="input" type="text" required placeholder="e.g. Nagasaki Lantern Festival — Shinchi Chinatown" value="' + escapeHtml(stop ? (stop.title || stop.name || '') : '') + '" />' +
        '</div>' +

        '<div class="form-row">' +
          '<div class="field">' +
            '<label class="field-label" for="seTime">Time</label>' +
            '<input id="seTime" class="input" type="text" placeholder="e.g. 14:30 – 16:00" value="' + escapeHtml(stop ? (stop.time || stop.startTime || '') : '') + '" />' +
          '</div>' +
          '<div class="field">' +
            '<label class="field-label" for="seCategory">Category</label>' +
            '<input id="seCategory" class="input" type="text" placeholder="Sightseeing, Food, Transit, Hotel…" value="' + escapeHtml(stop ? (stop.category || stop.type || '') : '') + '" />' +
          '</div>' +
        '</div>' +

        '<div class="field">' +
          '<label class="field-label" for="sePhotonInput">🗺️ Map Search Address (Photon Autocomplete)</label>' +
          '<div class="ac-wrap">' +
            '<input id="sePhotonInput" class="input" type="search" autocomplete="off" placeholder="Search place or address in Japan (or enter coords manually below)" />' +
            '<div id="seAcList" class="ac-list hidden" role="listbox"></div>' +
          '</div>' +
          '<span class="field-hint">Works online via Photon API; if offline, enter address &amp; coordinates directly below.</span>' +
        '</div>' +

        '<div class="field">' +
          '<label class="field-label" for="seAddress">Address / Area (Manual Fallback)</label>' +
          '<input id="seAddress" class="input" type="text" placeholder="Station, neighborhood, or street address" value="' + escapeHtml(stop ? (stop.address || stop.area || stop.subtitle || stop.locationName || '') : '') + '" />' +
        '</div>' +

        '<div class="form-row">' +
          '<div class="field">' +
            '<label class="field-label" for="seLat">Latitude</label>' +
            '<input id="seLat" class="input num" type="number" step="any" placeholder="32.7419" value="' + (coords ? escapeHtml(coords.lat) : '') + '" />' +
          '</div>' +
          '<div class="field">' +
            '<label class="field-label" for="seLng">Longitude</label>' +
            '<input id="seLng" class="input num" type="number" step="any" placeholder="129.8744" value="' + (coords ? escapeHtml(coords.lng) : '') + '" />' +
          '</div>' +
        '</div>' +

        '<div class="form-row">' +
          '<div class="field">' +
            '<label class="field-label" for="seStatus">Status</label>' +
            '<input id="seStatus" class="input" type="text" placeholder="Confirmed, Planned, Pending…" value="' + escapeHtml(stop && stop.status ? stop.status : '') + '" />' +
          '</div>' +
          '<div class="field">' +
            '<label class="field-label" for="seMapUrl">Exact Google Maps URL (optional)</label>' +
            '<input id="seMapUrl" class="input" type="url" placeholder="https://maps.app.goo.gl/..." value="' + escapeHtml(stop ? (stop.mapUrl || stop.exactLink || '') : '') + '" />' +
          '</div>' +
        '</div>' +

        '<div class="field">' +
          '<label class="field-label" for="seNotes">Notes</label>' +
          '<textarea id="seNotes" class="textarea" placeholder="Reservations, exits, timing tips, food notes…">' + escapeHtml(stop ? (stop.notes || stop.note || stop.description || '') : '') + '</textarea>' +
        '</div>' +

        '<div class="field">' +
          '<label class="field-label" for="sePregnancy">🤰 Pregnancy / Babymoon Note (optional)</label>' +
          '<input id="sePregnancy" class="input" type="text" placeholder="Rest bench, elevator access, warm-up spot…" value="' + escapeHtml(stop && stop.pregnancyNote ? stop.pregnancyNote : '') + '" />' +
        '</div>' +

        '<div class="field">' +
          '<label class="field-label" for="seAllergy">⚠️ Allergy Warning (optional)</label>' +
          '<input id="seAllergy" class="input" type="text" placeholder="e.g. Check squid/octopus/raw seafood ingredients" value="' + escapeHtml(stop && stop.allergyWarning ? stop.allergyWarning : '') + '" />' +
        '</div>' +

        '<label class="check-row">' +
          '<input id="seUrgent" type="checkbox"' + (stop && (stop.urgent || stop.isUrgent) ? ' checked' : '') + ' />' +
          '<span>Mark as urgent / timed reservation</span>' +
        '</label>' +
      '</form>';

    const footHtml =
      (isEdit
        ? '<button type="button" id="seDeleteBtn" class="btn btn-danger-soft btn-sm" style="margin-right:auto;">🗑️ Delete</button>' +
          '<button type="button" id="seMoveUpBtn" class="btn btn-secondary btn-xs" title="Move stop up">↑</button>' +
          '<button type="button" id="seMoveDownBtn" class="btn btn-secondary btn-xs" title="Move stop down">↓</button>'
        : '') +
      '<button type="button" class="btn btn-secondary btn-sm" data-modal-close="1">Cancel</button>' +
      '<button type="button" id="seSaveBtn" class="btn btn-primary btn-sm">💾 ' + (isEdit ? 'Save Changes' : 'Add Stop') + '</button>';

    global.App.openModal({
      title: isEdit ? '✏️ Edit Stop' : '+ Add Stop (Day ' + (day.day != null ? day.day : dayIdx + 1) + ')',
      bodyHtml: bodyHtml,
      footHtml: footHtml,
      onOpen: function () {
        const photonInput = qs('sePhotonInput');
        const acList = qs('seAcList');
        const titleInput = qs('seTitle');
        const addrInput = qs('seAddress');
        const latInput = qs('seLat');
        const lngInput = qs('seLng');

        let debounceTimer = null;
        let abortCtrl = null;

        function hideAc() {
          if (acList) {
            acList.classList.add('hidden');
            acList.innerHTML = '';
          }
        }

        async function runPhotonSearch(query) {
          if (!acList) return;
          if (abortCtrl) abortCtrl.abort();
          abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;

          acList.innerHTML = '<div class="ac-status">Searching Japan places…</div>';
          acList.classList.remove('hidden');

          try {
            const url = PHOTON_ENDPOINT +
              '?q=' + encodeURIComponent(query) +
              '&limit=6&lat=35.6812&lon=139.7671';
            const res = await fetch(url, abortCtrl ? { signal: abortCtrl.signal } : undefined);
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const json = await res.json();
            const feats = Array.isArray(json.features) ? json.features : [];
            const items = feats.map(formatPhotonFeature).filter(Boolean);

            if (!items.length) {
              acList.innerHTML = '<div class="ac-status">No matches found. Enter address/coordinates manually below.</div>';
              return;
            }

            acList.innerHTML = items.map(function (it, idx) {
              return (
                '<button type="button" class="ac-item" data-ac-idx="' + idx + '" role="option">' +
                  '<span class="ac-title">' + escapeHtml(it.title) + '</span>' +
                  '<span class="ac-sub">' + escapeHtml(it.subtitle || (it.lat.toFixed(5) + ', ' + it.lng.toFixed(5))) + '</span>' +
                '</button>'
              );
            }).join('');

            acList.querySelectorAll('[data-ac-idx]').forEach(function (btn) {
              btn.addEventListener('click', function () {
                const chosen = items[Number(btn.getAttribute('data-ac-idx'))];
                if (!chosen) return;
                if (titleInput && !titleInput.value.trim()) {
                  titleInput.value = chosen.title;
                }
                if (addrInput) {
                  addrInput.value = chosen.subtitle ? (chosen.title + ', ' + chosen.subtitle) : chosen.title;
                }
                if (latInput) latInput.value = chosen.lat.toFixed(6);
                if (lngInput) lngInput.value = chosen.lng.toFixed(6);
                if (photonInput) photonInput.value = chosen.title;
                hideAc();
                toast('Coordinates filled from Photon search.', 'success');
              });
            });
          } catch (err) {
            if (err && err.name === 'AbortError') return;
            acList.innerHTML = '<div class="ac-status">Search unavailable offline. Enter coordinates manually below.</div>';
          }
        }

        if (photonInput) {
          photonInput.addEventListener('input', function () {
            clearTimeout(debounceTimer);
            const q = photonInput.value.trim();
            if (q.length < 2) {
              hideAc();
              return;
            }
            debounceTimer = setTimeout(function () {
              runPhotonSearch(q);
            }, PHOTON_DEBOUNCE_MS);
          });
        }

        const saveBtn = qs('seSaveBtn');
        if (saveBtn) {
          saveBtn.addEventListener('click', function () {
            const titleVal = titleInput ? titleInput.value.trim() : '';
            if (!titleVal) {
              toast('Please enter a stop name.', 'warn');
              if (titleInput) titleInput.focus();
              return;
            }

            const latRaw = latInput ? latInput.value.trim() : '';
            const lngRaw = lngInput ? lngInput.value.trim() : '';
            let latNum = null;
            let lngNum = null;
            if (latRaw !== '' || lngRaw !== '') {
              latNum = Number(latRaw);
              lngNum = Number(lngRaw);
              if (!Number.isFinite(latNum) || !Number.isFinite(lngNum) || latNum < -90 || latNum > 90 || lngNum < -180 || lngNum > 180) {
                toast('Enter valid latitude (-90 to 90) and longitude (-180 to 180).', 'warn');
                return;
              }
            }

            const stops = getStopsArray(day);
            const snapshot = stops.map(function (s) { return Object.assign({}, s); });

            const target = isEdit ? found.stop : { id: makeId('st'), attachments: [] };
            target.title = titleVal;
            if ('name' in target) target.name = titleVal;
            target.time = qs('seTime') ? qs('seTime').value.trim() : '';
            target.category = qs('seCategory') ? qs('seCategory').value.trim() : '';
            target.address = addrInput ? addrInput.value.trim() : '';
            target.status = qs('seStatus') ? qs('seStatus').value.trim() : '';
            target.mapUrl = qs('seMapUrl') ? qs('seMapUrl').value.trim() : '';
            target.notes = qs('seNotes') ? qs('seNotes').value.trim() : '';
            target.pregnancyNote = qs('sePregnancy') ? qs('sePregnancy').value.trim() : '';
            target.allergyWarning = qs('seAllergy') ? qs('seAllergy').value.trim() : '';
            target.urgent = Boolean(qs('seUrgent') && qs('seUrgent').checked);

            if (latNum != null && lngNum != null) {
              target.lat = latNum;
              target.lng = lngNum;
              if (Array.isArray(target.coords)) {
                target.coords = [latNum, lngNum];
              }
            } else {
              delete target.lat;
              delete target.lng;
              delete target.coords;
            }

            if (!isEdit) {
              stops.push(target);
            }

            if (!persistState()) {
              day.stops = snapshot;
              toast('Could not save stop (storage quota exceeded).', 'error');
              return;
            }

            ui.expandedIds.add(target.id);
            global.App.closeModal();
            render();
            toast(isEdit ? 'Stop updated.' : 'Stop added.', 'success');
          });
        }

        const delBtn = qs('seDeleteBtn');
        if (delBtn && isEdit) {
          delBtn.addEventListener('click', function () {
            if (!window.confirm('Delete "' + (found.stop.title || 'this stop') + '"?')) return;
            const prevStops = found.stops.slice();
            found.stops.splice(found.index, 1);
            if (!persistState()) {
              found.day.stops = prevStops;
              toast('Could not save deletion.', 'error');
              return;
            }
            ui.expandedIds.delete(found.stop.id);
            global.App.closeModal();
            render();
            toast('Stop deleted.', 'success');
          });
        }

        function moveStop(delta) {
          if (!isEdit) return;
          const nextIdx = found.index + delta;
          if (nextIdx < 0 || nextIdx >= found.stops.length) return;
          const prevStops = found.stops.slice();
          const item = found.stops.splice(found.index, 1)[0];
          found.stops.splice(nextIdx, 0, item);
          if (!persistState()) {
            found.day.stops = prevStops;
            toast('Could not save new order.', 'error');
            return;
          }
          found.index = nextIdx;
          render();
          toast('Stop moved to #' + (nextIdx + 1) + '.', 'success');
        }

        const upBtn = qs('seMoveUpBtn');
        const downBtn = qs('seMoveDownBtn');
        if (upBtn) upBtn.addEventListener('click', function () { moveStop(-1); });
        if (downBtn) downBtn.addEventListener('click', function () { moveStop(1); });
      }
    });
  }

  /* ------------------------------------------------------------------------
     Initialization & Single Global mouseup Listener
     ------------------------------------------------------------------------ */
  function init() {
    dom = {
      dayStrip: qs('dayStrip'),
      dayScrollLeft: qs('dayScrollLeft'),
      dayScrollRight: qs('dayScrollRight'),
      mobileListBtn: qs('mobileListBtn'),
      mobileMapBtn: qs('mobileMapBtn'),
      addStopBtn: qs('addStopBtn'),
      itinLayout: qs('itinLayout'),
      dayHero: qs('dayHero'),
      stopList: qs('stopList')
    };

    if (!ui.initialized) {
      ui.initialized = true;

      if (dom.dayScrollLeft) {
        dom.dayScrollLeft.addEventListener('click', function () {
          if (!dom.dayStrip) return;
          dom.dayStrip.scrollBy({ left: -240, behavior: 'smooth' });
        });
      }

      if (dom.dayScrollRight) {
        dom.dayScrollRight.addEventListener('click', function () {
          if (!dom.dayStrip) return;
          dom.dayStrip.scrollBy({ left: 240, behavior: 'smooth' });
        });
      }

      if (dom.dayStrip) {
        dom.dayStrip.addEventListener('scroll', function () {
          ui.dayStripScrollLeft = dom.dayStrip.scrollLeft;
          updateStripArrows();
        }, { passive: true });

        dom.dayStrip.addEventListener('mousedown', function (e) {
          if (e.button !== 0) return;
          ui.stripDrag.active = true;
          ui.stripDrag.moved = false;
          ui.stripDrag.startX = e.clientX;
          ui.stripDrag.startScrollLeft = dom.dayStrip.scrollLeft;
        });

        dom.dayStrip.addEventListener('mousemove', function (e) {
          if (!ui.stripDrag.active) return;
          const dx = e.clientX - ui.stripDrag.startX;
          if (Math.abs(dx) > 5) ui.stripDrag.moved = true;
          if (ui.stripDrag.moved) {
            dom.dayStrip.scrollLeft = ui.stripDrag.startScrollLeft - dx;
            ui.dayStripScrollLeft = dom.dayStrip.scrollLeft;
          }
        });

        dom.dayStrip.addEventListener('click', function (e) {
          if (ui.stripDrag.moved) {
            ui.stripDrag.moved = false;
            return;
          }
          const pill = e.target && e.target.closest ? e.target.closest('[data-day-idx]') : null;
          if (!pill) return;
          const idx = Number(pill.getAttribute('data-day-idx'));
          if (Number.isInteger(idx)) {
            selectDay(idx, true);
          }
        });
      }

      /* Single global mouseup listener for day-strip drag release */
      window.addEventListener('mouseup', function () {
        if (ui.stripDrag.active) {
          ui.stripDrag.active = false;
          setTimeout(function () {
            ui.stripDrag.moved = false;
          }, 0);
        }
      });

      if (dom.mobileListBtn) {
        dom.mobileListBtn.addEventListener('click', function () {
          setMobileMode('list');
        });
      }

      if (dom.mobileMapBtn) {
        dom.mobileMapBtn.addEventListener('click', function () {
          setMobileMode('map');
        });
      }

      if (dom.addStopBtn) {
        dom.addStopBtn.addEventListener('click', function () {
          openStopModal(ui.activeDayIdx, null);
        });
      }

      if (dom.stopList) {
        dom.stopList.addEventListener('click', function (e) {
          const btn = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
          if (!btn) return;
          const action = btn.getAttribute('data-action');
          const stopId = btn.getAttribute('data-stop-id');
          const attId = btn.getAttribute('data-att-id');

          if (action === 'toggle-expand') toggleExpand(stopId);
          else if (action === 'pin-map') focusStopOnMap(stopId);
          else if (action === 'edit-stop') openStopModal(ui.activeDayIdx, stopId);
          else if (action === 'attach-stop') promptAttachFile(stopId);
          else if (action === 'toggle-done') toggleDone(stopId);
          else if (action === 'view-attach') viewAttachment(stopId, attId);
          else if (action === 'del-attach') deleteAttachment(stopId, attId);
        });
      }

      window.addEventListener('resize', updateStripArrows);
    }

    setMobileMode(ui.mobileMode);
    render();
  }

  global.UIItinerary = {
    init: init,
    render: render,
    selectDay: selectDay,
    setMobileMode: setMobileMode,
    focusStopOnMap: focusStopOnMap,
    openStopModal: openStopModal,
    getActiveDayIndex: function () { return ui.activeDayIdx; }
  };
})(window);

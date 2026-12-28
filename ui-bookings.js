/* ==========================================================================
   Japan 2027 — ui-bookings.js
   Renders flights (with paid meal menus), rail & bus passes/tickets,
   confirmed hotels (with full-screen JP Taxi Card, Map, Transit, and
   Set Exact Link), travel insurance, and pregnancy/winter guidelines.
   Zero hardcoded trip data — all records read dynamically from state.
   ========================================================================== */

(function (global) {
  'use strict';

  const ui = {
    initialized: false,
    activeSection: 'all' /* 'all' | 'flights' | 'rail' | 'hotels' | 'safety' */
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

  function copyText(text, successMsg) {
    if (!text) return;
    if (global.App && typeof global.App.copyText === 'function') {
      global.App.copyText(text, successMsg);
      return;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        function () { toast(successMsg || 'Copied to clipboard.', 'success'); },
        function () { toast('Could not copy to clipboard.', 'error'); }
      );
    }
  }

  function statusPillClass(status) {
    const s = String(status || '').toLowerCase();
    if (!s) return 'pill-gray';
    if (s.includes('confirm') || s.includes('book') || s.includes('paid') || s.includes('active') || s.includes('issued')) {
      return 'status-confirmed';
    }
    if (s.includes('pend') || s.includes('wait') || s.includes('pre-reg') || s.includes('hold') || s.includes('due')) {
      return 'status-pending';
    }
    if (s.includes('urgent') || s.includes('cancel') || s.includes('allerg')) {
      return 'status-urgent';
    }
    if (s.includes('opt') || s.includes('transit') || s.includes('info')) {
      return 'status-optional';
    }
    return 'pill-gray';
  }

  function getFlights(st) {
    if (!st) return [];
    if (Array.isArray(st.flights)) return st.flights;
    if (st.bookings && Array.isArray(st.bookings.flights)) return st.bookings.flights;
    return [];
  }

  function getRail(st) {
    if (!st) return [];
    if (Array.isArray(st.rails)) return st.rails;
    if (Array.isArray(st.rail)) return st.rail;
    if (Array.isArray(st.trains)) return st.trains;
    if (Array.isArray(st.railBus)) return st.railBus;
    if (Array.isArray(st.transport)) return st.transport;
    if (st.bookings && Array.isArray(st.bookings.rails)) return st.bookings.rails;
    if (st.bookings && Array.isArray(st.bookings.rail)) return st.bookings.rail;
    if (st.bookings && Array.isArray(st.bookings.trains)) return st.bookings.trains;
    return [];
  }

  function getHotels(st) {
    if (!st) return [];
    if (Array.isArray(st.hotels)) return st.hotels;
    if (Array.isArray(st.stays)) return st.stays;
    if (st.bookings && Array.isArray(st.bookings.hotels)) return st.bookings.hotels;
    return [];
  }

  function getInsurance(st) {
    if (!st) return null;
    if (st.insurance && typeof st.insurance === 'object') return st.insurance;
    if (st.bookings && st.bookings.insurance && typeof st.bookings.insurance === 'object') {
      return st.bookings.insurance;
    }
    return null;
  }

  function getGuidelines(st) {
    const out = { pregnancy: [], winter: [], general: [] };
    if (!st) return out;

    function pushItems(target, val) {
      if (!val) return;
      if (Array.isArray(val)) {
        for (let i = 0; i < val.length; i += 1) {
          if (val[i] != null && val[i] !== '') target.push(val[i]);
        }
      } else if (typeof val === 'string') {
        target.push(val);
      } else if (typeof val === 'object') {
        if (Array.isArray(val.items)) pushItems(target, val.items);
        else if (Array.isArray(val.tips)) pushItems(target, val.tips);
        else if (Array.isArray(val.notes)) pushItems(target, val.notes);
        else target.push(val);
      }
    }

    pushItems(out.pregnancy, st.pregnancyGuidelines);
    pushItems(out.winter, st.winterGuidelines);

    if (st.guidelines && typeof st.guidelines === 'object') {
      if (Array.isArray(st.guidelines)) {
        for (let i = 0; i < st.guidelines.length; i += 1) {
          const item = st.guidelines[i];
          const cat = String((item && (item.category || item.type || item.group)) || '').toLowerCase();
          if (cat.includes('preg') || cat.includes('baby') || cat.includes('med') || cat.includes('health')) {
            out.pregnancy.push(item);
          } else if (cat.includes('winter') || cat.includes('snow') || cat.includes('cold') || cat.includes('pack')) {
            out.winter.push(item);
          } else {
            out.general.push(item);
          }
        }
      } else {
        pushItems(out.pregnancy, st.guidelines.pregnancy || st.guidelines.babymoon || st.guidelines.medical);
        pushItems(out.winter, st.guidelines.winter || st.guidelines.snow || st.guidelines.weather);
        pushItems(out.general, st.guidelines.general || st.guidelines.other);
      }
    }

    return out;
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

  function getCustomHotelLink(hotel) {
    if (!hotel) return '';
    if (hotel.exactLink) return hotel.exactLink;
    if (hotel.mapUrl) return hotel.mapUrl;
    if (hotel.googleMapsUrl) return hotel.googleMapsUrl;
    const st = getState();
    if (st && st.customMapLinks && typeof st.customMapLinks === 'object' && hotel.id) {
      const saved = st.customMapLinks[hotel.id] || st.customMapLinks['hotel:' + hotel.id];
      if (typeof saved === 'string' && saved.trim()) return saved.trim();
    }
    return '';
  }

  function buildHotelQuery(hotel) {
    const parts = [];
    if (hotel.nameJp || hotel.jpName) parts.push(hotel.nameJp || hotel.jpName);
    else if (hotel.name) parts.push(hotel.name);
    if (hotel.addressJp || hotel.jpAddress) parts.push(hotel.addressJp || hotel.jpAddress);
    else if (hotel.addressEn || hotel.address) parts.push(hotel.addressEn || hotel.address);
    else if (hotel.city || hotel.area) parts.push(hotel.city || hotel.area);
    return parts.filter(Boolean).join(' ').trim();
  }

  function buildHotelMapUrl(hotel) {
    const custom = getCustomHotelLink(hotel);
    if (custom) return custom;
    const q = buildHotelQuery(hotel);
    if (q) {
      return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
    }
    const c = parseCoords(hotel);
    return c
      ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(c.lat + ',' + c.lng)
      : 'https://www.google.com/maps';
  }

  function buildHotelTransitUrl(hotel) {
    if (hotel.transitUrl) return hotel.transitUrl;
    const q = buildHotelQuery(hotel);
    if (q) {
      return 'https://www.google.com/maps/dir/?api=1&travelmode=transit&destination=' + encodeURIComponent(q);
    }
    const c = parseCoords(hotel);
    const dest = c ? (c.lat + ',' + c.lng) : '';
    return 'https://www.google.com/maps/dir/?api=1&travelmode=transit&destination=' + encodeURIComponent(dest);
  }

  function formatMealBlock(flight) {
    const mealData = flight.mealMenu || flight.paidMeal || flight.meals || flight.meal;
    if (!mealData) return '';

    if (typeof mealData === 'string') {
      return '<div class="meal-menu"><strong>🍽️ Meal Selection:</strong> ' + escapeHtml(mealData) + '</div>';
    }

    if (Array.isArray(mealData)) {
      if (!mealData.length) return '';
      const lines = mealData.map(function (m) {
        if (typeof m === 'string') return '<li>' + escapeHtml(m) + '</li>';
        const who = m.passenger || m.traveler || m.name || '';
        const item = m.dish || m.selection || m.menu || m.item || '';
        const note = m.note || m.price || '';
        const text = [who ? ('<strong>' + escapeHtml(who) + ':</strong>') : '', escapeHtml(item), note ? ('<span class="muted">(' + escapeHtml(note) + ')</span>') : '']
          .filter(Boolean)
          .join(' ');
        return '<li>' + text + '</li>';
      }).join('');
      return '<div class="meal-menu"><strong>🍽️ Paid / Pre-Ordered Meal Menu</strong><ul style="margin-top:5px;">' + lines + '</ul></div>';
    }

    if (typeof mealData === 'object') {
      const entries = Object.keys(mealData).map(function (k) {
        const val = mealData[k];
        if (val == null || val === '') return '';
        const valStr = Array.isArray(val) ? val.join(', ') : String(val);
        return '<li><strong>' + escapeHtml(k) + ':</strong> ' + escapeHtml(valStr) + '</li>';
      }).filter(Boolean).join('');
      if (!entries) return '';
      return '<div class="meal-menu"><strong>🍽️ Paid / Pre-Ordered Meal Menu</strong><ul style="margin-top:5px;">' + entries + '</ul></div>';
    }

    return '';
  }

  /* ------------------------------------------------------------------------
     Section Renderers
     ------------------------------------------------------------------------ */
  function renderFlightsSection(flights) {
    let html = '<div class="section-title"><span>✈️ Flights (' + flights.length + ')</span></div>';
    if (!flights.length) {
      return html + '<div class="card card-pad muted small">No flights recorded in vault.</div>';
    }

    html += '<div class="card-grid">';
    for (let i = 0; i < flights.length; i += 1) {
      const f = flights[i] || {};
      const code = f.flightNo || f.flightNumber || f.number || f.code || ('Flight #' + (i + 1));
      const airline = f.airline || f.carrier || '';
      const status = f.status || 'Confirmed';
      const depCode = f.from || f.depCode || f.origin || 'DEP';
      const arrCode = f.to || f.arrCode || f.destination || 'ARR';
      const depTime = f.depTime || f.departureTime || f.dep || '';
      const arrTime = f.arrTime || f.arrivalTime || f.arr || '';
      const dateStr = f.date || f.depDate || '';
      const duration = f.duration || f.flightTime || '';
      const operatedBy = f.operatedBy || f.operator || '';

      const kvItems = [];
      if (dateStr) kvItems.push('<span>📅 <strong>' + escapeHtml(dateStr) + '</strong></span>');
      if (f.pnr || f.bookingRef || f.confirmation || f.ref) {
        kvItems.push('<span>🔖 Ref: <strong class="mono">' + escapeHtml(f.pnr || f.bookingRef || f.confirmation || f.ref) + '</strong></span>');
      }
      if (f.seats || f.seat) {
        const seatVal = Array.isArray(f.seats) ? f.seats.join(', ') : f.seats || f.seat;
        kvItems.push('<span>💺 Seats: <strong>' + escapeHtml(seatVal) + '</strong></span>');
      }
      if (f.terminal || f.depTerminal) {
        kvItems.push('<span>🚪 Terminal: ' + escapeHtml(f.terminal || f.depTerminal) + '</span>');
      }
      if (f.baggage) {
        kvItems.push('<span>🧳 ' + escapeHtml(f.baggage) + '</span>');
      }
      if (f.cabin || f.class) {
        kvItems.push('<span>🎫 ' + escapeHtml(f.cabin || f.class) + '</span>');
      }

      html += '<article class="booking-card">';
      html += '<div class="booking-head">';
      html += '<div>';
      html += '<div class="booking-title">' + escapeHtml(code) + (airline ? (' · ' + escapeHtml(airline)) : '') + '</div>';
      if (operatedBy || f.aircraft) {
        html += '<div class="booking-sub">' + escapeHtml([operatedBy ? ('Operated by ' + operatedBy) : '', f.aircraft].filter(Boolean).join(' · ')) + '</div>';
      }
      html += '</div>';
      html += '<span class="pill ' + statusPillClass(status) + '">' + escapeHtml(status) + '</span>';
      html += '</div>';

      html += '<div class="flight-strip">';
      html += '<div class="flight-leg"><div class="flight-code">' + escapeHtml(depCode) + '</div><div class="flight-time">' + escapeHtml(depTime || '—') + '</div></div>';
      html += '<div class="flight-arrow">✈️' + (duration ? ('<br/><span class="small">' + escapeHtml(duration) + '</span>') : '') + '</div>';
      html += '<div class="flight-leg is-arr"><div class="flight-code">' + escapeHtml(arrCode) + '</div><div class="flight-time">' + escapeHtml(arrTime || '—') + '</div></div>';
      html += '</div>';

      if (kvItems.length) {
        html += '<div class="booking-kv">' + kvItems.join('') + '</div>';
      }

      html += formatMealBlock(f);

      if (f.notes || f.note) {
        html += '<div class="small muted" style="white-space:pre-line;">' + escapeHtml(f.notes || f.note) + '</div>';
      }

      html += '</article>';
    }
    html += '</div>';
    return html;
  }

  function renderRailSection(rail) {
    let html = '<div class="section-title"><span>🚄 Rail &amp; Bus (' + rail.length + ')</span></div>';
    if (!rail.length) {
      return html + '<div class="card card-pad muted small">No rail or bus bookings recorded in vault.</div>';
    }

    html += '<div class="card-grid">';
    for (let i = 0; i < rail.length; i += 1) {
      const r = rail[i] || {};
      const title = r.name || r.title || r.service || r.train || ('Transit #' + (i + 1));
      const route = r.route || [r.from || r.origin, r.to || r.destination].filter(Boolean).join(' → ');
      const status = r.status || 'Planned';

      const kvItems = [];
      if (r.date) kvItems.push('<span>📅 <strong>' + escapeHtml(r.date) + '</strong></span>');
      if (r.time || r.depTime || r.times) {
        const t = r.time || r.times || [r.depTime, r.arrTime].filter(Boolean).join(' – ');
        kvItems.push('<span>🕒 <strong class="num">' + escapeHtml(t) + '</strong></span>');
      }
      if (r.bookingRef || r.ref || r.confirmation) {
        kvItems.push('<span>🔖 Ref: <strong class="mono">' + escapeHtml(r.bookingRef || r.ref || r.confirmation) + '</strong></span>');
      }
      if (r.seats || r.seat || r.car) {
        kvItems.push('<span>💺 ' + escapeHtml([r.car ? ('Car ' + r.car) : '', r.seats || r.seat].filter(Boolean).join(', ')) + '</span>');
      }
      if (r.operator || r.company) {
        kvItems.push('<span>🏢 ' + escapeHtml(r.operator || r.company) + '</span>');
      }
      if (r.cost || r.price) {
        kvItems.push('<span>💴 ' + escapeHtml(r.cost || r.price) + '</span>');
      }

      html += '<article class="booking-card">';
      html += '<div class="booking-head">';
      html += '<div>';
      html += '<div class="booking-title">' + escapeHtml(title) + '</div>';
      if (route) html += '<div class="booking-sub">' + escapeHtml(route) + '</div>';
      html += '</div>';
      html += '<span class="pill ' + statusPillClass(status) + '">' + escapeHtml(status) + '</span>';
      html += '</div>';

      if (kvItems.length) {
        html += '<div class="booking-kv">' + kvItems.join('') + '</div>';
      }

      if (r.notes || r.note || r.details) {
        html += '<div class="small muted" style="white-space:pre-line;">' + escapeHtml(r.notes || r.note || r.details) + '</div>';
      }

      if (r.url || r.bookingUrl) {
        html += '<div class="booking-actions">';
        html += '<a class="btn btn-secondary btn-xs" href="' + escapeHtml(r.url || r.bookingUrl) + '" target="_blank" rel="noopener noreferrer">🔗 Booking / Info</a>';
        html += '</div>';
      }

      html += '</article>';
    }
    html += '</div>';
    return html;
  }

  function renderHotelsSection(hotels) {
    let html = '<div class="section-title"><span>🏨 Confirmed Hotels &amp; Ryokan (' + hotels.length + ')</span></div>';
    if (!hotels.length) {
      return html + '<div class="card card-pad muted small">No hotel stays recorded in vault.</div>';
    }

    html += '<div class="card-grid">';
    for (let i = 0; i < hotels.length; i += 1) {
      const h = hotels[i] || {};
      const name = h.name || h.title || ('Hotel #' + (i + 1));
      const nameJp = h.nameJp || h.jpName || '';
      const status = h.status || (h.confirmed === false ? 'Pending' : 'Confirmed');
      const dates = h.dates || h.nightsLabel || [h.checkIn || h.checkin, h.checkOut || h.checkout].filter(Boolean).join(' → ');
      const nights = h.nights != null ? (h.nights + ' night' + (Number(h.nights) === 1 ? '' : 's')) : '';
      const hasExactLink = Boolean(getCustomHotelLink(h));
      const addrEn = h.addressEn || h.address || '';

      const kvItems = [];
      if (dates) kvItems.push('<span>📅 <strong>' + escapeHtml(dates) + '</strong>' + (nights ? (' (' + escapeHtml(nights) + ')') : '') + '</span>');
      if (h.city || h.area) kvItems.push('<span>📍 ' + escapeHtml(h.city || h.area) + '</span>');
      if (h.room || h.roomType) kvItems.push('<span>🛏️ ' + escapeHtml(h.room || h.roomType) + '</span>');
      if (h.inclusions || h.meals || h.breakfast) kvItems.push('<span>🍳 ' + escapeHtml(h.inclusions || h.meals || h.breakfast) + '</span>');
      if (h.price) kvItems.push('<span>💴 <strong>' + escapeHtml(h.price) + '</strong>' + (h.payStatus ? (' (' + escapeHtml(h.payStatus) + ')') : '') + '</span>');
      if (h.checkInTime || h.checkOutTime) {
        kvItems.push('<span>🕒 ' + escapeHtml([h.checkInTime ? ('In ' + h.checkInTime) : '', h.checkOutTime ? ('Out ' + h.checkOutTime) : ''].filter(Boolean).join(' / ')) + '</span>');
      }
      if (h.bookingRef || h.confirmation || h.ref) {
        const refText = [h.bookingRef || h.confirmation || h.ref, h.extraRef].filter(Boolean).join(' / ');
        kvItems.push('<span>🔖 Ref: <strong class="mono">' + escapeHtml(refText) + '</strong></span>');
      }
      if (h.phone || h.tel) {
        kvItems.push('<span>📞 <a href="tel:' + escapeHtml(h.phone || h.tel) + '">' + escapeHtml(h.phone || h.tel) + '</a></span>');
      }
      if (h.cancel || h.cancellation || h.refundable) {
        kvItems.push('<span>🔄 ' + escapeHtml(h.cancel || h.cancellation || (h.refundable === true ? 'Refundable' : h.refundable)) + '</span>');
      }

      html += '<article class="booking-card">';
      html += '<div class="booking-head">';
      html += '<div>';
      html += '<div class="booking-title">' + escapeHtml(name) + '</div>';
      if (nameJp) html += '<div class="booking-sub">' + escapeHtml(nameJp) + '</div>';
      html += '</div>';
      html += '<span class="pill ' + statusPillClass(status) + '">' + escapeHtml(status) + '</span>';
      html += '</div>';

      if (kvItems.length) {
        html += '<div class="booking-kv">' + kvItems.join('') + '</div>';
      }

      if (addrEn) {
        html += '<div class="small muted">' + escapeHtml(addrEn) + '</div>';
      }

      if (h.dietary) {
        html += '<div class="stop-callout is-allergy">🍽️ <strong>Dietary / Allergy:</strong> ' + escapeHtml(h.dietary) + '</div>';
      }

      if (h.takkyubin || h.luggageNote) {
        html += '<div class="stop-callout is-tip">🧳 <strong>Luggage:</strong> ' + escapeHtml(h.takkyubin || h.luggageNote) + '</div>';
      }

      if (h.notes || h.note) {
        html += '<div class="small muted" style="white-space:pre-line;">' + escapeHtml(h.notes || h.note) + '</div>';
      }

      html += '<div class="booking-actions">';
      html += '<button type="button" class="btn btn-primary btn-xs" data-action="taxi-card" data-hotel-idx="' + i + '">🚕 Taxi Card</button>';
      html += '<a class="btn btn-soft btn-xs" href="' + escapeHtml(buildHotelMapUrl(h)) + '" target="_blank" rel="noopener noreferrer">🗺️ Map' + (hasExactLink ? ' ✓' : '') + '</a>';
      html += '<a class="btn btn-secondary btn-xs" href="' + escapeHtml(buildHotelTransitUrl(h)) + '" target="_blank" rel="noopener noreferrer">🚇 Transit</a>';
      html += '<button type="button" class="btn btn-secondary btn-xs" data-action="set-hotel-link" data-hotel-idx="' + i + '">🔗 Set Exact Link</button>';
      html += '</div>';

      html += '</article>';
    }
    html += '</div>';
    return html;
  }

  function renderGuidelineList(items) {
    if (!items || !items.length) return '';
    return '<ul style="display:flex;flex-direction:column;gap:6px;font-size:0.84rem;color:var(--ink-secondary);">' +
      items.map(function (it) {
        if (typeof it === 'string') return '<li>' + escapeHtml(it) + '</li>';
        const heading = it.title || it.label || it.heading || '';
        const text = it.text || it.detail || it.description || it.note || '';
        return '<li>' + (heading ? ('<strong>' + escapeHtml(heading) + ':</strong> ') : '') + escapeHtml(text) + '</li>';
      }).join('') +
    '</ul>';
  }

  function renderInsuranceAndGuidelines(insurance, guidelines) {
    let html = '<div class="section-title"><span>🛡️ Insurance, Pregnancy &amp; Winter Guidelines</span></div>';
    html += '<div class="card-grid">';

    /* Insurance Card */
    html += '<article class="booking-card is-insurance">';
    html += '<div class="booking-head">';
    html += '<div>';
    html += '<div class="booking-title">🛡️ ' + escapeHtml((insurance && (insurance.provider || insurance.name || insurance.plan)) || 'Travel Insurance') + '</div>';
    if (insurance && insurance.plan && insurance.provider) {
      html += '<div class="booking-sub">' + escapeHtml(insurance.plan) + '</div>';
    }
    html += '</div>';
    html += '<span class="pill ' + statusPillClass((insurance && insurance.status) || 'Confirmed') + '">' + escapeHtml((insurance && insurance.status) || 'Active') + '</span>';
    html += '</div>';

    if (insurance) {
      const kv = [];
      if (insurance.policyNumber || insurance.policyNo || insurance.ref) {
        kv.push('<span>🔖 Policy: <strong class="mono">' + escapeHtml(insurance.policyNumber || insurance.policyNo || insurance.ref) + '</strong></span>');
      }
      if (insurance.dates || insurance.coverageDates) {
        kv.push('<span>📅 ' + escapeHtml(insurance.dates || insurance.coverageDates) + '</span>');
      }
      if (insurance.emergencyPhone || insurance.assistancePhone || insurance.phone || insurance.tel) {
        const ph = insurance.emergencyPhone || insurance.assistancePhone || insurance.phone || insurance.tel;
        kv.push('<span>🚨 24/7 Assist: <a href="tel:' + escapeHtml(ph) + '"><strong>' + escapeHtml(ph) + '</strong></a></span>');
      }
      if (insurance.excess != null) {
        kv.push('<span>💳 Excess: ' + escapeHtml(insurance.excess) + '</span>');
      }
      if (kv.length) html += '<div class="booking-kv">' + kv.join('') + '</div>';

      if (insurance.pregnancyCoverage || insurance.pregnancyNote) {
        html += '<div class="stop-callout">🤰 <strong>Pregnancy cover:</strong> ' + escapeHtml(insurance.pregnancyCoverage || insurance.pregnancyNote) + '</div>';
      }

      if (Array.isArray(insurance.highlights) && insurance.highlights.length) {
        html += renderGuidelineList(insurance.highlights);
      }

      if (insurance.notes || insurance.note) {
        html += '<div class="small muted" style="white-space:pre-line;">' + escapeHtml(insurance.notes || insurance.note) + '</div>';
      }

      if (insurance.url || insurance.claimsUrl) {
        html += '<div class="booking-actions">';
        html += '<a class="btn btn-secondary btn-xs" href="' + escapeHtml(insurance.url || insurance.claimsUrl) + '" target="_blank" rel="noopener noreferrer">🔗 Policy / Claims Portal</a>';
        html += '</div>';
      }
    } else {
      html += '<div class="small muted">No insurance record loaded in vault.</div>';
    }
    html += '</article>';

    /* Pregnancy Guidelines Card */
    html += '<article class="booking-card is-pregnancy">';
    html += '<div class="booking-head">';
    html += '<div class="booking-title">🤰 Pregnancy &amp; Babymoon Guidelines</div>';
    html += '<span class="pill pill-blush">Health &amp; Comfort</span>';
    html += '</div>';
    if (guidelines.pregnancy.length) {
      html += renderGuidelineList(guidelines.pregnancy);
    } else {
      html += '<div class="small muted">No pregnancy guidelines loaded in vault.</div>';
    }
    html += '</article>';

    /* Winter Guidelines Card */
    html += '<article class="booking-card is-winter">';
    html += '<div class="booking-head">';
    html += '<div class="booking-title">❄️ Winter Japan Guidelines</div>';
    html += '<span class="pill pill-sky">Snow &amp; Cold</span>';
    html += '</div>';
    if (guidelines.winter.length) {
      html += renderGuidelineList(guidelines.winter);
    } else {
      html += '<div class="small muted">No winter guidelines loaded in vault.</div>';
    }
    html += '</article>';

    if (guidelines.general.length) {
      html += '<article class="booking-card">';
      html += '<div class="booking-head">';
      html += '<div class="booking-title">📋 General Trip Guidelines</div>';
      html += '<span class="pill pill-indigo">Reference</span>';
      html += '</div>';
      html += renderGuidelineList(guidelines.general);
      html += '</article>';
    }

    html += '</div>';
    return html;
  }

  /* ------------------------------------------------------------------------
     Modals: Full-Screen Large-Font JP Taxi Card & Set Exact Link
     ------------------------------------------------------------------------ */
  function openTaxiCardModal(hotelIdx) {
    const hotels = getHotels(getState());
    const h = hotels[hotelIdx];
    if (!h || !global.App || typeof global.App.openModal !== 'function') return;

    const jpName = h.nameJp || h.jpName || h.name || 'ホテル';
    const jpAddr = h.addressJp || h.jpAddress || h.addressEn || h.address || '';
    const enAddr = h.addressEn || h.address || '';
    const phone = h.phone || h.tel || '';
    const driverNote = h.taxiNoteJp || h.driverNoteJp || 'こちらのホテルまでお願いします。';
    const copyPayload = [jpName, jpAddr, phone ? ('TEL: ' + phone) : ''].filter(Boolean).join('\n');

    const bodyHtml =
      '<div class="taxi-card">' +
        '<div class="taxi-label">運転手さんへ (Please take us to this hotel)</div>' +
        '<div class="taxi-jp">' + escapeHtml(jpName) + '</div>' +
        (jpAddr ? ('<div class="taxi-addr">〒 ' + escapeHtml(jpAddr) + '</div>') : '') +
        (phone ? ('<div class="taxi-addr mono">📞 ' + escapeHtml(phone) + '</div>') : '') +
        '<div class="taxi-en">' +
          '<div><strong>JP Phrase:</strong> ' + escapeHtml(driverNote) + '</div>' +
          '<div style="margin-top:4px;"><strong>English:</strong> ' + escapeHtml(h.name || '') + (enAddr ? (' — ' + escapeHtml(enAddr)) : '') + '</div>' +
        '</div>' +
      '</div>';

    const headActionsHtml =
      '<button type="button" id="taxiFsToggleBtn" class="btn btn-secondary btn-xs">⛶ Exit Full Screen</button>';

    const footHtml =
      '<button type="button" id="taxiCopyBtn" class="btn btn-primary btn-sm">📋 Copy JP Address</button>' +
      '<a class="btn btn-soft btn-sm" href="' + escapeHtml(buildHotelMapUrl(h)) + '" target="_blank" rel="noopener noreferrer">🗺️ Open Map</a>' +
      (phone ? ('<a class="btn btn-secondary btn-sm" href="tel:' + escapeHtml(phone) + '">📞 Call Hotel</a>') : '') +
      '<button type="button" class="btn btn-secondary btn-sm" data-modal-close="1">Close</button>';

    global.App.openModal({
      title: '🚕 Taxi Card — ' + (h.name || 'Hotel'),
      fullScreen: true,
      headActionsHtml: headActionsHtml,
      bodyHtml: bodyHtml,
      footHtml: footHtml,
      onOpen: function () {
        const copyBtn = document.getElementById('taxiCopyBtn');
        if (copyBtn) {
          copyBtn.addEventListener('click', function () {
            copyText(copyPayload, 'Japanese hotel address copied.');
          });
        }
        const fsBtn = document.getElementById('taxiFsToggleBtn');
        const dialog = document.getElementById('modalDialog');
        if (fsBtn && dialog) {
          fsBtn.addEventListener('click', function () {
            const isFs = dialog.classList.toggle('fs-mode');
            fsBtn.textContent = isFs ? '⛶ Exit Full Screen' : '⛶ Full Screen';
          });
        }
      }
    });
  }

  function openSetExactLinkModal(hotelIdx) {
    const st = getState();
    const hotels = getHotels(st);
    const h = hotels[hotelIdx];
    if (!h || !global.App || typeof global.App.openModal !== 'function') return;

    const currentUrl = getCustomHotelLink(h);
    const bodyHtml =
      '<form id="hotelLinkForm" class="form-grid" novalidate>' +
        '<div class="field">' +
          '<label class="field-label" for="hlUrlInput">Exact Google Maps Link for ' + escapeHtml(h.name || 'Hotel') + '</label>' +
          '<input id="hlUrlInput" class="input" type="url" placeholder="https://maps.app.goo.gl/..." value="' + escapeHtml(currentUrl) + '" />' +
          '<span class="field-hint">Paste a direct Google Maps share link to override automatic coordinate/address search. Leave blank to revert to automatic lookup.</span>' +
        '</div>' +
      '</form>';

    const footHtml =
      '<button type="button" class="btn btn-secondary btn-sm" data-modal-close="1">Cancel</button>' +
      '<button type="button" id="hlSaveBtn" class="btn btn-primary btn-sm">💾 Save Link</button>';

    global.App.openModal({
      title: '🔗 Set Exact Map Link',
      bodyHtml: bodyHtml,
      footHtml: footHtml,
      onOpen: function () {
        const input = document.getElementById('hlUrlInput');
        const saveBtn = document.getElementById('hlSaveBtn');
        if (input) input.focus();

        function save() {
          const val = input ? input.value.trim() : '';
          if (val && !/^https?:\/\//i.test(val)) {
            toast('Please enter a valid http:// or https:// URL.', 'warn');
            return;
          }
          const prevExact = h.exactLink;
          const prevMap = h.mapUrl;
          const hadCustomMap = Boolean(st && st.customMapLinks && typeof st.customMapLinks === 'object' && h.id);
          const prevCustomVal = hadCustomMap ? st.customMapLinks[h.id] : undefined;

          h.exactLink = val;
          if ('mapUrl' in h) h.mapUrl = val;
          if (hadCustomMap) {
            if (val) st.customMapLinks[h.id] = val;
            else delete st.customMapLinks[h.id];
          }

          if (!persistState()) {
            h.exactLink = prevExact;
            if ('mapUrl' in h) h.mapUrl = prevMap;
            if (hadCustomMap) {
              if (prevCustomVal !== undefined) st.customMapLinks[h.id] = prevCustomVal;
              else delete st.customMapLinks[h.id];
            }
            toast('Could not save link (storage quota exceeded).', 'error');
            return;
          }

          global.App.closeModal();
          render();
          toast(val ? 'Exact map link saved.' : 'Exact map link cleared.', 'success');
        }

        if (saveBtn) saveBtn.addEventListener('click', save);
        const form = document.getElementById('hotelLinkForm');
        if (form) {
          form.addEventListener('submit', function (e) {
            e.preventDefault();
            save();
          });
        }
      }
    });
  }

  /* ------------------------------------------------------------------------
     Main Render & Event Delegation
     ------------------------------------------------------------------------ */
  function render() {
    if (!rootEl) return;
    const st = getState();
    const flights = getFlights(st);
    const rail = getRail(st);
    const hotels = getHotels(st);
    const insurance = getInsurance(st);
    const guidelines = getGuidelines(st);

    const tabs = [
      { id: 'all', label: 'All' },
      { id: 'flights', label: '✈️ Flights (' + flights.length + ')' },
      { id: 'rail', label: '🚄 Rail & Bus (' + rail.length + ')' },
      { id: 'hotels', label: '🏨 Hotels (' + hotels.length + ')' },
      { id: 'safety', label: '🛡️ Insurance & Guides' }
    ];

    let html =
      '<div class="view-head">' +
        '<div>' +
          '<h2 class="view-title">Bookings &amp; Travel Vault</h2>' +
          '<p class="view-sub">Flights, rail/bus reservations, confirmed stays, Japanese taxi cards &amp; safety guides</p>' +
        '</div>' +
      '</div>';

    html += '<div class="subtabs" role="tablist" aria-label="Booking sections">';
    for (let i = 0; i < tabs.length; i += 1) {
      const t = tabs[i];
      const activeCls = ui.activeSection === t.id ? ' active' : '';
      html += '<button type="button" class="subtab-btn' + activeCls + '" data-action="switch-sec" data-sec="' + t.id + '" role="tab" aria-selected="' + (ui.activeSection === t.id ? 'true' : 'false') + '">' + t.label + '</button>';
    }
    html += '</div>';

    if (ui.activeSection === 'all' || ui.activeSection === 'flights') {
      html += renderFlightsSection(flights);
    }
    if (ui.activeSection === 'all' || ui.activeSection === 'rail') {
      html += renderRailSection(rail);
    }
    if (ui.activeSection === 'all' || ui.activeSection === 'hotels') {
      html += renderHotelsSection(hotels);
    }
    if (ui.activeSection === 'all' || ui.activeSection === 'safety') {
      html += renderInsuranceAndGuidelines(insurance, guidelines);
    }

    rootEl.innerHTML = html;
  }

  function init() {
    rootEl = document.getElementById('bookingsRoot');
    if (!rootEl) return;

    if (!ui.initialized) {
      ui.initialized = true;
      rootEl.addEventListener('click', function (e) {
        const btn = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
        if (!btn) return;
        const action = btn.getAttribute('data-action');
        if (action === 'switch-sec') {
          ui.activeSection = btn.getAttribute('data-sec') || 'all';
          render();
        } else if (action === 'taxi-card') {
          openTaxiCardModal(Number(btn.getAttribute('data-hotel-idx')));
        } else if (action === 'set-hotel-link') {
          openSetExactLinkModal(Number(btn.getAttribute('data-hotel-idx')));
        }
      });
    }

    render();
  }

  global.UIBookings = {
    init: init,
    render: render,
    openTaxiCardModal: openTaxiCardModal,
    openSetExactLinkModal: openSetExactLinkModal
  };
})(window);

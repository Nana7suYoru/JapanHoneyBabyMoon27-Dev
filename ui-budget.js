/* ==========================================================================
   Japan 2027 — ui-budget.js
   Dynamic KPIs, editable FX rate (1 AUD = 104 JPY default), color-coded
   status pills, Mark Paid toggle, inline Edit, + Add Fee / Tax sub-items,
   and On-Trip Expense Logger with Edit & Delete.
   Zero hardcoded trip data — all records read dynamically from state.
   ========================================================================== */

(function (global) {
  'use strict';

  const DEFAULT_FX_RATE = 104;
  const EXPENSE_CATEGORIES = [
    'Food & Cafes',
    'Transit & IC',
    'Shopping & Gacha',
    'Tickets & Entry',
    'Luggage & Lockers',
    'Hotel / Tax',
    'Pharmacy & Health',
    'Other'
  ];

  const STATUS_OPTIONS = ['Paid', 'Pending', 'Partial', 'Confirmed', 'Included', 'Optional'];

  const ui = {
    initialized: false,
    filterStatus: 'all', /* 'all' | 'paid' | 'unpaid' */
    searchQuery: '',
    editingBudgetId: null,
    addingFeeForId: null,
    addingBudgetRow: false,
    editingExpenseId: null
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

  function makeId(prefix) {
    if (global.App && typeof global.App.uid === 'function') {
      return global.App.uid(prefix || 'b');
    }
    return (prefix || 'b') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  }

  /* ------------------------------------------------------------------------
     State Normalization & Currency Helpers
     ------------------------------------------------------------------------ */
  function getFxRate(st) {
    if (!st) return DEFAULT_FX_RATE;
    const raw =
      st.fxRate != null
        ? st.fxRate
        : st.fx && st.fx.audToJpy != null
          ? st.fx.audToJpy
          : st.settings && st.settings.fxRate != null
            ? st.settings.fxRate
            : DEFAULT_FX_RATE;
    const num = Number(raw);
    return Number.isFinite(num) && num > 0 ? num : DEFAULT_FX_RATE;
  }

  function setFxRate(st, val) {
    if (!st) return;
    st.fxRate = val;
    if (st.fx && typeof st.fx === 'object') st.fx.audToJpy = val;
    if (st.settings && typeof st.settings === 'object') st.settings.fxRate = val;
  }

  function getBudgetList(st) {
    if (!st) return [];
    if (Array.isArray(st.budget)) return st.budget;
    if (Array.isArray(st.budgetItems)) {
      st.budget = st.budgetItems;
      return st.budget;
    }
    st.budget = [];
    return st.budget;
  }

  function getExpensesList(st) {
    if (!st) return [];
    if (Array.isArray(st.expenses)) return st.expenses;
    if (Array.isArray(st.onTripExpenses)) {
      st.expenses = st.onTripExpenses;
      return st.expenses;
    }
    st.expenses = [];
    return st.expenses;
  }

  function ensureItemId(item, prefix, idx) {
    if (!item) return prefix + '-' + idx;
    if (item.id != null && String(item.id).trim()) return String(item.id);
    item.id = makeId(prefix);
    return item.id;
  }

  function getItemFees(item) {
    if (!item || typeof item !== 'object') return [];
    if (Array.isArray(item.fees)) return item.fees;
    if (Array.isArray(item.subItems)) {
      item.fees = item.subItems;
      return item.fees;
    }
    return [];
  }

  function parseNumeric(val) {
    if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
    if (typeof val === 'string') {
      const cleaned = val.replace(/[^0-9.-]/g, '');
      const n = Number(cleaned);
      return Number.isFinite(n) ? n : 0;
    }
    return 0;
  }

  function getEntryCurrency(entry) {
    const c = String((entry && entry.currency) || '').toUpperCase();
    if (c === 'AUD') return 'AUD';
    if (c === 'JPY') return 'JPY';
    if (entry && entry.aud != null && entry.jpy == null && entry.amountJpy == null && entry.amount == null) {
      return 'AUD';
    }
    return 'JPY';
  }

  function getEntryRawAmount(entry) {
    if (!entry || typeof entry !== 'object') return 0;
    const cur = getEntryCurrency(entry);
    if (cur === 'AUD') {
      if (entry.amount != null) return parseNumeric(entry.amount);
      if (entry.aud != null) return parseNumeric(entry.aud);
      if (entry.cost != null) return parseNumeric(entry.cost);
      return 0;
    }
    if (entry.jpy != null) return parseNumeric(entry.jpy);
    if (entry.amountJpy != null) return parseNumeric(entry.amountJpy);
    if (entry.amount != null) return parseNumeric(entry.amount);
    if (entry.cost != null) return parseNumeric(entry.cost);
    return 0;
  }

  function toJpy(amount, currency, fx) {
    const n = parseNumeric(amount);
    return String(currency || 'JPY').toUpperCase() === 'AUD' ? Math.round(n * fx) : Math.round(n);
  }

  function entryToJpy(entry, fx) {
    return toJpy(getEntryRawAmount(entry), getEntryCurrency(entry), fx);
  }

  function isEntryPaid(entry) {
    if (!entry || typeof entry !== 'object') return false;
    if (typeof entry.paid === 'boolean') return entry.paid;
    const s = String(entry.status || '').toLowerCase();
    return s === 'paid' || s === 'included' || s === 'settled' || s === 'done';
  }

  function getItemStatusLabel(item) {
    if (item && item.status) return String(item.status);
    return isEntryPaid(item) ? 'Paid' : 'Pending';
  }

  function statusPillClass(status, paid) {
    const s = String(status || '').toLowerCase();
    if (s.includes('paid') || s.includes('included') || s.includes('confirm') || s.includes('settled') || paid) {
      return 'status-paid';
    }
    if (s.includes('partial')) return 'status-partial';
    if (s.includes('pend') || s.includes('due') || s.includes('pay at') || s.includes('hold')) {
      return 'status-pending';
    }
    if (s.includes('opt') || s.includes('est') || s.includes('info')) return 'status-optional';
    if (s.includes('cancel') || s.includes('overdue') || s.includes('urgent')) return 'status-urgent';
    return 'pill-gray';
  }

  function fmtJpy(n) {
    const v = Math.round(Number(n) || 0);
    return '¥' + v.toLocaleString('en-US');
  }

  function fmtAud(jpy, fx, decimals) {
    const aud = (Number(jpy) || 0) / (fx || DEFAULT_FX_RATE);
    const d = decimals != null ? decimals : 0;
    return 'A$' + aud.toLocaleString('en-AU', {
      minimumFractionDigits: d,
      maximumFractionDigits: d
    });
  }

  function todayIso() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  /* ------------------------------------------------------------------------
     Totals Computation
     ------------------------------------------------------------------------ */
  function computeTotals(st, fx) {
    const budget = getBudgetList(st);
    const expenses = getExpensesList(st);

    let trackedTotalJpy = 0;
    let paidJpy = 0;
    let remainingJpy = 0;
    let feeTotalJpy = 0;
    let paidCount = 0;

    for (let i = 0; i < budget.length; i += 1) {
      const item = budget[i];
      if (!item) continue;
      const baseJpy = entryToJpy(item, fx);
      const itemPaid = isEntryPaid(item);
      trackedTotalJpy += baseJpy;
      if (itemPaid) {
        paidJpy += baseJpy;
        paidCount += 1;
      } else {
        remainingJpy += baseJpy;
      }

      const fees = getItemFees(item);
      for (let j = 0; j < fees.length; j += 1) {
        const fee = fees[j];
        if (!fee) continue;
        const fJpy = entryToJpy(fee, fx);
        feeTotalJpy += fJpy;
        trackedTotalJpy += fJpy;
        if (isEntryPaid(fee)) {
          paidJpy += fJpy;
        } else {
          remainingJpy += fJpy;
        }
      }
    }

    let onTripJpy = 0;
    for (let i = 0; i < expenses.length; i += 1) {
      if (!expenses[i]) continue;
      onTripJpy += entryToJpy(expenses[i], fx);
    }

    const paidPct = trackedTotalJpy > 0 ? Math.min(100, Math.round((paidJpy / trackedTotalJpy) * 100)) : 0;

    return {
      trackedTotalJpy: trackedTotalJpy,
      paidJpy: paidJpy,
      remainingJpy: remainingJpy,
      feeTotalJpy: feeTotalJpy,
      onTripJpy: onTripJpy,
      grandTotalJpy: trackedTotalJpy + onTripJpy,
      paidCount: paidCount,
      itemCount: budget.length,
      expenseCount: expenses.length,
      paidPct: paidPct
    };
  }

  /* ------------------------------------------------------------------------
     Render Helpers (Dynamic Sections Split from FX Bar so typing stays smooth)
     ------------------------------------------------------------------------ */
  function renderKpisHtml(totals, fx) {
    const pctClass = totals.paidPct >= 80 ? 'is-ok' : totals.paidPct >= 40 ? '' : 'is-warn';
    return (
      '<div class="kpi-grid">' +
        '<div class="kpi-card is-accent">' +
          '<div class="kpi-label">Tracked Budget</div>' +
          '<div class="kpi-value">' + fmtJpy(totals.trackedTotalJpy) + '</div>' +
          '<div class="kpi-sub">' + fmtAud(totals.trackedTotalJpy, fx, 0) + ' · ' + totals.itemCount + ' items' + (totals.feeTotalJpy ? (' (+fees)') : '') + '</div>' +
        '</div>' +
        '<div class="kpi-card is-ok">' +
          '<div class="kpi-label">Paid / Settled</div>' +
          '<div class="kpi-value">' + fmtJpy(totals.paidJpy) + '</div>' +
          '<div class="kpi-sub">' + fmtAud(totals.paidJpy, fx, 0) + ' · ' + totals.paidPct + '% paid</div>' +
          '<div class="progress-track"><div class="progress-fill ' + pctClass + '" style="width:' + totals.paidPct + '%;"></div></div>' +
        '</div>' +
        '<div class="kpi-card is-warn">' +
          '<div class="kpi-label">Remaining Due</div>' +
          '<div class="kpi-value">' + fmtJpy(totals.remainingJpy) + '</div>' +
          '<div class="kpi-sub">' + fmtAud(totals.remainingJpy, fx, 0) + ' · ' + Math.max(0, totals.itemCount - totals.paidCount) + ' unpaid</div>' +
        '</div>' +
        '<div class="kpi-card">' +
          '<div class="kpi-label">On-Trip Spend</div>' +
          '<div class="kpi-value">' + fmtJpy(totals.onTripJpy) + '</div>' +
          '<div class="kpi-sub">' + fmtAud(totals.onTripJpy, fx, 0) + ' · Grand: ' + fmtJpy(totals.grandTotalJpy) + '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function renderBudgetTableHtml(st, fx) {
    const budget = getBudgetList(st);
    const q = ui.searchQuery.trim().toLowerCase();

    const filtered = [];
    for (let i = 0; i < budget.length; i += 1) {
      const item = budget[i];
      if (!item) continue;
      const id = ensureItemId(item, 'bi', i);
      const paid = isEntryPaid(item);

      if (ui.filterStatus === 'paid' && !paid) continue;
      if (ui.filterStatus === 'unpaid' && paid) continue;

      if (q) {
        const hay = [
          item.title || item.name || item.item || '',
          item.category || '',
          item.status || '',
          item.notes || item.note || ''
        ].join(' ').toLowerCase();
        if (!hay.includes(q)) continue;
      }

      filtered.push({ item: item, id: id, index: i });
    }

    let rowsHtml = '';

    if (ui.addingBudgetRow) {
      rowsHtml += renderBudgetEditorRow(null, true);
    }

    if (!filtered.length && !ui.addingBudgetRow) {
      rowsHtml += '<tr><td colspan="6" class="muted" style="text-align:center;padding:18px;">No matching budget items.</td></tr>';
    }

    for (let i = 0; i < filtered.length; i += 1) {
      const entry = filtered[i];
      const item = entry.item;
      const id = entry.id;

      if (ui.editingBudgetId === id) {
        rowsHtml += renderBudgetEditorRow(item, false);
      } else {
        const title = item.title || item.name || item.item || ('Item #' + (entry.index + 1));
        const category = item.category || 'General';
        const status = getItemStatusLabel(item);
        const paid = isEntryPaid(item);
        const baseJpy = entryToJpy(item, fx);
        const fees = getItemFees(item);
        const feesJpy = fees.reduce(function (acc, f) { return acc + entryToJpy(f, fx); }, 0);
        const combinedJpy = baseJpy + feesJpy;
        const rawCur = getEntryCurrency(item);
        const rawAmt = getEntryRawAmount(item);

        rowsHtml +=
          '<tr data-budget-id="' + escapeHtml(id) + '">' +
            '<td>' +
              '<div style="font-weight:700;color:var(--ink);">' + escapeHtml(title) + '</div>' +
              '<div class="small muted">' + escapeHtml(category) + (item.dueDate ? (' · Due ' + escapeHtml(item.dueDate)) : '') + '</div>' +
              (item.notes || item.note ? ('<div class="small muted" style="margin-top:2px;">' + escapeHtml(item.notes || item.note) + '</div>') : '') +
            '</td>' +
            '<td class="nowrap">' +
              '<span class="pill ' + statusPillClass(status, paid) + '">' + escapeHtml(status) + '</span>' +
            '</td>' +
            '<td class="num-col">' +
              '<div style="font-weight:700;">' + fmtJpy(combinedJpy) + '</div>' +
              (feesJpy > 0 ? ('<div class="small muted">Base ' + fmtJpy(baseJpy) + '</div>') : '') +
              (rawCur === 'AUD' ? ('<div class="small muted">Orig A$' + rawAmt.toLocaleString('en-AU') + '</div>') : '') +
            '</td>' +
            '<td class="num-col muted">' + fmtAud(combinedJpy, fx, 0) + '</td>' +
            '<td class="nowrap">' +
              '<button type="button" class="btn ' + (paid ? 'btn-secondary' : 'btn-success') + ' btn-xs" data-action="toggle-paid" data-id="' + escapeHtml(id) + '">' +
                (paid ? '↩️ Unpaid' : '✅ Mark Paid') +
              '</button>' +
            '</td>' +
            '<td class="nowrap">' +
              '<div class="row" style="gap:4px;">' +
                '<button type="button" class="btn btn-secondary btn-xs" data-action="edit-budget" data-id="' + escapeHtml(id) + '" title="Inline edit">✏️ Edit</button>' +
                '<button type="button" class="btn btn-soft btn-xs" data-action="open-add-fee" data-id="' + escapeHtml(id) + '" title="Add fee or tax sub-item">+ Fee</button>' +
              '</div>' +
            '</td>' +
          '</tr>';
      }

      /* Render existing fee / tax sub-items */
      const fees = getItemFees(item);
      for (let j = 0; j < fees.length; j += 1) {
        const fee = fees[j];
        if (!fee) continue;
        const feeId = ensureItemId(fee, 'fee', j);
        const fPaid = isEntryPaid(fee);
        const fJpy = entryToJpy(fee, fx);
        const fLabel = fee.name || fee.title || 'Fee / Tax';

        rowsHtml +=
          '<tr class="tr-fee">' +
            '<td>↳ <strong>' + escapeHtml(fLabel) + '</strong>' + (fee.notes ? (' <span class="muted">· ' + escapeHtml(fee.notes) + '</span>') : '') + '</td>' +
            '<td class="nowrap"><span class="pill ' + (fPaid ? 'status-paid' : 'status-pending') + '">' + (fPaid ? 'Paid' : 'Due') + '</span></td>' +
            '<td class="num-col">' + fmtJpy(fJpy) + '</td>' +
            '<td class="num-col muted">' + fmtAud(fJpy, fx, 0) + '</td>' +
            '<td class="nowrap">' +
              '<button type="button" class="btn btn-secondary btn-xs" data-action="toggle-fee-paid" data-id="' + escapeHtml(id) + '" data-fee-id="' + escapeHtml(feeId) + '">' +
                (fPaid ? '↩️ Unpaid' : '✅ Paid') +
              '</button>' +
            '</td>' +
            '<td class="nowrap">' +
              '<button type="button" class="btn btn-danger-soft btn-xs" data-action="del-fee" data-id="' + escapeHtml(id) + '" data-fee-id="' + escapeHtml(feeId) + '" aria-label="Delete fee">🗑️</button>' +
            '</td>' +
          '</tr>';
      }

      /* Inline + Add Fee / Tax row */
      if (ui.addingFeeForId === id) {
        rowsHtml +=
          '<tr class="tr-fee">' +
            '<td colspan="6">' +
              '<form class="row-wrap" data-form="add-fee" data-id="' + escapeHtml(id) + '" novalidate>' +
                '<input class="input" name="feeName" type="text" placeholder="Fee / Tax (e.g. Onsen tax, Accommodation tax)" required style="flex:2 1 180px;min-height:34px;" />' +
                '<input class="input num" name="feeAmount" type="number" step="any" min="0" placeholder="Amount" required style="flex:1 1 95px;min-height:34px;" />' +
                '<select class="select" name="feeCurrency" style="width:82px;min-height:34px;">' +
                  '<option value="JPY">JPY</option>' +
                  '<option value="AUD">AUD</option>' +
                '</select>' +
                '<label class="check-row small"><input type="checkbox" name="feePaid" /><span>Paid</span></label>' +
                '<button type="submit" class="btn btn-primary btn-xs">💾 Add</button>' +
                '<button type="button" class="btn btn-secondary btn-xs" data-action="cancel-add-fee">Cancel</button>' +
              '</form>' +
            '</td>' +
          '</tr>';
      }
    }

    return (
      '<div class="table-wrap">' +
        '<table class="data-table">' +
          '<thead>' +
            '<tr>' +
              '<th>Item</th>' +
              '<th>Status</th>' +
              '<th class="num-col">JPY</th>' +
              '<th class="num-col">AUD</th>' +
              '<th>Payment</th>' +
              '<th>Actions</th>' +
            '</tr>' +
          '</thead>' +
          '<tbody>' + rowsHtml + '</tbody>' +
        '</table>' +
      '</div>'
    );
  }

  function renderBudgetEditorRow(item, isNew) {
    const id = item ? item.id : 'new';
    const title = item ? (item.title || item.name || item.item || '') : '';
    const category = item ? (item.category || '') : '';
    const cur = item ? getEntryCurrency(item) : 'JPY';
    const amt = item ? getEntryRawAmount(item) : '';
    const status = item ? getItemStatusLabel(item) : 'Pending';
    const notes = item ? (item.notes || item.note || '') : '';

    const statusOpts = STATUS_OPTIONS.map(function (s) {
      return '<option value="' + s + '"' + (status.toLowerCase() === s.toLowerCase() ? ' selected' : '') + '>' + s + '</option>';
    }).join('');

    return (
      '<tr style="background:var(--indigo-soft);">' +
        '<td colspan="6">' +
          '<form class="form-grid" data-form="save-budget" data-id="' + escapeHtml(id) + '" data-is-new="' + (isNew ? '1' : '0') + '" novalidate>' +
            '<div class="form-grid form-grid-2">' +
              '<div class="field">' +
                '<label class="field-label">Item Name *</label>' +
                '<input class="input" name="title" type="text" required placeholder="e.g. Nagasaki Marriott Hotel" value="' + escapeHtml(title) + '" />' +
              '</div>' +
              '<div class="field">' +
                '<label class="field-label">Category</label>' +
                '<input class="input" name="category" type="text" placeholder="Hotel, Flight, Rail, Event…" value="' + escapeHtml(category) + '" />' +
              '</div>' +
            '</div>' +
            '<div class="form-row">' +
              '<div class="field">' +
                '<label class="field-label">Amount *</label>' +
                '<div class="row">' +
                  '<input class="input num" name="amount" type="number" step="any" min="0" required value="' + escapeHtml(amt) + '" />' +
                  '<select class="select" name="currency" style="width:92px;">' +
                    '<option value="JPY"' + (cur === 'JPY' ? ' selected' : '') + '>JPY</option>' +
                    '<option value="AUD"' + (cur === 'AUD' ? ' selected' : '') + '>AUD</option>' +
                  '</select>' +
                '</div>' +
              '</div>' +
              '<div class="field">' +
                '<label class="field-label">Status</label>' +
                '<select class="select" name="status">' + statusOpts + '</select>' +
              '</div>' +
            '</div>' +
            '<div class="field">' +
              '<label class="field-label">Notes</label>' +
              '<input class="input" name="notes" type="text" placeholder="Booking ref, payment card, refund deadline…" value="' + escapeHtml(notes) + '" />' +
            '</div>' +
            '<div class="row-wrap">' +
              '<button type="submit" class="btn btn-primary btn-sm">💾 ' + (isNew ? 'Add Item' : 'Save Changes') + '</button>' +
              '<button type="button" class="btn btn-secondary btn-sm" data-action="cancel-edit-budget">Cancel</button>' +
              (!isNew ? ('<button type="button" class="btn btn-danger-soft btn-sm" style="margin-left:auto;" data-action="del-budget" data-id="' + escapeHtml(id) + '">🗑️ Delete Item</button>') : '') +
            '</div>' +
          '</form>' +
        '</td>' +
      '</tr>'
    );
  }

  function renderExpensesHtml(st, fx) {
    const expenses = getExpensesList(st);
    let editingExp = null;
    if (ui.editingExpenseId) {
      editingExp = expenses.find(function (e, i) {
        return ensureItemId(e, 'exp', i) === ui.editingExpenseId;
      }) || null;
    }

    const catOptions = EXPENSE_CATEGORIES.map(function (c) {
      const sel = editingExp && editingExp.category === c ? ' selected' : '';
      return '<option value="' + escapeHtml(c) + '"' + sel + '>' + escapeHtml(c) + '</option>';
    }).join('');

    const expDate = editingExp && editingExp.date ? editingExp.date : todayIso();
    const expDesc = editingExp ? (editingExp.description || editingExp.title || '') : '';
    const expCur = editingExp ? getEntryCurrency(editingExp) : 'JPY';
    const expAmt = editingExp ? getEntryRawAmount(editingExp) : '';
    const expNote = editingExp ? (editingExp.notes || editingExp.note || '') : '';

    let expRows = '';
    if (!expenses.length) {
      expRows = '<tr><td colspan="5" class="muted" style="text-align:center;padding:16px;">No on-trip expenses logged yet.</td></tr>';
    } else {
      for (let i = expenses.length - 1; i >= 0; i -= 1) {
        const exp = expenses[i];
        if (!exp) continue;
        const id = ensureItemId(exp, 'exp', i);
        const jpy = entryToJpy(exp, fx);
        expRows +=
          '<tr>' +
            '<td class="nowrap small num">' + escapeHtml(exp.date || '—') + '</td>' +
            '<td>' +
              '<div style="font-weight:700;">' + escapeHtml(exp.description || exp.title || 'Expense') + '</div>' +
              '<div class="small muted">' + escapeHtml(exp.category || 'Other') + (exp.notes || exp.note ? (' · ' + escapeHtml(exp.notes || exp.note)) : '') + '</div>' +
            '</td>' +
            '<td class="num-col" style="font-weight:700;">' + fmtJpy(jpy) + '</td>' +
            '<td class="num-col muted">' + fmtAud(jpy, fx, 2) + '</td>' +
            '<td class="nowrap">' +
              '<div class="row" style="gap:4px;">' +
                '<button type="button" class="btn btn-secondary btn-xs" data-action="edit-expense" data-id="' + escapeHtml(id) + '">✏️ Edit</button>' +
                '<button type="button" class="btn btn-danger-soft btn-xs" data-action="del-expense" data-id="' + escapeHtml(id) + '" aria-label="Delete expense">🗑️</button>' +
              '</div>' +
            '</td>' +
          '</tr>';
      }
    }

    return (
      '<div class="section-title">' +
        '<span>🧾 On-Trip Expense Logger (' + expenses.length + ')</span>' +
      '</div>' +
      '<div class="card card-pad" style="margin-bottom:12px;">' +
        '<form id="expenseForm" class="form-grid" data-form="save-expense" novalidate>' +
          '<div class="form-grid form-grid-2">' +
            '<div class="field">' +
              '<label class="field-label" for="expDesc">Description *</label>' +
              '<input id="expDesc" class="input" name="description" type="text" required placeholder="e.g. Ramen dinner, Suica top-up, Souvenirs" value="' + escapeHtml(expDesc) + '" />' +
            '</div>' +
            '<div class="form-row">' +
              '<div class="field">' +
                '<label class="field-label" for="expDate">Date</label>' +
                '<input id="expDate" class="input" name="date" type="date" value="' + escapeHtml(expDate) + '" />' +
              '</div>' +
              '<div class="field">' +
                '<label class="field-label" for="expCat">Category</label>' +
                '<select id="expCat" class="select" name="category">' + catOptions + '</select>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<div class="form-grid form-grid-2">' +
            '<div class="field">' +
              '<label class="field-label" for="expAmount">Amount *</label>' +
              '<div class="row">' +
                '<input id="expAmount" class="input num" name="amount" type="number" step="any" min="0" required placeholder="e.g. 2400" value="' + escapeHtml(expAmt) + '" />' +
                '<select class="select" name="currency" style="width:92px;">' +
                  '<option value="JPY"' + (expCur === 'JPY' ? ' selected' : '') + '>JPY</option>' +
                  '<option value="AUD"' + (expCur === 'AUD' ? ' selected' : '') + '>AUD</option>' +
                '</select>' +
              '</div>' +
            '</div>' +
            '<div class="field">' +
              '<label class="field-label" for="expNotes">Note (optional)</label>' +
              '<input id="expNotes" class="input" name="notes" type="text" placeholder="Cash / Amex / location" value="' + escapeHtml(expNote) + '" />' +
            '</div>' +
          '</div>' +
          '<div class="row-wrap">' +
            '<button type="submit" class="btn btn-primary btn-sm">' + (editingExp ? '💾 Update Expense' : '+ Log Expense') + '</button>' +
            (editingExp ? '<button type="button" class="btn btn-secondary btn-sm" data-action="cancel-edit-expense">Cancel Edit</button>' : '') +
          '</div>' +
        '</form>' +
      '</div>' +
      '<div class="table-wrap">' +
        '<table class="data-table">' +
          '<thead>' +
            '<tr>' +
              '<th>Date</th>' +
              '<th>Expense</th>' +
              '<th class="num-col">JPY</th>' +
              '<th class="num-col">AUD</th>' +
              '<th>Actions</th>' +
            '</tr>' +
          '</thead>' +
          '<tbody>' + expRows + '</tbody>' +
        '</table>' +
      '</div>'
    );
  }

  /* ------------------------------------------------------------------------
     Main Render (Preserves FX input focus on live rate edits)
     ------------------------------------------------------------------------ */
  function renderDynamicSections() {
    const st = getState();
    const fx = getFxRate(st);
    const totals = computeTotals(st, fx);

    const kpiHost = document.getElementById('budgetKpiHost');
    const tableHost = document.getElementById('budgetTableHost');
    const expHost = document.getElementById('budgetExpenseHost');

    if (kpiHost) kpiHost.innerHTML = renderKpisHtml(totals, fx);
    if (tableHost) tableHost.innerHTML = renderBudgetTableHtml(st, fx);
    if (expHost) expHost.innerHTML = renderExpensesHtml(st, fx);
  }

  function render() {
    if (!rootEl) return;
    const st = getState();
    const fx = getFxRate(st);

    rootEl.innerHTML =
      '<div class="view-head">' +
        '<div>' +
          '<h2 class="view-title">Budget &amp; Expenses</h2>' +
          '<p class="view-sub">Live JPY/AUD tracking, payment status, fee sub-items &amp; on-trip spend</p>' +
        '</div>' +
        '<button type="button" class="btn btn-primary btn-sm" data-action="open-add-budget">+ Add Budget Item</button>' +
      '</div>' +

      '<div class="fx-bar">' +
        '<div class="fx-label">💱 Exchange Rate (Editable)</div>' +
        '<div class="fx-control">' +
          '<span class="small" style="font-weight:700;color:var(--indigo);">1 AUD =</span>' +
          '<input id="fxRateInput" class="fx-input" type="number" step="0.1" min="1" max="1000" value="' + escapeHtml(fx) + '" aria-label="JPY per 1 AUD" />' +
          '<span class="small" style="font-weight:700;color:var(--indigo);">JPY</span>' +
        '</div>' +
      '</div>' +

      '<div id="budgetKpiHost"></div>' +

      '<div class="filter-bar">' +
        '<div class="search-box">' +
          '<input id="budgetSearchInput" class="input" type="search" placeholder="Filter items, hotels, notes…" value="' + escapeHtml(ui.searchQuery) + '" />' +
        '</div>' +
        '<div class="filter-chips" role="group" aria-label="Filter by payment status">' +
          '<button type="button" class="filter-chip' + (ui.filterStatus === 'all' ? ' active' : '') + '" data-action="filter-status" data-status="all">All</button>' +
          '<button type="button" class="filter-chip' + (ui.filterStatus === 'unpaid' ? ' active' : '') + '" data-action="filter-status" data-status="unpaid">Unpaid / Due</button>' +
          '<button type="button" class="filter-chip' + (ui.filterStatus === 'paid' ? ' active' : '') + '" data-action="filter-status" data-status="paid">Paid</button>' +
        '</div>' +
      '</div>' +

      '<div id="budgetTableHost"></div>' +
      '<div id="budgetExpenseHost" style="margin-top:18px;"></div>';

    renderDynamicSections();
  }

  /* ------------------------------------------------------------------------
     Mutation Handlers (with rollback on saveState() failure)
     ------------------------------------------------------------------------ */
  function findBudgetItem(st, id) {
    const list = getBudgetList(st);
    for (let i = 0; i < list.length; i += 1) {
      if (ensureItemId(list[i], 'bi', i) === id) {
        return { list: list, item: list[i], index: i };
      }
    }
    return null;
  }

  function handleTogglePaid(id) {
    const st = getState();
    const found = findBudgetItem(st, id);
    if (!found) return;
    const item = found.item;
    const prevPaid = item.paid;
    const prevStatus = item.status;

    const nextPaid = !isEntryPaid(item);
    item.paid = nextPaid;
    item.status = nextPaid ? 'Paid' : 'Pending';

    if (!persistState()) {
      item.paid = prevPaid;
      item.status = prevStatus;
      toast('Could not save change (storage quota exceeded).', 'error');
      return;
    }
    renderDynamicSections();
    toast(nextPaid ? 'Marked as Paid.' : 'Marked as Pending.', 'success');
  }

  function handleSaveBudgetForm(form) {
    const st = getState();
    if (!st) return;
    const list = getBudgetList(st);
    const isNew = form.getAttribute('data-is-new') === '1';
    const id = form.getAttribute('data-id');

    const title = form.elements.title.value.trim();
    const category = form.elements.category.value.trim() || 'General';
    const amount = parseNumeric(form.elements.amount.value);
    const currency = form.elements.currency.value === 'AUD' ? 'AUD' : 'JPY';
    const status = form.elements.status.value || 'Pending';
    const notes = form.elements.notes.value.trim();

    if (!title) {
      toast('Enter an item name.', 'warn');
      return;
    }

    const paid = status.toLowerCase() === 'paid' || status.toLowerCase() === 'included';
    const fx = getFxRate(st);
    const jpyVal = toJpy(amount, currency, fx);

    const prevSnapshot = JSON.stringify(list);

    if (isNew) {
      list.unshift({
        id: makeId('bi'),
        title: title,
        category: category,
        amount: amount,
        currency: currency,
        jpy: jpyVal,
        status: status,
        paid: paid,
        notes: notes,
        fees: []
      });
    } else {
      const found = findBudgetItem(st, id);
      if (!found) return;
      const target = found.item;
      target.title = title;
      if ('name' in target) target.name = title;
      target.category = category;
      target.amount = amount;
      target.currency = currency;
      if (currency === 'JPY') {
        target.jpy = jpyVal;
        if ('amountJpy' in target) target.amountJpy = jpyVal;
      } else {
        target.aud = amount;
        delete target.jpy;
        delete target.amountJpy;
      }
      target.status = status;
      target.paid = paid;
      target.notes = notes;
    }

    if (!persistState()) {
      st.budget = JSON.parse(prevSnapshot);
      toast('Could not save budget item (storage quota exceeded).', 'error');
      return;
    }

    ui.editingBudgetId = null;
    ui.addingBudgetRow = false;
    renderDynamicSections();
    toast(isNew ? 'Budget item added.' : 'Budget item updated.', 'success');
  }

  function handleDeleteBudgetItem(id) {
    const st = getState();
    const found = findBudgetItem(st, id);
    if (!found) return;
    if (!window.confirm('Delete "' + (found.item.title || found.item.name || 'this budget item') + '"?')) return;

    const prev = found.list.slice();
    found.list.splice(found.index, 1);
    if (!persistState()) {
      st.budget = prev;
      toast('Could not delete item.', 'error');
      return;
    }
    ui.editingBudgetId = null;
    renderDynamicSections();
    toast('Budget item deleted.', 'success');
  }

  function handleAddFeeForm(form) {
    const st = getState();
    const id = form.getAttribute('data-id');
    const found = findBudgetItem(st, id);
    if (!found) return;

    const name = form.elements.feeName.value.trim();
    const amount = parseNumeric(form.elements.feeAmount.value);
    const currency = form.elements.feeCurrency.value === 'AUD' ? 'AUD' : 'JPY';
    const paid = Boolean(form.elements.feePaid.checked);

    if (!name || amount <= 0) {
      toast('Enter a fee/tax name and amount greater than 0.', 'warn');
      return;
    }

    if (!Array.isArray(found.item.fees)) found.item.fees = [];
    const prevFees = found.item.fees.slice();
    found.item.fees.push({
      id: makeId('fee'),
      name: name,
      amount: amount,
      currency: currency,
      paid: paid
    });

    if (!persistState()) {
      found.item.fees = prevFees;
      toast('Could not save fee (storage quota exceeded).', 'error');
      return;
    }

    ui.addingFeeForId = null;
    renderDynamicSections();
    toast('Added fee/tax sub-item.', 'success');
  }

  function handleToggleFeePaid(budgetId, feeId) {
    const st = getState();
    const found = findBudgetItem(st, budgetId);
    if (!found) return;
    const fees = getItemFees(found.item);
    const fee = fees.find(function (f, i) { return ensureItemId(f, 'fee', i) === feeId; });
    if (!fee) return;

    const prev = fee.paid;
    fee.paid = !isEntryPaid(fee);
    if (!persistState()) {
      fee.paid = prev;
      toast('Could not save fee status.', 'error');
      return;
    }
    renderDynamicSections();
  }

  function handleDeleteFee(budgetId, feeId) {
    const st = getState();
    const found = findBudgetItem(st, budgetId);
    if (!found || !Array.isArray(found.item.fees)) return;
    const prev = found.item.fees.slice();
    found.item.fees = prev.filter(function (f, i) { return ensureItemId(f, 'fee', i) !== feeId; });
    if (!persistState()) {
      found.item.fees = prev;
      toast('Could not remove fee.', 'error');
      return;
    }
    renderDynamicSections();
    toast('Fee removed.', 'success');
  }

  function handleSaveExpenseForm(form) {
    const st = getState();
    if (!st) return;
    const list = getExpensesList(st);

    const description = form.elements.description.value.trim();
    const date = form.elements.date.value || todayIso();
    const category = form.elements.category.value || 'Other';
    const amount = parseNumeric(form.elements.amount.value);
    const currency = form.elements.currency.value === 'AUD' ? 'AUD' : 'JPY';
    const notes = form.elements.notes.value.trim();

    if (!description || amount <= 0) {
      toast('Enter a description and amount greater than 0.', 'warn');
      return;
    }

    const prevSnapshot = JSON.stringify(list);

    if (ui.editingExpenseId) {
      const target = list.find(function (e, i) {
        return ensureItemId(e, 'exp', i) === ui.editingExpenseId;
      });
      if (target) {
        target.description = description;
        target.date = date;
        target.category = category;
        target.amount = amount;
        target.currency = currency;
        target.notes = notes;
      }
    } else {
      list.push({
        id: makeId('exp'),
        date: date,
        category: category,
        description: description,
        amount: amount,
        currency: currency,
        notes: notes
      });
    }

    if (!persistState()) {
      st.expenses = JSON.parse(prevSnapshot);
      toast('Could not save expense (storage quota exceeded).', 'error');
      return;
    }

    const wasEdit = Boolean(ui.editingExpenseId);
    ui.editingExpenseId = null;
    renderDynamicSections();
    toast(wasEdit ? 'Expense updated.' : 'Expense logged.', 'success');
  }

  function handleDeleteExpense(expId) {
    const st = getState();
    if (!st) return;
    const list = getExpensesList(st);
    const prev = list.slice();
    st.expenses = prev.filter(function (e, i) { return ensureItemId(e, 'exp', i) !== expId; });
    if (!persistState()) {
      st.expenses = prev;
      toast('Could not delete expense.', 'error');
      return;
    }
    if (ui.editingExpenseId === expId) ui.editingExpenseId = null;
    renderDynamicSections();
    toast('Expense deleted.', 'success');
  }

  /* ------------------------------------------------------------------------
     Initialization & Delegated Events
     ------------------------------------------------------------------------ */
  function init() {
    rootEl = document.getElementById('budgetRoot');
    if (!rootEl) return;

    if (!ui.initialized) {
      ui.initialized = true;

      rootEl.addEventListener('click', function (e) {
        const btn = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
        if (!btn) return;
        const action = btn.getAttribute('data-action');
        const id = btn.getAttribute('data-id');

        if (action === 'filter-status') {
          ui.filterStatus = btn.getAttribute('data-status') || 'all';
          rootEl.querySelectorAll('[data-action="filter-status"]').forEach(function (el) {
            el.classList.toggle('active', el.getAttribute('data-status') === ui.filterStatus);
          });
          renderDynamicSections();
        } else if (action === 'toggle-paid') {
          handleTogglePaid(id);
        } else if (action === 'open-add-budget') {
          ui.addingBudgetRow = true;
          ui.editingBudgetId = null;
          ui.addingFeeForId = null;
          renderDynamicSections();
        } else if (action === 'edit-budget') {
          ui.editingBudgetId = id;
          ui.addingBudgetRow = false;
          ui.addingFeeForId = null;
          renderDynamicSections();
        } else if (action === 'cancel-edit-budget') {
          ui.editingBudgetId = null;
          ui.addingBudgetRow = false;
          renderDynamicSections();
        } else if (action === 'del-budget') {
          handleDeleteBudgetItem(id);
        } else if (action === 'open-add-fee') {
          ui.addingFeeForId = ui.addingFeeForId === id ? null : id;
          renderDynamicSections();
        } else if (action === 'cancel-add-fee') {
          ui.addingFeeForId = null;
          renderDynamicSections();
        } else if (action === 'toggle-fee-paid') {
          handleToggleFeePaid(id, btn.getAttribute('data-fee-id'));
        } else if (action === 'del-fee') {
          handleDeleteFee(id, btn.getAttribute('data-fee-id'));
        } else if (action === 'edit-expense') {
          ui.editingExpenseId = id;
          renderDynamicSections();
          const form = document.getElementById('expenseForm');
          if (form && form.scrollIntoView) {
            form.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        } else if (action === 'cancel-edit-expense') {
          ui.editingExpenseId = null;
          renderDynamicSections();
        } else if (action === 'del-expense') {
          handleDeleteExpense(id);
        }
      });

      rootEl.addEventListener('input', function (e) {
        const target = e.target;
        if (!target) return;

        if (target.id === 'fxRateInput') {
          const val = Number(target.value);
          if (Number.isFinite(val) && val > 0 && val <= 1000) {
            const st = getState();
            if (st) {
              setFxRate(st, val);
              renderDynamicSections();
            }
          }
        } else if (target.id === 'budgetSearchInput') {
          ui.searchQuery = target.value;
          renderDynamicSections();
        }
      });

      rootEl.addEventListener('change', function (e) {
        const target = e.target;
        if (!target || target.id !== 'fxRateInput') return;
        const val = Number(target.value);
        const st = getState();
        if (!st) return;
        if (!Number.isFinite(val) || val <= 0 || val > 1000) {
          target.value = getFxRate(st);
          toast('Enter a valid exchange rate (e.g. 104).', 'warn');
          return;
        }
        setFxRate(st, val);
        if (persistState()) {
          toast('FX rate updated to 1 AUD = ' + val + ' JPY.', 'success');
        }
      });

      rootEl.addEventListener('submit', function (e) {
        const form = e.target;
        if (!form || !form.getAttribute) return;
        const kind = form.getAttribute('data-form');
        if (!kind) return;
        e.preventDefault();

        if (kind === 'save-budget') handleSaveBudgetForm(form);
        else if (kind === 'add-fee') handleAddFeeForm(form);
        else if (kind === 'save-expense') handleSaveExpenseForm(form);
      });
    }

    render();
  }

  global.UIBudget = {
    init: init,
    render: render
  };
})(window);

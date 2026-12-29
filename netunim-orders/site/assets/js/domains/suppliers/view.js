import { esc } from '../../core/values.js';
import { money } from '../../core/money.js';
import { clearSupplierAmountSelection } from '../../ui/supplier-amount-selection.js';
import { ALL_SUPPLIERS_ID, validSupplierYear, transactionFinancialStatsData, supplierRenderModelData, supplierViewRowsData } from './model.js';
import { $ } from '../../state/constants.js';
import { getSupplierYearDefault } from '../../state/contexts.js';
// Shared columns of the editable supplier ledger and its read-only previews.
export function supplierTransactionHeaders({ showSupplier = false } = {}) {
    return `<th class="col-seq">#</th>${showSupplier ? '<th class="col-supplier table-head-center">ספק</th>' : ''}` +
        '<th class="col-invoice table-head-center">חשבונית</th><th class="col-action table-head-center">פעולה</th>' +
        '<th class="col-money table-head-center">חובה</th><th class="col-money table-head-center">זכות</th>' +
        '<th class="col-balance table-head-center">יתרה</th><th class="col-status table-head-center">חתום</th>' +
        '<th class="col-status table-head-center">סופק</th>';
}

export function triStatusClass(value) {
    return value === true ? 'tri-status-yes' : value === false ? 'tri-status-no' : '';
}

export function inlineTri(t, field, label, { readOnly = false } = {}) {
    const value = t[field];
    const yesClass = `yes ${value === true ? 'active' : ''}`;
    const noClass = `no ${value === false ? 'active' : ''}`;
    if (readOnly) {
        const status = value === true ? 'כן' : value === false ? 'לא' : 'לא רלוונטי';
        return `<div class="status-toggle" role="img" aria-label="${esc(label)}: ${status}" title="${esc(label)}: ${status}">` +
            `<span aria-hidden="true" class="status-option ${yesClass}">כן</span><span aria-hidden="true" class="status-option ${noClass}">לא</span></div>`;
    }
    return `<div class="status-toggle" title="${esc(label)} · לחיצה חוזרת על הבחירה מבטלת אותה"><button class="${yesClass}" data-action="set-inline-tri" data-click-arg0="${esc(t.id)}" data-click-arg1="${esc(field)}">כן</button>` +
        `<button class="${noClass}" data-action="set-inline-tri-2" data-click-arg0="${esc(t.id)}" data-click-arg1="${esc(field)}">לא</button></div>`;
}

function supplierMoneyCell(classes, value, readOnly) {
    if (value == null) return `<td class="money ${classes}"></td>`;
    const agorot = Math.sign(value) * Math.round((Math.abs(value) + Number.EPSILON) * 100);
    const attributes = readOnly ? '' : ` data-supplier-agorot="${agorot}" title="Ctrl + לחיצה להוספה לסכום או להסרה ממנו"`;
    return `<td class="money ${classes}"${attributes}><b>${money(value)}</b></td>`;
}

export function supplierTransactionCells(t, balance, { assignedYear = null, supplierName = '', carry = false, readOnly = false, boundaryTarget = false } = {}) {
    const boundaryYear = validSupplierYear(t.yearEnd);
    const yearTag = boundaryTarget ? '' : carry ? `<span class="year-tag carry">פתוח מ־${esc(assignedYear)}</span>` : boundaryYear !== null ? `<span class="year-tag">סוף ${esc(boundaryYear)}</span>` : '';
    const targetTag = boundaryTarget ? '<span class="year-tag supplier-year-target-tag">תנועה אחרונה בשנה</span>' : '';
    return `<td class="col-seq" title="${esc(t.source?.sheet ? `${t.source.sheet}${t.source?.row ? ` · שורת מקור ${t.source.row}` : ''}` : '')}">${esc(t.sequence)}</td>` +
        `${supplierName ? `<td class="col-supplier"><span class="supplier-row-name">${esc(supplierName)}</span></td>` : ''}` +
        `<td class="col-invoice ${triStatusClass(t.invoiceReceived)}">${inlineTri(t, 'invoiceReceived', 'חשבונית התקבלה', { readOnly })}</td>` +
        `<td class="col-action"><div class="action-text">${esc(t.action || '')}${yearTag}${targetTag}</div>${t.correction ? '<div class="badge red correction-badge">תיקון ייבוא</div>' : ''}</td>` +
        supplierMoneyCell('col-money badtext', t.debit || null, readOnly) +
        supplierMoneyCell('col-money goodtext', t.credit || null, readOnly) +
        supplierMoneyCell(`col-balance ${balance < 0 ? 'badtext' : 'goodtext'}`, balance, readOnly) +
        `<td class="col-status ${triStatusClass(t.signed)}">${inlineTri(t, 'signed', 'חתום', { readOnly })}</td>` +
        `<td class="col-status ${triStatusClass(t.supplied)}">${inlineTri(t, 'supplied', 'סופק', { readOnly })}</td>`;
}

// Dependencies are supplied by the composition root; this module has no startup side effects.
export function createDomainsSuppliersView({ model, supplierUi, mountViewLayout, orderedSuppliers, captureSupplierViewport, restoreSupplierViewport, syncSupplierBulkUi, supplierMoveTargetRow, storeSupplierViewport, scrollSupplierTransactionsEnd, scheduleSave }) {
    function supplierSearchText(t, assignedYear = null, supplierName = '') {
        return `${supplierName || ''} ${t.action || ''} ${t.note || ''} ${t.supplyInfo || ''} ${t.source?.row || ''} ${assignedYear || ''}`;
    }
    function normalizeSupplierSearch(value) {
        return String(value ?? '').normalize('NFC').trim().toLowerCase();
    }
    function matchesSupplierSearch(text, query) {
        return normalizeSupplierSearch(text).includes(normalizeSupplierSearch(query));
    }
    function supplierViewState() {
        const suppliers = orderedSuppliers(), allMode = supplierUi.currentSupplierId === ALL_SUPPLIERS_ID;
        let selectedSupplier = allMode ? null : model.state.suppliers.find(x => x.id === supplierUi.currentSupplierId);
        if (!allMode && !selectedSupplier) {
            supplierUi.currentSupplierId = suppliers[0]?.id || null;
            selectedSupplier = suppliers[0] || null;
        }
        const displaySuppliers = allMode ? [...suppliers].reverse() : selectedSupplier ? [selectedSupplier] : [];
        const renderModel = supplierRenderModelData(model.state, displaySuppliers.map(s => s.id));
        const contexts = displaySuppliers.map(s => ({ supplier: s, ctx: renderModel.get(s.id).context }));
        const availableYears = [...new Set(contexts.flatMap(({ ctx }) => ctx.years))].sort((a, b) => b - a);
        let selectedArchiveYear = ['current', 'all'].includes(supplierUi.supplierYearView) ? null : validSupplierYear(supplierUi.supplierYearView);
        if (!['current', 'all'].includes(supplierUi.supplierYearView) && (selectedArchiveYear === null || !availableYears.includes(selectedArchiveYear))) {
            supplierUi.supplierYearView = getSupplierYearDefault(supplierUi);
            selectedArchiveYear = null;
        }
        return {
            renderModel, suppliers, allMode, selectedSupplier, displaySuppliers, contexts, availableYears, selectedArchiveYear, supplierIds: displaySuppliers.map(s => s.id)
        };
    }
    function currentPeriodLabel(contexts, allMode) {
        const currentYears = [...new Set(contexts.map(({ ctx }) => ctx.currentYear))], carryOpen = contexts.reduce((sum, { ctx }) => sum + Number(ctx.carryOpen || 0), 0);
        const base = !allMode || currentYears.length === 1 ? `שוטף ${currentYears[0] ?? new Date().getFullYear()}` : 'שוטף לפי כל ספק';
        return `${base}${carryOpen ? ` · ${carryOpen} פתוחות ישנות` : ''}`;
    }
    function supplierFinancialPeriod(contexts, selectedArchiveYear, allMode) {
        if (supplierUi.supplierYearView === 'all')
            return 'כל השנים';
        if (supplierUi.supplierYearView !== 'current')
            return `שנת ${selectedArchiveYear}`;
        const currentYears = [...new Set(contexts.map(({ ctx }) => ctx.currentYear))];
        return !allMode || currentYears.length === 1 ? `שנה שוטפת ${currentYears[0] ?? new Date().getFullYear()}` : 'שנה שוטפת לפי כל ספק';
    }
    function filteredSupplierRows(state, { includeSearch = false } = {}) {
        const moving = !state.allMode && !!supplierUi.supplierMoveTargetId;
        const rows = supplierViewRowsData(model.state, state.supplierIds, moving ? 'all' : supplierUi.supplierYearView, moving ? 'all' : supplierUi.filterMode, state.renderModel);
        const q = includeSearch && !moving ? normalizeSupplierSearch(supplierUi.searchText) : '';
        return q ? rows.filter(({ supplier, t, assignedYear }) => matchesSupplierSearch(supplierSearchText(t, assignedYear, state.allMode ? supplier.name : ''), q)) : rows;
    }
    function supplierFullBalance(state) {
        return state.displaySuppliers.reduce((sum, sp) => sum + state.renderModel.get(sp.id).balance, 0);
    }
    function supplierDisplayedFinancial(state = supplierViewState()) {
        if (!state.displaySuppliers.length)
            return { financial: transactionFinancialStatsData([]), financialPeriod: '', headerBalance: 0 };
        const rows = filteredSupplierRows(state, { includeSearch: true }), financial = transactionFinancialStatsData(rows.map(({ t }) => t)), fullBalance = supplierFullBalance(state);
        const headerBalance = supplierUi.supplierMoveTargetId || supplierUi.filterMode === 'all' ? fullBalance : financial.net;
        return {
            financial, financialPeriod: supplierFinancialPeriod(state.contexts, state.selectedArchiveYear, state.allMode), headerBalance
        };
    }
    function updateSupplierFinancialSummary(state) {
        const main = $('#main');
        if (!main)
            return;
        const summary = main.querySelector('.supplier-bottom-summary'), headerBalanceEl = main.querySelector('[data-supplier-header-balance]');
        const { financial, financialPeriod, headerBalance } = supplierDisplayedFinancial(state);
        if (headerBalanceEl) {
            headerBalanceEl.textContent = money(headerBalance);
            headerBalanceEl.classList.toggle('badtext', headerBalance < 0);
            headerBalanceEl.classList.toggle('goodtext', headerBalance >= 0);
        }
        if (!summary)
            return;
        const debit = summary.querySelector('[data-supplier-summary="debit"]'),
            credit = summary.querySelector('[data-supplier-summary="credit"]'),
            net = summary.querySelector('[data-supplier-summary="net"]'),
            meta = summary.querySelector('[data-supplier-summary="meta"]');
        if (debit)
            debit.textContent = money(financial.debit);
        if (credit)
            credit.textContent = money(financial.credit);
        if (net) {
            net.textContent = money(financial.net);
            net.classList.toggle('badtext', financial.net < 0);
            net.classList.toggle('goodtext', financial.net >= 0);
        }
        if (meta)
            meta.textContent = `${financialPeriod} · ${financial.txCount} תנועות מוצגות`;
    }
    function renderSupplier({ scrollMode = 'auto' } = {}) {
        const viewport = captureSupplierViewport(), state = supplierViewState();
        if (!state.displaySuppliers.length) {
            $('#main').innerHTML = `<section class="supplier-empty">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9l9-5 9 5v11H3zm5 11V11h8v9m-8-5h8"/></svg>
                <h1>אין ספקים להצגה</h1>
                <button class="btn primary" type="button" data-action="open-supplier-modal">הוספת ספק</button>
            </section>`;
            return;
        }
        const { suppliers, allMode, selectedSupplier, contexts, availableYears, selectedArchiveYear } = state;
        if (allMode) {
            supplierUi.supplierMoveTargetId = null;
            supplierUi.supplierBulkMode = false;
            supplierUi.supplierBulkSelected.clear();
            supplierUi.supplierBulkAnchorId = null;
        }
        else if (supplierUi.supplierMoveTargetId && (!supplierUi.supplierBulkMode || !model.state.transactions.some(t => t.id === supplierUi.supplierMoveTargetId && t.supplierId === selectedSupplier.id)))
            supplierUi.supplierMoveTargetId = null;
        const rows = filteredSupplierRows(state), visibleRows = filteredSupplierRows(state, { includeSearch: true });
        const totalBalance = supplierFullBalance(state);
        const yearOptions = availableYears.map(y => `<option value="${esc(y)}" ${String(y) === supplierUi.supplierYearView ? 'selected' : ''}>ארכיון ${esc(y)}</option>`).join(''),
            allYearsOption = `<option value="all" ${supplierUi.supplierYearView === 'all' ? 'selected' : ''}>כל השנים</option>`,
            currentLabel = currentPeriodLabel(contexts, allMode);
        const movingTx = !allMode && supplierUi.supplierMoveTargetId ? model.state.transactions.find(t => t.id === supplierUi.supplierMoveTargetId && t.supplierId === selectedSupplier.id) : null,
            moveLocked = !!movingTx;
        const tableColumnCount = 11 + (allMode ? 1 : 0) + (supplierUi.supplierBulkMode ? 1 : 0);
        const moveRowsHtml = rows.length ? `${moveLocked ? supplierMoveTargetRow(null, 0) : ''}${rows.map((row, index) => {
            const groupStart = allMode && (index === 0 || rows[index - 1].supplier.id !== row.supplier.id);
            return `${txRow(row.t, row.balance, row.assignedYear, allMode ? row.supplier.name : '', groupStart)}${moveLocked ? supplierMoveTargetRow(row.t.id, row.t.sequence) : ''}`;
        }).join('')}` : `<tr><td colspan="${esc(tableColumnCount)}" class="empty">אין שורות המתאימות לסינון.</td></tr>`;
        const moveGuide = moveLocked ? (
            `<div class="supplier-move-guide"><div class="supplier-move-guide-main"><span class="supplier-move-guide-icon">↕</span><div class="supplier-move-guide-text"><b>בחירת יעד לתנועה ${esc(movingTx.sequence)}</b>` +
            `<span>כל התנועות מוצגות זמנית לפי הסדר האמיתי. העבר את העכבר בין שורות ולחץ על ＋ במקום הרצוי.</span></div></div><button class="btn small" data-action="cancel-supplier-move-target">ביטול</button></div>`
        ) : '';
        const financial = transactionFinancialStatsData(visibleRows.map(({ t }) => t)),
            financialPeriod = supplierFinancialPeriod(contexts, selectedArchiveYear, allMode),
            headerBalance = moveLocked || supplierUi.filterMode === 'all' ? totalBalance : financial.net,
            currentName = allMode ? 'כל הספקים' : selectedSupplier.name,
            viewKey = allMode ? ALL_SUPPLIERS_ID : selectedSupplier.id;
        const bulkActions = allMode ? '' : (
            `<div class="actions supplier-actions"><button class="btn small bulk-select-toggle ${esc(supplierUi.supplierBulkMode ? 'active' : '')}" data-action="toggle-supplier-bulk-mode">${supplierUi.supplierBulkMode ? 'סיום בחירה' : 'בחירה'}</button>` +
            `${supplierUi.supplierBulkMode ? ((
                `<div class="supplier-bulk-tray" role="group" aria-label="פעולות על תנועות שנבחרו"><button id="supplierBulkMove" class="btn small supplier-move-btn ${esc(moveLocked ? 'active' : '')}" data-action="` +
                `${esc(moveLocked ? 'cancel-supplier-move-target' : 'open-selected-supplier-move')}" ${moveLocked ? '' : 'disabled'}>`
            ) +
            (
                `${moveLocked ? 'בטל העברה' : 'העבר תנועה'}</button><button id="supplierBulkYear" class="btn small year-boundary-btn" data-action="open-selected-supplier-year-boundary" disabled>סוף שנה</button>` +
                `<button id="supplierBulkDelete" class="btn danger small bulk-delete-btn" data-action="delete-selected-transactions" disabled>מחק נבחרים</button></div>`
            )) : ''}` +
            `</div>`
        );
        const main = $('#main');
        main.dataset.supplierId = viewKey;
        main.innerHTML = (`<section class="supplier-command">
    <div class="supplier-primary">
      <div id="supplierMenu" class="supplier-menu" data-floating-menu>
        <button data-menu-trigger id="supplierMenuTrigger" class="supplier-menu-trigger" type="button" aria-haspopup="listbox" aria-expanded="false" ${moveLocked ? 'disabled' : ''}` +
            ` data-action="toggle-supplier-menu"><span class="supplier-menu-label">ספק</span><span class="supplier-menu-current">${esc(currentName)}</span><span class="supplier-menu-chevron">⌄</span></button>
        <div data-menu-panel class="supplier-menu-popover" aria-label="בחירת ספק" data-action="stop-propagation"><div class="supplier-menu-search-wrap">` +
            (
                `<input id="supplierMenuSearch" class="supplier-menu-search" type="search" autocomplete="off" spellcheck="false" placeholder="הקלד שם ספק…" aria-label="חיפוש ספק" role="combobox" aria-autocomplete="list" aria-controls="supplierMenuOptions" ` +
                `aria-expanded="true" data-input="filter-supplier-menu" data-keydown="supplier-menu-search-keydown"></div>`
            ) +
            `<div id="supplierMenuOptions" class="supplier-menu-options" role="listbox" aria-label="ספקים"><button id="supplierMenuOptionAll" type="button" role="option" aria-selected="${esc(allMode ? 'true' : 'false')}" class="supplier-menu-item supplier-menu-all ${esc(allMode ? 'active' : '')}` +
            `" data-supplier-picker-option data-supplier-menu-all data-action="choose-supplier" data-click-arg0="${esc(ALL_SUPPLIERS_ID)}"><span>כל הספקים</span><span class="supplier-menu-check">${allMode ? '✓' : ''}</span></button>` +
            `${suppliers.map((sp, index) => ((
                `<button id="supplierMenuOption${esc(index)}" type="button" role="option" aria-selected="${esc(!allMode && sp.id === selectedSupplier?.id ? 'true' : 'false')}" class="supplier-menu-item ` +
                `${esc(!allMode && sp.id === selectedSupplier?.id ? 'active' : '')}" data-supplier-picker-option data-supplier-name="${esc(sp.name)}`
            ) +
                `" data-action="choose-supplier" data-click-arg0="${esc(sp.id)}"><span>${esc(sp.name)}</span><span class="supplier-menu-check">${!allMode && sp.id === selectedSupplier?.id ? '✓' : ''}</span></button>`)).join('')}` +
            `<div class="supplier-menu-empty" data-supplier-menu-empty hidden>לא נמצא ספק מתאים</div></div></div>
      </div>
      ` +
            `${allMode ? '<button class="btn primary supplier-add-btn" disabled title="כדי להוסיף תנועה חדשה יש לבחור ספק מסוים">＋ הוספת תנועה</button>' : `<button class="btn primary supplier-add-btn" ${moveLocked ? 'disabled' : ''} data-action="open-transaction-modal" data-click-arg0="${esc(selectedSupplier.id)}">＋ הוספת תנועה</button>`}` +
            `
    </div>
    <span class="supplier-balance">${allMode ? 'יתרה כוללת' : 'יתרה'} <b data-supplier-header-balance class="${esc(headerBalance < 0 ? 'badtext' : 'goodtext')}">${money(headerBalance)}</b></span>
    <div class="supplier-year-picker"><select class="supplier-year-select" aria-label="תצוגת שנה" ${moveLocked ? 'disabled' : ''}` +
            ` data-change="set-supplier-year-view"><option value="current" ${supplierUi.supplierYearView === 'current' ? 'selected' : ''}>${esc(currentLabel)}</option>${allYearsOption}${yearOptions}</select></div>
    <div class="supplier-search-wrap"><input class="supplier-search" aria-label="${allMode ? 'חיפוש בכל הספקים' : 'חיפוש בכרטיס ספק'}" placeholder="` +
            `${allMode ? 'חיפוש בכל הספקים…' : 'חיפוש פעולה, הערה או אספקה…'}" value="${esc(supplierUi.searchText)}" ${moveLocked ? 'disabled' : ''} data-input="filter-supplier-search"></div>
    <div class="filters"><button class="chip-filter ${esc(supplierUi.filterMode === 'all' ? 'active' : '')}" ${moveLocked ? 'disabled' : ''}` +
            (
                ` data-action="filter-mode">הכל</button><button class="chip-filter ${esc(supplierUi.filterMode === 'pending' ? 'active' : '')}" ${moveLocked ? 'disabled' : ''} data-action="filter-mode-2">טרם סופק</button><button class="chip-filter ` +
                `${esc(supplierUi.filterMode === 'invoice' ? 'active' : '')}" ${moveLocked ? 'disabled' : ''}`
            ) +
            ` data-action="filter-mode-3">חשבונית חסרה</button><button class="chip-filter ${esc(supplierUi.filterMode === 'supplied-no-invoice' ? 'active' : '')}" ${moveLocked ? 'disabled' : ''} data-action="filter-supplied-no-invoice">סופק ללא חשבונית</button></div>
    ${bulkActions}
  </section>
  <div class="panel supplier-table-panel ${esc(moveLocked ? 'supplier-move-mode' : '')}">${moveGuide}<div class="table-wrap"><table class="supplier-data-table ${allMode ? 'supplier-all-table' : ''}"><thead><tr>` +
            (
                `${supplierUi.supplierBulkMode ? '<th class="bulk-check-col"><input id="supplierBulkAll" class="bulk-check" type="checkbox" title="בחר את כל השורות המוצגות" data-change="toggle-supplier-bulk-visible"></th>' : ''}${supplierTransactionHeaders({ showSupplier: allMode })}`
            ) +
            `<th class="col-supply table-head-center">זמן / אספקה</th><th class="col-note table-head-input-text">הערה</th><th class="col-row-actions"></th></tr></thead><tbody>${moveRowsHtml}</tbody></table><section class="supplier-bottom-summary" aria-label="` +
            (
                `${allMode ? 'סיכום כספי לכל הספקים' : 'סיכום כספי לספק'}"><div class="supplier-bottom-head"><h2>סיכום כספי</h2><small class="supplier-bottom-meta" data-supplier-summary="meta">${esc(financialPeriod)} · ${esc(financial.txCount)} תנועות מוצגות</small>` +
                `</div><div class="supplier-bottom-grid"><div><span>סה״כ חובה</span>`
            ) +
            (
                `<b class="badtext" data-supplier-summary="debit">${money(financial.debit)}</b></div><div><span>סה״כ זכות</span><b class="goodtext" data-supplier-summary="credit">${money(financial.credit)}</b></div><div><span>סה״כ יתרה</span><b class="` +
                `${esc(financial.net < 0 ? 'badtext' : 'goodtext')}" data-supplier-summary="net">${money(financial.net)}</b></div>`
            ) +
            `</div></section></div>` +
            `<div id="supplierSelectionTotal" class="supplier-selection-total" role="status" aria-atomic="true" hidden><span></span><strong>סה״כ מסומן <bdi dir="ltr"></bdi></strong></div></div>`);
        mountViewLayout({ headCount: 1, className: 'supplier-view-shell' });
        filterSupplierSearch(supplierUi.searchText, state);
        syncSupplierBulkUi();
        restoreSupplierViewport(viewport, viewKey, scrollMode);
    }
    function filterSupplierSearch(value, state) {
        clearSupplierAmountSelection();
        const rows = $('#main')?.querySelectorAll('tbody tr[data-search]') ?? [];
        if (supplierUi.supplierMoveTargetId) {
            rows.forEach(row => row.hidden = false);
            updateSupplierFinancialSummary(state);
            syncSupplierBulkUi();
            return;
        }
        const hadQuery = !!normalizeSupplierSearch(supplierUi.searchText);
        supplierUi.searchText = value;
        const q = normalizeSupplierSearch(value);
        rows.forEach(row => row.hidden = !matchesSupplierSearch(row.dataset.search, q));
        updateSupplierFinancialSummary(state);
        syncSupplierBulkUi();
        if (hadQuery && !q) {
            const wrap = $('#main')?.querySelector('.supplier-table-panel .table-wrap');
            if (wrap)
                requestAnimationFrame(() => {
                    scrollSupplierTransactionsEnd(wrap);
                    storeSupplierViewport(supplierUi.currentSupplierId, wrap);
                });
        }
    }
    function boolText(v) {
        return v === true ? 'כן' : v === false ? 'לא' : '—';
    }
    function refreshInlineStatus(t, field) {
        const state = supplierViewState(), visible = filteredSupplierRows(state).some(row => row.t.id === t.id);
        const row = $('#main')?.querySelector(`tr[data-tx-id="${CSS.escape(t.id)}"]`), cell = row?.querySelector(`[data-click-arg1="${field}"]`)?.closest('td');
        // Completing an archived carry row or changing the active filter requires a structural render.
        if (!visible || !cell) {
            renderSupplier({ scrollMode: 'preserve' });
            return;
        }
        const labels = { invoiceReceived: 'חשבונית התקבלה', signed: 'חתום', supplied: 'סופק' };
        const active = document.activeElement, action = cell.contains(active) ? active.getAttribute('data-action') : null;
        cell.innerHTML = inlineTri(t, field, labels[field]);
        cell.classList.toggle('tri-status-yes', t[field] === true);
        cell.classList.toggle('tri-status-no', t[field] === false);
        row.classList.toggle('pending', t.supplied === false);
        if (action)
            cell.querySelector(`[data-action="${action}"]`)?.focus({ preventScroll: true });
        updateSupplierFinancialSummary(state);
        syncSupplierBulkUi();
    }
    function setInlineTri(id, field, value) {
        const t = model.state.transactions.find(x => x.id === id);
        if (!t || !['invoiceReceived', 'signed', 'supplied'].includes(field))
            return;
        t[field] = t[field] === value ? null : value;
        t.updatedAt = new Date().toISOString();
        scheduleSave('הסטטוס עודכן', { operations: [{ type: 'put', collection: 'transactions', id: t.id, mode: 'replace', record: t }] });
        refreshInlineStatus(t, field);
    }
    function saveInlineText(id, field, el) {
        const t = model.state.transactions.find(x => x.id === id);
        if (!t || !['supplyInfo', 'note'].includes(field))
            return;
        const value = el.value.trim();
        if ((t[field] || '') === value)
            return;
        t[field] = value;
        t.updatedAt = new Date().toISOString();
        scheduleSave(field === 'supplyInfo' ? 'פרטי האספקה עודכנו' : 'ההערה עודכנה', {
            operations: [{ type: 'put', collection: 'transactions', id: t.id, mode: 'replace', record: t }],
        });
        // Keep the live DOM search index and the model-backed summary in agreement.
        const state = supplierViewState();
        const entry = filteredSupplierRows(state).find(row => row.t.id === id);
        const row = $('#main')?.querySelector(`tr[data-tx-id="${CSS.escape(id)}"]`);
        if (entry && row)
            row.dataset.search = supplierSearchText(t, entry.assignedYear, state.allMode ? entry.supplier.name : '');
        filterSupplierSearch(supplierUi.searchText, state);
    }
    function txRow(t, balance, assignedYear = null, supplierName = '', groupStart = false) {
        const boundaryYear = validSupplierYear(t.yearEnd),
            carry = supplierUi.supplierYearView === 'current' && assignedYear !== null;
        return ((
            `<tr class="${esc(t.supplied === false ? 'pending' : '')} ${esc(supplierUi.supplierBulkSelected.has(t.id) ? 'bulk-selected-row' : '')} ${esc(supplierUi.supplierMoveTargetId === t.id ? 'supplier-move-source-row' : '')} ` +
            `${esc(carry ? 'year-carry-row' : '')} ${esc(boundaryYear !== null ? 'year-boundary-row' : '')} `
        ) +
            `${esc(groupStart ? 'supplier-group-start' : '')}" data-tx-id="${esc(t.id)}" data-supplier-id="${esc(t.supplierId)}" data-search="${esc(supplierSearchText(t, assignedYear, supplierName))}">` +
            `${supplierUi.supplierBulkMode ? `<td class="bulk-check-col"><input class="bulk-check" type="checkbox" ${supplierUi.supplierBulkSelected.has(t.id) ? 'checked' : ''} aria-label="בחר תנועה ${esc(t.sequence)}" data-action="toggle-supplier-bulk-row" data-change="toggle-supplier-bulk-row" data-click-arg0="${esc(t.id)}"></td>` : ''}` +
            supplierTransactionCells(t, balance, { assignedYear, supplierName, carry }) +
            (
                `<td class="col-supply"><input class="inline-input" value="${esc(t.supplyInfo || '')}" placeholder="תאריך / פרטי אספקה" data-keydown="blur-input" data-blur="save-inline-text" data-blur-arg0="${esc(t.id)}"></td>` +
                `<td class="col-note"><input class="inline-input" value="${esc(t.note || '')}`
            ) +
            (
                `" placeholder="הערה" data-keydown="blur-input" data-blur="save-inline-text-2" data-blur-arg0="${esc(t.id)}"></td><td class="col-row-actions"><div class="row-actions">` +
                `<button class="icon-btn add-row" title="הוסף תנועה מתחת לשורה זו" data-action="open-transaction-modal-2" data-click-arg0="${esc(t.supplierId)}" data-click-arg1="${esc(t.id)}`
            ) +
            `">＋</button><button class="icon-btn" title="עריכת כל פרטי התנועה" data-action="open-transaction-modal-3" data-click-arg0="${esc(t.id)}">✎</button></div></td></tr>`);
    }
    return {
        renderSupplier, filterSupplierSearch, boolText, triStatusClass, inlineTri, setInlineTri, saveInlineText, txRow
    };
}

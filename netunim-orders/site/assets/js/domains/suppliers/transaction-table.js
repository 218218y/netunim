import { esc } from '../../core/values.js';
import { money } from '../../core/money.js';
import { validSupplierYear } from './model.js';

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

export function supplierTransactionCells(t, balance, { assignedYear = null, supplierName = '', carry = false, readOnly = false, boundaryTarget = false } = {}) {
    const boundaryYear = validSupplierYear(t.yearEnd);
    const yearTag = boundaryTarget ? '' : carry ? `<span class="year-tag carry">פתוח מ־${esc(assignedYear)}</span>` : boundaryYear !== null ? `<span class="year-tag">סוף ${esc(boundaryYear)}</span>` : '';
    const targetTag = boundaryTarget ? '<span class="year-tag supplier-year-target-tag">תנועה אחרונה בשנה</span>' : '';
    return `<td class="col-seq" title="${esc(t.source?.sheet ? `${t.source.sheet}${t.source?.row ? ` · שורת מקור ${t.source.row}` : ''}` : '')}">${esc(t.sequence)}</td>` +
        `${supplierName ? `<td class="col-supplier"><span class="supplier-row-name">${esc(supplierName)}</span></td>` : ''}` +
        `<td class="col-invoice ${triStatusClass(t.invoiceReceived)}">${inlineTri(t, 'invoiceReceived', 'חשבונית התקבלה', { readOnly })}</td>` +
        `<td class="col-action"><div class="action-text">${esc(t.action || '')}${yearTag}${targetTag}</div>${t.correction ? '<div class="badge red correction-badge">תיקון ייבוא</div>' : ''}</td>` +
        `<td class="money col-money badtext">${t.debit ? `<b>${money(t.debit)}</b>` : ''}</td>` +
        `<td class="money col-money goodtext">${t.credit ? `<b>${money(t.credit)}</b>` : ''}</td>` +
        `<td class="money col-balance ${balance < 0 ? 'badtext' : 'goodtext'}"><b>${money(balance)}</b></td>` +
        `<td class="col-status ${triStatusClass(t.signed)}">${inlineTri(t, 'signed', 'חתום', { readOnly })}</td>` +
        `<td class="col-status ${triStatusClass(t.supplied)}">${inlineTri(t, 'supplied', 'סופק', { readOnly })}</td>`;
}

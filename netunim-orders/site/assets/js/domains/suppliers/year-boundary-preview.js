import { esc } from '../../core/values.js';
import { balanceRowsData, validSupplierYear } from './model.js';
import { supplierTransactionHeaders, supplierTransactionCells } from './transaction-table.js';

const NEIGHBOR_COUNT = 3;

// Use the entire ordered ledger, not the currently visible/filtered DOM rows.
export function supplierYearBoundaryPreview(state, supplierId, context, transactionId) {
    const index = context.rows.findIndex(row => row.id === transactionId);
    if (index === -1) return '';
    const balances = balanceRowsData(state, supplierId, context.rows);
    const start = Math.max(0, index - NEIGHBOR_COUNT);
    const end = Math.min(balances.length, index + NEIGHBOR_COUNT + 1);
    const supplierName = state.suppliers.find(s => s.id === supplierId)?.name || '';
    const rows = balances.slice(start, end).map(({ t, balance }) => {
        const target = t.id === transactionId;
        const classes = [t.supplied === false ? 'pending' : '', validSupplierYear(t.yearEnd) !== null ? 'year-boundary-row' : '', target ? 'supplier-year-target-row' : ''].filter(Boolean).join(' ');
        const row = `<tr class="${classes}">${supplierTransactionCells(t, balance, { readOnly: true, boundaryTarget: target })}</tr>`;
        if (!target) return row;
        return row + `<tr class="supplier-year-divider"><td colspan="8"><div><span>סוף השנה כאן · אחרי תנועה ${esc(t.sequence)}</span></div></td></tr>`;
    }).join('');
    return `<section class="supplier-year-preview" aria-label="תצוגה מקדימה של גבול השנה">` +
        `<div class="supplier-year-preview-head"><b>${esc(supplierName)}</b><span>התנועות לפי סדר הכרטיס המלא · תצוגה בלבד</span><span class="supplier-year-preview-hint">גלילה לרוחב מציגה את כל העמודות</span></div>` +
        `<div class="supplier-year-preview-scroll" tabindex="0" role="region" aria-label="התנועות סביב גבול השנה"><table class="supplier-year-preview-table"><thead><tr>${supplierTransactionHeaders()}</tr></thead><tbody>${rows}</tbody></table></div>` +
        `${index === balances.length - 1 ? '<p class="supplier-year-preview-end">זו התנועה האחרונה בכרטיס; אין תנועות אחריה.</p>' : '<p class="supplier-year-preview-end">התנועות שמתחת לקו אינן נכללות בסימון סוף השנה הזה.</p>'}</section>`;
}

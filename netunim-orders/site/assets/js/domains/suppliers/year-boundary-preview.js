import { esc } from '../../core/values.js';
import { balanceRowsData } from './model.js';
import { supplierYearBoundaryTable } from './transaction-table.js';

const NEIGHBOR_COUNT = 3;

// Use the entire ordered ledger, not the currently visible/filtered DOM rows.
export function supplierYearBoundaryPreview(state, supplierId, context, transactionId) {
    const index = context.rows.findIndex(row => row.id === transactionId);
    if (index === -1) return '';
    const balances = balanceRowsData(state, supplierId, context.rows);
    const start = Math.max(0, index - NEIGHBOR_COUNT);
    const end = Math.min(balances.length, index + NEIGHBOR_COUNT + 1);
    const supplierName = state.suppliers.find(s => s.id === supplierId)?.name || '';
    return `<section class="supplier-year-preview" aria-label="תצוגה מקדימה של גבול השנה">` +
        `<div class="supplier-year-preview-head"><b>${esc(supplierName)}</b><span>התנועות לפי סדר הכרטיס המלא · תצוגה בלבד</span><span class="supplier-year-preview-hint">גלילה לרוחב מציגה את כל העמודות</span></div>` +
        supplierYearBoundaryTable(balances.slice(start, end), transactionId) +
        `${index === balances.length - 1 ? '<p class="supplier-year-preview-end">זו התנועה האחרונה בכרטיס; אין תנועות אחריה.</p>' : '<p class="supplier-year-preview-end">התנועות שמתחת לקו אינן נכללות בסימון סוף השנה הזה.</p>'}</section>`;
}

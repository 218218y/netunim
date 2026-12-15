import { esc } from '../../core/values.js';
import { validSupplierYear } from './model.js';
import { supplierTransactionHeaders, supplierTransactionCells } from './view.js';

// Read-only table rendering for the on-demand year boundary dialog.
export function supplierYearBoundaryTable(balances, transactionId) {
    const rows = balances.map(({ t, balance }) => {
        const target = t.id === transactionId;
        const classes = [t.supplied === false ? 'pending' : '', validSupplierYear(t.yearEnd) !== null ? 'year-boundary-row' : '', target ? 'supplier-year-target-row' : ''].filter(Boolean).join(' ');
        const row = `<tr class="${classes}">${supplierTransactionCells(t, balance, { readOnly: true, boundaryTarget: target })}</tr>`;
        if (!target) return row;
        return row + `<tr class="supplier-year-divider"><td colspan="8"><div><span>סוף השנה כאן · אחרי תנועה ${esc(t.sequence)}</span></div></td></tr>`;
    }).join('');
    return `<div class="supplier-year-preview-scroll" tabindex="0" role="region" aria-label="התנועות סביב גבול השנה"><table class="supplier-year-preview-table"><thead><tr>${supplierTransactionHeaders()}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

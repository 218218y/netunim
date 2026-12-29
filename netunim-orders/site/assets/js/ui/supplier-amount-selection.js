import { money } from '../core/money.js';

export function clearSupplierAmountSelection() {
    const bar = document.querySelector('#supplierSelectionTotal');
    if (!bar || bar.hidden) return;
    for (const cell of bar.closest('.supplier-table-panel').querySelectorAll('.amount-selected')) {
        cell.classList.remove('amount-selected');
    }
    bar.hidden = true;
}

export function handleSupplierAmountClick(event) {
    if (!event.ctrlKey && !event.metaKey) {
        clearSupplierAmountSelection();
        return;
    }
    const cell = event.target.closest?.('[data-supplier-agorot]');
    if (!cell) return;

    const panel = cell.closest('.supplier-table-panel');
    const bar = panel.querySelector('#supplierSelectionTotal');
    cell.classList.toggle('amount-selected');
    const selected = panel.querySelectorAll('.amount-selected');
    bar.hidden = selected.length === 0;
    if (bar.hidden) return;

    let agorot = 0;
    for (const amount of selected) agorot += Number(amount.dataset.supplierAgorot);
    bar.querySelector('span').textContent = selected.length === 1 ? 'תא אחד נבחר' : `נבחרו ${selected.length} תאים`;
    bar.querySelector('bdi').textContent = money(agorot / 100);
}

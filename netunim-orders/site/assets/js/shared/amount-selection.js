const scopeSelector = '[data-amount-selection]';
const cellSelector = '[data-amount-agorot]';
const interactiveSelector = 'a, button, input, select, textarea, summary, [contenteditable]';
const money = new Intl.NumberFormat('he-IL', {
  style: 'currency', currency: 'ILS', minimumFractionDigits: 2, trailingZeroDisplay: 'stripIfInteger',
});
let activeBar;

export function amountSelectionAttr(value) {
  if (value == null || value === '') return '';
  const number = Number(value);
  const agorot = Math.sign(number) * Math.round((Math.abs(number) + Number.EPSILON) * 100);
  return Number.isSafeInteger(agorot) ? ` data-amount-agorot="${agorot}" title="Ctrl + לחיצה להוספה לסכום או להסרה ממנו"` : '';
}

// Debit columns and card statements use positive values for charges.
export function debitSelectionAttr(value) {
  return value == null || value === '' ? '' : amountSelectionAttr(-Number(value));
}

export function amountSelectionTotalMarkup({floating = false} = {}) {
  return `<div class="amount-selection-total${floating ? ' amount-selection-floating' : ''}" data-amount-selection-total role="status" aria-atomic="true" hidden><span></span><strong>סה״כ מסומן <bdi dir="ltr"></bdi></strong></div>`;
}

export function clearAmountSelection() {
  if (!activeBar) return;
  for (const cell of activeBar.closest(scopeSelector)?.querySelectorAll('.amount-selected') || []) {
    cell.classList.remove('amount-selected');
  }
  activeBar.hidden = true;
  activeBar = null;
}

export function handleAmountSelectionClick(event) {
  if (!event.ctrlKey && !event.metaKey) {
    clearAmountSelection();
    return;
  }
  const cell = event.target.closest?.(cellSelector);
  if (!cell || cell.contains(event.target.closest(interactiveSelector))) return;
  const scope = cell.closest(scopeSelector);
  const bar = scope?.querySelector('[data-amount-selection-total]');
  if (!bar) return;
  if (activeBar !== bar) clearAmountSelection();
  activeBar = bar;
  cell.classList.toggle('amount-selected');
  const selected = scope.querySelectorAll('.amount-selected');
  if (!selected.length) {
    clearAmountSelection();
    return;
  }

  let agorot = 0;
  for (const amount of selected) agorot += Number(amount.dataset.amountAgorot);
  bar.querySelector('span').textContent = selected.length === 1 ? 'תא אחד נבחר' : `נבחרו ${selected.length} תאים`;
  const total = bar.querySelector('bdi');
  const direction = agorot < 0 ? 'חובה' : agorot > 0 ? 'זכות' : 'מאוזן';
  total.dataset.sign = Math.sign(agorot);
  total.textContent = money.format(Math.abs(agorot) / 100);
  total.title = direction;
  bar.setAttribute('aria-label', `סה״כ מסומן ${direction} ${total.textContent}`);
  bar.hidden = false;
}

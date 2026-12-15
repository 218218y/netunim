// A browser-local presentation preference, separate from the active year filter.
const STORAGE_KEY = 'orders.supplier.year-view.v1';

function isDefaultYearView(value) {
  return value === 'current' || value === 'all';
}

export function readSupplierYearDefault(storage) {
  try {
    const value = (storage ?? globalThis.localStorage)?.getItem(STORAGE_KEY);
    return isDefaultYearView(value) ? value : 'current';
  } catch {
    return 'current';
  }
}

export function supplierYearDefault(supplierUi) {
  return isDefaultYearView(supplierUi.supplierYearDefault) ? supplierUi.supplierYearDefault : 'current';
}

// Only an explicit selection of Current or All may change the default.
export function rememberSupplierYearDefault(supplierUi, value, storage) {
  if (!isDefaultYearView(value)) return;
  supplierUi.supplierYearDefault = value;
  try {
    (storage ?? globalThis.localStorage)?.setItem(STORAGE_KEY, value);
  } catch {
    // A restricted browser must still allow the selection for this session.
  }
}

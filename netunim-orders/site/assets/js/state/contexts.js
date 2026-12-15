// A browser-local presentation preference, separate from the active year filter.
const SUPPLIER_YEAR_VIEW_KEY = 'orders.supplier.year-view.v1';

function isDefaultYearView(value) {
  return value === 'current' || value === 'all';
}

function readSupplierYearDefault() {
  try {
    const value = globalThis.localStorage?.getItem(SUPPLIER_YEAR_VIEW_KEY);
    return isDefaultYearView(value) ? value : 'current';
  } catch {
    return 'current';
  }
}

export function getSupplierYearDefault(supplierUi) {
  return isDefaultYearView(supplierUi.supplierYearDefault) ? supplierUi.supplierYearDefault : 'current';
}

// Only an explicit selection of Current or All may change the default.
export function rememberSupplierYearDefault(supplierUi, value) {
  if (!isDefaultYearView(value)) return;
  supplierUi.supplierYearDefault = value;
  try {
    globalThis.localStorage?.setItem(SUPPLIER_YEAR_VIEW_KEY, value);
  } catch {
    // A restricted browser must still allow the selection for this session.
  }
}

export function createContexts(){
const defaultYearView=readSupplierYearDefault();
return {
  model:{
    state:null
  },
  ui:{
    currentView:'supplier',
    kupaSubView:'bank',
    bankAccountView:'business',
    bankDataView:'history',
    bankDateMode:'all',
    bankDateFrom:'',
    bankDateTo:'',
    bankSearchValue:'',
    creditSearchValue:'',
    bankSyncOpen:false,
    creditSyncOpen:false,
    creditForecastOpen:false,
    checksForecastOpen:false,
    creditView:'rolling12',
    creditAccountFilter:'all',
    creditProviderFilter:'all',
    creditCardFilter:'all',
    creditDetailMode:'upcoming',
    creditDetailChargeDay:'all',
    creditDetailFocus:null,
    checkTab:'open',
    checkAccount:'all',
    checkYear:'all',
    checkSearchValue:'',
    summarySupplierYearView:'current',
    scrollViewportMemory:new Map(),
    checksBulkMode:false,
    checksBulkSelected:new Set(),
    checksBulkAnchorId:null,
    pendingJsonRestore:null,
    cloudBackupCatalog:null,
    cloudBackupRaw:null,
    cloudBackupVisibleLimit:8,
    cloudBackupHasMore:false,
    cloudBackupLoading:false,
    cloudBackupLoadingMore:false,
    cloudBackupError:'',
    pendingCloudBackup:null
  },
  supplierUi:{
    currentSupplierId:null,
    filterMode:'all',
    searchText:'',
    supplierYearDefault:defaultYearView,
    supplierYearView:defaultYearView,
    supplierOrderDraft:[],
    supplierViewportMemory:new Map(),
    supplierBulkMode:false,
    supplierBulkSelected:new Set(),
    supplierBulkAnchorId:null,
    supplierMoveTargetId:null
  },
  customerUi:{
    customerTab:'debts',
    customerFilter:'all',
    customerSearch:'',
    customerBulkMode:false,
    customerBulkSelected:new Set(),
    customerBulkAnchorId:null
  },
  serviceUi:{
    serviceFilter:'all',
    serviceSearch:'',
    serviceBulkMode:false,
    serviceBulkSelected:new Set(),
    serviceBulkAnchorId:null
  },
  warehouseUi:{
    warehouseTab:'stock',
    inventoryLocation:'',
    inventoryGrouping:'category',
    inventoryFilter:'',
    inventoryHistoryItem:'',
    warehouseSearch:'',
    inventoryCategoryOrderDraft:[],
    warehouseBulkMode:false,
    warehouseBulkSelected:new Set(),
    warehouseBulkAnchorId:null,
    warehouseOrdersPickedOpen:false,
    inventoryCategoryOpen:new Set(),
    inventoryLocationOpen:new Set()
  },
  notesUi:{
    notesTab:'notes',
    notesSheetId:'',
    notesSheetSearchValue:'',
    notesBulkMode:false,
    notesBulkSelected:new Set(),
    notesBulkAnchorId:null
  },
  calendarUi:{
    viewMode:'week',
    focusDate:'',
    calendars:[],
    events:[],
    displayEvents:[],
    pending:[],
    eventMap:new Map(),
    cacheFetchedAt:null,
    cacheRangeStart:'',
    cacheRangeEnd:''
  },
  calendarSession:{
    accessToken:'',
    tokenExpiresAt:0,
    connected:false,
    accountVerified:false,
    accountId:'',
    autoConnect:false,
    expectedAccountId:'',
    syncing:false,
    lastSyncAt:null,
    lastError:''
  },
  files:{
    dirHandle:null,
    dirPermission:'unknown',
    folderLastError:''
  },
  tab:{
    primaryTab:true,
    primaryTabReady:false,
    readOnlyTab:false
  },
  session:{
    lastCloudState:null,
    cloudRevision:0,
    cloudUpdatedAt:null,
    cloudBusy:false,
    localGeneration:0,
    cloudSaveRequested:false,
    cloudSaveMessage:'',
    cloudConflictBlocked:false,
    startupSync:{
      active:false,
      domains:{
        orders:{required:false,state:'idle',error:''},
        checks:{required:false,state:'idle',error:''},
        finance:{required:false,state:'idle',error:''}
      }
    }
  },
  checksSession:{
    checksGeneration:0,
    checksCloudRevision:0,
    checksCloudUpdatedAt:null,
    checksCloudBase:null,
    checksBankEvents:null,
    checksCloudBusy:false,
    checksCloudLastError:'',
    checksSaveRequested:false,
    checksSaveMessage:'',
    kupaNetReadout:null,
    kupaCloudReadState:null,
    kupaReadRevision:0,
    financeReadRevision:0,
    financeReadUpdatedAt:null,
    sharedChecksSaveMessage:''
  }
};
}

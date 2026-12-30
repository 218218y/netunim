"""Search/summary parity through actual input, filter, year and edit events."""
from browser_harness import BrowserSession, ROOT

with BrowserSession(ROOT/'netunim-orders/site', 'supplier-search') as browser:
    result = browser.evaluate("""(async()=>{
      const {money}=await import('./assets/js/core/money.js');
      state=normalizeState({suppliers:[{id:'S',name:'Office Supplier',active:true}],transactions:[
        {id:'A',supplierId:'S',sequence:1,action:'Office Supplies',debit:100,note:'ציוד',supplied:false,yearEnd:2025},
        {id:'B',supplierId:'S',sequence:2,action:'Other Goods',debit:20,credit:5.25,supplied:false},
      ]});
      const head=await mainStorageV2.cloudState();
      await mainStorageV2.replaceLocalAuthoritativeState(state,{boundaryId:'supplier-search-fixture',expectedSeq:head.seq});
      currentSupplierId='S';currentView='supplier';supplierYearView='all';filterMode='all';searchText='';renderSupplier();
      const originalA=document.querySelector('tr[data-tx-id="A"]'),originalB=document.querySelector('tr[data-tx-id="B"]');
      const draft=originalB.querySelector('.col-note input');draft.value='UNSAVED retained draft';
      const visible=()=>[...document.querySelectorAll('tbody tr[data-tx-id]')].filter(row=>!row.hidden).map(row=>row.dataset.txId);
      const summary=()=>document.querySelector('[data-supplier-summary="debit"]').textContent;
      const frame=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const query=async value=>{
        const input=document.querySelector('.supplier-search');input.value=value;
        input.dispatchEvent(new Event('input',{bubbles:true}));
        const deadline=performance.now()+2000;
        do{await frame()}while(searchText!==value&&performance.now()<deadline);
        if(searchText!==value)throw Error('deferred input did not commit');
        return JSON.stringify({rows:visible(),summary:summary()});
      };
      const bar=document.querySelector('[data-amount-selection-total]');
      const select=cell=>cell.dispatchEvent(new MouseEvent('click',{bubbles:true,ctrlKey:true}));
      const checkSelection=(count,total)=>{
        const selected=document.querySelectorAll('.amount-selected');
        if(selected.length!==count||!!bar.offsetHeight!==!!count)throw Error('wrong selection visibility or count: '+count);
        if(count&&bar.querySelector('bdi').textContent!==money(Math.abs(total)))throw Error('wrong selection total: '+bar.textContent);
        if(count&&Number(bar.querySelector('bdi').dataset.sign)!==Math.sign(total))throw Error('wrong net direction');
        if(count&&getComputedStyle(selected[0]).outlineStyle!=='solid')throw Error('missing cell highlight');
      };
      const debitA=originalA.querySelector('.col-money b'),creditB=originalB.querySelector('.col-money.goodtext');
      const beforeSelection=JSON.stringify(state.transactions);
      select(originalA.querySelector('.col-money.goodtext'));checkSelection(0);
      select(debitA);select(originalB.querySelector('.col-money.badtext'));checkSelection(2,-120);
      select(creditB);checkSelection(3,-114.75);
      select(originalB.querySelector('.col-balance'));checkSelection(4,-229.50);
      select(creditB);checkSelection(3,-234.75);
      document.dispatchEvent(new KeyboardEvent('keyup',{key:'Control',bubbles:true}));checkSelection(3,-234.75);
      document.body.click();checkSelection(0);
      select(originalA.querySelector('.col-balance'));checkSelection(1,-100);
      select(debitA);checkSelection(2,-200);
      select(debitA);select(originalA.querySelector('.col-balance'));checkSelection(0);
      select(debitA);debitA.click();checkSelection(0);
      if(JSON.stringify(state.transactions)!==beforeSelection||supplierBulkSelected.size)throw Error('amount selection changed ledger or bulk selection');
      select(creditB);
      // Single-supplier search excludes the supplier's own name, as does its DOM index.
      const reference=await query('office');
      checkSelection(0);
      await query('');
      if(document.querySelector('tr[data-tx-id="A"]')!==originalA||document.querySelector('tr[data-tx-id="B"]')!==originalB)throw Error('filter recreated rendered row nodes');
      if(draft.value!=='UNSAVED retained draft'||state.transactions.find(row=>row.id==='B').note)throw Error('filter lost or persisted an unsaved row draft');
      const searchInput=document.querySelector('.supplier-search');searchInput.focus();searchInput.setSelectionRange(1,3);
      await query('office');
      if(document.activeElement!==searchInput)throw Error('filter stole search focus');
      if(JSON.parse(reference).rows.join()!=='A')throw Error('lowercase search failed: '+reference+' '+document.querySelector('.supplier-year-select')?.value+' '+JSON.stringify([...document.querySelectorAll('tbody tr[data-tx-id]')].map(row=>({id:row.dataset.txId,search:row.dataset.search,hidden:row.hidden}))));
      if(!summary().includes('100'))throw Error('summary includes a hidden row');
      for(const value of ['Office','OFFICE',' office '])if(await query(value)!==reference)throw Error('case/summary mismatch');
      const filter=document.querySelector('[data-action="filter-mode-2"]');filter.click();await frame();
      if(await query('OFFICE')!==reference)throw Error('filter rerender changed search');
      const year=document.querySelector('.supplier-year-select');year.value='2025';year.dispatchEvent(new Event('change',{bubbles:true}));await frame();
      if(await query('office')!==reference)throw Error('year rerender changed search');
      const note=document.querySelector('tr[data-tx-id="A"] .col-note input');
      await query('ציוד');note.value='English NOTE';note.dispatchEvent(new Event('blur',{bubbles:true}));await frame();
      if(visible().length)throw Error('edited search index is stale');
      if(await query('english')!==await query('ENGLISH')||visible().join()!=='A')throw Error('edited note search/summary mismatch');
      const resetYear=document.querySelector('.supplier-year-select');resetYear.value='all';resetYear.dispatchEvent(new Event('change',{bubbles:true}));await frame();
      await query('');if(visible().length!==2)throw Error('empty query did not restore rows');
      supplierBulkMode=true;renderSupplier();
      const bulkB=document.querySelector('tr[data-tx-id="B"] .bulk-check');
      bulkB.checked=true;bulkB.dispatchEvent(new Event('change',{bubbles:true}));await frame();
      await query('office');
      if(!supplierBulkSelected.has('B'))throw Error('filtered bulk selection lost its identity');
      const beforePreview=JSON.stringify(state.transactions);
      document.getElementById('supplierBulkYear').click();
      const previewDeadline=performance.now()+5000;
      while(!document.querySelector('#modal .supplier-year-preview-table')&&performance.now()<previewDeadline)await frame();
      const preview=document.querySelector('#modal .supplier-year-preview-table');
      if(!preview)throw Error('Year boundary preview did not open through the bulk action');
      if([...preview.querySelectorAll('td.col-seq')].map(cell=>cell.textContent).join()!=='1,2')throw Error('Preview omitted a filtered transaction');
      const target=preview.querySelector('.supplier-year-target-row'),divider=preview.querySelector('.supplier-year-divider');
      if(target?.querySelector('.col-seq').textContent!=='2'||target.nextElementSibling!==divider)throw Error('Year divider does not follow the selected transaction');
      if(preview.querySelector('[data-action], [data-tx-id], button, input'))throw Error('Preview contains editable or bulk-selection controls');
      if(getComputedStyle(target.querySelector('td.tri-status-no')).backgroundColor!==getComputedStyle(bulkB.closest('tr').querySelector('td.tri-status-no')).backgroundColor)throw Error('Preview did not preserve transaction status color');
      if(document.getElementById('modal').getBoundingClientRect().width<=760&&innerWidth>1150)throw Error('Desktop year boundary modal did not expand');
      document.querySelector('#modal .modal-foot [data-action="close-modal"]').click();await frame();
      if(document.getElementById('modalBackdrop').classList.contains('open')||document.getElementById('confirmBackdrop').classList.contains('open'))throw Error('Read-only preview caused an unexpected draft confirmation');
      if(JSON.stringify(state.transactions)!==beforePreview||!supplierBulkSelected.has('B'))throw Error('Opening/cancelling the preview changed transactions or selection');
      await query('');
      if(document.querySelector('tr[data-tx-id="B"] .bulk-check')!==bulkB||!bulkB.checked)throw Error('bulk row was recreated or unchecked');
      const scroll=document.querySelector('.supplier-table-panel .table-wrap');
      scroll.scrollLeft=25;await query('office');
      if(document.querySelector('.supplier-table-panel .table-wrap')!==scroll)throw Error('search replaced its scroll host');
      await query('');
      const input=document.querySelector('.supplier-search');input.value='office';input.dispatchEvent(new Event('input',{bubbles:true}));
      if(state.transactions[0].action!=='Office Supplies'||state.transactions[0].note!=='English NOTE')throw Error('search changed business data');
      await mainStorageV2.flush();return true;
    })()""")
    assert result is True
    assert not browser.drain_serious_errors()
    print('PASS supplier search case/summary parity, Hebrew, filter/year rerenders, edited rows and empty input')

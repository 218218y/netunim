from browser_harness import BrowserSession, ROOT
import base64

for app in ('kupa', 'orders'):
    with BrowserSession(ROOT / f'netunim-{app}/site', app+'-amount-range') as browser:
        for width in (390,1280):
            browser.call('Emulation.setDeviceMetricsOverride', {'width':width,'height':900,'deviceScaleFactor':1,'mobile':False})
            for kind in ('bank', 'credit'):
                setup = ("document.getElementById('connectScreen').style.display='none';state=normalizeState(fixture);domainRevisions.touchAll();ui.currentPage='"+kind+"';ui.expensesTab='credit';"+
                         ("bank.presentation.renderBank();" if kind == 'bank' else "credit.renderCredit();")) if app == 'kupa' else (
                             "kupaCloudReadState=fixture;state.checks=[];domainRevisions.touchAll();ui.currentView='kupa';ui.kupaSubView='"+kind+"';finance.presentation.renderKupa();")
                prefix = '' if app == 'kupa' else 'orders-'
                selector = '.bank-transactions-table' if kind == 'bank' else '.credit-detail-table'
                expression = r"""(async()=>{
                  const check=(value,message)=>{if(!value)throw Error(message)};
                  const rows=[[-100,100],[200.25,200],[-300,300],[100,400]].map(([amount,label])=>({id:'T'+label,status:'completed',date:'2026-11-01',processedDate:'2026-11-20',amount,
                    originalAmount:amount,originalCurrency:'ILS',chargedAmount:amount,chargedCurrency:'ILS',description:'movement-'+label}));
                  const fixture={version:4,credits:[],checks:[],expenses:[],cash:[],cards:[],bank:{feed:{balance:1000,syncedAt:'2026-11-15',transactions:rows}},
                    creditSync:{version:4,profiles:[{profileId:'P',provider:'max',accounts:[{accountNumber:'C',txns:rows}]}],cardMappings:{'P:C':{included:true}}}};
                  ui.bankDateMode='all';ui.creditDetailMode='all';ui.creditView='all';
                  __SETUP__
                  const scope=document.querySelector('__SELECTOR__').closest('[data-amount-selection]');
                  const selectionTotal=()=>scope.querySelector('[data-amount-selection-total]');
                  const ctrlClick=cell=>cell.dispatchEvent(new MouseEvent('click',{bubbles:true,ctrlKey:true}));
                  const checkTotal=amount=>{
                    const total=selectionTotal().querySelector('bdi');
                    check(Number(total.textContent.replace(/[^\d.-]/g,''))===Math.abs(amount),'wrong selected amount: '+total.textContent);
                    const [red,green]=getComputedStyle(total).color.match(/\d+/g).map(Number);
                    check(amount===0?getComputedStyle(total).color===getComputedStyle(selectionTotal()).color:
                      amount>0?green>red:red>green,'wrong total color: '+getComputedStyle(total).color);
                  };
                  const movement=label=>[...scope.querySelectorAll('tbody tr')].find(row=>row.textContent.includes('movement-'+label));
                  const isBank='__KIND__'==='bank';
                  const chargeCell=row=>row.querySelector('.credit-detail-charge [data-amount-agorot]');
                  const first=isBank?movement(100).querySelector('td.debit'):chargeCell(movement(100));
                  const second=isBank?movement(200).querySelector('td.credit'):chargeCell(movement(200));
                  check(first&&second,'missing selectable movement');
                  const selection=getSelection();
                  selection.selectAllChildren(first);
                  check(selection.toString().includes('100'),'cannot select an individual amount');
                  selection.selectAllChildren(first.closest('tbody'));
                  const copied=selection.toString();
                  check(copied.includes('200.25')&&copied.includes('300'),'table selection omitted amounts');
                  selection.removeAllRanges();
                  ctrlClick(first);checkTotal(-100);
                  const offset=isBank?movement(400).querySelector('td.credit'):chargeCell(movement(400));
                  ctrlClick(offset);checkTotal(0);
                  ctrlClick(offset);checkTotal(-100);
                  ctrlClick(second);
                  check(!selectionTotal().hidden&&scope.querySelectorAll('.amount-selected').length===2,'both movements should be selected');
                  checkTotal(100.25);
                  ctrlClick(first);
                  checkTotal(200.25);
                  document.body.click();
                  check(selectionTotal().hidden&&!scope.querySelector('.amount-selected'),'normal click did not clear movement selection');
                  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
                  const checkEventually=async(test,message)=>{for(let i=0;i<50;i++){if(test())return;await wait(20)}check(false,message)};
                  const rangeInput=side=>document.querySelector('[data-change="__PREFIX____KIND__-amount-'+side+'"]');
                  const change=(side,value)=>{const input=rangeInput(side);check(input,'missing range input');input.value=value;input.dispatchEvent(new Event('change',{bubbles:true}))};
                  const host=document.querySelector('.movement-search'),button=host.querySelector('[popovertarget]'),panel=host.querySelector('[popover]');
                  check(!panel.matches(':popover-open')&&panel.getBoundingClientRect().height===0,'range fields are always visible');
                  const bounds=host.getBoundingClientRect(),toggle=button.getBoundingClientRect();
                  check(bounds.width>120&&toggle.width>20,'search is not visible');
                  check(toggle.left>=bounds.left&&toggle.right<bounds.left+45,'advanced button is not at the left edge of search');
                  button.click();check(panel.matches(':popover-open'),'advanced search did not open');
                  const popup=panel.getBoundingClientRect();check(popup.left>=0&&popup.right<=innerWidth,'popup overflows viewport');
                  for(const input of panel.querySelectorAll('input')){
                    input.value='150';input.stepUp();check(input.value==='151','amount arrow must increase by one shekel');
                    input.stepDown();check(input.value==='150','amount arrow must decrease by one shekel');input.value='';
                  }
                  const resultSelector='__SELECTOR__ tbody',initialResults=document.querySelector(resultSelector);
                  let priorResults=initialResults,redraws=0;
                  const observer=new MutationObserver(()=>{const current=document.querySelector(resultSelector);if(current!==priorResults){redraws++;priorResults=current}});
                  observer.observe(document.body,{childList:true,subtree:true});
                  const stepper=rangeInput('from');stepper.focus();stepper.value='145';
                  for(let i=0;i<5;i++){
                    stepper.stepUp();
                    stepper.dispatchEvent(new Event('input',{bubbles:true}));
                    stepper.dispatchEvent(new Event('change',{bubbles:true}));
                  }
                  check(document.querySelector(resultSelector)===initialResults,'stepping redraws the results synchronously');
                  await checkEventually(()=>document.querySelector(resultSelector)!==initialResults,'stepping did not refresh results');
                  observer.disconnect();check(redraws===1,'range edits did not coalesce into a single redraw');
                  check(document.activeElement===stepper&&panel.matches(':popover-open')&&stepper.value==='150','stepping disturbed input focus or value');
                  change('from','150.25');
                  check(document.querySelector('[popover]').matches(':popover-open'),'editing first bound closed the panel');
                  change('to','250.75');
                  await checkEventually(()=>!document.querySelector(resultSelector).textContent.includes('movement-300'),'upper bound did not refresh results');
                  check(document.querySelector('[data-change="__PREFIX____KIND__-amount-from"]').value==='150.25'&&document.querySelector('[data-change="__PREFIX____KIND__-amount-to"]').value==='250.75','typed cents must be retained');
                  const text=document.querySelector('__SELECTOR__ tbody')?.textContent||'';
                  check(text.includes('movement-200')&&!text.includes('movement-100')&&!text.includes('movement-300'),'incorrect filtered table: '+text);
                  change('from','');change('to','');
                  await checkEventually(()=>document.querySelector(resultSelector).textContent.includes('movement-100'),'clearing did not refresh results');
                  check(document.querySelector('__SELECTOR__ tbody').textContent.includes('movement-100'),'clear did not restore movements');
                  check(document.documentElement.scrollWidth<=innerWidth,'horizontal page overflow');
                  return true;
                })()"""
                assert browser.evaluate(expression.replace('__SETUP__', setup).replace('__PREFIX__', prefix)
                                        .replace('__KIND__', kind).replace('__SELECTOR__', selector))
                target=ROOT/'.work/screenshots'/f'{app}-{kind}-{width}-advanced.png'
                target.parent.mkdir(parents=True,exist_ok=True)
                target.write_bytes(base64.b64decode(browser.call('Page.captureScreenshot',{'format':'png'})['result']['data']))
                browser.call('Input.dispatchKeyEvent',{'type':'keyDown','key':'Escape','code':'Escape','windowsVirtualKeyCode':27})
                browser.call('Input.dispatchKeyEvent',{'type':'keyUp','key':'Escape','code':'Escape','windowsVirtualKeyCode':27})
                assert browser.evaluate("!document.querySelector('[popover]').matches(':popover-open')")
        assert not browser.drain_serious_errors()
        print('PASS', app, 'bank/credit range actions, actual filtering and clearing')

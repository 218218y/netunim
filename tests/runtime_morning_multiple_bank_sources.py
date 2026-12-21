"""Two customer transfers settled by one Morning document, through native clicks."""
import base64
from browser_harness import BrowserSession, ROOT
from runtime_morning_cloud import LOCAL_CLOUD

SETUP = '(async()=>{await appReady;syncDocument.stopPolling();finance.runtime.stop();calendarRuntime.dispose();' + LOCAL_CLOUD + r"""
 const day=offset=>new Date(Date.now()-offset*864e5).toISOString().slice(0,10),row=(archiveId,amount,offset,extra={})=>({id:'bank-'+archiveId,mergeKey:'bank-'+archiveId,archiveId,amount,date:day(offset),processedDate:day(offset),currency:'ILS',status:'completed',description:'זיכוי מהעברה',partyName:'לקוח שתי העברות',bankReference:'99'+archiveId,...extra});
 const transactions=[row(71,600.1,9,{senderAccount:{bankNumber:'12',branchNumber:'600',accountNumber:'0012345'}}),row(72,400.25,2,{senderAccount:{bankNumber:'10',branchNumber:'800',accountNumber:'0054321'}}),row(73,75,4,{partyName:'לקוח אחר'})];
 const bank={source:'hapoalim',currentBalance:100,archiveInitialized:true,archiveVersion:2,bankSyncAt:new Date().toISOString(),feed:{accountNumber:'fixture',balance:100,syncedAt:new Date().toISOString(),transactions}};
 checksSession.kupaCloudReadState={bank,creditSync:{profiles:[],errors:[]}};checksSession.kupaReadRevision=1;checksSession.financeReadRevision=1;
 cloudTransport.readBankTransactions=async()=>structuredClone(transactions);cloudTransport.readBankTransactionSnapshot=async()=>null;
 const calls=globalThis.multiBankCalls=[],documentId='00000000-0000-4000-8000-000000000001';
 cloudAuth.supaFetch=async(_path,options)=>{
  const request=JSON.parse(options.body);calls.push(request);let data={ok:true};
  if(request.action==='status')data={ok:true,configured:true,available:true,environment:'sandbox',operation:null};
  if(request.action==='report_page')data={ok:true,version:1,...request,environment:'sandbox',pageSize:50,total:0,pages:0,readAt:new Date().toISOString(),items:[]};
  if(request.action==='reserve')data={ok:true,reserved:true,operation:{operation_id:request.operation_id,state:'reserved'}};
  if(request.action==='create'){
   const at=new Date().toISOString(),ids=[request.source.bankTransactionId,...(request.source.additionalBankTransactionIds||[])],linked=ids.map((transactionId,index)=>({transactionId,linkId:900+index,handledAt:at}));
   data={ok:true,verified:true,document:{id:documentId,number:'5001',type:request.document.type,amount:request.document.amount},bank_link_pending:false,bank_link:{pending:false,...linked[0],transactions:linked,operationId:request.operation_id,documentId,documentNumber:'5001',documentType:request.document.type,documentAmount:request.document.amount,verifiedAt:at}};
  }
  return Response.json(data);
 };
 switchView('customers');document.querySelector('[data-action="open-morning-standalone"]').click();
 return true;
})()"""

VIEW = r"""(()=>{
 const element=id=>document.getElementById(id),visible=node=>!!node&&!node.hidden&&node.getClientRects().length>0&&getComputedStyle(node).visibility!=='hidden';
 const button=name=>document.querySelector('#modal [data-action="morning-bank-transaction-'+name+'"]'),modal=element('modal');
 return {client:element('morningClientName')?.value,amount:element('morningAmount')?.value,date:element('morningDocumentDate')?.value,
  payments:[...document.querySelectorAll('#modal [data-payment-row]')].map(row=>({title:row.querySelector('b').textContent,price:row.querySelector('[data-payment-field="price"]').value,account:row.querySelector('[data-payment-field="bankAccount"]').value,reference:row.querySelector('[data-payment-field="transactionId"]').value,locked:row.querySelector('[data-payment-field="price"]').readOnly})),
  add:visible(button('add')),addText:button('add')?.textContent.trim(),adding:!!button('add')?.classList.contains('is-adding'),clear:visible(button('clear')),clearText:button('clear')?.textContent.trim(),
  catalog:visible(element('morningBankTransactionResults')),focused:document.activeElement?.id||'',selected:visible(element('morningBankTransactionSelected'))?element('morningBankTransactionSelected').textContent.replace(/\s+/g,' ').trim():'',
  linkedRows:[...document.querySelectorAll('#modal [data-bank-transaction-row][aria-pressed="true"]')].map(row=>Number(row.dataset.bankTransactionId)),
  match:element('morningPaymentMatch')?.textContent,overflow:modal.scrollWidth>modal.clientWidth+1,invoiceDisabled:document.querySelector('#modal input[name="morningDocumentType"][value="305"]')?.disabled};
})()"""


def run(width):
    with BrowserSession(ROOT / 'netunim-orders/site', f'morning-multiple-bank-sources-{width}') as browser:
        browser.call('Emulation.setDeviceMetricsOverride', {'width': width, 'height': 1000, 'deviceScaleFactor': 1, 'mobile': width < 800})

        def wait(expression, label):
            assert browser.evaluate('(async()=>{for(let i=0;i<150;i++){if(' + expression + ')return true;'
                                    'await new Promise(resolve=>setTimeout(resolve,20))}return false})()'), label

        def click(selector):
            point = browser.evaluate(
                '(()=>{const node=document.querySelector(' + repr(selector) + ");if(!node)return null;node.scrollIntoView({block:'center',behavior:'instant'});"
                'const box=node.getBoundingClientRect(),x=box.left+box.width/2,y=box.top+box.height/2;'
                'return {x,y,hit:node.contains(document.elementFromPoint(x,y))}})()')
            assert point and point['hit'], (selector, point, browser.evaluate(VIEW))
            for kind in ('mousePressed', 'mouseReleased'):
                browser.call('Input.dispatchMouseEvent', {'type': kind, 'x': point['x'], 'y': point['y'], 'button': 'left', 'clickCount': 1})

        def view():
            result = browser.evaluate(VIEW)
            assert not result['overflow'], ('the linked transactions overflow the form', width, result)
            return result

        def picture(name):
            target = ROOT / '.work/screenshots' / f'morning-multiple-bank-{name}-{width}.png'
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(base64.b64decode(browser.call('Page.captureScreenshot', {'format': 'png'})['result']['data']))

        action = '#modal [data-action="morning-bank-transaction-{}"]'.format
        choice = '#modal [data-bank-transaction-row][data-bank-transaction-id="{}"]'.format
        assert browser.evaluate(SETUP, timeout=30)
        wait("document.querySelectorAll('#modal [data-bank-transaction-row]').length===3", 'the catalog did not load')
        wait("!document.querySelector('#modal [data-action=\"morning-create\"]').disabled", 'issuance is not available')
        before = view()
        assert not before['add'] and not before['clear'] and not before['catalog'], before

        click('#morningBankTransactionSearch')
        assert view()['catalog'], 'the search field opens the catalog'
        click(choice(71))
        one = view()
        assert one['add'] and one['clear'] and not one['catalog'], one
        assert one['addText'].endswith('הוסף קישור לתנועה נוספת') and one['clearText'] == 'בטל קישור', one
        assert one['amount'] == '600.10' and [row['title'] for row in one['payments']] == ['תקבול מתנועת הבנק'], one
        picture('one')

        click(action('add'))
        adding = view()
        assert adding['catalog'] and adding['adding'] and adding['focused'] == 'morningBankTransactionSearch', adding
        assert adding['linkedRows'] == [71] and len(adding['payments']) == 1, adding
        picture('adding')
        click(action('add'))
        cancelled = view()
        assert not cancelled['catalog'] and not cancelled['adding'] and cancelled['payments'] == one['payments'], cancelled
        click(action('add'))
        click(choice(72))
        two = view()
        assert not two['catalog'] and two['amount'] == '1000.35' and two['match'] == 'תואם לסכום המסמך', two
        assert [(row['price'], row['account'], row['reference'], row['locked']) for row in two['payments']] == [
            ('600.10', '0012345', '9971', True), ('400.25', '0054321', '9972', True)], two
        assert '2 תנועות מקושרות למסמך' in two['selected'] and two['clearText'] == 'בטל את כל הקישורים', two
        assert sorted(two['linkedRows']) == [71, 72] and two['invoiceDisabled'], two
        browser.evaluate("document.getElementById('morningBankTransactionSelected').scrollIntoView({block:'center',behavior:'instant'})")
        picture('two')

        # One of three links can be removed without touching the other receipts.
        click(action('add'))
        click(choice(73))
        assert view()['amount'] == '1075.35'
        click(action('unlink') + '[data-click-arg0="73"]')
        assert view()['payments'] == two['payments'] and view()['amount'] == '1000.35'

        click('#modal [data-action="morning-create"]')
        wait("document.getElementById('confirmBackdrop')?.classList.contains('open')", 'issuance was not confirmed')
        click('#confirmAccept')
        wait("multiBankCalls.some(call=>call.action==='create')", 'the document was not issued')
        created = browser.evaluate("multiBankCalls.filter(call=>call.action==='create')")
        assert len(created) == 1, created
        source, document = created[0]['source'], created[0]['document']
        assert source['bankTransactionId'] == 71 and source['additionalBankTransactionIds'] == [72], source
        assert document['amount'] == 1000.35, document
        assert [(row['type'], row['price'], row['bankTransactionId'], row['transactionId']) for row in document['payment']] == [
            (4, 600.1, 71, '9971'), (4, 400.25, 72, '9972')], document
        # Both rows of the local bank view now show the verified document.
        linked = "checksSession.kupaCloudReadState.bank.feed.transactions.filter(row=>row.documentLinks?.length===1&&row.handledAt).map(row=>row.archiveId)"
        wait(linked + '.length===2', 'both transactions were not confirmed')
        assert sorted(browser.evaluate(linked)) == [71, 72]
        assert not browser.drain_serious_errors()
    print(f'PASS Morning document for two bank transfers at {width}px: native add, exact receipts, removal, one issuance and two confirmed links')


for size in (1440, 390):
    run(size)

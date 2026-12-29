import {todayISO} from '../../core/dates.js';
import {decimalMoney, moneyWithCents} from '../../core/money.js';
import {cashBalanceData, rightsBalanceData, OPENING_BALANCE_TYPE} from './model.js';

const RESET_DESCRIPTION='יתרת פתיחה-איפוס';
const LEDGER_NAMES={cash:'מזומן',rights:'מעשר'};

// Dependencies are supplied by the composition root; this module has no startup side effects.
export function createDomainsCashController({model, saveState, toast, confirmDialog, captureSourceScope, onLedgerReset}){
const pendingResets=new Set();
function validIsoDate(value){
  const text=String(value||'').trim();
  if(!text)return true;
  const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if(!match)return false;
  const year=Number(match[1]),month=Number(match[2]),day=Number(match[3]);
  const d=new Date(Date.UTC(year,month-1,day));
  return d.getUTCFullYear()===year&&d.getUTCMonth()===month-1&&d.getUTCDate()===day;
}

function setRightsLastCalculatedDate(value){
  const next=String(value||'').trim();
  if(!validIsoDate(next)){toast('תאריך חישוב המעשר אינו תקין');return false}
  const normalized=next||null;
  if((model.state.rightsLastCalculatedDate||null)===normalized)return true;
  model.state.rightsLastCalculatedDate=normalized;
  saveState(normalized?'תאריך חישוב המעשר נשמר':'תאריך חישוב המעשר נוקה',{domains:['rights'],operations:[{type:'set',field:'rightsLastCalculatedDate',value:normalized}]});
  return true;
}

async function resetLedger(collection){
  if(!['cash','rights'].includes(collection)||pendingResets.has(collection))return false;
  const rows=[...(model.state[collection]||[])];
  if(!rows.length)return false;
  const label=LEDGER_NAMES[collection];
  const balance=()=>collection==='cash'?cashBalanceData(model.state):decimalMoney(rightsBalanceData(model.state));
  const amount=balance();
  const assertSourceCurrent=captureSourceScope({requireUnchangedData:false});
  pendingResets.add(collection);
  try{
    const confirmed=await confirmDialog(`איפוס תנועות ${label}`,
      `כל ${rows.length} תנועות ה${label} יוחלפו בתנועת „${RESET_DESCRIPTION}” על סך ${moneyWithCents(amount)}. היתרה תישאר זהה.`,
      {confirmText:'איפוס',tone:'danger'});
    if(!confirmed)return false;
    assertSourceCurrent();
    const current=model.state[collection]||[];
    if(current.length!==rows.length||current.some((row,index)=>row!==rows[index])||balance()!==amount){
      toast(`תנועות ה${label} השתנו. יש לבדוק את היתרה ולנסות שוב.`);
      return false;
    }

    // Reuse a stable id so concurrent resets of the same rows merge into one opening balance.
    const id=rows.reduce((first,row)=>row.id<first?row.id:first,rows[0].id);
    const deletedIds=rows.map(row=>row.id).filter(rowId=>rowId!==id);
    const record={id,date:todayISO(),type:OPENING_BALANCE_TYPE,description:RESET_DESCRIPTION,amount,note:''};
    const operations=[{type:'put',collection,id,mode:'replace',record},
      ...deletedIds.map(id=>({type:'delete',collection,id}))];
    model.state[collection]=[record];
    const saved=saveState(`תנועות ה${label} אופסו`,{
      domains:[collection],operations,deleteIntents:{[collection]:deletedIds},
      mutationType:deletedIds.length?'bulk-delete':'edit',surface:`kupa.reset.${collection}`,
    });
    onLedgerReset();
    return await saved;
  }finally{
    pendingResets.delete(collection);
  }
}

return { setRightsLastCalculatedDate, resetLedger };
}

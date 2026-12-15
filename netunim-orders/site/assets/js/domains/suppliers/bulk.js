import {validSupplierYear} from './model.js';
import {getSupplierYearDefault} from '../../state/contexts.js';
import {esc} from '../../core/values.js';
import {$} from '../../state/constants.js';
import {applyBulkRangeSelection} from '../../core/bulk-selection.js';

// Dependencies are supplied by the composition root; this module has no startup side effects.
export function createDomainsSuppliersBulk({supplierUi, model, renderSupplier, toast, supplierTx, supplierYearContext, modal, resequenceSupplier, moveTransactionAfter, supplierBalance, scheduleSave, closeModal, confirmDialog, canOpenYearBoundary=()=>true, loadYearBoundaryPreview=()=>import('./year-boundary-preview.js')}){
let yearBoundaryRequest=0;
function toggleSupplierBulkMode(){supplierUi.supplierMoveTargetId=null;supplierUi.supplierBulkMode=!supplierUi.supplierBulkMode;supplierUi.supplierBulkSelected.clear();supplierUi.supplierBulkAnchorId=null;renderSupplier({scrollMode:'preserve'})}

function toggleSupplierBulkRow(id,checked,shiftKey=false){if(!supplierUi.supplierBulkMode||supplierUi.supplierMoveTargetId)return;const t=model.state.transactions.find(x=>x.id===id);if(!t||t.supplierId!==supplierUi.currentSupplierId)return;supplierUi.supplierBulkAnchorId=applyBulkRangeSelection({selected:supplierUi.supplierBulkSelected,orderedIds:supplierVisibleBulkIds(),id,checked,shiftKey,anchorId:supplierUi.supplierBulkAnchorId});syncSupplierBulkUi()}

function supplierVisibleBulkIds(){return [...document.querySelectorAll('tbody tr[data-tx-id]:not([hidden])')].map(row=>row.dataset.txId).filter(Boolean)}

function toggleSupplierBulkVisible(checked){if(!supplierUi.supplierBulkMode||supplierUi.supplierMoveTargetId)return;const ids=supplierVisibleBulkIds();ids.forEach(id=>checked?supplierUi.supplierBulkSelected.add(id):supplierUi.supplierBulkSelected.delete(id));document.querySelectorAll('tbody tr[data-tx-id]:not([hidden]) .bulk-check').forEach(cb=>cb.checked=checked);syncSupplierBulkUi()}

function syncSupplierBulkUi(){
  if(!supplierUi.supplierBulkMode)return;
  const currentIds=new Set(model.state.transactions.filter(t=>t.supplierId===supplierUi.currentSupplierId).map(t=>t.id));
  [...supplierUi.supplierBulkSelected].forEach(id=>{if(!currentIds.has(id))supplierUi.supplierBulkSelected.delete(id)});
  const selected=[...supplierUi.supplierBulkSelected],moving=!!supplierUi.supplierMoveTargetId,del=$('#supplierBulkDelete');if(del){del.disabled=moving||!selected.length;del.textContent=selected.length?`מחק ${selected.length}`:'מחק נבחרים'}
  const moveBtn=$('#supplierBulkMove');if(moveBtn)moveBtn.disabled=!moving&&selected.length!==1
  const yearBtn=$('#supplierBulkYear');if(yearBtn){yearBtn.disabled=moving||selected.length!==1;const row=selected.length===1?model.state.transactions.find(t=>t.id===selected[0]):null,year=validSupplierYear(row?.yearEnd);yearBtn.textContent=year!==null?`סוף ${year}`:'סוף שנה'}
  const visible=supplierVisibleBulkIds(),selectedVisible=visible.filter(id=>supplierUi.supplierBulkSelected.has(id)).length;
  const head=$('#supplierBulkAll');if(head){head.disabled=moving;head.checked=visible.length>0&&selectedVisible===visible.length;head.indeterminate=selectedVisible>0&&selectedVisible<visible.length}
  document.querySelectorAll('tbody tr[data-tx-id]').forEach(row=>row.classList.toggle('bulk-selected-row',supplierUi.supplierBulkSelected.has(row.dataset.txId)));
  document.querySelectorAll('tbody tr[data-tx-id] .bulk-check').forEach(cb=>cb.disabled=moving);
}

function openSelectedSupplierMove(){const ids=[...supplierUi.supplierBulkSelected].filter(id=>model.state.transactions.some(t=>t.id===id&&t.supplierId===supplierUi.currentSupplierId));if(ids.length!==1)return toast('יש לבחור תנועה אחת בלבד להעברה');const t=model.state.transactions.find(x=>x.id===ids[0]);if(!t)return;const year=validSupplierYear(t.yearEnd);if(year!==null)return toast(`יש להסיר קודם את סימון סוף שנה ${year} מהשורה`);supplierUi.supplierMoveTargetId=t.id;renderSupplier({scrollMode:'preserve'});requestAnimationFrame(()=>document.querySelector(`tr[data-tx-id="${CSS.escape(String(t.id))}"]`)?.scrollIntoView({block:'center',behavior:'smooth'}))}

function cancelSupplierMoveTarget(){if(!supplierUi.supplierMoveTargetId)return;supplierUi.supplierMoveTargetId=null;renderSupplier({scrollMode:'preserve'})}

function supplierMovePreview(movingId,afterId=null){const moving=model.state.transactions.find(t=>t.id===movingId&&t.supplierId===supplierUi.currentSupplierId);if(!moving)return null;const ordered=supplierTx(moving.supplierId).filter(t=>t.id!==moving.id);let index=0,afterRow=null;if(afterId){afterRow=ordered.find(t=>t.id===afterId)||null;if(!afterRow)return null;index=ordered.indexOf(afterRow)+1}ordered.splice(index,0,moving);return{moving,afterRow,newSequence:index+1,fromSequence:Number(moving.sequence||0)}}

function supplierMoveTargetRow(afterId=null,afterSequence=0){if(!supplierUi.supplierMoveTargetId)return'';const moving=model.state.transactions.find(t=>t.id===supplierUi.supplierMoveTargetId&&t.supplierId===supplierUi.currentSupplierId);if(!moving)return'';if(afterId===moving.id)return'';const fromSequence=Number(moving.sequence||0),isCurrent=afterId?Number(afterSequence||0)===fromSequence-1:fromSequence===1;if(isCurrent)return'';const label=afterId?`אחרי תנועה ${esc(afterSequence)}`:'לתחילת הכרטיס';return `<tr class="supplier-move-target-row" aria-hidden="false"><td class="supplier-move-target-cell" colspan="${esc(supplierUi.supplierBulkMode?13:12)}"><button type="button" class="supplier-move-target" aria-label="העבר ${esc(label)}" data-action="open-supplier-move-confirm" data-click-arg0="${esc(afterId||'')}"><span class="supplier-move-target-pill"><span class="supplier-move-target-plus">＋</span><span>העבר לכאן · ${esc(label)}</span></span></button></td></tr>`}

async function openSupplierMoveConfirm(afterId=''){const movingId=supplierUi.supplierMoveTargetId;if(!movingId)return;const preview=supplierMovePreview(movingId,afterId||null);if(!preview)return toast('מיקום היעד כבר אינו זמין');if(preview.newSequence===preview.fromSequence)return toast('זהו המיקום הנוכחי של התנועה');const supplier=model.state.suppliers.find(s=>s.id===preview.moving.supplierId),assigned=supplierYearContext(preview.moving.supplierId).yearById.get(preview.moving.id)??null,targetText=preview.afterRow?`אחרי תנועה ${preview.afterRow.sequence}`:'לתחילת הכרטיס';const details=`להעביר את תנועה ${preview.fromSequence}${preview.moving.action?` · ${preview.moving.action}`:''} ${targetText}?\n\nלאחר ההעברה היא תהיה תנועה ${preview.newSequence}. שאר התנועות ימוספרו מחדש וכל יתרות הביניים יחושבו מחדש. סכומי החובה והזכות והיתרה הסופית של ${supplier?.name||'הספק'} אינם אמורים להשתנות.${assigned!==null?' אם היעד חוצה גבול שנה, שיוך השנה יחושב מחדש לפי המיקום החדש.':''}`;if(!await confirmDialog('אישור העברת תנועה',details,{confirmText:'אישור והעבר',cancelText:'חזרה לבחירת יעד',tone:'primary'}))return;executeSupplierTransactionMove(movingId,preview.afterRow?.id||'')}

function executeSupplierTransactionMove(id,afterId=''){const preview=supplierMovePreview(id,afterId||null);if(!preview)return toast('לא ניתן היה למצוא את התנועה או את מיקום היעד');const t=preview.moving,year=validSupplierYear(t.yearEnd);if(year!==null)return toast(`יש להסיר קודם את סימון סוף שנה ${year} מהשורה`);if(preview.newSequence===preview.fromSequence){closeModal();return toast('זהו המיקום הנוכחי של התנועה')}const rows=supplierTx(t.supplierId),originalOrder=rows.map(row=>row.id),beforeFinal=supplierBalance(t.supplierId),fromSeq=preview.fromSequence;if(!moveTransactionAfter(t,t.supplierId,preview.afterRow?.id??null))return toast('לא ניתן היה למצוא את מיקום היעד');const afterFinal=supplierBalance(t.supplierId);if(Math.abs(afterFinal-beforeFinal)>0.01){const byId=new Map(model.state.transactions.filter(row=>row.supplierId===t.supplierId).map(row=>[row.id,row]));resequenceSupplier(t.supplierId,originalOrder.map(rowId=>byId.get(rowId)).filter(Boolean));return toast('ההעברה בוטלה: בדיקת היתרה זיהתה אי־התאמה')}t.updatedAt=new Date().toISOString();const newSeq=Number(t.sequence||0);supplierUi.supplierMoveTargetId=null;supplierUi.supplierBulkSelected.clear();supplierUi.supplierBulkAnchorId=null;closeModal();const operations=model.state.transactions.filter(row=>row.supplierId===t.supplierId).map(record=>({type:'put',collection:'transactions',id:record.id,mode:'replace',record}));scheduleSave(`תנועה ${fromSeq} הועברה למיקום ${newSeq}; היתרות חושבו מחדש`,{operations});renderSupplier({scrollMode:'preserve'});requestAnimationFrame(()=>document.querySelector(`tr[data-tx-id="${CSS.escape(String(id))}"]`)?.scrollIntoView({block:'center',behavior:'smooth'}))}

function selectedYearBoundaryIds(){return [...supplierUi.supplierBulkSelected].filter(id=>model.state.transactions.some(t=>t.id===id&&t.supplierId===supplierUi.currentSupplierId))}

function openSelectedSupplierYearBoundary(){const ids=selectedYearBoundaryIds();if(ids.length!==1)return toast('יש לבחור שורה אחת בלבד לסימון סוף שנה');return openSupplierYearBoundaryModal(ids[0],{requireSelection:true})}

async function openSupplierYearBoundaryModal(id,{requireSelection=false}={}){
  const request=++yearBoundaryRequest,supplierId=supplierUi.currentSupplierId;
  if(!model.state.transactions.some(row=>row.id===id&&row.supplierId===supplierId))return;
  const isCurrent=()=>request===yearBoundaryRequest&&supplierUi.currentSupplierId===supplierId&&canOpenYearBoundary()&&(!requireSelection||(selectedYearBoundaryIds().length===1&&selectedYearBoundaryIds()[0]===id));
  let supplierYearBoundaryPreview;
  try{({supplierYearBoundaryPreview}=await loadYearBoundaryPreview())}
  catch{if(isCurrent())toast('לא ניתן לטעון את תצוגת סוף השנה. יש לנסות שוב.');return}
  // Loading may span a navigation, a selection change or a synchronized update.
  // Resolve the transaction and ledger from current state only after the module is ready.
  if(!isCurrent())return;
  const t=model.state.transactions.find(row=>row.id===id&&row.supplierId===supplierId);
  if(!t)return;
  const ctx=supplierYearContext(t.supplierId),seq=Number(t.sequence||0),others=ctx.boundaries.filter(b=>b.id!==id);
  const prev=[...others].filter(b=>b.sequence<seq).sort((a,b)=>b.sequence-a.sequence)[0]||null;
  const next=[...others].filter(b=>b.sequence>seq).sort((a,b)=>a.sequence-b.sequence)[0]||null;
  const current=validSupplierYear(t.yearEnd),suggested=current??(prev?prev.year+1:next?next.year-1:new Date().getFullYear());
  const startSeq=prev?prev.sequence+1:1,count=ctx.rows.filter(row=>Number(row.sequence||0)>=startSeq&&Number(row.sequence||0)<=seq).length;
  const preview=supplierYearBoundaryPreview(model.state,t.supplierId,ctx,id);
  if(!preview)return toast('התנועה שנבחרה אינה זמינה בכרטיס הספק');
  modal(current!==null?'עריכת סימון סוף שנה':'סימון סוף שנה',
    `<div class="supplier-year-dialog"><div class="supplier-year-dialog-summary"><div class="field"><label for="supplierYearEndInput">השנה שמסתיימת</label><input id="supplierYearEndInput" type="number" min="2000" max="2100" step="1" value="${esc(suggested)}"></div>`+
    `<div class="supplier-year-dialog-count"><b>${esc(count)} תנועות ישויכו לשנה זו</b><span>עד תנועה ${esc(t.sequence)} (כולל), ${prev?`אחרי גבול סוף ${esc(prev.year)}`:'מתחילת הכרטיס'}.</span></div></div>`+
    preview+
    `${prev||next?`<div class="supplier-year-existing">${prev?`<span>גבול קודם: סוף ${esc(prev.year)} · תנועה ${esc(prev.sequence)}</span>`:''}${next?`<span>גבול הבא: סוף ${esc(next.year)} · תנועה ${esc(next.sequence)}</span>`:''}</div>`:''}`+
    '<div class="notice">בתצוגה השוטפת פעולות משנה סגורה ייעלמו רק לאחר שהושלמו. הזמנה נחשבת מושלמת כש<b>חשבונית התקבלה, חתום וסופק</b> מסומנים כן. פעולות פיננסיות שבהן שלושת הסטטוסים אינם רלוונטיים נחשבות סגורות.</div></div>',
    `<button class="btn primary" data-action="save-supplier-year-boundary" data-click-arg0="${esc(id)}">שמור סימון</button>${current!==null?`<button class="btn danger" data-action="remove-supplier-year-boundary" data-click-arg0="${esc(id)}">הסר סימון סוף ${esc(current)}</button>`:''}<button class="btn" data-action="close-modal">ביטול</button>`,{startAtTop:true});
}

function saveSupplierYearBoundary(id){const t=model.state.transactions.find(x=>x.id===id),year=validSupplierYear($('#supplierYearEndInput')?.value);if(!t||t.supplierId!==supplierUi.currentSupplierId)return;if(year===null)return toast('יש להזין שנה תקינה');const seq=Number(t.sequence||0),ctx=supplierYearContext(t.supplierId),others=ctx.boundaries.filter(b=>b.id!==id),prev=[...others].filter(b=>b.sequence<seq).sort((a,b)=>b.sequence-a.sequence)[0]||null,next=[...others].filter(b=>b.sequence>seq).sort((a,b)=>a.sequence-b.sequence)[0]||null;if(others.some(b=>b.year===year))return toast(`כבר קיים בכרטיס סימון סוף שנה ${year}`);if(prev&&year<=prev.year)return toast(`השנה חייבת להיות אחרי ${prev.year}`);if(next&&year>=next.year)return toast(`השנה חייבת להיות לפני ${next.year}`);t.yearEnd=year;t.updatedAt=new Date().toISOString();supplierUi.supplierBulkSelected.clear();supplierUi.supplierBulkAnchorId=null;supplierUi.supplierBulkMode=false;supplierUi.supplierYearView=getSupplierYearDefault(supplierUi);closeModal();scheduleSave(`סוף שנה ${year} סומן בכרטיס הספק`,{operations:[{type:'put',collection:'transactions',id:t.id,mode:'replace',record:t}]});renderSupplier({scrollMode:'end'})}

async function removeSupplierYearBoundary(id){const t=model.state.transactions.find(x=>x.id===id),year=validSupplierYear(t?.yearEnd);if(!t||year===null)return;if(!await confirmDialog('הסרת סימון סוף שנה',`להסיר את סימון סוף שנה ${year}?\n\nהפעולות לא יימחקו. שיוך השנים יחושב מחדש לפי גבולות השנים שנותרו.`,{confirmText:'הסר סימון'}))return;delete t.yearEnd;t.updatedAt=new Date().toISOString();supplierUi.supplierBulkSelected.clear();supplierUi.supplierBulkAnchorId=null;supplierUi.supplierBulkMode=false;supplierUi.supplierYearView=getSupplierYearDefault(supplierUi);closeModal();scheduleSave(`סימון סוף שנה ${year} הוסר`,{operations:[{type:'put',collection:'transactions',id:t.id,mode:'replace',record:t}]});renderSupplier({scrollMode:'end'})}

async function deleteSelectedTransactions(){
  const ids=[...supplierUi.supplierBulkSelected].filter(id=>model.state.transactions.some(t=>t.id===id&&t.supplierId===supplierUi.currentSupplierId));
  if(!ids.length)return toast('לא נבחרו תנועות למחיקה');
  const boundaryRows=ids.map(id=>model.state.transactions.find(t=>t.id===id)).filter(t=>validSupplierYear(t?.yearEnd)!==null);
  if(boundaryRows.length)return toast(`יש להסיר קודם את סימון סוף השנה מהשורה המסומנת (${boundaryRows.map(t=>t.yearEnd).join(', ')})`);
  const supplier=model.state.suppliers.find(s=>s.id===supplierUi.currentSupplierId);
  if(!await confirmDialog('מחיקת תנועות',`למחוק ${ids.length} תנועות מהכרטיס של ${supplier?.name||'הספק'}?\n\nהפעולה תמחק את השורות שנבחרו והיתרות יחושבו מחדש.`,{confirmText:'מחק תנועות'}))return;
  const idSet=new Set(ids);model.state.transactions=model.state.transactions.filter(t=>!idSet.has(t.id));resequenceSupplier(supplierUi.currentSupplierId);supplierUi.supplierBulkSelected.clear();supplierUi.supplierBulkAnchorId=null;const operations=[...ids.map(id=>({type:'delete',collection:'transactions',id})),...model.state.transactions.filter(row=>row.supplierId===supplierUi.currentSupplierId).map(record=>({type:'put',collection:'transactions',id:record.id,mode:'replace',record}))];scheduleSave(`${ids.length} תנועות נמחקו`,{deleteIntents:{transactions:ids},mutationType:'bulk-delete',surface:'orders.bulk.transactions',operations});renderSupplier({scrollMode:'preserve'})
}

return { toggleSupplierBulkMode, toggleSupplierBulkRow, supplierVisibleBulkIds, toggleSupplierBulkVisible, syncSupplierBulkUi, openSelectedSupplierMove, cancelSupplierMoveTarget, supplierMovePreview, supplierMoveTargetRow, openSupplierMoveConfirm, executeSupplierTransactionMove, openSelectedSupplierYearBoundary, openSupplierYearBoundaryModal, saveSupplierYearBoundary, removeSupplierYearBoundary, deleteSelectedTransactions };
}

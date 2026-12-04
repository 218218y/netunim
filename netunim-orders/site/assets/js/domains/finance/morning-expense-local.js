import {invoiceFieldReview, invoiceFormFields} from '../../core/invoice-field-review.js';
import {invoiceRecognitionOutcome} from '../../core/invoice-recognition.js';
import {esc} from '../../core/values.js';
import {readExpenseCatalogPage} from './morning-expense-catalog.js';
import {ocrFileHash} from './morning-expense-ocr.js';

const titles = {supplier:'ספק', invoiceNumber:'מספר חשבונית', documentType:'סוג מסמך', date:'תאריך', net:'לפני מע״מ', vat:'מע״מ', gross:'סה״כ', allocationNumber:'מספר הקצאה', currency:'מטבע'};
const statuses = {verified:'זוהה ואומת במסמך', review:'דורש בדיקה', missing:'לא זוהה', manual:'הושלם ידנית'};
const reasons = {computed_net:'מחושב מהסכום הכולל פחות המע״מ המפורש', canonical_supplier_pending:'נדרשת התאמה לספריית הספקים של Morning',
  amounts_inconsistent:'הסכומים אינם מתאימים זה לזה', document_identity_unresolved:'זהות המסמך דורשת בדיקה', supplier_prefix_not_verified:'תחילית המספר טרם אומתה',
  payment_conditional_invoice:'במקור מצוין שתוקף חשבונית המס מותנה בתשלום. יש לבדוק שהתשלום בוצע ולבחור את סוג המסמך המתאים',
  unsupported_p_number_format:'מבנה מספר חשבונית P אינו מוכר; יש להשוות למספר המקורי',
  multiple_candidates:'נמצאו כמה ערכים אפשריים'};
export function createExpenseLocalReview({files, request, capabilities, capture, selected, editVersion, onProposal = () => {}, onReady = () => {}, apply, render, run, canStart, canApply = () => true, ocrActive, confirmDialog}) {
  let controller = null, revision = 0, pending = false, proposal = null, guard = false, hash = '', message = '', ocrOperation = '', sourceConflict = false;
  let edits = {}, outcome = '';
  const outcomeMessages = {no_usable_text:'לא ניתן לזהות נתונים אוטומטית במסמך זה. ייתכן שה־PDF מכיל תמונה סרוקה או שאין בו טקסט שימושי. אפשר להקליד ידנית לפי המסמך.',
    multiple_invoices:'נמצאו כמה חשבוניות באותו PDF. השמירה כחשבונית אחת חסומה כדי למנוע אובדן הוצאות. יש לפצל את המסמך ולבדוק כל חשבונית בנפרד.',
    unknown_supplier:'נמצא טקסט במסמך, אך הספק או התבנית לא זוהו. אפשר לבחור ספק ולהשלים ידנית לפי המקור.',
    partial_recognition:'חלק מפרטי החשבונית זוהו. השדות החסרים או הלא ודאיים מסומנים לבדיקה.',
    recognized:'שדות הליבה זוהו. יש לבדוק את הפרטים מול המקור לפני שמירה.',
    extraction_error:'לא ניתן לקרוא את קובץ ה־PDF. אפשר לנסות קובץ אחר או להשלים את הפרטים ידנית.'};
  const useful = () => Object.entries(proposal?.fields || {}).some(([name, field]) => name !== 'currency' && field.value !== null && field.value !== undefined && field.value !== '');
  const available = () => !!files?.extract && !!files?.recognize && selected()?.type === 'application/pdf';
  function reset(keepEdits = false) {if (!keepEdits) edits = {}; outcome = ''; controller?.abort(); controller = null; revision++; pending = false; proposal = null; onProposal(null); guard = false; hash = ''; message = ''; ocrOperation = ''; sourceConflict = false;}
  async function lookup(check, signal) {
    if (!capabilities()?.ocrFileGuard) throw new Error('יש לעדכן את שירות ההוצאות לבדיקת טיוטות קודמות לפני שמירה עם PDF.');
    const value = await request('ocr_lookup', {sha256:hash, expectedEnvironment:capabilities().environment}, check, {signal}); check();
    if (typeof value.hasOcrOperation !== 'boolean') throw new Error('לא ניתן לאמת אם קובץ זה כבר נשלח לסריקה.');
    if (value.hasOcrOperation) {
      guard = false; sourceConflict = true; ocrOperation = value.operationId || '';
      throw new Error('לקובץ זה קיימת פעולת OCR. יש להשלים את הבירור והאישור במורנינג; יצירה נפרדת חסומה.');
    }
    guard = true;
  }
  function fill(force = false, expectedVersion = editVersion()) {
    return run(async () => {
      if (proposal?.documents?.blocked || !useful() || !available() || !canStart() || ocrActive() || pending) return false;
      const epoch = revision, base = capture();
      const check = () => {base(); if (!canStart() || !canApply() || epoch !== revision || expectedVersion !== editVersion()) throw new Error('הטופס השתנה או שמתבצעת שמירה. ההצעות זמינות למילוי יזום לאחר סיום הפעולה ובדיקה.');};
      try {
        if (force) {
          const approved = await confirmDialog('מילוי הצעות מה־PDF', 'פרטי החשבונית בטופס יוחלפו בהצעות המקומיות. יש לבדוק את כל השדות מול המסמך.', {confirmText:'מילוי לבדיקה'});
          check(); if (!approved) return false;
        }
        await apply(proposal, check); check();
        if (force) for (const [name, key] of Object.entries(invoiceFormFields)) {
          const value = proposal.fields[key]?.value;
          if (value !== null && value !== undefined && value !== '') delete edits[name];
        }
        message = (outcomeMessages[outcome] || '') + ' הנתונים מולאו בטופס. יש להשוות למקור לפני אישור השמירה.';
        if (!guard) message += ' שמירה עם PDF דורשת עדכון שירות ובדיקת טיוטות קודמות.';
      } catch (error) {if (epoch === revision) message = error.message;}
      if (epoch === revision) render();
    });
  }
  function start({autoFill=true,cached=null}={}) {
    if (!available() || !canStart() || ocrActive()) return false;
    reset(true); if (cached?.edits) edits = structuredClone(cached.edits); controller = new AbortController(); pending = true;
    const epoch = revision, source = selected(), version = editVersion(), base = capture(), signal = controller.signal;
    const check = () => {base(); if (epoch !== revision || signal.aborted || selected() !== source) throw new DOMException('Cancelled', 'AbortError');};
    message = 'מזהה מקומית מתוך ה־PDF…'; render();
    return run(async () => {
      try {
        const digest = await ocrFileHash(source.file); check(); hash = digest;
        try {await lookup(check, signal);} catch (error) {check(); message = error.message; if (sourceConflict) throw error;}
        let recognized;
        if(cached?.hash===hash&&cached.proposal)recognized=structuredClone(cached.proposal);
        else {const extracted = await files.extract(source.file, {signal, check, progress:(page, total) => {check(); message = `מחלץ טקסט · עמוד ${page} מתוך ${total}`; const status = document.querySelector('[data-expense-local] [role="status"]'); if (status) status.textContent = message;}}); check(); recognized = await files.recognize(extracted);}
        check(); proposal = recognized; outcome = recognized.outcome || invoiceRecognitionOutcome(recognized); onProposal(recognized); message = outcomeMessages[outcome];
        pending = false;
        if (!guard) message += ' שמירה עם PDF דורשת עדכון שירות ובדיקת טיוטות קודמות.';
        if (!useful()) return false;
        if (proposal.documents?.blocked) return false;
        if (!autoFill || Object.keys(edits).length) message='טיוטת העבודה נשמרה. נתוני הזיהוי זמינים להשוואה או למילוי יזום.';
        else if (version === editVersion()) await fill(false, version);
        else message = 'הזיהוי הסתיים בזמן שעריכת הטופס נמשכה. ההצעות זמינות למילוי יזום בלי לדרוס תיקונים.';
      } catch (error) {if (!signal.aborted && epoch === revision) {outcome = sourceConflict?'ocr_conflict':'extraction_error'; message = ({PasswordException:'ה־PDF מוגן בסיסמה. יש לבחור עותק פתוח או להשלים ידנית.',
        InvalidPDFException:'ה־PDF אינו תקין. יש לבחור עותק תקין או להשלים ידנית.', TimeoutError:'הזיהוי המקומי הגיע למגבלת הזמן. אפשר לנסות שוב או להשלים ידנית.'})[error.name] ||
        (sourceConflict ? error.message : outcomeMessages.extraction_error);}}
      finally {if (epoch === revision) {pending = false; render();onReady({outcome,focus:autoFill && version === editVersion() && !Object.keys(edits).length});}}
    });
  }
  async function preflight(snapshot, supplier, check) {
    if (!available()) return;
    if (blocked()) throw new Error('יש להשלים את זיהוי הקובץ ובדיקת הפרטים לפני שמירה.');
    await lookup(check);
    // Prefixes are supplier-specific and verified by the recognizer. Leading
    // zeroes remain in the submitted string. Compare the legacy Roya spelling
    // as an additional read-only duplicate probe, never as a replacement value.
    const numbers = [snapshot.number];
    if (proposal?.profile === 'roya' && proposal.fields.supplier.value === supplier?.taxId && /^0\d+$/.test(snapshot.number)) numbers.push(snapshot.number.replace(/^0+(?=\d)/, ''));
    for (const number of numbers) {
      let total = null, pages = 1; const seen = new Set();
      for (let page = 0; page < pages; page++) {
        const value = await readExpenseCatalogPage(request, capabilities(), 'expenses', {number}, page, check); check();
        if (value.pages > 20 || total !== null && total !== value.total || value.items.some(row => seen.has(row.id))) throw new Error('לא ניתן להשלים בדיקת כפילות. יש לבדוק במורנינג לפני שמירה.');
        total = value.total; pages = value.pages;
        for (const row of value.items) {
          seen.add(row.id);
          if (row.status === 100 || String(row.type) !== String(snapshot.documentType) || row.sourceDocumentDate?.slice(0,4) !== snapshot.date.slice(0,4) || row.number !== number) continue;
          if (row.supplierId === supplier.id || row.supplierTaxId === supplier.taxId || !row.supplierTaxId) throw new Error('נמצאה הוצאה קיימת או מועמדת לכפילות עם מספר זה. יש לבדוק אותה במורנינג; לא נשלחה בקשת יצירה.');
        }
      }
    }
  }
  function blocked() {return available() && (pending || !guard || proposal?.documents?.blocked === true);}
  function warnings(supplierTaxId, draft) {
    const values=[];
    if (draft) {
      const fields = invoiceFieldReview(proposal, edits, draft, supplierTaxId);
      for (const field of Object.values(fields)) {
        if (!['verified','not_required','not_applicable'].includes(field.status)) values.push(`${titles[field.sourceKey]}: ${statuses[field.status]}. ${field.detail}`);
      }
    } else {
      for (const [name, field] of Object.entries(proposal?.fields || {})) {
        if (field.status !== 'verified') values.push(`${titles[name] || name}: ${reasons[field.reason] || statuses[field.status] || statuses.review}.`);
      }
    }
    if (!proposal) return values;
    if(!proposal.profile && outcome !== 'unknown_supplier' && outcome !== 'multiple_invoices')values.push('הספק או התבנית לא זוהו. יש להשלים לפי המקור.');
    const number=proposal.fields?.invoiceNumber;
    if(number?.rawNumber&&number.rawNumber!==number.suggestedNumber)values.push(`מספר במקור: ${number.rawNumber} · הצעה לשמירה: ${number.suggestedNumber}. הספרות המובילות נשמרו.`);
    if(!draft && proposal.allocationPolicy?.status==='check_business_conditions')values.push(proposal.fields.allocationNumber?.value?
      'מספר ההקצאה חולץ מהמסמך. תשע ספרות אינן אימות מול רשות המסים.':
      'לפי התאריך והסכום לפני מע״מ ייתכן שנדרש מספר הקצאה. יש לבדוק ולהשלים לפי תנאי העסקה.');
    return values;
  }
  function warningsMarkup(supplierTaxId, draft){
    const items=warnings(supplierTaxId, draft);
    return `<aside class="morning-expense-notice" data-expense-review-warnings ${items.length?'':'hidden'}>
      <strong>נתוני המקור לבדיקה לפני שמירה</strong><ul>${items.map(text=>`<li>${esc(text)}</li>`).join('')}</ul></aside>`;
  }
  function markup() {
    if (selected()?.type?.startsWith('image/')) return '<p class="morning-expense-notice" role="status">המסמך מוצג לעיון. אין זיהוי טקסט מקומי לקובצי JPG או PNG בתצורה הנוכחית; יש להשלים את הפרטים ידנית.</p>';
    if (!available() || !canStart() || ocrActive()) return '';
    return `<section class="morning-expense-local-summary" data-expense-local data-recognition-outcome="${esc(outcome)}" aria-label="תוצאות הזיהוי המקומי">
      <p role="status" aria-live="polite" ${proposal?.documents?.blocked?'hidden':''}>${esc(message)}</p>
      ${proposal?.documents?.blocked ? `<aside class="morning-expense-validation-summary" role="alert"><strong>${outcomeMessages.multiple_invoices}</strong>
        <ul>${proposal.documents.pages.filter(row=>row.number).map(row=>`<li>עמוד ${row.page}: חשבונית ${esc(row.number)}</li>`).join('')}</ul>
        ${proposal.documents.canSplit && files.split ? '<button type="button" class="btn" data-action="morning-expense-command" data-expense-command="split-invoices">בדיקה ופיצול לחשבוניות נפרדות</button>' : '<p>לא ניתן לקבוע חלוקה בטוחה לכל העמודים. יש לפצל ידנית ולצרף את החשבוניות בנפרד.</p>'}</aside>` : ''}

        <div class="morning-expense-toolbar">
          <button type="button" class="btn" data-action="morning-expense-command" data-expense-command="local-start" ${pending ? 'disabled' : ''}>זיהוי מחדש</button>
          ${useful() ? `<button type="button" class="btn" data-action="morning-expense-command" data-expense-command="local-fill" ${pending ? 'disabled' : ''}>מילוי ההצעות מחדש</button>` : ''}
        </div>
      ${ocrOperation ? `<button type="button" class="btn" data-action="morning-expense-command" data-expense-command="ocr-resume"
        data-ocr-operation="${esc(ocrOperation)}">בירור סריקת Morning הקיימת</button>` : ''}
    </section>`;
  }
  return {start, fill:() => fill(true), reset, markup, preflight, blocked, available,warnings,warningsMarkup,
    multiple:() => proposal?.documents?.blocked === true,
    canSplit:() => !pending && !sourceConflict,
    splitPlan:() => proposal?.documents?.blocked && proposal.documents.canSplit ? structuredClone(proposal.documents) : null,
    adopt:saved=>{reset();proposal=saved.proposal?structuredClone(saved.proposal):null;hash=saved.hash;edits=structuredClone(saved.edits||{});guard=/^[a-f0-9]{64}$/.test(hash);onProposal(proposal);},
    snapshot:() => ({proposal:proposal?structuredClone(proposal):null,hash,edits:structuredClone(edits)}),
    fieldReview:(draft, taxId) => invoiceFieldReview(proposal, edits, draft, taxId),
    restore:saved => start({autoFill:false,cached:saved}),
    verifySource:check => available() ? lookup(check) : undefined,
    edited:(name, calculated = false) => {if (name) edits[name] = calculated ? 'calculated' : 'manual'; if (proposal?.fields.invoiceNumber) proposal.fields.invoiceNumber.effectiveNumber = null;},
    approve:number => {if (proposal?.fields.invoiceNumber) proposal.fields.invoiceNumber.effectiveNumber = number;}, pending:() => pending};
}

export async function applyExpenseLocalProposal(proposal, check, applySuggestions) {
    const f = proposal.fields;
    const supplier = await applySuggestions({number:f.invoiceNumber.suggestedNumber || f.invoiceNumber.value || '', documentType:f.documentType.value,
      date:f.date.value, netCents:f.net.value, vatCents:f.vat.value, grossCents:f.gross.value,
      allocationNumber:f.allocationNumber.value, currency:f.currency.value, supplier:{taxId:f.supplier.value}}, check, 'local');
    check();
    if (supplier) Object.assign(f.supplier, {canonicalVerified:true,canonicalId:supplier.id,status:'verified',reason:''});
  }

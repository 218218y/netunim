import {getMfaAssuredUser} from '../_shared/mfa-assurance.js';
import {edgeOrigins, withEdgeOrigins} from '../_shared/edge-origins.js';
import {createClient} from 'npm:@supabase/supabase-js@2.112.4';
import {readJsonBodyBounded, JsonBodyError} from '../_shared/http-input.js';
import {createMorningReportsHandler, reportPermission} from './reports.js';

const corsHeaders={
  'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info, x-retry-count, traceparent, tracestate, baggage',
  'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Access-Control-Max-Age':'86400',
};
const DOCUMENT_TYPES=new Set([305,320,400]);
const PAYMENT_TYPES=new Set([1,2,3,4]);
const CARD_TYPES=new Set([1,2,3,4,5]);
const REQUEST_TIMEOUT_MS=20_000;
const SAFE_RATE_LIMIT_RETRIES=2;
const MAX_RATE_LIMIT_DELAY_MS=5_000;
const RECONCILE_MIN_AGE_MS=45_000;
const RECONCILE_COOLDOWN_MS=30_000;
const RESERVATION_STALE_MS=2*60_000;
const RECONCILE_WINDOW_MS=5*60_000;
const MAX_DOCUMENT_PDF_BYTES=20*1024*1024;

type OperationState='reserved'|'pending'|'created_unverified'|'created'|'needs_reconciliation'|'failed';
type JsonRecord=Record<string,unknown>;
type OperationRow={
  owner_id:string;operation_id:string;environment:string;request_fingerprint:string;state:OperationState;
  document_type:number;amount:number|string;document_date:string;client_name:string;description:string;
  document_id?:string|null;document_number?:string|null;
  check_intent?:JsonRecord[]|null;check_payment_evidence?:string|null;checks_registered_at?:string|null;checks_registration_error?:string|null;checks_registration_attempts?:number;checks_registration_next_retry_at?:string|null;
  orders_debt_recovery?:JsonRecord|null;
  orders_debt_recovery_decision?:JsonRecord|null;
  orders_debt_recovery_proof?:JsonRecord|null;
  orders_debt_recovery_completed_at?:string|null;
  checks_registration_failure_kind?:string|null;checks_registration_first_failed_at?:string|null;checks_registration_last_failed_at?:string|null;
  allocation_number?:string|null;allocation_checked_at?:string|null;verified_at?:string|null;issuance_started_at?:string|null;
  reconciliation_attempts:number;last_reconciliation_at?:string|null;error_code?:string|null;error_message?:string|null;
  source_kind?:'standalone'|'debt'|'bank';source_bank_transaction_id?:number|null;additional_bank_transaction_ids?:number[]|null;created_at:string;updated_at:string;
};

function envKey(jsonName:string,legacyName:string){
  const raw=Deno.env.get(jsonName);
  if(raw){try{const parsed=JSON.parse(raw)||{};const value=parsed.default||Object.values(parsed).find(item=>typeof item==='string'&&item);if(value)return String(value)}catch{/* legacy fallback */}}
  return Deno.env.get(legacyName)||'';
}
const SUPABASE_URL=Deno.env.get('SUPABASE_URL')||'';
const PUBLISHABLE_KEY=envKey('SUPABASE_PUBLISHABLE_KEYS','SUPABASE_ANON_KEY');
const SECRET_KEY=envKey('SUPABASE_SECRET_KEYS','SUPABASE_SERVICE_ROLE_KEY');
const MORNING_CLIENT_ID=Deno.env.get('MORNING_CLIENT_ID')||'';
const MORNING_CLIENT_SECRET=Deno.env.get('MORNING_CLIENT_SECRET')||'';
const MORNING_ENV_RAW=(Deno.env.get('MORNING_ENV')||'sandbox').trim().toLowerCase();
const MORNING_ENV_VALID=MORNING_ENV_RAW==='production'||MORNING_ENV_RAW==='sandbox';
const MORNING_ENV=MORNING_ENV_RAW==='sandbox'?'sandbox':'production';
const TOKEN_URL=MORNING_ENV==='sandbox'?'https://api.sandbox.morning.dev/idp/v1/oauth/token':'https://api.morning.co/idp/v1/oauth/token';
const API_BASE=MORNING_ENV==='sandbox'?'https://sandbox.d.greeninvoice.co.il/api/v1':'https://api.greeninvoice.co.il/api/v1';
const admin=createClient(SUPABASE_URL,SECRET_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
let tokenCache={value:'',expiresAt:0};

function json(body:unknown,status=200){return new Response(JSON.stringify(body),{status,headers:{...corsHeaders,'Content-Type':'application/json','Cache-Control':'no-store'}})}
function configured(){return !!(SUPABASE_URL&&PUBLISHABLE_KEY&&SECRET_KEY&&MORNING_CLIENT_ID&&MORNING_CLIENT_SECRET&&MORNING_ENV_VALID)}
function dataApiUnavailable(error:any){const status=Number(error?.status||error?.context?.status||0),code=String(error?.code||'').toUpperCase(),message=String(error?.message||'').toUpperCase();return [502,503,504].includes(status)||['PGRST002','PGRST003'].includes(code)||message.includes('PGRST002')||message.includes('PGRST003')}
function dbError(error:any,code='morning_storage_error'){return json({ok:false,code: dataApiUnavailable(error)?'morning_storage_unavailable':code,message:dataApiUnavailable(error)?'אחסון מסמכי Morning אינו זמין כרגע. ההפקה חסומה ליתר ביטחון.':String(error?.message||error||code)},dataApiUnavailable(error)?503:500)}
function isUuid(value:unknown){return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value||''))}
function clean(value:unknown,max:number){return String(value??'').trim().slice(0,max)}
function validDate(value:unknown){const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value||''));if(!match)return false;const year=Number(match[1]),month=Number(match[2]),day=Number(match[3]),probe=new Date(Date.UTC(year,month-1,day));return probe.getUTCFullYear()===year&&probe.getUTCMonth()===month-1&&probe.getUTCDate()===day}
// Decimal text is parsed before conversion: no float tolerance or sub-cent rounding.
function amountCents(value:unknown):number|null{
  if(typeof value!=='number'&&typeof value!=='string')return null;
  if(String(value).length>40)return null;
  const match=/^(-?)(\d+)(?:\.(\d{1,2})0*)?$/.exec(String(value));if(!match)return null;
  const cents=(BigInt(match[2])*100n+BigInt((match[3]||'').padEnd(2,'0')))*(match[1]?-1n:1n);
  return cents>BigInt(Number.MAX_SAFE_INTEGER)||cents<BigInt(Number.MIN_SAFE_INTEGER)?null:Number(cents);
}
function amountNumber(value:unknown){const cents=amountCents(value),number=cents===null?NaN:cents/100;return amountCents(number)===cents?number:NaN}
function sameAmount(a:unknown,b:unknown){const cents=amountCents(a);return cents!==null&&cents===amountCents(b)}
function normalizeText(value:unknown){return String(value??'').trim().replace(/\s+/g,' ').toLocaleLowerCase('he')}
function digits(value:unknown,max=80){return clean(value,max).replace(/\D/g,'')}
function bankCheckSourceKey(item:any){const bank=digits(item?.bankNumber,20),branch=digits(item?.branchNumber,20),account=digits(item?.accountNumber,40),check=digits(item?.checkNumber,80),price=amountNumber(item?.amount),cents=Math.round(price*100);return bank&&branch&&account&&check&&Number.isFinite(price)&&price>0?`check:${bank}:${branch}:${account}:${check}:${cents}`:''}
function validateTaxId(value:unknown){const digits=String(value||'').replace(/\D/g,'');if(!digits)return'';if(digits.length>9)throw new Error('invalid_tax_id');const padded=digits.padStart(9,'0');let sum=0;for(let i=0;i<9;i++){let product=Number(padded[i])*((i%2)+1);if(product>9)product-=9;sum+=product}if(sum%10!==0)throw new Error('invalid_tax_id');return padded}
function bearerClient(token:string){return createClient(SUPABASE_URL,PUBLISHABLE_KEY,{auth:{persistSession:false,autoRefreshToken:false},global:{headers:{Authorization:`Bearer ${token}`}}})}
function bearerToken(req:Request){return (req.headers.get('Authorization')||'').match(/^Bearer\s+(.+)$/i)?.[1]||''}
async function requireUser(req:Request){
  const token=bearerToken(req);if(!token)return null;
  const client=bearerClient(token);
  return getMfaAssuredUser(client.auth,admin.auth.admin,token);
}
async function sha256(value:string){const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));return Array.from(new Uint8Array(digest),item=>item.toString(16).padStart(2,'0')).join('')}

class MorningHttpError extends Error{status:number;payload:any;ambiguous:boolean;constructor(message:string,status=0,payload:any=null,ambiguous=false){super(message);this.status=status;this.payload=payload;this.ambiguous=ambiguous}}
async function fetchWithTimeout(url:string,init:RequestInit):Promise<Response>;
async function fetchWithTimeout<T>(url:string,init:RequestInit,consume:(response:Response)=>Promise<T>):Promise<T>;
async function fetchWithTimeout<T>(url:string,init:RequestInit,consume?:(response:Response)=>Promise<T>){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),REQUEST_TIMEOUT_MS);
  try{const response=await fetch(url,{...init,signal:controller.signal});return consume?await consume(response):response}
  finally{clearTimeout(timer);if(consume)controller.abort()}
}
function sleep(ms:number){return new Promise(resolve=>setTimeout(resolve,ms))}
function retryAfterMs(response:Response,attempt:number){const raw=(response.headers.get('retry-after')||'').trim();if(raw){const seconds=Number(raw);if(Number.isFinite(seconds)&&seconds>=0)return Math.min(MAX_RATE_LIMIT_DELAY_MS,seconds*1000);const at=Date.parse(raw);if(Number.isFinite(at))return Math.max(0,Math.min(MAX_RATE_LIMIT_DELAY_MS,at-Date.now()))}return Math.min(MAX_RATE_LIMIT_DELAY_MS,350*(2**attempt))}
function timestampMs(value:unknown){if(typeof value==='number'&&Number.isFinite(value))return value>1_000_000_000_000?value:value*1000;const text=String(value??'').trim();if(!text)return NaN;if(/^\d+(?:\.\d+)?$/.test(text)){const number=Number(text);if(Number.isFinite(number))return number>1_000_000_000_000?number:number*1000}return Date.parse(text)}
function ambiguousWriteStatus(status:unknown){const value=Number(status||0);return value===408||(value>=500&&value<=599)}
function base64ByteLength(value:string){const normalized=value.replace(/\s/g,'');if(!normalized)return 0;const padding=normalized.endsWith('==')?2:normalized.endsWith('=')?1:0;return Math.max(0,Math.floor(normalized.length*3/4)-padding)}
function validatePreviewPdfBase64(value:string){const normalized=value.replace(/\s/g,'');if(!normalized||base64ByteLength(normalized)>MAX_DOCUMENT_PDF_BYTES)throw new MorningHttpError('קובץ התצוגה המקדימה גדול מדי',413,null,false);try{if(!atob(normalized.slice(0,12)).startsWith('%PDF-'))throw new Error('not pdf')}catch{throw new MorningHttpError('Morning החזירה תצוגה מקדימה שאינה PDF',502,null,false)}return normalized}
async function readResponseBytesBounded(response:Response,maxBytes=MAX_DOCUMENT_PDF_BYTES){
  const declared=Number(response.headers.get('content-length')||0);if(Number.isFinite(declared)&&declared>maxBytes){void response.body?.cancel().catch(()=>{});throw new MorningHttpError('קובץ המסמך גדול מדי לתצוגה באתר',413,null,false)}
  if(!response.body){const bytes=new Uint8Array(await response.arrayBuffer());if(bytes.length>maxBytes)throw new MorningHttpError('קובץ המסמך גדול מדי לתצוגה באתר',413,null,false);return bytes}
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let total=0;try{while(true){const {done,value}=await reader.read();if(done)break;if(!value?.length)continue;total+=value.length;if(total>maxBytes){void reader.cancel().catch(()=>{});throw new MorningHttpError('קובץ המסמך גדול מדי לתצוגה באתר',413,null,false)}chunks.push(value)}}finally{void reader.cancel().catch(()=>{});reader.releaseLock()}
  const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length}return bytes
}
async function morningToken(force=false){
  if(!force&&tokenCache.value&&tokenCache.expiresAt>Date.now()+60_000)return tokenCache.value;
  if(!MORNING_CLIENT_ID||!MORNING_CLIENT_SECRET)throw new MorningHttpError('Morning API credentials are not configured',503,null,false);
  let result:{response:Response,data:any};
  try{result=await fetchWithTimeout(TOKEN_URL,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({grant_type:'client_credentials',client_id:MORNING_CLIENT_ID,client_secret:MORNING_CLIENT_SECRET})},async response=>({response,data:await response.json().catch(()=>({}))}));}
  catch(error){throw new MorningHttpError('לא ניתן להגיע לשרת ההזדהות של Morning',0,error,false)}
  const {response,data}=result;
  if(!response.ok)throw new MorningHttpError(String(data?.error_description||data?.message||data?.error||'Morning authentication failed'),response.status,data,false);
  const token=String(data?.accessToken||data?.access_token||'').trim();if(!token)throw new MorningHttpError('Morning did not return an access token',502,data,false);
  const rawExpiresAt=Number(data?.expiresAt||0),rawExpiresIn=Number(data?.expiresIn||data?.expires_in||0);let expiresAt=Date.now()+60*60_000;if(Number.isFinite(rawExpiresAt)&&rawExpiresAt>0)expiresAt=rawExpiresAt>1_000_000_000_000?rawExpiresAt:rawExpiresAt*1000;else if(Number.isFinite(rawExpiresIn)&&rawExpiresIn>0)expiresAt=Date.now()+Math.max(60,rawExpiresIn)*1000;
  tokenCache={value:token,expiresAt};return token;
}
async function morningRequest(path:string,init:RequestInit={},authRetry=true,rateLimitRetry=true){
  const request=async(token:string)=>{
    try{return await fetchWithTimeout(API_BASE+path,{...init,headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json',...(init.headers||{})}},async response=>{
      let text:string;
      try{text=await response.text()}catch(error){throw new MorningHttpError('Morning response interrupted',response.status,error,true)}
      let data:any=null;try{data=text?JSON.parse(text):null}catch{data=text}
      return {response,data};
    })}catch(error){
      if(error instanceof MorningHttpError)throw error;
      throw new MorningHttpError('Morning request interrupted',0,error,true);
    }
  };
  let token=await morningToken(),authRetried=false,rateLimitAttempts=0;
  while(true){
    const result=await request(token);
    if(result.response.status===401){tokenCache={value:'',expiresAt:0};if(authRetry&&!authRetried){authRetried=true;token=await morningToken(true);continue}}
    if(result.response.status===429&&rateLimitRetry&&rateLimitAttempts<SAFE_RATE_LIMIT_RETRIES){await sleep(retryAfterMs(result.response,rateLimitAttempts++));continue}
    if(!result.response.ok){const message=String(result.data?.message||result.data?.error?.message||result.data?.error_description||result.data?.error||`Morning HTTP ${result.response.status}`);throw new MorningHttpError(message,result.response.status,result.data,ambiguousWriteStatus(result.response.status))}
    return result.data;
  }
}
async function verifyMorning(){await morningToken();await morningRequest('/documents/types?lang=he',{method:'GET'})}

const MAX_DOCUMENT_PAYMENTS=12;
// Primary first. Every linked transaction needs a payment row of its own, so the
// payment limit also bounds the number of transactions in one document.
function bankSourceIds(primary:unknown,additional:unknown){
  const ids=[primary,...(additional==null?[]:Array.isArray(additional)?additional:[NaN])].map(Number);
  if(ids.length>MAX_DOCUMENT_PAYMENTS||new Set(ids).size!==ids.length||ids.some(id=>!Number.isSafeInteger(id)||id<=0))throw new Error('invalid_bank_source');
  return ids;
}
function normalizeInput(body:any){
  const operationId=clean(body?.operation_id,80),doc=body?.document||{},type=Number(doc.type),amount=amountNumber(doc.amount),date=String(doc.date||''),dueDate=type===305?clean(doc.dueDate,10):'',description=clean(doc.description,250),remarks=clean(doc.remarks,500),orderNumber=clean(doc.orderNumber,80),clientRaw=doc.client||{},clientName=clean(clientRaw.name,160),email=clean(clientRaw.email,180),phone=clean(clientRaw.phone,50);
  if(operationId&&!isUuid(operationId))throw new Error('invalid_operation_id');if(!DOCUMENT_TYPES.has(type))throw new Error('invalid_document_type');if(!Number.isFinite(amount)||amount<=0)throw new Error('invalid_amount');if(!validDate(date))throw new Error('invalid_document_date');if(dueDate&&(!validDate(dueDate)||dueDate<date))throw new Error('invalid_due_date');if(!description)throw new Error('missing_description');if(!clientName)throw new Error('missing_client_name');if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new Error('invalid_email');const taxId=validateTaxId(clientRaw.taxId);
  const sourceRaw=body?.source&&typeof body.source==='object'?body.source:{},sourceKind=clean(sourceRaw.kind,20)||'standalone',sourceDebtId=clean(sourceRaw.debtId,160);
  if(!['standalone','debt','bank'].includes(sourceKind))throw new Error('invalid_source');
  if(sourceKind==='standalone'&&sourceDebtId)throw new Error('invalid_source');
  if(sourceKind==='debt'&&!sourceDebtId)throw new Error('invalid_source');
  if(sourceKind!=='bank'&&sourceRaw.additionalBankTransactionIds!=null)throw new Error('invalid_source');
  const sourceTransactionIds=sourceKind==='bank'?bankSourceIds(sourceRaw.bankTransactionId,sourceRaw.additionalBankTransactionIds):[];
  if(sourceKind==='bank'&&![320,400].includes(type))throw new Error('invalid_bank_document_type');
  const client:any={name:clientName,add:false};if(email)client.emails=[email];if(taxId)client.taxId=taxId;if(phone)client.phone=phone;
  const payload:any={type,description,date,lang:'he',currency:'ILS',vatType:0,signed:true,rounding:false,client,income:[{price:amount,currency:'ILS',quantity:1,description,vatType:1}]};if(dueDate)payload.dueDate=dueDate;if(remarks)payload.remarks=remarks;if(orderNumber)payload.description=description+' · הזמנה '+orderNumber;
  const bankSourcePayments:any[]=[],checkIntent:JsonRecord[]=[];
  if(type===320||type===400){
    const raw=Array.isArray(doc.payment)?doc.payment:(doc.payment&&typeof doc.payment==='object'?[doc.payment]:[]);if(!raw.length||raw.length>12)throw new Error('invalid_payment');const lines:any[]=[];let totalCents=0;
    for(let paymentIndex=0;paymentIndex<raw.length;paymentIndex++){const payment=raw[paymentIndex],paymentType=Number(payment?.type),paymentDate=String(payment?.date||''),price=amountNumber(payment?.price??(raw.length===1?amount:NaN));if(!PAYMENT_TYPES.has(paymentType)||!validDate(paymentDate)||!Number.isFinite(price)||price<=0)throw new Error('invalid_payment');totalCents+=Math.round(price*100);const line:any={type:paymentType,date:paymentDate,price,currency:'ILS'},bankName=clean(payment.bankName,80),bankBranch=clean(payment.bankBranch,30),bankAccount=clean(payment.bankAccount,40),bankCode=digits(payment.bankCode,20);
      if(paymentType===4){const transactionId=clean(payment.transactionId,80);if(transactionId)line.transactionId=transactionId;if(bankName)line.bankName=bankName;if(bankBranch)line.bankBranch=bankBranch;if(bankAccount)line.bankAccount=bankAccount}
      if(paymentType===3){const cardType=Number(payment.cardType),rawCardNum=String(payment.cardNum||'').trim(),cardNum=rawCardNum||'****';if(!CARD_TYPES.has(cardType)||!/^(?:\d{4}|\*{4})$/.test(cardNum))throw new Error('invalid_card_payment');Object.assign(line,{dealType:1,cardType,cardNum})}
      if(paymentType===2){const chequeNum=clean(payment.chequeNum,40);if(!bankName||!bankBranch||!bankAccount||!chequeNum)throw new Error('invalid_check_payment');Object.assign(line,{bankName,bankBranch,bankAccount,chequeNum})}
      const bankSourceKey=clean(payment.bankSourceKey,180),bankTransactionId=payment.bankTransactionId==null?sourceTransactionIds[0]:Number(payment.bankTransactionId);if(bankSourceKey)bankSourcePayments.push({index:paymentIndex,key:bankSourceKey,transactionId:bankTransactionId,bankCode,line});
      if(paymentType===2)checkIntent.push({paymentIndex,name:clientName,amount:price,dueDate:paymentDate,checkNumber:line.chequeNum,bankName,bankNumber:bankCode,branchNumber:bankBranch,accountNumber:bankAccount,...(sourceKind==='bank'&&bankSourceKey?{bankSourceKey,...(sourceTransactionIds.length>1?{bankTransactionId}:{})}:{})});
      lines.push(line);
    }
    if(totalCents!==Math.round(amount*100))throw new Error('invalid_payment_total');payload.payment=lines;
  }
  const linked=clean(doc.linkedDocumentId,80);if(type===400&&linked){if(!isUuid(linked))throw new Error('invalid_linked_document');payload.linkedDocumentIds=[linked]}
  // Local debt/source metadata must never weaken account-wide duplicate protection.
  // The fingerprint describes only the Morning-side financial document.
  const fingerprintSource={type,amount,date,dueDate,description,remarks,orderNumber,client:{name:clientName,email,taxId,phone},payment:payload.payment||[],linked:payload.linkedDocumentIds||[]};
  return {operationId,type,amount,date,dueDate,description:payload.description,remarks,orderNumber,clientName,linkedDocumentId:linked||'',payload,fingerprintSource,sourceKind,sourceDebtId,sourceBankTransactionId:sourceTransactionIds[0]??null,additionalBankTransactionIds:sourceTransactionIds.slice(1),bankSourcePayments,checkIntent};
}

function userMessage(code:string){const messages:Record<string,string>={invalid_operation_id:'מזהה הפעולה אינו תקין',invalid_document_type:'סוג המסמך אינו נתמך',invalid_amount:'סכום המסמך אינו תקין',invalid_document_date:'תאריך המסמך אינו תקין',invalid_due_date:'תאריך לתשלום אינו תקין או מוקדם מתאריך המסמך',missing_description:'תיאור המסמך חסר',missing_client_name:'שם הלקוח חסר',invalid_email:'כתובת האימייל אינה תקינה',invalid_tax_id:'מספר העוסק / ח.פ. אינו תקין',invalid_payment:'פרטי התשלום אינם תקינים',invalid_card_payment:'פרטי כרטיס האשראי אינם תקינים',invalid_check_payment:'פרטי הצ׳ק אינם מלאים',invalid_payment_total:'סכום התקבולים חייב להיות זהה לסכום המסמך',invalid_source:'מקור המסמך אינו תקין',invalid_bank_source:'תנועת הבנק המקורית אינה תקינה',invalid_bank_document_type:'מתנועת בנק ניתן להפיק חשבונית מס / קבלה או קבלה בלבד',invalid_linked_document:'מזהה החשבונית המקושרת אינו תקין'};return messages[code]||'פרטי המסמך אינם תקינים'}
function documentSource(data:any){return data?.id?data:(data?.data?.id?data.data:data)}
function documentUrl(data:any){const source=data?.data&&typeof data.data==='object'?data.data:data;if(typeof source==='string'&&/^https:\/\//.test(source))return source;if(typeof source?.url==='string'&&/^https:\/\//.test(source.url))return source.url;for(const key of ['he','origin','en']){const value=source?.url?.[key]??source?.[key];if(typeof value==='string'&&/^https:\/\//.test(value))return value}return''}
function allocationValue(data:any){const source=documentSource(data),value=source?.allocationNumber??source?.allocation_number??'';return clean(value,40)}
function documentSummary(data:any,fallback:any){const source=documentSource(data);return {id:String(source?.id||''),number:String(source?.number||''),type:Number(source?.type||fallback.type),amount:Number(source?.amount||source?.amountLocal||fallback.amount),date:String(source?.documentDate||source?.date||fallback.date),allocationNumber:allocationValue(source)}}
function findPdfBase64(value:any,depth=0):string{if(depth>4||value==null)return'';if(typeof value==='string'){const stripped=value.includes('base64,')?value.split('base64,').pop()||'':value;if(stripped.length>500&&/^[A-Za-z0-9+/=\r\n]+$/.test(stripped))return stripped.replace(/\s/g,'');return''}if(Array.isArray(value)){for(const item of value){const found=findPdfBase64(item,depth+1);if(found)return found}return''}if(typeof value==='object'){for(const key of ['pdf','base64','content','data','file']){const found=findPdfBase64(value[key],depth+1);if(found)return found}for(const item of Object.values(value)){const found=findPdfBase64(item,depth+1);if(found)return found}}return''}

function operationQuery(ownerId:string){return admin.from('morning_document_operations').select('*').eq('owner_id',ownerId).eq('environment',MORNING_ENV)}
function businessOperationQuery(){return admin.from('morning_document_operations').select('*').eq('environment',MORNING_ENV)}
async function readOperation(ownerId:string,operationId:string){const {data,error}=await operationQuery(ownerId).eq('operation_id',operationId).maybeSingle();if(error)throw error;return data as OperationRow|null}
function debtRecoveryContract(row:OperationRow|null){
  return row&&'orders_debt_recovery_proof' in row&&(row.orders_debt_recovery||row.orders_debt_recovery_completed_at)
    ?{debt_recovery_contract:true}:{};
}
async function updateOperation(ownerId:string,operationId:string,patch:JsonRecord){const {data,error}=await admin.from('morning_document_operations').update({...patch,updated_at:new Date().toISOString()}).eq('owner_id',ownerId).eq('environment',MORNING_ENV).eq('operation_id',operationId).select('operation_id').maybeSingle();if(error)return error;if(!data)return {code:'morning_operation_missing',message:'Morning operation ledger row disappeared during update'};return null}
async function claimReservedOperation(ownerId:string,operationId:string){const startedAt=new Date().toISOString(),{data,error}=await admin.from('morning_document_operations').update({state:'pending',issuance_started_at:startedAt,updated_at:startedAt}).eq('owner_id',ownerId).eq('environment',MORNING_ENV).eq('operation_id',operationId).eq('state','reserved').select('*').maybeSingle();if(error)throw error;return data as OperationRow|null}
async function abandonStaleReservation(row:OperationRow){const now=new Date().toISOString(),{data,error}=await admin.from('morning_document_operations').update({state:'failed',error_code:'reservation_abandoned',error_message:'Pre-issuance reservation expired before Morning POST started',client_name:'',description:'',updated_at:now}).eq('owner_id',row.owner_id).eq('environment',MORNING_ENV).eq('operation_id',row.operation_id).eq('state','reserved').select('operation_id').maybeSingle();if(error)throw error;return !!data}
function normalizeOrdersDebtRecovery(input:any,value:any){
  if(value===undefined)return undefined;
  const snapshot=value?.financialSnapshot;
  if(!input.sourceDebtId||!['debt','bank'].includes(input.sourceKind)||value?.debtId!==input.sourceDebtId
    ||typeof value.applyPayment!=='boolean'||typeof value.applyInvoice!=='boolean'||!snapshot
    ||typeof snapshot.paymentComplete!=='boolean'||typeof snapshot.invoiceComplete!=='boolean')throw new Error('invalid_orders_debt_recovery');
  const {amount,paymentApplied,invoiceApplied}=snapshot;
  if([amount,paymentApplied,invoiceApplied].some(number=>typeof number!=='number'||!Number.isFinite(amountCents(number)))
    ||paymentApplied<0||invoiceApplied<0)throw new Error('invalid_orders_debt_recovery');
  return {debtId:input.sourceDebtId,applyPayment:value.applyPayment,applyInvoice:value.applyInvoice,
    financialSnapshot:{amount,paymentApplied,invoiceApplied,paymentComplete:snapshot.paymentComplete,invoiceComplete:snapshot.invoiceComplete}};
}
function rowBankSourceIds(row:OperationRow){
  return [row.source_bank_transaction_id,...(row.additional_bank_transaction_ids||[])].filter(id=>id!=null).map(Number);
}
async function reserveOperation(ownerId:string,input:any,fingerprint:string,allowStaleRelease=true){
  const assertReplay=(row:OperationRow)=>{
    const context=input.ordersDebtRecovery;
    let sameContext=true;
    if(context!==undefined&&row.state==='reserved'){
      try{sameContext=!!row.orders_debt_recovery&&JSON.stringify(normalizeOrdersDebtRecovery(input,row.orders_debt_recovery))===JSON.stringify(context)}
      catch{sameContext=false}
    }
    // Bank identities stay outside the provider fingerprint. Before issuance,
    // the same operation may still not silently switch to other transactions.
    const sameSources=row.state!=='reserved'||input.sourceKind!=='bank'
      ||String(rowBankSourceIds(row))===String([input.sourceBankTransactionId,...input.additionalBankTransactionIds]);
    if(row.request_fingerprint!==fingerprint||!sameContext||!sameSources)
      throw Object.assign(new Error('operation_id_conflict'),{code:'operation_id_conflict'});
    return {row,created:false};
  };
  const existing=await readOperation(ownerId,input.operationId);
  if(existing)return assertReplay(existing);
  const row={owner_id:ownerId,environment:MORNING_ENV,operation_id:input.operationId,request_fingerprint:fingerprint,state:'reserved',document_type:input.type,amount:input.amount,document_date:input.date,client_name:input.clientName,description:input.description,source_kind:input.sourceKind,source_bank_transaction_id:input.sourceBankTransactionId,...(input.additionalBankTransactionIds.length?{additional_bank_transaction_ids:input.additionalBankTransactionIds}:{}),...(input.checkIntent.length?{check_intent:input.checkIntent}:{}),...(input.ordersDebtRecovery?{orders_debt_recovery:input.ordersDebtRecovery}:{})};
  const {data,error}=await admin.from('morning_document_operations').insert(row).select('*').single();
  if(error){
    if(String(error.code||'')==='23505'){
      const replay=await readOperation(ownerId,input.operationId);
      if(replay)return assertReplay(replay);
      const {data:blocked,error:blockedError}=await businessOperationQuery().eq('request_fingerprint',fingerprint).in('state',['reserved','pending','created_unverified','needs_reconciliation']).limit(1).maybeSingle();
      if(blockedError)throw blockedError;
      if(allowStaleRelease&&blocked?.state==='reserved'&&Date.now()-new Date(blocked.updated_at||blocked.created_at).getTime()>=RESERVATION_STALE_MS){
        const released=await abandonStaleReservation(blocked as OperationRow);if(released)return reserveOperation(ownerId,input,fingerprint,false);
      }
      if(blocked)throw Object.assign(new Error('operation_unresolved'),{code:'operation_unresolved',blocked})
      throw Object.assign(new Error('operation_id_conflict'),{code:'operation_id_conflict'});
    }
    throw error;
  }
  return {row:data as OperationRow,created:true};
}

function bankSourceError(code:string){return Object.assign(new Error(code),{code})}
async function validateBankSource(ownerId:string,input:any){
  if(input.sourceKind!=='bank')return null;
  const ids:number[]=[input.sourceBankTransactionId,...(input.additionalBankTransactionIds||[])],payments:any[]=Array.isArray(input.bankSourcePayments)?input.bankSourcePayments:[];
  const {data:rows,error}=await admin.from('bank_transactions').select('id,owner_id,account_role,status,amount,currency,bank_reference,bank_serial,cheque,check_details').eq('owner_id',ownerId).in('id',ids);if(error)throw error;
  const paymentSource=(payment:any)=>Number(payment?.transactionId??ids[0]);
  if(payments.some(payment=>!ids.includes(paymentSource(payment))))throw bankSourceError('bank_payment_mismatch');
  const transactions=ids.map(id=>(rows||[]).find((row:any)=>Number(row.id)===id));
  transactions.forEach((data,index)=>validateBankTransaction(data,payments.filter(payment=>paymentSource(payment)===ids[index]),
    // Backward-compatible transfer validation: old cached clients may not yet send the source marker.
    ids.length===1?input.payload?.payment?.[0]:null));
  return transactions[0];
}
// Every linked transaction must be covered by its own payment rows; an amount
// that merely matches the document total is not evidence for either of them.
function validateBankTransaction(data:any,sourceRows:any[],unmarkedPayment:any){
  if(!data||data.account_role!=='business'||data.status!=='completed'||String(data.currency||'ILS').toUpperCase()!=='ILS'||Number(data.amount)<=0)throw bankSourceError('invalid_bank_source');
  const details=data.check_details&&typeof data.check_details==='object'?data.check_details:null,kind=clean(details?.kind,30),items=Array.isArray(details?.checkItems)?details.checkItems:[];
  if(kind==='returned'||kind==='returned_credit')throw bankSourceError('invalid_bank_source');
  if(kind==='deposit'||data.cheque===true){
    if(!items.length||items.length>12)throw bankSourceError('bank_payment_mismatch');
    const archiveByKey=new Map<string,any>();let archiveCents=0;for(const item of items){const key=bankCheckSourceKey(item),cents=Math.round(Number(item?.amount)*100);if(!key||!Number.isSafeInteger(cents)||cents<=0||archiveByKey.has(key))throw bankSourceError('bank_payment_mismatch');archiveByKey.set(key,item);archiveCents+=cents}
    if(archiveCents!==Math.round(Number(data.amount)*100)||!sourceRows.length)throw bankSourceError('bank_payment_mismatch');
    const seen=new Set<string>();let selectedCents=0;
    for(const source of sourceRows){const key=clean(source?.key,180),line=source?.line||{},item=archiveByKey.get(key);if(!key.startsWith('check:')||seen.has(key)||!item||Number(line.type)!==2||!sameAmount(line.price,item.amount))throw bankSourceError('bank_payment_mismatch');seen.add(key);selectedCents+=Math.round(Number(line.price)*100);
      const bankCode=digits(source?.bankCode,20),itemBank=digits(item?.bankNumber,20);if(!bankCode||bankCode!==itemBank||digits(line.bankBranch,30)!==digits(item?.branchNumber,30)||digits(line.bankAccount,40)!==digits(item?.accountNumber,40)||digits(line.chequeNum,40)!==digits(item?.checkNumber,80))throw bankSourceError('bank_payment_mismatch');
    }
    if(selectedCents<=0||selectedCents>Math.round(Number(data.amount)*100))throw bankSourceError('bank_payment_mismatch');
    return;
  }
  const source=sourceRows.find((row:any)=>row?.key==='transfer'),first=source?.line||unmarkedPayment;if(sourceRows.length>1||!first||Number(first.type)!==4||!sameAmount(first.price,data.amount))throw bankSourceError('bank_payment_mismatch');
  const reference=clean(data.bank_reference,80),serial=clean(data.bank_serial,80),paymentRef=clean(first.transactionId,80);if((reference||serial)&&paymentRef&&paymentRef!==reference&&paymentRef!==serial)throw bankSourceError('bank_reference_mismatch');
}
async function persistVerifiedBankLink(ownerId:string,row:OperationRow,{recover=true}={}){
  if(row.source_kind!=='bank')return {pending:false};
  const ids=rowBankSourceIds(row);
  const {data:links,error:readError}=await admin.from('bank_transaction_document_links').select('id,transaction_id').eq('owner_id',ownerId).eq('environment',MORNING_ENV).eq('operation_id',row.operation_id);
  const linked=!readError&&ids.every(id=>(links||[]).some((link:any)=>Number(link.transaction_id)===id));
  if(readError||(!linked&&!recover))return {pending:true};
  let recorded:any[];
  if(linked){
    const {data:bank,error}=await admin.from('bank_transactions').select('id,handled_at').eq('owner_id',ownerId).in('id',ids);
    if(error)return {pending:true};
    recorded=(links||[]).map((link:any)=>({link_id:link.id,transaction_id:link.transaction_id,handled_at:(bank||[]).find((item:any)=>Number(item.id)===Number(link.transaction_id))?.handled_at}));
  }else{
    // The database links and marks every source in one transaction, or none.
    const {data,error}=await admin.rpc('record_verified_bank_morning_document',{p_owner_id:ownerId,p_operation_id:row.operation_id});
    if(error){console.error('Morning verified bank link persistence failed',row.operation_id,error.code);return {pending:true}}
    recorded=Array.isArray(data)?data:data?[data]:[];
  }
  const transactions=ids.flatMap(id=>recorded.filter(item=>Number(item?.transaction_id)===id).slice(0,1)
    .map(item=>({transactionId:id,linkId:Number(item.link_id)||null,handledAt:item.handled_at||null})));
  // The first transaction stays at the top level for clients that read only one.
  const primary=transactions[0];
  return {pending:!ids.length||transactions.length!==ids.length,transactionId:primary?.transactionId||ids[0]||null,handledAt:primary?.handledAt||null,linkId:primary?.linkId||null,transactions,operationId:row.operation_id,documentId:String(row.document_id||''),documentNumber:String(row.document_number||''),documentType:Number(row.document_type)||0,documentAmount:Number(row.amount)||0,verifiedAt:row.verified_at||null};
}

function candidateItems(data:any){if(Array.isArray(data?.items))return data.items;if(Array.isArray(data?.data?.items))return data.data.items;if(Array.isArray(data))return data;return[]}
function matchesCheckPayments(item:any,row:OperationRow){
  if(!row.check_intent?.length)return true;
  if(!Array.isArray(item?.payment))return false;
  // GET DocumentPaymentRow guarantees type/price, but does not promise drawer/date
  // fields or request ordering. Compare every field actually returned, once per row.
  const actualPayments=item.payment.filter((payment:any)=>Number(payment.type)===2),expectedPayments=row.check_intent;
  if(actualPayments.length!==expectedPayments.length)return false;
  const compatible=(expected:JsonRecord,actual:any)=>sameAmount(actual.price,expected.amount)
      &&(actual.currency==null||actual.currency==='ILS')
      &&(actual.date==null||String(actual.date).slice(0,10)===expected.dueDate)
      &&[['chequeNum','checkNumber'],['bankBranch','branchNumber'],['bankAccount','accountNumber'],['bankName','bankName']]
        .every(([key,field])=>actual[key]==null||normalizeText(actual[key])===normalizeText(expected[field]));
  const assigned:number[]=actualPayments.map(()=>-1);
  function assign(index:number,seen:Set<number>):boolean{
    for(let slot=0;slot<actualPayments.length;slot++){
      if(seen.has(slot)||!compatible(expectedPayments[index],actualPayments[slot]))continue;
      seen.add(slot);
      if(assigned[slot]===-1||assign(assigned[slot],seen)){assigned[slot]=index;return true}
    }
    return false;
  }
  return expectedPayments.every((_,index)=>assign(index,new Set()));
}
function checkRegistrationSummary(row:OperationRow){
  if(!row.check_intent?.length)return {checks_registration_pending:false};
  const attempts=Number(row.checks_registration_attempts||0),count=row.check_intent.length;
  const checkAmount=row.check_intent.reduce((sum,payment)=>sum+Math.round(Number(payment.amount)*100),0)/100;
  const attention=row.checks_registration_failure_kind
    ?!row.checks_registration_next_retry_at
    :attempts>=5;
  return {checks_registration_pending:!row.checks_registered_at,
    checks_registration_state:row.checks_registered_at?'registered':row.check_payment_evidence!=='matched'?'evidence_pending':attention?'attention':'pending',
    checks_registration_attempts:attempts,checks_registration_count:count,
    ...(Number.isFinite(checkAmount)&&checkAmount>0?{checks_registration_amount:checkAmount}:{}),
    checks_registration_evidence:row.check_payment_evidence??null,
    checks_registration_first_failed_at:row.checks_registration_first_failed_at??null,
    checks_registration_last_failed_at:row.checks_registration_last_failed_at??null,
    checks_registration_next_retry_at:row.checks_registration_next_retry_at??null};
}
async function checkRegistrationStatus(ownerId:string,row:OperationRow){
  if(!row.check_intent?.length)return {checks_registration_pending:false};
  try{return checkRegistrationSummary(await readOperation(ownerId,row.operation_id)||row)}
  catch{return {checks_registration_pending:true,checks_registration_state:'pending'}}
}
function checkPaymentEvidence(item:any,row:OperationRow){
  return !row.check_intent?.length?null:!Array.isArray(item?.payment)?'missing':matchesCheckPayments(item,row)?'matched':'mismatch';
}
function matchesDocumentCore(item:any,row:OperationRow,strict=false){
  if(Number(item?.type)!==Number(row.document_type))return false;const rawAmount=item?.amount??item?.amountLocal;if(strict&&!Number.isFinite(Number(rawAmount)))return false;if(!sameAmount(rawAmount,row.amount))return false;
  const itemDate=String(item?.documentDate||item?.date||'').slice(0,10),expectedDate=String(row.document_date).slice(0,10);if(strict&&!itemDate)return false;if(itemDate&&itemDate!==expectedDate)return false;
  const expectedClient=normalizeText(row.client_name),actualClient=normalizeText(item?.client?.name||item?.clientName);if(strict&&expectedClient&&!actualClient)return false;if(expectedClient&&actualClient&&expectedClient!==actualClient)return false;
  const expectedDescription=normalizeText(row.description),actualDescription=normalizeText(item?.description);if(strict&&expectedDescription&&!actualDescription)return false;if(expectedDescription&&actualDescription&&expectedDescription!==actualDescription)return false;
  return !!item?.id;
}
function matchesCandidate(item:any,row:OperationRow,strict=false){
  if(!matchesDocumentCore(item,row,strict))return false;if(strict){const created=timestampMs(item?.creationDate),start=new Date(row.issuance_started_at||row.created_at).getTime();if(!Number.isFinite(created)||created<start-1000||created>start+RECONCILE_WINDOW_MS||checkPaymentEvidence(item,row)==='mismatch')return false}return true;
}
async function verifyKnownDocument(documentId:string,row:OperationRow,{checkPayments=true}={}){
  const raw=await morningRequest(`/documents/${encodeURIComponent(documentId)}`,{method:'GET'}),detail=documentSource(raw);
  if(String(detail?.id||'')!==documentId||!matchesDocumentCore(detail,row,true)||(checkPayments&&checkPaymentEvidence(detail,row)==='mismatch')){
    throw new MorningHttpError('Morning document read-back did not match the issued request',502,raw,true);
  }
  return detail;
}
async function validateLinkedDocument(input:any){
  if(!input.linkedDocumentId)return null;
  // Authenticated Morning GET is scoped to the current business, including manual invoices.
  const raw=await morningRequest(`/documents/${encodeURIComponent(input.linkedDocumentId)}`,{method:'GET'}),detail=documentSource(raw);
  if(detail?.id!==input.linkedDocumentId||Number(detail?.type)!==305||Number(detail?.status)!==0)
    throw Object.assign(new Error('linked_document_not_linkable'),{code:'linked_document_not_linkable'});
  return detail;
}
async function refreshCreatedAllocation(ownerId:string,row:OperationRow){
  if(!row.document_id)return row;
  const detail=row.check_intent?.length&&!row.checks_registered_at
    ?await verifyKnownDocument(row.document_id,row,{checkPayments:false})
    :await morningRequest(`/documents/${encodeURIComponent(row.document_id)}`,{method:'GET'});
  const evidence=checkPaymentEvidence(detail,row);
  const patch={allocation_number:allocationValue(detail)||null,allocation_checked_at:new Date().toISOString()};
  if(row.check_intent?.length&&!row.checks_registered_at&&row.check_payment_evidence!=='matched'&&evidence!==row.check_payment_evidence){
    // A slower response with missing evidence cannot supersede an already verified match.
    const query=admin.from('morning_document_operations').update({...patch,check_payment_evidence:evidence,updated_at:patch.allocation_checked_at})
      .eq('owner_id',ownerId).eq('environment',MORNING_ENV).eq('operation_id',row.operation_id);
    const {error}=await (row.check_payment_evidence==null?query.is('check_payment_evidence',null):query.eq('check_payment_evidence',row.check_payment_evidence));
    if(error)throw error;
    return await readOperation(ownerId,row.operation_id)||row;
  }
  const error=await updateOperation(ownerId,row.operation_id,patch);if(error)throw error;return {...row,...patch};
}
function verifiedReconciliationPatch(row:OperationRow,detail:any){
  const doc=documentSummary(detail,{type:row.document_type,amount:Number(row.amount),date:row.document_date});
  const verifiedAt=new Date().toISOString();
  return {state:'created',document_id:doc.id,document_number:doc.number||null,allocation_number:doc.allocationNumber||null,
    allocation_checked_at:verifiedAt,verified_at:verifiedAt,check_payment_evidence:checkPaymentEvidence(detail,row),
    error_code:null,error_message:null,client_name:'',description:''};
}
async function reconcileRow(ownerId:string,row:OperationRow){
  const now=Date.now();
  if(!row.document_id&&now-new Date(row.issuance_started_at||row.created_at).getTime()<RECONCILE_MIN_AGE_MS)return row;
  if(row.last_reconciliation_at&&now-Date.parse(row.last_reconciliation_at)<RECONCILE_COOLDOWN_MS)return row;
  const attempts=Number(row.reconciliation_attempts||0),attemptedAt=new Date(now).toISOString();
  const scopedUpdate=(patch:JsonRecord,expected:number)=>admin.from('morning_document_operations').update({...patch,updated_at:new Date().toISOString()})
    .eq('owner_id',ownerId).eq('environment',MORNING_ENV).eq('operation_id',row.operation_id).eq('state',row.state).eq('reconciliation_attempts',expected);
  const {data:claimed,error:claimError}=await scopedUpdate({reconciliation_attempts:attempts+1,last_reconciliation_at:attemptedAt},attempts)
    .select('operation_id').maybeSingle();
  if(claimError){console.error('Morning reconciliation claim failed',row.operation_id,claimError.code);return row}
  if(!claimed)return await readOperation(ownerId,row.operation_id)||row;
  const finish=async(patch:JsonRecord)=>{
    const {error}=await scopedUpdate(patch,attempts+1);
    if(error)throw error;
    return await readOperation(ownerId,row.operation_id)||row;
  };
  try{
    if(row.document_id){
      const detail=await verifyKnownDocument(row.document_id,row);
      return await finish(verifiedReconciliationPatch(row,detail));
    }
    const searchBody={fromDate:String(row.document_date),toDate:String(row.document_date),type:[Number(row.document_type)],clientName:String(row.client_name),page:1,pageSize:50,sort:'documentDate'};
    const data=await morningRequest('/documents/search',{method:'POST',body:JSON.stringify(searchBody)}),coarse=candidateItems(data).map(documentSource).filter((item:any)=>matchesCandidate(item,row,false));
    if(candidateItems(data).length>=50||Number(data?.pages)>1||coarse.length>20)return await finish({state:'needs_reconciliation',error_code:'too_many_candidates',error_message:'Morning returned too many possible documents'});
    const verified:any[]=[];for(const item of coarse){const id=String(item?.id||'');if(!isUuid(id))continue;
      const {data:claimed,error:claimedError}=await businessOperationQuery().eq('document_id',id).neq('operation_id',row.operation_id).limit(1).maybeSingle();if(claimedError)throw claimedError;if(claimed)continue;
      const detail=documentSource(await morningRequest(`/documents/${encodeURIComponent(id)}`,{method:'GET'}));if(matchesCandidate(detail,row,true))verified.push(detail)}
    if(verified.length===1)return await finish(verifiedReconciliationPatch(row,verified[0]));
    if(verified.length>1)return await finish({state:'needs_reconciliation',error_code:'multiple_candidates',error_message:'Morning returned multiple verified documents'});
    return await finish({state:'needs_reconciliation',error_code:'waiting_for_reconciliation',error_message:'Waiting before retrying Morning search'});
  }catch(error:any){
    console.warn('Morning reconciliation did not complete',row.operation_id,error?.status||error?.code||'unknown');
    return await finish({state:row.document_id?'created_unverified':'needs_reconciliation',
      error_code:row.document_id?'known_document_verification_pending':'reconciliation_unavailable',error_message:'Morning reconciliation unavailable'});
  }
}
async function reserve(ownerId:string,body:any){
  if(!configured())return json({ok:false,code:MORNING_ENV_VALID?'morning_not_configured':'morning_invalid_environment',message:MORNING_ENV_VALID?'Morning אינו מוגדר ב-Supabase':'MORNING_ENV חייב להיות production או sandbox'},503);
  let input;try{const normalized=normalizeInput(body);input={...normalized,ordersDebtRecovery:normalizeOrdersDebtRecovery(normalized,body?.orders_debt_recovery)}}catch(error:any){const code=String(error?.message||'invalid_document');return json({ok:false,code,message:code==='invalid_orders_debt_recovery'?'בחירת עדכון החוב אינה תקינה. המסמך טרם נשלח למורנינג.':userMessage(code)},400)}
  if(!input.operationId)return json({ok:false,code:'missing_operation_id',message:'מזהה הפעולה חסר'},400);
  try{await validateLinkedDocument(input);await validateBankSource(ownerId,input)}catch(error:any){if(error?.code==='linked_document_not_linkable')return json({ok:false,code:'linked_document_not_linkable',message:'החשבונית שנבחרה אינה פתוחה או אינה מתאימה לקישור'},400);if(['invalid_bank_source','bank_payment_mismatch','bank_reference_mismatch'].includes(String(error?.code||error?.message||'')))return json({ok:false,code:String(error?.code||error?.message),message:'תנועת הבנק או התקבול אינם תואמים למקור שנבחר. המסמך לא נשלח ל-Morning.'},400);return dbError(error,'morning_link_validation_failed')}
  const fingerprint=await sha256(JSON.stringify(input.fingerprintSource));
  try{
    const reserved=await reserveOperation(ownerId,input,fingerprint),row=reserved.row;
    if(row.state==='reserved')return json({ok:true,reserved:true,operation:{operation_id:row.operation_id,state:row.state},...(input.ordersDebtRecovery?{orders_debt_recovery_stored:!!row.orders_debt_recovery}:{})});
    if(row.state==='created'&&row.document_id&&row.verified_at)return json({ok:true,reserved:false,verified:true,operation:{operation_id:row.operation_id,state:row.state,verified_at:row.verified_at},document:{id:row.document_id,number:row.document_number,type:row.document_type,amount:Number(row.amount),date:row.document_date,allocationNumber:row.allocation_number||''}});
    return json({ok:false,code:'morning_operation_unresolved',message:'פעולת ההפקה כבר קיימת ואינה במצב הזמנה מוקדמת בטוח. לא נשלח מסמך נוסף.',uncertain:row.state!=='failed',operation_id:row.operation_id},409);
  }catch(error:any){
    if(error?.code==='operation_unresolved'){const blocked=error?.blocked as OperationRow|undefined,ownOperation=blocked?.owner_id===ownerId?blocked.operation_id:undefined;return json({ok:false,code:'morning_operation_unresolved',message:'קיים ניסיון הפקה זהה שעדיין לא הסתיים. לא נשלח מסמך נוסף.',uncertain:true,...(ownOperation?{operation_id:ownOperation}:{})},409)}
    if(error?.code==='operation_id_conflict')return json({ok:false,code:'morning_operation_conflict',message:'מזהה הפעולה כבר שייך לבקשה אחרת'},409);
    return dbError(error,'morning_operation_reserve_failed');
  }
}
async function abandonReservation(ownerId:string,body:any){
  const id=clean(body?.operation_id,80);if(!id||!isUuid(id))return json({ok:false,code:'invalid_operation_id',message:'מזהה פעולה אינו תקין'},400);
  try{
    const now=new Date().toISOString(),{data,error}=await admin.from('morning_document_operations').update({state:'failed',error_code:'client_recovery_abandoned_reservation',error_message:'Client recovery abandoned a pre-issuance reservation before Morning POST started',client_name:'',description:'',updated_at:now}).eq('owner_id',ownerId).eq('environment',MORNING_ENV).eq('operation_id',id).eq('state','reserved').select('*').maybeSingle();
    if(error)throw error;if(data)return json({ok:true,abandoned:true,operation:data});
    return json({ok:true,abandoned:false,operation:await readOperation(ownerId,id)});
  }catch(error){return dbError(error,'morning_reservation_abandon_failed')}
}
async function status(ownerId:string,body:any){
  const id=clean(body?.operation_id,80);if(id&&!isUuid(id))return json({ok:false,code:'invalid_operation_id',message:'מזהה פעולה אינו תקין'},400);
  const providerConfigured=configured();
  if(!MORNING_ENV_VALID||(!id&&!providerConfigured))return json({ok:true,configured:false,available:false,configuration_error:MORNING_ENV_VALID?null:'invalid_environment',operation:null,unresolved:false,environment:MORNING_ENV_RAW});
  try{
    let operation=id?await readOperation(ownerId,id):null,available=true,connectionError='',checkRetry=null;
    const manual=body?.reconcile===true&&body?.retry_checks===true;
    const matchedPending=!!operation?.verified_at&&operation.state==='created'&&!!operation.check_intent?.length
      &&!operation.checks_registered_at&&operation.check_payment_evidence==='matched';
    if(matchedPending&&operation){
      if(manual){
        const {data,error}=await admin.rpc('retry_verified_morning_checks_v2',{p_owner_id:ownerId,p_environment:MORNING_ENV,p_operation_id:operation.operation_id});
        if(error)throw error;
        checkRetry=data;
        operation=await readOperation(ownerId,operation.operation_id);
        if(operation?.checks_registered_at&&!['registered','already_registered'].includes(checkRetry?.state))checkRetry={state:'already_registered'};
      }
    }else if(providerConfigured){
      try{
        await verifyMorning();
        if(body?.reconcile===true&&operation){
          if(['pending','created_unverified','needs_reconciliation'].includes(operation.state)){
            operation=await reconcileRow(ownerId,operation);
          }else if(operation.state==='created')operation=await refreshCreatedAllocation(ownerId,operation);
        }
      }catch(error:any){available=false;connectionError=clean(error?.message,250)}
    }else available=false;
    let bankLink={pending:false} as any;
    if(operation?.state==='created'&&operation.verified_at)bankLink=await persistVerifiedBankLink(ownerId,operation,{recover:body?.reconcile===true});
    if(manual&&operation?.checks_registered_at&&!checkRetry)checkRetry={state:'already_registered'};
    const ledger=operation&&{operation_id:operation.operation_id,state:operation.state,document_id:operation.document_id,
      document_number:operation.document_number,document_type:operation.document_type,amount:operation.amount,
      verified_at:operation.verified_at,allocation_number:operation.allocation_number};
    return json({ok:true,configured:providerConfigured||matchedPending,available,connection_error:connectionError||null,operation:ledger,
      unresolved:!!operation&&['pending','created_unverified','needs_reconciliation'].includes(operation.state),
      retryable_reserved:operation?.state==='reserved',environment:MORNING_ENV,
      ...(operation?checkRegistrationSummary(operation):{checks_registration_pending:false}),
      bank_link_pending:bankLink.pending,bank_link:bankLink.pending?null:bankLink,
      debt_recovery_pending:!!operation?.orders_debt_recovery,...debtRecoveryContract(operation),...(checkRetry?{check_retry:checkRetry}:{})});
  }catch(error){return dbError(error,'morning_status_failed')}
}
async function listRecoveryOperations(ownerId:string,body:any){
  if(!MORNING_ENV_VALID)return json({ok:false,code:'morning_environment_invalid'},503);
  const scope={p_owner_id:ownerId,p_environment:MORNING_ENV};
  if(body?.page!==true){
    const {data,error}=await admin.rpc('list_morning_recovery_operations',scope);
    if(error)return dbError(error,'morning_recovery_list_failed');
    return json({ok:true,operations:data});
  }
  const filter=body.filter??'active',query=typeof body.query==='string'?body.query.trim().slice(0,80):'',after=body.after??null;
  const severityContract=body.severity_contract===true;
  if(!['active','attention','waiting','verification','resolved'].includes(filter)||after!==null&&(
    !Number.isInteger(after.priority)||after.priority<0||after.priority>(severityContract?4:2)
    ||typeof after.sort_at!=='string'||!Number.isFinite(Date.parse(after.sort_at))||!isUuid(after.operation_id)))
    return json({ok:false,code:'morning_recovery_page_invalid'},400);
  const rpc=severityContract?'list_morning_recovery_operations_v4':body.debt_recovery===true?'list_morning_recovery_operations_v3':'list_morning_recovery_operations_v2';
  const includeHealth=body.background_health===true&&filter==='active'&&!query&&!after;
  const [{data,error},health]=await Promise.all([
    admin.rpc(rpc,{...scope,p_filter:filter,p_query:isUuid(query)?query.toLowerCase():query,
      p_after_priority:after?.priority??null,p_after_created:after?.sort_at??null,p_after_id:after?.operation_id??null}),
    includeHealth?admin.rpc('financial_background_health_v1',{p_owner:ownerId,p_morning_environment:MORNING_ENV}):null,
  ]);
  if(error)return dbError(error,'morning_recovery_list_failed');
  const rows=data.slice(0,50),last=rows.at(-1);
  return json({ok:true,operations:rows,next:data.length>50?{priority:last.priority,sort_at:last.sort_at,operation_id:last.operation_id}:null,
    ...(severityContract?{severity_contract:true}:{}),
    ...(includeHealth?{background_health:health?.error?null:health?.data??null}:{})});
}
async function ordersDebtRecovery(ownerId:string,body:any){
  const id=clean(body?.operation_id,80);
  if(!MORNING_ENV_VALID||!isUuid(id))return json({ok:false,code:'morning_recovery_operation_invalid'},400);
  try{
    const row=await readOperation(ownerId,id);
    const context=row?.state==='created'&&row.verified_at&&row.orders_debt_recovery?{
      ...row.orders_debt_recovery,version:2,operationId:row.operation_id,type:row.document_type,amount:Number(row.amount),
      createdAt:row.created_at,sourceKind:row.source_kind,bankTransactionId:row.source_bank_transaction_id,
    }:null;
    const state=context?'pending':row?.orders_debt_recovery_completed_at
      ?(row.orders_debt_recovery_proof?'complete':'historical'):'untracked';
    const contract=row&&'orders_debt_recovery_proof' in row;
    return json({ok:true,context,...(contract?{state,...(context?{decision:row.orders_debt_recovery_decision}: {})}:{})});
  }catch(error){return dbError(error,'morning_debt_recovery_read_failed')}
}
async function resolveOrdersDebtRecovery(req:Request,body:any){
  const id=clean(body?.operation_id,80),revision=body?.decision_revision;
  if(!MORNING_ENV_VALID||!isUuid(id)||!Number.isSafeInteger(revision)||revision<0)
    return json({ok:false,code:'morning_recovery_operation_invalid'},400);
  const {data,error}=await bearerClient(bearerToken(req)).rpc('resolve_morning_orders_debt_recovery_v1',{
    p_environment:MORNING_ENV,p_operation:id,p_decision_revision:revision,p_review:body?.review??null,
  });
  if(error?.code==='42501')return json({ok:false,code:'mfa_required',message:'נדרש אימות דו־שלבי עדכני לפני שמירת זקיפת החוב.'},403);
  if(error?.code==='PT409')return json({ok:true,state:'write_retry'});
  if(error?.code==='22023')return json({ok:false,code:'morning_recovery_review_invalid',message:'פרטי ההכרעה אינם תקינים. רענן את החוב ונסה שוב.'},400);
  if(error){console.error('Morning debt recovery write failed',error.code);return dbError(error,'morning_debt_recovery_write_failed')}
  return json({ok:true,...data});
}
async function preview(ownerId:string,body:any){if(!configured())return json({ok:false,code:MORNING_ENV_VALID?'morning_not_configured':'morning_invalid_environment',message:MORNING_ENV_VALID?'Morning אינו מוגדר ב-Supabase':'MORNING_ENV חייב להיות production או sandbox'},503);let input;try{input=normalizeInput(body);await validateLinkedDocument(input);await validateBankSource(ownerId,input)}catch(error:any){const code=String(error?.code||error?.message||'invalid_document');return json({ok:false,code,message:code==='linked_document_not_linkable'?'החשבונית שנבחרה אינה פתוחה או אינה מתאימה לקישור':userMessage(code)},400)}try{const data=await morningRequest('/documents/preview',{method:'POST',body:JSON.stringify(input.payload)}),pdfBase64=findPdfBase64(data);if(!pdfBase64)return json({ok:false,code:'morning_preview_missing_pdf',message:'Morning לא החזירה PDF לתצוגה מקדימה'},502);return json({ok:true,pdfBase64:validatePreviewPdfBase64(pdfBase64)})}catch(error:any){return json({ok:false,code:'morning_preview_failed',message:String(error?.message||'תצוגה מקדימה נכשלה')},error?.status===413?413:error?.status>=400&&error.status<500?400:502)}}
async function create(ownerId:string,body:any){
  if(!configured())return json({ok:false,code:MORNING_ENV_VALID?'morning_not_configured':'morning_invalid_environment',message:MORNING_ENV_VALID?'Morning אינו מוגדר ב-Supabase':'MORNING_ENV חייב להיות production או sandbox'},503);let input;try{input=normalizeInput(body)}catch(error:any){const code=String(error?.message||'invalid_document');return json({ok:false,code,message:userMessage(code)},400)}if(!input.operationId)return json({ok:false,code:'missing_operation_id',message:'מזהה הפעולה חסר'},400);try{await validateLinkedDocument(input);await validateBankSource(ownerId,input)}catch(error:any){if(error?.code==='linked_document_not_linkable')return json({ok:false,code:'linked_document_not_linkable',message:'החשבונית שנבחרה אינה פתוחה או אינה מתאימה לקישור'},400);if(['invalid_bank_source','bank_payment_mismatch','bank_reference_mismatch'].includes(String(error?.code||error?.message||'')))return json({ok:false,code:String(error?.code||error?.message),message:'תנועת הבנק או התקבול אינם תואמים למקור שנבחר. המסמך לא נשלח ל-Morning.'},400);return dbError(error,'morning_link_validation_failed')}const fingerprint=await sha256(JSON.stringify(input.fingerprintSource));let reserved;
  try{reserved=await reserveOperation(ownerId,input,fingerprint)}catch(error:any){if(error?.code==='operation_unresolved'){
      let blockedRow=error?.blocked as OperationRow|undefined;const canReconcile=!!blockedRow&&blockedRow.state!=='reserved'&&(!!blockedRow.document_id||Date.now()-new Date(blockedRow.issuance_started_at||blockedRow.created_at).getTime()>=RECONCILE_MIN_AGE_MS);
      if(canReconcile){try{blockedRow=await reconcileRow(blockedRow!.owner_id,blockedRow!)}catch(reconcileError){console.warn('Morning duplicate guard reconciliation failed',blockedRow?.operation_id,reconcileError)}}
      if(blockedRow?.state==='created'&&blockedRow.document_id&&blockedRow.verified_at){const ownOperation=blockedRow.owner_id===ownerId;return json({ok:false,code:'morning_similar_operation_verified',message:'ניסיון הפקה זהה קודם כבר אומת ב-Morning. החלון ננעל כדי שלא יופק מסמך כפול; אם נדרש מסמך נוסף בכוונה, יש לסגור ולפתוח חלון הפקה חדש.',prevent_retry:true,uncertain:false,...(ownOperation?{operation_id:blockedRow.operation_id,document:{id:blockedRow.document_id,number:blockedRow.document_number||'',allocationNumber:blockedRow.allocation_number||''}}:{})},409)}
      const ownOperation=blockedRow?.owner_id===ownerId?blockedRow.operation_id:undefined;return json({ok:false,code:'morning_operation_unresolved',message:'קיים ניסיון הפקה זהה שעדיין לא אומת. לא נשלח מסמך נוסף.',uncertain:true,...(ownOperation?{operation_id:ownOperation}:{})},409)}if(error?.code==='operation_id_conflict')return json({ok:false,code:'morning_operation_conflict',message:'מזהה הפעולה כבר שייך לבקשה אחרת'},409);return dbError(error,'morning_operation_reserve_failed')}
  let row=reserved.row;if(row.state==='created'&&row.document_id&&row.verified_at){const bankLink=await persistVerifiedBankLink(ownerId,row);return json({ok:true,verified:true,replayed:true,...debtRecoveryContract(row),...await checkRegistrationStatus(ownerId,row),document:{id:row.document_id,number:row.document_number,type:row.document_type,amount:Number(row.amount),date:row.document_date,allocationNumber:row.allocation_number||''},bank_link_pending:bankLink.pending,bank_link:bankLink.pending?null:bankLink})}
  if(row.state==='reserved'){try{const claimed=await claimReservedOperation(ownerId,row.operation_id);if(!claimed)return json({ok:false,code:'morning_operation_unresolved',message:'ניסיון ההפקה נתפס כעת על ידי בקשה אחרת. לא נשלח מסמך נוסף.',uncertain:true,operation_id:row.operation_id},409);row=claimed}catch(error){return dbError(error,'morning_operation_claim_failed')}}
  else if(!reserved.created)return json({ok:false,code:'morning_operation_unresolved',message:'ניסיון ההפקה הזה עדיין בבדיקה. לא נשלח מסמך נוסף.',uncertain:true,operation_id:row.operation_id},409);
  let data:any;try{data=await morningRequest('/documents',{method:'POST',body:JSON.stringify(input.payload)},false,false)}catch(error:any){
    const ambiguous=!!error?.ambiguous||ambiguousWriteStatus(error?.status);const nextState:OperationState=ambiguous?'needs_reconciliation':'failed';const updateError=await updateOperation(ownerId,input.operationId,{state:nextState,error_code:ambiguous?'creation_uncertain':'morning_create_rejected',error_message:clean(error?.message,500),...(ambiguous?{}:{client_name:'',description:''})});if(updateError)console.error('Morning operation failure persistence failed',input.operationId,updateError);
    return json({ok:false,code:ambiguous?'morning_creation_uncertain':'morning_create_failed',message:ambiguous?'לא ניתן לדעת בוודאות אם Morning כבר הפיקה את המסמך. לא יישלח ניסיון נוסף עד לאימות.':String(error?.message||'Morning דחתה את יצירת המסמך'),uncertain:ambiguous,operation_id:input.operationId},ambiguous?502:(error?.status>=400&&error.status<500?400:502));
  }
  let doc=documentSummary(data,input);if(!doc.id){const error=await updateOperation(ownerId,input.operationId,{state:'needs_reconciliation',error_code:'creation_success_without_id',error_message:'Morning returned success without a document ID'});if(error)console.error('Morning operation ambiguity persistence failed',input.operationId,error);return json({ok:false,code:'morning_creation_uncertain',message:'Morning החזירה תשובת הצלחה ללא מזהה מסמך. לא יישלח ניסיון נוסף עד לאימות.',uncertain:true,operation_id:input.operationId},502)}
  const provisionalError=await updateOperation(ownerId,input.operationId,{state:'created_unverified',document_id:doc.id,document_number:doc.number||null,allocation_number:doc.allocationNumber||null,error_code:'creation_verification_pending',error_message:'Morning returned a document ID; canonical read-back is still required'});if(provisionalError)console.error('Morning document ID persistence failed before verification',input.operationId,provisionalError);
  let detail:any;try{detail=await verifyKnownDocument(doc.id,{...row,document_id:doc.id} as OperationRow);doc=documentSummary(detail,input)}catch(error:any){if(!provisionalError){const persistError=await updateOperation(ownerId,input.operationId,{state:'created_unverified',error_code:'creation_verification_pending',error_message:clean(error?.message,500)});if(persistError)console.error('Morning verification-pending persistence failed',input.operationId,persistError)}return json({ok:false,code:'morning_creation_verification_pending',message:'Morning החזירה מזהה למסמך, אבל הקריאה החוזרת לא אימתה עדיין את פרטיו. לא יישלח מסמך נוסף; יש להשתמש ב„בדוק מצב הפקה”.',uncertain:true,known_document:true,operation_id:input.operationId,document:{id:doc.id,number:doc.number||''}},502)}
  const verifiedAt=new Date().toISOString(),persistError=await updateOperation(ownerId,input.operationId,{state:'created',document_id:doc.id,document_number:doc.number||null,allocation_number:doc.allocationNumber||null,allocation_checked_at:verifiedAt,verified_at:verifiedAt,check_payment_evidence:checkPaymentEvidence(detail,row),error_code:null,error_message:null,client_name:'',description:''});if(persistError){console.error('Morning document verified but metadata persistence failed',input.operationId,persistError);return json({ok:true,verified:true,document:doc,...debtRecoveryContract(row),local_link_pending:true,checks_registration_pending:!!row.check_intent?.length})}
  const verifiedRow={...row,state:'created',document_id:doc.id,document_number:doc.number||null,allocation_number:doc.allocationNumber||null,verified_at:verifiedAt,source_kind:input.sourceKind,source_bank_transaction_id:input.sourceBankTransactionId,additional_bank_transaction_ids:input.additionalBankTransactionIds} as OperationRow,bankLink=await persistVerifiedBankLink(ownerId,verifiedRow);
  return json({ok:true,verified:true,document:doc,...debtRecoveryContract(verifiedRow),...await checkRegistrationStatus(ownerId,verifiedRow),bank_link_pending:bankLink.pending,bank_link:bankLink.pending?null:bankLink});
}
// Request and response whitelists: no free-form Morning proxy and no persisted URLs.
const SEARCH_TYPES=new Set([10,20,100,200,210,300,305,320,330,400,405,410,500,600,610]);
const SEARCH_STATUSES=new Set([0,1,2,3,4]);
function searchInput(body:any){
  const {fromDate,toDate,page=0,pageSize=25,clientName='',sort='documentDate',order='DESC',type=[],status=[]}=body;
  if(!validDate(fromDate)||!validDate(toDate)||fromDate>toDate)throw new Error('טווח התאריכים אינו תקין');
  if(!Number.isSafeInteger(page)||page<0||!Number.isInteger(pageSize)||pageSize<1||pageSize>50)throw new Error('מספור העמודים אינו תקין');
  if(typeof clientName!=='string'||clientName.length>160)throw new Error('שם הלקוח ארוך מדי');
  if(!['documentDate','dueDate','client'].includes(sort)||!['ASC','DESC'].includes(order))throw new Error('המיון אינו תקין');
  if(!Array.isArray(type)||type.length>SEARCH_TYPES.size||type.some((v:any)=>!SEARCH_TYPES.has(v))||!Array.isArray(status)||status.length>SEARCH_STATUSES.size||status.some((v:any)=>!SEARCH_STATUSES.has(v)))throw new Error('מסנן המסמכים אינו תקין');
  // Morning pages are one-based; the application's public API is zero-based.
  return {fromDate,toDate,page:page+1,pageSize,clientName:clientName.trim(),sort,order,type,status};
}
function browserDocument(raw:any){const source=documentSource(raw);return {...documentSummary(source,{}),clientName:clean(source?.client?.name||source?.clientName,160),currency:clean(source?.currency,3),status:Number(source?.status),description:clean(source?.description,250)}}
async function searchDocuments(body:any){
  let payload;try{payload=searchInput(body)}catch(error:any){return json({ok:false,code:'invalid_search',message:error.message},400)}
  try{const data=await morningRequest('/documents/search',{method:'POST',body:JSON.stringify(payload)});return json({ok:true,items:candidateItems(data).map(browserDocument),page:payload.page-1,pageSize:payload.pageSize,total:Number(data?.total)||0,pages:Number(data?.pages)||0})}
  catch(error:any){return json({ok:false,code:'morning_search_failed',message:clean(error?.message,250)},502)}
}
async function getDocument(body:any,links=false){
  const id=clean(body?.document_id,80);if(!isUuid(id))return json({ok:false,code:'invalid_document_id',message:'מזהה המסמך אינו תקין'},400);
  try{const data=await morningRequest(`/documents/${encodeURIComponent(id)}${links?'/download/links':''}`,{method:'GET'});
    if(!links)return json({ok:true,document:browserDocument(data)});
    const url=documentUrl(data);if(!url)throw new Error('Morning לא החזירה קישור תקין');return json({ok:true,url});
  }catch(error:any){return json({ok:false,code:'morning_document_access_failed',message:clean(error?.message,250)},error?.status===404?404:502)}
}
async function getDocumentPdf(body:any){
  const id=clean(body?.document_id,80);if(!isUuid(id))return json({ok:false,code:'invalid_document_id',message:'מזהה המסמך אינו תקין'},400);
  try{
    const links=await morningRequest(`/documents/${encodeURIComponent(id)}/download/links`,{method:'GET'}),url=documentUrl(links);if(!url)throw new MorningHttpError('Morning לא החזירה קישור PDF תקין',502,links,false);
    const bytes=await fetchWithTimeout(url,{method:'GET',headers:{Accept:'application/pdf'}},async response=>{
      if(!response.ok)throw new MorningHttpError(`Morning PDF HTTP ${response.status}`,response.status,null,false);
      return readResponseBytesBounded(response);
    });if(!bytes.length)throw new MorningHttpError('Morning החזירה קובץ PDF ריק',502,null,false);
    if(bytes.length<5||bytes[0]!==0x25||bytes[1]!==0x50||bytes[2]!==0x44||bytes[3]!==0x46||bytes[4]!==0x2d)throw new MorningHttpError('Morning החזירה קובץ שאינו PDF',502,null,false);
    return new Response(bytes,{status:200,headers:{...corsHeaders,'Content-Type':'application/pdf','Content-Disposition':'inline; filename="morning-document.pdf"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
  }catch(error:any){return json({ok:false,code:'morning_document_pdf_failed',message:clean(error?.message,250)},error?.status===404?404:error?.status===413?413:502)}
}

const morningReports=createMorningReportsHandler({request:morningRequest,environment:MORNING_ENV,allowedIds:()=>Deno.env.get('MORNING_REPORT_USER_IDS')||''});
function documentWritePermission(user:any){
  // Only server-managed claims or deployment secrets may grant issuance.
  return !!user?.id&&(user.app_metadata?.morning_documents_write===true||(Deno.env.get('MORNING_DOCUMENT_WRITE_USER_IDS')||'').split(',').map(id=>id.trim()).filter(Boolean).includes(user.id));
}
function documentReadPermission(user:any){
  // app_metadata is set by the server. User-editable user_metadata is ignored.
  return reportPermission(user,Deno.env.get('MORNING_REPORT_USER_IDS')||'')||!!user?.id&&(user.app_metadata?.morning_documents===true||(Deno.env.get('MORNING_DOCUMENT_USER_IDS')||'').split(',').map(id=>id.trim()).filter(Boolean).includes(user.id));
}
async function mayReadDocument(user:any,body:any){
  if(documentReadPermission(user))return true;
  const id=clean(body?.document_id,80);if(!isUuid(id))return false;
  // Ordinary issuers retain access to their own verified results, never to an
  // arbitrary Morning ID, another user's operation, or another environment.
  const {data,error}=await operationQuery(user.id).eq('document_id',id).eq('state','created').limit(1).maybeSingle();
  if(error)throw error;
  return !!(data?.verified_at&&data.owner_id===user.id&&data.environment===MORNING_ENV&&data.document_id===id&&data.state==='created');
}
function documentReadForbidden(){return json({ok:false,code:'morning_documents_forbidden',message:'אין הרשאה לצפייה במסמכי העסק במורנינג. יש לפנות למנהל המערכת.'},403)}
Deno.serve(withEdgeOrigins(async(req:Request)=>{
  if(req.method==='OPTIONS')return new Response('ok',{headers:corsHeaders});if(req.method!=='POST')return json({ok:false,code:'method_not_allowed'},405);if(!SUPABASE_URL||!PUBLISHABLE_KEY||!SECRET_KEY)return json({ok:false,code:'supabase_backend_not_configured',message:'Supabase Edge Function configuration is incomplete'},503);
  const user=await requireUser(req);if(!user)return json({ok:false,code:'morning_cloud_auth_required',message:'נדרשת התחברות לענן לפני שימוש ב-Morning'},401);
  let body;
  try { body=await readJsonBodyBounded(req,256*1024); }
  catch(error) { if(error instanceof JsonBodyError)return json({ok:false,code:error.code},error.status);throw error; }
  const action=String(body.action||'');
  if(['reserve','preview','create','abandon_reservation'].includes(action)&&!documentWritePermission(user))return json({ok:false,code:'morning_document_write_forbidden',message:'אין הרשאה להפקת מסמכים במורנינג. יש לפנות למנהל המערכת.'},403);
  if(['reserve','preview','create','abandon_reservation'].includes(action)&&!MORNING_ENV_VALID)return json({ok:false,code:'morning_environment_invalid',message:'סביבת מורנינג אינה מוגדרת כראוי'},503);
  if(action==='report_page'){if(!MORNING_ENV_VALID)return json({ok:false,code:'morning_environment_invalid',message:'סביבת מורנינג אינה מוגדרת כראוי'},503);const result=await morningReports(user,body);return json(result.body,result.status)}
  if(['search_documents','get_document','document_links','document_pdf'].includes(action)&&!MORNING_ENV_VALID)return json({ok:false,code:'morning_environment_invalid',message:'סביבת מורנינג אינה מוגדרת כראוי'},503);
  if(action==='search_documents'&&!documentReadPermission(user))return documentReadForbidden();
  if(['get_document','document_links','document_pdf'].includes(action)){
    try{if(!await mayReadDocument(user,body))return documentReadForbidden()}catch(error){return dbError(error,'morning_document_permission_failed')}
  }
  if(action==='list_recovery')return listRecoveryOperations(user.id,body);
  if(action==='orders_debt_recovery')return ordersDebtRecovery(user.id,body);
  if(action==='resolve_orders_debt_recovery')return resolveOrdersDebtRecovery(req,body);
  if(action==='status')return status(user.id,body);if(action==='reserve')return reserve(user.id,body);if(action==='abandon_reservation')return abandonReservation(user.id,body);if(action==='preview')return preview(user.id,body);if(action==='create')return create(user.id,body);if(action==='search_documents')return searchDocuments(body);if(action==='get_document')return getDocument(body);if(action==='document_links')return getDocument(body,true);if(action==='document_pdf')return getDocumentPdf(body);return json({ok:false,code:'morning_unknown_action',message:'פעולת Morning אינה מוכרת'},400);
},edgeOrigins(Deno.env.get('FINANCIAL_EDGE_ALLOWED_ORIGINS')||'')));

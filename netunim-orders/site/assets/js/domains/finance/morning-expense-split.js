export async function prepareExpenseSplit({source,plan,pageCount,files,confirmDialog,check,signal,prepareQueue,existing}) {
  const pageNumbers = plan ? plan.pages.map(row => row.page) : Array.from({length:pageCount}, (_, index) => index + 1);
  const approved = await confirmDialog(plan ? 'פיצול PDF לכמה חשבוניות' : 'פיצול PDF לפי עמודים', plan ?
    `נמצאו ${pageNumbers.length} עמודים עם מספרי חשבוניות שונים. כל עמוד ייבדק מחדש וייכנס לתור. השדות בטופס יתאפסו לאחר הפיצול.` :
    `יש לוודא שכל עמוד הוא מסמך נפרד. הפיצול יוסיף ${pageNumbers.length} קובצי PDF לתור המקומי, לפי סדר העמודים. השדות בטופס יתאפסו ותוכלו להקליד הוצאה לכל עמוד.`,
  {confirmText:plan ? 'פיצול והכנה לבדיקה' : 'פיצול לעמודים'});
  check(); if (!approved) return null;
  const split = await files.split(source.file,pageNumbers,{check,signal}); check();
  if (!Array.isArray(split) || split.length !== pageNumbers.length) throw Error('הפיצול לא החזיר את כל העמודים. המקור נשאר בתור.');
  if (plan) {
    // Verify recognized identities before replacing the combined source.
    for (const [index, file] of split.entries()) {
      const extracted = await files.extract(file,{check,signal}); check();
      const recognized = await files.recognize(extracted); check();
      const expected = plan.pages[index];
      if (extracted.pages.length !== 1 || recognized.documents?.blocked || recognized.fields.invoiceNumber.rawNumber !== expected.number ||
        recognized.fields.documentType.value !== expected.documentType) throw Error('לא ניתן לאמת את כל חלקי הפיצול. המקור נשאר בתור.');
    }
  }
  const prepared = await prepareQueue(split,existing,check); check(); return prepared;
}

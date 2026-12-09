import XLSX from 'xlsx';

// SheetJS also accepts HTML/CSV and OOXML. Only allow binary Excel here:
// OLE compound files (BIFF5/8) or the BOF record of older raw BIFF streams.
export function extractXlsText(bytes: Buffer) {
  const ole = bytes.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex'));
  const biff = bytes.length >= 8 && [0x0009, 0x0209, 0x0409, 0x0809].includes(bytes.readUInt16LE(0));
  if (!ole && !biff) throw new Error('Not binary Excel');
  const workbook = XLSX.read(bytes, {
    type: 'buffer', dense: false, cellFormula: true, cellHTML: false,
    cellText: false, cellStyles: false, cellNF: false, cellDates: false,
    bookVBA: false, bookFiles: false, bookDeps: false,
  });
  if (!workbook.SheetNames.length) throw new Error('No worksheets');
  const parts: string[] = []; let length = 0; let truncated = false;
  function append(text: string) {
    const remaining = 100_000 - length;
    parts.push(text.slice(0, remaining)); length += Math.min(text.length, remaining);
    if (text.length > remaining) truncated = true;
  }
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    if (!sheet) throw new Error('Missing worksheet');
    append(`\n[Worksheet: ${name}]\n`);
    if (truncated) break;
    // Iterate stored cells, never the potentially enormous declared !ref range.
    for (const address of Object.keys(sheet)) {
      if (!/^[A-Z]+[1-9]\d*$/.test(address)) continue;
      const cell = sheet[address] as XLSX.CellObject;
      if (cell.t === 'z' || cell.v === undefined && cell.f === undefined) continue;
      const value = cell.v === undefined ? '' : String(cell.v);
      append(`${address}\t${cell.f !== undefined ? `[formula: ${cell.f}; cached: ${value}]` : value}\n`);
      if (truncated) break;
    }
    if (truncated) break;
  }
  return { text: parts.join(''), truncated, note: 'Legacy binary XLS cell text and raw cached values, with sheet names and cell addresses in workbook order. Dates are raw serials; available formula text is shown, never evaluated. Macros and external links are not executed or fetched. Formatting, charts, images, embedded objects and hidden-state semantics are not reconstructed; hidden sheets/cells may be included. Encrypted workbooks are unsupported.' };
}

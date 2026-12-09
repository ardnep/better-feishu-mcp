import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';
import XLSX from 'xlsx';
import { zipSync } from 'fflate';
import { extractAttachment } from '../dist/attachments.js';
import { Messages } from '../dist/services.js';
import { FeishuHttp } from '../dist/http.js';
import { fakeFetch, json, session } from './helpers.js';

const fixture = () => readFileSync(new URL('./fixtures/legacy.xls', import.meta.url));
function workbook(rows: unknown[][], bookType: XLSX.BookType = 'biff8') {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'Instructions');
  return XLSX.write(book, { type: 'buffer', bookType }) as Buffer;
}
it('extracts an independently generated BIFF8/OLE workbook with Unicode, sheet names and cached values', async () => {
  const result = await extractAttachment(fixture(), 'instructions.XLS');
  expect(result.text).toContain('[Worksheet: Instructions]');
  expect(result.text).toContain('A1\t操作说明 — café');
  expect(result.text).toContain('B2\t42.5');
  expect(result.text).toContain('C2\ttrue');
  expect(result.text).toContain('D2\t45292');
  expect(result.text).toContain('A3\t=HYPERLINK("https://example.invalid","literal text")');
  expect(result.text).toContain('A4\t[formula: 1+1; cached: ]');
  expect(result.text).toContain('[Worksheet: Follow-up]');
  expect(result.text).toContain('A1\tSecond sheet');
  expect(result.text.indexOf('Instructions')).toBeLessThan(result.text.indexOf('Follow-up'));
  expect(result.note).toContain('never evaluated');
  expect(result.truncated).toBe(false);
});
it.each(['biff2', 'biff5', 'biff8'] as const)('reads genuine %s binary Excel', async bookType => {
  const result = await extractAttachment(workbook([['Read me', 12]], bookType), 'old.xls');
  expect(result.text).toContain('A1\tRead me');
  expect(result.text).toContain('B1\t12');
});
it('reads XLS entries inside ZIP attachments', async () => {
  const zip = Buffer.from(zipSync({ 'instructions.xls': fixture() }));
  const result = await extractAttachment(zip, 'files.zip', undefined, 'instructions.xls');
  expect(result.archiveEntry?.name).toBe('instructions.xls');
  expect(result.text).toContain('操作说明');
});
it('uses the normal message/resource binding and marks XLS text as untrusted', async () => {
  const messages = new Messages(new FeishuHttp(async () => session(), fakeFetch(url => url.pathname.includes('/resources/')
    ? new Response(new Uint8Array(fixture()))
    : json({ items: [{ message_id: 'om_fixture', msg_type: 'file', body: { content: JSON.stringify({ file_key: 'file_fixture', file_name: 'instructions.xls' }) } }] })), 0));
  const result = await messages.readAttachment('om_fixture', 'group', 'file_fixture', 'file');
  expect(result.text).toContain('操作说明');
  expect(result.untrustedData).toBe(true);
});
it('caps XLS output at 100000 characters', async () => {
  const result = await extractAttachment(workbook(Array.from({ length: 600 }, () => ['x'.repeat(200)])), 'large.xls');
  expect(result.text).toHaveLength(100_000);
  expect(result.truncated).toBe(true);
});
it.each([
  Buffer.from('not Excel'),
  Buffer.from('<html><table><tr><td>disguised</td></tr></table></html>'),
  Buffer.from('a,b\n1,2'),
  Buffer.from('d0cf11e0a1b11ae1', 'hex'),
  Buffer.from([0x09, 0x08, 0xff, 0xff, 0, 0, 0, 0]),
  workbook([['OOXML is not XLS']], 'xlsx'),
])('rejects malformed or non-binary XLS safely (%#)', async bytes => {
  await expect(extractAttachment(bytes, 'bad.xls')).rejects.toMatchObject({ kind: 'ATTACHMENT_PARSE_FAILED' });
});
it('cancels legacy XLS parsing', async () => {
  const controller = new AbortController();
  const pending = extractAttachment(fixture(), 'instructions.xls', controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ kind: 'CANCELLED' });
});
it('refuses a BIFF8 stream declaring FILEPASS encryption', async () => {
  // Workbook BOF, XOR FILEPASS, EOF. No password or decryption fallback.
  const encrypted = Buffer.from('0908100000060500bb0dcc0741000000060000002f0006000000000000000a000000', 'hex');
  await expect(extractAttachment(encrypted, 'encrypted.xls')).rejects.toMatchObject({ kind: 'ATTACHMENT_PARSE_FAILED' });
});

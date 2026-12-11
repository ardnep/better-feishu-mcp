import { z } from 'zod';
import { imageBlockSchema } from './document-images.js';

const alignment = z.enum(['left', 'center', 'right']);
const href = z.url().max(2000).refine(value => {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch { return false; }
}, 'Use an HTTP(S) link without credentials.');
const cellSchema = z.union([
  z.string().max(2000),
  z.object({ text: z.string().max(2000), bold: z.boolean().optional(), align: alignment.optional(), link: href.optional() }).strict(),
]);
export const tableBlockSchema = z.object({
  type: z.literal('table'),
  rows: z.array(z.array(cellSchema).min(1).max(20)).min(1).max(50),
  headerRow: z.boolean().optional(),
  columnWidths: z.array(z.number().int().min(50).max(2000)).min(1).max(20).optional(),
  columnAlignments: z.array(alignment).min(1).max(20).optional(),
}).strict().refine(table => table.rows.every(row => row.length === (table.rows[0]?.length ?? 0)), 'Table rows must have the same number of columns.')
  .refine(table => table.rows.length * (table.rows[0]?.length ?? 0) <= 200, 'A table is limited to 200 cells.')
  .refine(table => !table.columnWidths || table.columnWidths.length === table.rows[0]?.length, 'Provide exactly one width per column.')
  .refine(table => !table.columnAlignments || table.columnAlignments.length === table.rows[0]?.length, 'Provide exactly one alignment per column.');
const textBlockSchema = z.object({
  type: z.enum(['paragraph', 'heading', 'bullet', 'ordered', 'quote', 'code']),
  text: z.string().min(1).max(10_000), level: z.number().int().min(1).max(6).optional(),
}).strict();
export const contentSchema = z.array(z.union([textBlockSchema, imageBlockSchema, tableBlockSchema])).min(1).max(50)
  .refine(blocks => blocks.reduce((n, b) => n + (b.type === 'image' ? b.caption?.length ?? 0 : b.type === 'table'
    ? b.rows.flat().reduce((m, cell) => m + (typeof cell === 'string' ? cell.length : cell.text.length + (cell.link?.length ?? 0)), 0) : b.text.length), 0) <= 32_000,
  'Total content limit is 32000 characters, including table text and links.')
  .refine(blocks => blocks.filter(b => b.type === 'image').length <= 10, 'At most ten images are allowed.')
  .refine(blocks => !blocks.some(b => b.type === 'table') || !blocks.some(b => b.type === 'image'),
    'Tables and images must be inserted in separate operations.')
  .refine(blocks => blocks.reduce((n, b) => n + (b.type === 'table' ? 1 + 2 * b.rows.length * (b.rows[0]?.length ?? 0) : 1), 0) <= 1000,
    'An operation is limited to 1000 generated descendant blocks.');
export type Content = z.infer<typeof contentSchema>;
type TextBlock = z.infer<typeof textBlockSchema>;
export type TableBlock = z.infer<typeof tableBlockSchema>;

function textBlock(block: TextBlock) {
  const type = block.type === 'heading' ? 2 + (block.level ?? 1) : ({ paragraph: 2, bullet: 12, ordered: 13, code: 14, quote: 15 } as const)[block.type];
  const field = block.type === 'paragraph' ? 'text' : block.type === 'heading' ? `heading${block.level ?? 1}` : block.type;
  return { block_type: type, [field]: { elements: [{ text_run: { content: block.text } }] } };
}

// Legacy text/image requests retain their original /children encoding.
export function toBlocks(content: Content) {
  return content.map(block => {
    if (block.type === 'image') return { block_type: 27, image: {} };
    if (block.type === 'table') throw new Error('Tables require the fixed descendant endpoint.');
    return textBlock(block);
  });
}

// Caller-supplied IDs/provider JSON are never accepted. Temporary IDs exist only
// within this one request; Feishu returns the real IDs in block_id_relations.
export function toDescendants(content: Content) {
  let serial = 0;
  const next = () => `local_${serial++}`;
  const descendants: Record<string, unknown>[] = [];
  const children_id: string[] = [];
  for (const block of content) {
    if (block.type === 'image') throw new Error('Images require their separate verified-upload path.');
    const block_id = next(); children_id.push(block_id);
    if (block.type !== 'table') {
      descendants.push({ block_id, ...textBlock(block), children: [] });
      continue;
    }
    const cells: string[] = [];
    descendants.push({ block_id, block_type: 31, children: cells, table: { property: {
      row_size: block.rows.length, column_size: block.rows[0]!.length,
      header_row: block.headerRow ?? true, ...(block.columnWidths ? { column_width: block.columnWidths } : {}),
    } } });
    for (const [rowIndex, row] of block.rows.entries()) for (const [column, input] of row.entries()) {
      const cell = typeof input === 'string' ? { text: input } : input;
      const cellId = next(), textId = next(); cells.push(cellId);
      descendants.push({ block_id: cellId, block_type: 32, table_cell: {}, children: [textId] });
      const align = cell.align ?? block.columnAlignments?.[column] ?? 'left';
      descendants.push({ block_id: textId, block_type: 2, children: [], text: {
        style: { align: { left: 1, center: 2, right: 3 }[align] },
        elements: [{ text_run: { content: cell.text, text_element_style: {
          bold: rowIndex === 0 && (block.headerRow ?? true) ? true : cell.bold ?? false,
          ...(cell.link ? { link: { url: encodeURIComponent(cell.link) } } : {}),
        } } }],
      } });
    }
  }
  return { children_id, descendants };
}

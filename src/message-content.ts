import { z } from 'zod';

const key = z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/);
const text = z.string().min(1).max(20_000).refine(value => value.trim().length > 0, 'Supply nonblank content.');
const style = z.array(z.enum(['bold', 'italic', 'underline', 'lineThrough'])).max(4)
  .refine(values => new Set(values).size === values.length, 'Duplicate styles are not allowed.').optional();
const href = z.url().max(2000).refine(value => {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch { return false; }
}, 'Use an HTTP(S) link without credentials.');
const node = z.discriminatedUnion('tag', [
  z.object({ tag: z.literal('text'), text, style }).strict(),
  z.object({ tag: z.literal('a'), text, href, style }).strict(),
  z.object({ tag: z.literal('md'), text }).strict(),
  z.object({ tag: z.literal('hr') }).strict(),
  z.object({ tag: z.literal('code_block'), text, language: z.string().min(1).max(32).regex(/^[A-Za-z0-9_+-]+$/).optional() }).strict(),
  z.object({ tag: z.literal('img'), image_key: key }).strict(),
]);
const paragraphs = z.array(z.array(node).min(1).max(50)).min(1).max(100).refine(rows =>
  rows.every(row => row.length === 1 || row.every(item => item.tag === 'text' || item.tag === 'a')),
  'Markdown, images, code blocks and separators must each occupy their own paragraph.');
const locale = z.enum(['en_us', 'zh_cn']).default('en_us');
const title = z.string().max(200).optional();

const payload = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string().min(1).max(10_000) }).strict(),
  z.object({ type: z.literal('image'), imageKey: key }).strict(),
  z.object({ type: z.literal('file'), fileKey: key }).strict(),
  z.object({ type: z.literal('markdown'), markdown: text, locale, title }).strict(),
  z.object({ type: z.literal('post'), paragraphs, locale, title }).strict(),
]);
export const messagePayloadSchema = payload.refine(value => !['markdown', 'post'].includes(value.type)
  || Buffer.byteLength(encodeMessageContent(value).content, 'utf8') <= 30_000,
'Rich-text content exceeds the 30000-byte serialized UTF-8 limit.');

// JSON Schema discovery must expose the strict typed input, not an arbitrary
// provider JSON escape hatch. Encoding only changes the new rich-text variants.
export function encodeMessageContent(content: z.infer<typeof payload>) {
  if (content.type === 'text') return { msg_type: 'text', content: JSON.stringify({ text: content.text }) };
  if (content.type === 'image') return { msg_type: 'image', content: JSON.stringify({ image_key: content.imageKey }) };
  if (content.type === 'file') return { msg_type: 'file', content: JSON.stringify({ file_key: content.fileKey }) };
  const rows = content.type === 'markdown' ? [[{ tag: 'md', text: content.markdown }]] : content.paragraphs;
  return { msg_type: 'post', content: JSON.stringify({
    [content.locale]: { ...(content.title === undefined ? {} : { title: content.title }), content: rows },
  }) };
}

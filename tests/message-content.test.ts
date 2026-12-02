import { afterEach, expect, it } from 'vitest';
import { z } from 'zod';
import { encodeMessageContent, messagePayloadSchema } from '../src/message-content.js';
import { messageWriteTools } from '../src/message-write-tools.js';
import { createServer, runtime } from '../src/server.js';
import { fakeFetch, json, MemoryStore, session, setup } from './helpers.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
const markdown = '## Heading\n\n**Bold** and [link](https://feishu.cn/admin).\n\n- First\n- Second\n\n| Setting | Value |\n| --- | --- |\n| Port | 465 |';
const recipient = { type: 'open_id', id: 'ou_fixture' };

async function fixture(writes = true, response = () => json({ message_id: 'om_fixture', msg_type: 'post' })) {
  const env = await setup(writes); cleanups.push(env.cleanup);
  const requests: { url: URL; init: RequestInit }[] = [];
  const store = new MemoryStore(session({ scopes: ['im:message', 'im:message.send_as_user'] }));
  const app = runtime(env.config, store, fakeFetch((url, init) => {
    requests.push({ url, init }); return response();
  }));
  return { ...env, requests, app, store };
}

it('encodes Markdown as a native md post without altering headings, tables or approved text', () => {
  const content = messagePayloadSchema.parse({ type: 'markdown', markdown });
  expect(encodeMessageContent(content)).toEqual({
    msg_type: 'post',
    content: JSON.stringify({ en_us: { content: [[{ tag: 'md', text: markdown }]] } }),
  });
});

it('supports optional title and explicit Chinese locale without inventing translated content', () => {
  const content = messagePayloadSchema.parse({ type: 'markdown', markdown: '你好 **飞书**', locale: 'zh_cn', title: '标题' });
  expect(JSON.parse(encodeMessageContent(content).content)).toEqual({
    zh_cn: { title: '标题', content: [[{ tag: 'md', text: '你好 **飞书**' }]] },
  });
});

it('serializes native styled paragraphs, links and standalone block elements', () => {
  const paragraphs = [
    [{ tag: 'text', text: 'Heading', style: ['bold'] }, { tag: 'a', text: 'Admin', href: 'https://feishu.cn/admin', style: ['italic'] }],
    [{ tag: 'hr' }],
    [{ tag: 'code_block', language: 'JSON', text: '{"port":465}' }],
    [{ tag: 'img', image_key: 'img_uploaded' }],
    [{ tag: 'md', text: markdown }],
  ];
  const content = messagePayloadSchema.parse({ type: 'post', paragraphs });
  expect(JSON.parse(encodeMessageContent(content).content)).toEqual({ en_us: { content: paragraphs } });
});

it('keeps existing text, image and file encodings unchanged', () => {
  for (const [input, expected] of [
    [{ type: 'text', text: 'plain' }, { msg_type: 'text', content: '{"text":"plain"}' }],
    [{ type: 'image', imageKey: 'img_uploaded' }, { msg_type: 'image', content: '{"image_key":"img_uploaded"}' }],
    [{ type: 'file', fileKey: 'file_uploaded' }, { msg_type: 'file', content: '{"file_key":"file_uploaded"}' }],
  ]) expect(encodeMessageContent(messagePayloadSchema.parse(input))).toEqual(expected);
});

for (const [name, invalid] of [
  ['blank markdown', { type: 'markdown', markdown: ' \n ' }],
  ['unknown locale', { type: 'markdown', markdown: 'hello', locale: 'arbitrary' }],
  ['unknown properties', { type: 'markdown', markdown: 'hello', arbitraryUrl: 'https://evil.invalid' }],
  ['empty paragraphs', { type: 'post', paragraphs: [] }],
  ['empty row', { type: 'post', paragraphs: [[]] }],
  ['unknown native tag', { type: 'post', paragraphs: [[{ tag: 'interactive', content: {} }]] }],
  ['implicit mention tag', { type: 'post', paragraphs: [[{ tag: 'at', user_id: 'all' }]] }],
  ['invalid styles', { type: 'post', paragraphs: [[{ tag: 'text', text: 'hello', style: ['huge'] }]] }],
  ['duplicate styles', { type: 'post', paragraphs: [[{ tag: 'text', text: 'hello', style: ['bold', 'bold'] }]] }],
  ['mixed markdown row', { type: 'post', paragraphs: [[{ tag: 'md', text: 'hello' }, { tag: 'text', text: 'world' }]] }],
  ['mixed image row', { type: 'post', paragraphs: [[{ tag: 'img', image_key: 'img_key' }, { tag: 'text', text: 'caption' }]] }],
  ['script link', { type: 'post', paragraphs: [[{ tag: 'a', text: 'bad', href: 'javascript:alert(1)' }]] }],
  ['credentialed link', { type: 'post', paragraphs: [[{ tag: 'a', text: 'bad', href: 'https://user:secret@example.com' }]] }],
  ['malformed link', { type: 'post', paragraphs: [[{ tag: 'a', text: 'bad', href: 'not a url' }]] }],
  ['image URL rather than uploaded key', { type: 'post', paragraphs: [[{ tag: 'img', image_key: 'https://example.com/image.png' }]] }],
] as const) {
  it(`rejects ${name} before any network request`, async () => {
    const f = await fixture();
    const tool = messageWriteTools.find(t => t.name === 'messages_send')!;
    await expect(tool.invoke(f.app, { recipient, content: invalid, uuid: 'fixture-delivery' })).rejects.toThrow();
    expect(f.requests).toHaveLength(0);
  });
}

it('bounds the serialized UTF-8 payload, including multibyte text and JSON escaping', () => {
  expect(messagePayloadSchema.safeParse({ type: 'markdown', markdown: 'a'.repeat(20_000) }).success).toBe(true);
  expect(messagePayloadSchema.safeParse({ type: 'markdown', markdown: '界'.repeat(10_000) }).success).toBe(false);
  expect(messagePayloadSchema.safeParse({ type: 'markdown', markdown: '"'.repeat(16_000) }).success).toBe(false);
  expect(messagePayloadSchema.safeParse({ type: 'post', paragraphs: Array.from({ length: 101 }, () => [{ tag: 'text', text: 'x' }]) }).success).toBe(false);
});

for (const name of ['messages_send', 'messages_reply']) {
  it(`${name} preserves UUID, fixed user-token route, scope and write gates for rich text`, async () => {
    const f = await fixture(); const tool = messageWriteTools.find(t => t.name === name)!;
    const args = { ...(name === 'messages_send' ? { recipient } : { messageId: 'om_fixture', replyInThread: true }),
      content: { type: 'markdown', markdown }, uuid: 'exact-preview-delivery' };
    await tool.invoke(f.app, args);
    const request = f.requests[0]!;
    expect(request.url.origin).toBe('https://open.feishu.cn');
    expect(request.url.pathname).toBe(name === 'messages_send' ? '/open-apis/im/v1/messages' : '/open-apis/im/v1/messages/om_fixture/reply');
    expect(new Headers(request.init.headers).get('authorization')).toBe('Bearer synthetic-user-token-never-live');
    const body = JSON.parse(String(request.init.body));
    expect(body).toMatchObject({ uuid: args.uuid, msg_type: 'post' });
    expect(JSON.parse(body.content)).toEqual({ en_us: { content: [[{ tag: 'md', text: markdown }]] } });
    if (name === 'messages_reply') expect(body.reply_in_thread).toBe(true);
    else expect(body.receive_id).toBe('ou_fixture');
    f.store.value!.scopes = ['im:message'];
    await expect(tool.invoke(f.app, args)).rejects.toMatchObject({ kind: 'MISSING_SCOPE' });
    f.app.config.writes = false;
    await expect(tool.invoke(f.app, args)).rejects.toMatchObject({ kind: 'WRITES_DISABLED' });
    expect(f.requests).toHaveLength(1);
  });
}

it('does not replay an uncertain rich-text send after provider failure', async () => {
  const f = await fixture(true, () => json({}, 99991400, 503));
  const tool = messageWriteTools.find(t => t.name === 'messages_send')!;
  await expect(tool.invoke(f.app, { recipient, content: { type: 'markdown', markdown }, uuid: 'one-attempt' }))
    .rejects.toMatchObject({ kind: 'RATE_OR_PROVIDER_ERROR' });
  expect(f.requests).toHaveLength(1);
});

it('publishes rich-text variants in serializable strict MCP JSON Schema', async () => {
  const tool = messageWriteTools.find(t => t.name === 'messages_send')!;
  const schema = JSON.stringify(z.toJSONSchema(tool.schema));
  expect(schema).toContain('"markdown"'); expect(schema).toContain('"paragraphs"');
  expect(schema).toContain('"additionalProperties":false');
  const f = await fixture(); const server = createServer(f.app);
  await server.close();
});

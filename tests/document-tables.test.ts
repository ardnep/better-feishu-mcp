import { describe, it, expect } from 'vitest';
import { contentSchema, toDescendants, type Content } from '../src/document-content.js';
import { mutationSchema, Operations } from '../src/operations.js';
import { Documents } from '../src/services.js';
import { FeishuHttp } from '../src/http.js';
import { SessionManager } from '../src/credentials.js';
import { fakeFetch, json, MemoryStore, session, setup } from './helpers.js';

const table: Content[number] = { type: 'table', rows: [
  ['Service', 'Count'],
  [{ text: 'Example service', link: 'https://example.com/service?a=1&b=2' }, '2'],
], columnWidths: [320, 120], columnAlignments: ['left', 'right'] };
const replacement = { type: 'update' as const, documentId: 'testDoc', revision: 1,
  change: { type: 'replace_blocks' as const, blockIds: ['oldA', 'oldB'], content: [table] } };

describe('native table content', () => {
  it('encodes a bounded native table tree with headers, widths, alignments and encoded links', () => {
    const parsed = contentSchema.parse([table]);
    const body = toDescendants(parsed);
    expect(body.children_id).toEqual(['local_0']);
    expect(body.descendants).toHaveLength(9);
    expect(body.descendants[0]).toMatchObject({ block_type: 31, children: ['local_1', 'local_3', 'local_5', 'local_7'],
      table: { property: { row_size: 2, column_size: 2, header_row: true, column_width: [320, 120] } } });
    expect(body.descendants[2]).toMatchObject({ text: { style: { align: 1 },
      elements: [{ text_run: { content: 'Service', text_element_style: { bold: true } } }] } });
    expect(body.descendants[4]).toMatchObject({ text: { style: { align: 3 } } });
    expect(body.descendants[6]).toMatchObject({ text: { elements: [{ text_run: { text_element_style: {
      link: { url: encodeURIComponent('https://example.com/service?a=1&b=2') },
    } } }] } });
    const ids = body.descendants.map(block => block.block_id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const block of body.descendants) for (const child of block.children as string[]) expect(ids).toContain(child);
  });
  it('supports empty cells, explicit header opt-out, per-cell alignment and mixed text', () => {
    const body = toDescendants(contentSchema.parse([{ type: 'heading', level: 2, text: 'Heading' },
      { type: 'table', headerRow: false, rows: [[{ text: '', align: 'center', bold: true }]] },
      { type: 'paragraph', text: 'After' }]));
    expect(body.children_id).toEqual(['local_0', 'local_1', 'local_4']);
    expect(body.descendants[0]).toMatchObject({ block_type: 4 });
    expect(body.descendants[1]).toMatchObject({ table: { property: { header_row: false } } });
    expect(body.descendants[3]).toMatchObject({ text: { style: { align: 2 }, elements: [{ text_run: { content: '', text_element_style: { bold: true } } }] } });
  });
  it.each([
    { type: 'table', rows: [] },
    { type: 'table', rows: [[]] },
    { type: 'table', rows: [['a'], ['b', 'c']] },
    { type: 'table', rows: [['a']], columnWidths: [49] },
    { type: 'table', rows: [['a', 'b']], columnWidths: [100] },
    { type: 'table', rows: [['a']], columnAlignments: ['left', 'right'] },
    { type: 'table', rows: [[{ text: 'x', link: 'javascript:alert(1)' }]] },
    { type: 'table', rows: [[{ text: 'x', link: 'https://user:secret@example.com/' }]] },
    { type: 'table', rows: [[{ text: 'x', link: 'not a URL' }]] },
    { type: 'table', rows: [['x']], block_id: 'providerId' },
    { type: 'table', rows: [[{ text: 'x', mention_user: 'ou_someone' }]] },
    { type: 'table', rows: Array.from({ length: 11 }, () => Array(20).fill('x')) },
  ])('refuses malformed or unsafe table input %#', input => {
    expect(contentSchema.safeParse([input]).success).toBe(false);
  });
  it('enforces operation text/descendant limits and separates table/image operations', () => {
    expect(contentSchema.safeParse([{ type: 'table', rows: [Array(20).fill('x'.repeat(2000))] }]).success).toBe(false);
    const big = { type: 'table', rows: Array.from({ length: 10 }, () => Array(20).fill('x')) };
    expect(contentSchema.safeParse([big, big, big]).success).toBe(false);
    expect(contentSchema.safeParse([table, { type: 'image', path: '/private/image.png' }]).success).toBe(false);
  });
  it('requires explicit unique nonempty block IDs and excludes images from section replacement', () => {
    expect(mutationSchema.safeParse(replacement).success).toBe(true);
    for (const blockIds of [[], ['oldA', 'oldA'], ['../other']]) {
      expect(mutationSchema.safeParse({ ...replacement, change: { ...replacement.change, blockIds } }).success).toBe(false);
    }
    expect(mutationSchema.safeParse({ ...replacement, change: { ...replacement.change,
      content: [{ type: 'image', path: '/private/image.png' }] } }).success).toBe(false);
  });
});

type Options = { writes?: boolean; fullGrant?: boolean; stale?: boolean; badMapping?: boolean; insertFailure?: boolean;
  conflictAfterInsert?: boolean; reorderAfterInsert?: boolean; deleteFailure?: boolean;
  deleteLostResponse?: boolean; duplicateProviderIds?: boolean; deleteBadRevision?: boolean; onInsert?: () => void };
async function fixture(options: Options = {}) {
  const env = await setup(options.writes ?? true);
  const store = new MemoryStore(session());
  if (options.fullGrant !== false) store.value!.scopes.push('docx:document');
  const manager = new SessionManager(store, env.config);
  let revision = options.stale ? 2 : 1;
  let children = ['prefix', 'oldA', 'oldB', 'suffix'];
  const calls: { method: string; url: URL; body: any }[] = [];
  const api = new FeishuHttp(() => manager.token(), fakeFetch((url, init) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method: init.method!, url, body });
    if (init.method === 'GET') {
      if (url.pathname.endsWith('/blocks/testDoc')) return json({ block: { block_id: 'testDoc', block_type: 1, children } });
      return json({ document: { document_id: 'testDoc', title: 'Synthetic document', revision_id: revision } });
    }
    if (url.pathname.endsWith('/documents')) return json({ document: { document_id: 'testDoc', title: 'Synthetic document', revision_id: 1 } });
    if (url.pathname.endsWith('/descendant')) {
      expect(init.method).toBe('POST');
      expect(url.searchParams.get('document_revision_id')).toBe('1');
      expect(url.searchParams.get('client_token')).toMatch(/^[a-f0-9-]{36}$/);
      if (options.insertFailure) throw new Error('synthetic lost insert response');
      const mapping = body.descendants.map((b: any, n: number) => ({ temporary_block_id: b.block_id,
        block_id: options.duplicateProviderIds ? 'sameId' : `created_${n}` }));
      const roots = body.children_id.map((id: string) => mapping.find((m: any) => m.temporary_block_id === id).block_id);
      children.splice(body.index === -1 ? children.length : body.index, 0, ...roots);
      revision++;
      if (options.reorderAfterInsert) children.reverse();
      const result = json({ document_revision_id: revision,
        block_id_relations: options.badMapping ? mapping.slice(1) : mapping });
      if (options.conflictAfterInsert) revision++;
      options.onInsert?.();
      return result;
    }
    if (url.pathname.endsWith('/children/batch_delete')) {
      expect(init.method).toBe('DELETE');
      expect(url.searchParams.get('document_revision_id')).toBe('2');
      if (options.deleteFailure) return json({}, 1770001, 400);
      children.splice(body.start_index, body.end_index - body.start_index); revision++;
      if (options.deleteLostResponse) throw new Error('synthetic lost delete response');
      return json({ document_revision_id: options.deleteBadRevision ? 2 : revision });
    }
    throw new Error('Unexpected fixture endpoint');
  }), 0);
  const documents = new Documents(api);
  return { ...env, store, documents, calls, state: () => ({ revision, children }),
    operations: new Operations(env.config, manager, documents) };
}

describe('direct native table writes and section replacement', () => {
  it('creates/appends tables with one descendant write, existing scopes and no local approval', async () => {
    const f = await fixture({ fullGrant: false });
    try {
      const result = await f.operations.execute({ type: 'update', documentId: 'testDoc', revision: 1,
        change: { type: 'append', content: [table] } });
      expect(result).toMatchObject({ changed: true, documentRevision: 2, insertedBlockIds: ['created_0'] });
      expect(f.calls.filter(call => call.method !== 'GET')).toHaveLength(1);
      expect(f.calls.at(-1)!.body.index).toBe(-1);
    } finally { await f.cleanup(); }
    const create = await fixture({ fullGrant: false });
    try {
      expect(await create.operations.execute({ type: 'create', title: 'Synthetic', content: [table] })).toMatchObject({ documentId: 'testDoc' });
      expect(create.calls.filter(call => call.method !== 'GET')).toHaveLength(2);
    } finally { await create.cleanup(); }
  });
  it('replaces only the exact ordered top-level range, inserting before removing old blocks', async () => {
    const f = await fixture();
    try {
      const result = await f.operations.execute(replacement);
      expect(result).toMatchObject({ documentId: 'testDoc', documentRevision: 3,
        insertedBlockIds: ['created_0'], removedBlockIds: ['oldA', 'oldB'] });
      expect(f.state().children).toEqual(['prefix', 'created_0', 'suffix']);
      expect(f.calls.filter(call => call.method !== 'GET').map(call => call.method)).toEqual(['POST', 'DELETE']);
      expect(f.calls.at(-1)!.body).toEqual({ start_index: 2, end_index: 4 });
      expect(f.calls.at(-1)!.url.searchParams.get('client_token')).toMatch(/^[a-f0-9-]{36}$/);
    } finally { await f.cleanup(); }
  });
  it.each([
    ['oldA', 'suffix'], ['oldB', 'oldA'], ['nestedCell'], ['testDoc'],
  ])('refuses a noncontiguous/nested/root/stale block selection before any writes: %j', async (...blockIds) => {
    const f = await fixture();
    try {
      await expect(f.operations.execute({ ...replacement, change: { ...replacement.change, blockIds } })).rejects.toMatchObject({ kind: 'CONFLICT' });
      expect(f.calls.every(call => call.method === 'GET')).toBe(true);
    } finally { await f.cleanup(); }
  });
  it('supports text-only replacement through the same safe descendant path', async () => {
    const f = await fixture();
    try {
      await f.operations.execute({ ...replacement, change: { ...replacement.change, content: [{ type: 'paragraph', text: 'Replacement text' }] } });
      expect(f.state().children).toEqual(['prefix', 'created_0', 'suffix']);
    } finally { await f.cleanup(); }
  });
  it.each([{ writes: false }, { fullGrant: false }])('refuses missing opt-in/full deletion grant before any insert: %j', async options => {
    const f = await fixture(options);
    try {
      await expect(f.operations.execute(replacement)).rejects.toMatchObject({ kind: options.writes === false ? 'WRITES_DISABLED' : 'MISSING_SCOPE' });
      expect(f.calls).toHaveLength(0);
    } finally { await f.cleanup(); }
  });
  it('rejects stale document revisions before insertion', async () => {
    const f = await fixture({ stale: true });
    try {
      await expect(f.operations.execute(replacement)).rejects.toMatchObject({ kind: 'CONFLICT' });
      expect(f.calls.filter(call => call.method !== 'GET')).toHaveLength(0);
    } finally { await f.cleanup(); }
  });
  it('cancellation before execution makes no requests', async () => {
    const f = await fixture(); const controller = new AbortController(); controller.abort();
    try {
      await expect(f.operations.execute(replacement, controller.signal)).rejects.toThrow();
      expect(f.calls).toHaveLength(0);
    } finally { await f.cleanup(); }
  });
  it('cancellation after insertion retains old blocks and reports recovery IDs', async () => {
    const controller = new AbortController();
    const f = await fixture({ onInsert: () => controller.abort() });
    try {
      await expect(f.operations.execute(replacement, controller.signal)).rejects.toMatchObject({ kind: 'PARTIAL_WRITE',
        details: { stage: 'verify', causeKind: 'CANCELLED', insertedBlockIds: ['created_0'] } });
      expect(f.calls.filter(call => call.method === 'DELETE')).toHaveLength(0);
      expect(f.state().children).toEqual(['prefix', 'created_0', 'oldA', 'oldB', 'suffix']);
    } finally { await f.cleanup(); }
  });
  it.each([{ insertFailure: true }, { badMapping: true }, { duplicateProviderIds: true }])('never deletes or retries after failed/uncertain insertion: %j', async options => {
    const f = await fixture(options);
    try {
      await expect(f.operations.execute(replacement)).rejects.toMatchObject({ kind: 'PARTIAL_WRITE',
        details: { documentId: 'testDoc', stage: 'insert', clientToken: expect.any(String) } });
      expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(1);
      expect(f.calls.filter(call => call.method === 'DELETE')).toHaveLength(0);
      expect(f.state().children).toEqual(expect.arrayContaining(['oldA', 'oldB']));
    } finally { await f.cleanup(); }
  });
  it.each([{ conflictAfterInsert: true }, { reorderAfterInsert: true }])('retains originals and recovery IDs if another edit races insertion: %j', async options => {
    const f = await fixture(options);
    try {
      await expect(f.operations.execute(replacement)).rejects.toMatchObject({ kind: 'PARTIAL_WRITE',
        details: { stage: 'verify', insertedBlockIds: ['created_0'], originalBlockIds: ['oldA', 'oldB'], causeKind: 'CONFLICT' } });
      expect(f.calls.filter(call => call.method === 'DELETE')).toHaveLength(0);
      expect(f.state().children).toEqual(expect.arrayContaining(['oldA', 'oldB']));
    } finally { await f.cleanup(); }
  });
  it.each([{ deleteFailure: true }, { deleteLostResponse: true }, { deleteBadRevision: true }])('reports deletion uncertainty without replay or automatic rollback: %j', async options => {
    const f = await fixture(options);
    try {
      await expect(f.operations.execute(replacement)).rejects.toMatchObject({ kind: 'PARTIAL_WRITE',
        details: { stage: 'delete', insertedBlockIds: ['created_0'], originalBlockIds: ['oldA', 'oldB'], deleteClientToken: expect.any(String) } });
      expect(f.calls.filter(call => call.method !== 'GET').map(call => call.method)).toEqual(['POST', 'DELETE']);
    } finally { await f.cleanup(); }
  });
  it('preserves legacy exact approval and full-scope checks for the opt-in draft workflow', async () => {
    const f = await fixture();
    try {
      const draft = await f.operations.prepare(replacement);
      await expect(f.operations.commit(draft.operationId)).rejects.toMatchObject({ kind: 'APPROVAL_REQUIRED' });
      await f.operations.approve(draft.operationId);
      f.store.value!.scopes = f.store.value!.scopes.filter(scope => scope !== 'docx:document');
      await expect(f.operations.commit(draft.operationId)).rejects.toMatchObject({ kind: 'MISSING_SCOPE' });
      expect(f.calls.every(call => call.method === 'GET')).toBe(true);
    } finally { await f.cleanup(); }
  });
});

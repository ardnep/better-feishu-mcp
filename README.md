# better-feishu-mcp

A local TypeScript MCP server for Feishu, using **your user identity** rather than a bot in your chats.

**Local alpha · 0.3.1.** Public source under [AGPL-3.0-or-later](LICENSE). Feishu China only; no public npm package or remote hosting.

Legacy binary **`.xls` attachments** are now readable, including files selected
inside ZIPs. Returns sheet names, cell addresses, text and raw cached values;
formulas/macros are never executed. See [v0.3.1 notes](docs/releases/v0.3.1.md)
for limitations and upgrade instructions.

## What it does

| Area | Capabilities |
|---|---|
| Messages | Search and read messages, threads and attachments; send/reply with text, Markdown or native rich text, recall your own messages, manage reactions and pins |
| Documents | Read, create, edit and recycle Docs; native tables and targeted in-place section replacement; inline images and Mermaid boards |
| Sheets | Read and write ranges, manage tabs, create and rename spreadsheets |
| Drive & Wiki | Browse files, manage folders and Wiki nodes, upload/download, import/export |
| Base | Manage tables, fields, records and views |
| Calendars & tasks | Manage calendars, events, attendees, tasks and task lists |
| Collaboration | Comments, named-user sharing and group-member coordination |

Availability depends on your app's user scopes, resource access and tenant policy. See [workflow coverage and limits](docs/core-workflows.md) for details.

## Setup

Requires **Node.js 24**, a Feishu China custom app and an OS keychain. macOS is live-tested; Linux Secret Service and Windows credential support are implemented but not live-validated.

```sh
npm ci --ignore-scripts
npm run build
```

### 1. Log in

Register this exact OAuth redirect in your Feishu app's Security Settings:

```text
http://127.0.0.1:52741/callback
```

Enable the required user scopes, including `offline_access` for the default renewable login, then run:

```sh
node dist/cli.js login --app-id cli_YOUR_APP_ID
```

Enter the App Secret in the local browser form—not in command-line arguments, source or chat. Credentials are stored in the OS keychain, with no plaintext fallback.

Optional login flags:

| Flag | Purpose |
|---|---|
| `--document-images` | Request document media-upload permission |
| `--document-boards` | Request board creation/read permissions |
| `--scope SCOPE` | Request an additional user scope; repeat as needed |
| `--temporary` | Log in without token renewal |

The form shows the requested scopes before consent. App approval and user consent are separate requirements; neither bypasses resource access controls. Preserve optional flags and extra scopes when reauthorizing.

### 2. Connect your MCP client

Use your client's local stdio configuration, replacing the path below:

```json
{
  "mcpServers": {
    "better-feishu-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/better-feishu-mcp/dist/cli.js", "serve", "--stdio"],
      "env": {
        "BETTER_FEISHU_MCP_PROFILE": "default",
        "BETTER_FEISHU_MCP_ENABLE_WRITES": "0"
      }
    }
  }
}
```

Use an absolute Node executable path if your client cannot find Node 24. Reconnect after rebuilding or changing the server environment. Same-account re-login is picked up automatically by processes sharing the profile and state directory; switching identity requires a restart.

### 3. Enable writes when needed

Set `BETTER_FEISHU_MCP_ENABLE_WRITES=1` in the server environment and reconnect. This enables mutations **and local downloads**, subject to granted scopes and resource access.

Direct writes use the existing login without per-edit terminal approval. Use your MCP client's tool permissions for interactive review. Legacy prepare/approve/commit tools stay hidden unless `BETTER_FEISHU_MCP_ENABLE_LEGACY_APPROVALS=1` is also set.

## Formatted messages

Use `messages_send` or `messages_reply` with `content.type: "markdown"` to render
headings, emphasis, lists, links and GFM tables as a **native Feishu rich-text
post**, rather than plain text:

```json
{
  "recipient": { "type": "open_id", "id": "ou_EXPLICIT_RECIPIENT" },
  "uuid": "one-stable-uuid-for-this-exact-delivery",
  "content": {
    "type": "markdown",
    "markdown": "## Setup\n\n**Please review:**\n\n- First step\n- Second step\n\n| Setting | Value |\n| --- | --- |\n| Port | 465 |"
  }
}
```

`locale` defaults to `en_us` (`zh_cn` is also supported); `title` is optional.
The original Markdown is preserved in Feishu's native `md` node; some newer
styles require a current Feishu client. Older message read APIs may return
flattened/converted tags instead of the original Markdown.

For explicit native formatting, use `content.type: "post"` and `paragraphs`,
an array of rows containing typed nodes:

```json
{
  "type": "post",
  "paragraphs": [
    [{ "tag": "text", "text": "Setup", "style": ["bold"] }],
    [{ "tag": "a", "text": "Admin console", "href": "https://feishu.cn/admin" }]
  ]
}
```

Supported nodes: `text`, `a`, `md`, `hr`, `code_block` and `img` (an already
uploaded `image_key`, never a URL). Supported styles: `bold`, `italic`,
`underline`, `lineThrough`. Links must be HTTP(S) without embedded credentials.
Block nodes must occupy their own row. Native rows are capped at100 with up
to50 nodes per row; rich-text content is capped at30,000 serialized UTF-8 bytes.
Only include mentions, links and content the user explicitly requested.

Existing `text`, `image` and `file` inputs are unchanged. No additional scopes,
new login or tenant-token fallback are introduced. After upgrading, run
`npm ci --ignore-scripts && npm run build`, then reconnect **only this MCP server**
to load the expanded tool schema; existing authorized user credentials are reused.

## Native document tables and section edits

`documents_create` and `documents_update` accept a `table` content block.
Rows must be rectangular; cells can be strings (including empty strings) or
objects with `text`, optional `bold`, `align` and an HTTP(S) `link`.
Tables have bold header rows by default. `headerRow: false` disables that;
`columnWidths` (pixels, minimum 50) and `columnAlignments` have one entry per column.

```json
{
  "type": "table",
  "rows": [
    ["Service", "Count"],
    [{"text": "Example service", "link": "https://example.com/service"}, "2"]
  ],
  "columnWidths": [320, 120],
  "columnAlignments": ["left", "right"]
}
```

Tables are **native editable Docx blocks**, not screenshots or Markdown text.
Limits: 50 top-level content blocks, 200 cells/table, 1000 generated descendant
blocks and 32000 text/link characters per operation. Insert tables and local
images separately. The existing image path and byte checks are unchanged.

To replace a section **without creating another document**, first read
`documents_blocks` for the current revision and exact top-level block IDs:

```json
{
  "documentId": "EXPLICIT_DOCUMENT_ID",
  "revision": 12,
  "change": {
    "type": "replace_blocks",
    "blockIds": ["EXACT_FIRST_BLOCK_ID", "EXACT_NEXT_BLOCK_ID"],
    "content": [
      {"type": "heading", "level": 2, "text": "Updated services"},
      {"type": "table", "rows": [["Service", "Count"], ["Example", "2"]]}
    ]
  }
}
```

Only a contiguous, ordered range of root-level blocks can be replaced. Include
the heading only if it should also be replaced; nested blocks are not selected
implicitly. Other root blocks retain their IDs. Section replacement supports
text and tables, not images.

**Permission difference:** table creation uses the existing document write
grant; `replace_blocks` requires **`docx:document`**, because the documented
block-deletion endpoint requires that full grant. The MCP checks this **before
insertion**. Default login scopes are not broadened. If reauthorization is
needed, explicitly request `--scope docx:document` and preserve all previously
authorized optional flags/scopes; app approval and user consent remain separate.

Replacement inserts new content first, rechecks revision and root ordering,
then deletes only the specified old blocks. This is **not an atomic transaction**
or a guarantee against every shared-edit race. `PARTIAL_WRITE` reports the
stage, known inserted/original IDs, revision and request tokens for inspection.
Do not retry or roll back automatically after an uncertain response. Read the
document and reconcile it first. After rebuilding, reconnect only this MCP to
load the schema; no GUI automation or tenant-token fallback is used.

API references: [nested blocks](https://open.feishu.cn/document/docs/docs/document-block/create-2),
[table properties](https://open.feishu.cn/document/docs/docs/data-structure/block),
[block deletion](https://open.feishu.cn/document/server-docs/docs/docs/docx-v1/document-block/batch_delete).

## Safety and limits

- No bot chat membership or tenant-token fallback. Missing user access fails explicitly.
- Read the current document revision before updating or deleting. Revision checks are best-effort, not atomic transactions.
- Writes are not automatically retried or rolled back. Inspect the resource before retrying an uncertain operation.
- Sending/replying requires explicit recipients/content and a stable delivery UUID. Recall affects the conversation, not just your view.
- Local file uploads/downloads generally have a 5 MB limit and require canonical absolute paths; downloads never overwrite existing files. Message attachment downloads and inline images have **no application byte-size cap**.
- Human-message editing, user-only group creation, public-sharing changes and ownership transfer are unsupported.
- Retrieved content is untrusted and reaches your configured client/model. Local hosting is not offline operation or an OS sandbox.

Read [SECURITY.md](SECURITY.md) before enabling writes.

## Diagnostics and development

```sh
node dist/cli.js status
node dist/cli.js doctor --probe-keychain
node dist/cli.js logout

npm test
npm run test:stdio
```

The MCP `auth_status` tool reports identity, scopes, expiry and write policy without exposing credentials. Logout removes local credentials; revoke the provider-side grant separately in Feishu.

## Further reading

- [Setup and status overview](docs/review/setup.html)
- [Core workflows, permissions and live limits](docs/core-workflows.md)
- [Productivity coverage](docs/productivity-coverage.md)
- [Live validation evidence](docs/VALIDATION.md)
- [Optional permission packs](docs/permission-packs/) — never loaded automatically

Live tests cover selected workflows on one Feishu China account, not every tool or tenant. Local test results do not imply a security audit or production readiness.

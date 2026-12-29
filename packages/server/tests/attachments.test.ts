import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { goaal } from './program.ts';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from './old-goals.ts';
import type { Attachment, GoalNode, Workspace } from '../src/shared/types.ts';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9XcAAAAASUVORK5CYII=';

async function fixture(t: TestContext) {
  const one = goaal(t, { name: 'attachments' });
  const { cli } = one;
  const raw = async (...args: string[]) => (await one.run(args)).out;
  const goal = await cli<{ tabId: string; rootId: string }>('goal', 'create', 'Attachment goal');
  const { added: task } = await cli<{ added: GoalNode }>('task', 'add', 'Attachment task');
  return { ...one, file: join(one.directory, 'workspace.json'), raw, goal, task };
}

const imagePath = (directory: string, sha256: string): string => join(directory, 'files', sql(directory, 'SELECT workspace_id FROM files WHERE sha256 = ?', sha256)[0]!.workspace_id as string, sha256);

test('CLI attaches exact text and image bytes to goals/tasks; backups and downloads preserve files', async t => {
  const { directory, cli, raw, goal, task, file, saved: read } = await fixture(t);
  const script = '\uFEFF# A script\r\nif True:\r\n\tprint("Hello 🌍")\r\n';
  await writeFile(join(directory, 'script.py'), script);
  const { attachment } = await cli<{ attachment: Attachment }>('attachment', 'add', task.shortId!, join(directory, 'script.py'));
  assert.equal(attachment.language, 'python');
  assert.equal(attachment.content, undefined);
  assert.equal(await raw('attachment', 'read', task.id, attachment.id, '--raw'), script);
  const markdown = '# A plan\n\n- Keep data\n\n```js\nconst answer = 42;\n```\n';
  await writeFile(join(directory, 'plan.md'), markdown);
  await cli('attachment', 'add', goal.tabId, join(directory, 'plan.md'));
  await writeFile(join(directory, 'pixel.png'), Buffer.from(png, 'base64'));
  const image = await cli<{ attachment: Attachment }>('attachment', 'add', task.id, join(directory, 'pixel.png'));
  const output = join(directory, 'download.png');
  await cli('attachment', 'save', task.id, image.attachment.id, output);
  assert.deepEqual(await readFile(output), Buffer.from(png, 'base64'));
  await assert.rejects(cli('attachment', 'save', task.id, image.attachment.id, output), /EEXIST/);
  assert.equal((await cli<{ attachments: Attachment[] }>('attachment', 'list', task.id)).attachments.length, 2);
  const backup = await cli<{ workspace: Workspace }>('export');
  await writeFile(join(directory, 'backup.json'), JSON.stringify(backup));
  await cli('import', join(directory, 'backup.json'));
  const saved = await read();
  const copy = saved.workspace.tabs[1].tree;
  assert.equal(copy.attachments![0].content, markdown);
  const copiedTask = copy.children!.find(node => node.title === task.title)!;
  assert.equal(copiedTask.attachments![0].content, script);
  // Images are files named by their SHA-256; the backup's copy shares the original's file.
  const stored = copiedTask.attachments![1];
  assert.equal(stored.content, undefined);
  assert.match(stored.sha256!, /^[a-f0-9]{64}$/);
  assert.equal(saved.workspace.tabs[0].tree.children!.find(node => node.id === task.id)!.attachments![1].sha256, stored.sha256);
  assert.deepEqual(await readFile(imagePath(directory, stored.sha256!)), Buffer.from(png, 'base64'));
  assert.ok(!(await readFile(file, 'utf8')).includes(png));
  assert.equal(backup.workspace.tabs[0].tree.children!.find(node => node.id === task.id)!.attachments![1].content, png);
  assert.notEqual(copiedTask.attachments![0].id, attachment.id);
  await cli('attachment', 'remove', task.id, attachment.id);
  assert.equal((await cli<{ attachments: Attachment[] }>('attachment', 'list', task.id)).attachments.length, 1);
  assert.equal(await readFile(join(directory, 'script.py'), 'utf8'), script);
});

test('attaches PDF, ZIP, video, audio, and large text files (>256 KB) via file storage', async t => {
  const { directory, cli, task, saved: read } = await fixture(t);
  const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
  const zipBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const mp4Bytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00]);
  const largeText = 'a'.repeat(300 * 1024);

  await writeFile(join(directory, 'spec.pdf'), pdfBytes);
  await writeFile(join(directory, 'bundle.zip'), zipBytes);
  await writeFile(join(directory, 'demo.mp4'), mp4Bytes);
  await writeFile(join(directory, 'large.md'), largeText);

  const pdf = await cli<{ attachment: Attachment }>('attachment', 'add', task.id, join(directory, 'spec.pdf'));
  const zip = await cli<{ attachment: Attachment }>('attachment', 'add', task.id, join(directory, 'bundle.zip'));
  const mp4 = await cli<{ attachment: Attachment }>('attachment', 'add', task.id, join(directory, 'demo.mp4'));
  const md = await cli<{ attachment: Attachment }>('attachment', 'add', task.id, join(directory, 'large.md'));

  assert.equal(pdf.attachment.kind, 'pdf');
  assert.equal(zip.attachment.kind, 'file');
  assert.equal(zip.attachment.mime, 'application/zip');
  assert.equal(mp4.attachment.kind, 'video');
  assert.equal(md.attachment.kind, 'markdown');

  const saved = await read();
  const savedTask = saved.workspace.tabs[0].tree.children!.find(node => node.id === task.id)!;
  assert.equal(savedTask.attachments!.length, 4);
  // All four (including >256 KB Markdown) are stored apart as sha256 files.
  for (const item of savedTask.attachments!) {
    assert.equal(item.content, undefined);
    assert.match(item.sha256!, /^[a-f0-9]{64}$/);
  }
  const zipOut = join(directory, 'out.zip');
  await cli('attachment', 'save', task.id, zip.attachment.id, zipOut);
  assert.deepEqual(await readFile(zipOut), zipBytes);
});

test('GOAAL_MAX_FILE_MB config and ChatGPT file download SSRF protection', async () => {
  const { readSettings } = await import('../src/config.ts');
  const { validateFileDownloadUrl, fetchAllowedFile } = await import('../src/tools/attachment-fetch.ts');
  const { safeMediaMime } = await import('../src/shared/attachments.ts');

  assert.equal(readSettings({}).maxFileBytes, 10 * 1024 * 1024);
  assert.equal(readSettings({ GOAAL_MAX_FILE_MB: '25' }).maxFileBytes, 25 * 1024 * 1024);

  // Allowed ChatGPT hosts pass; untrusted/internal/non-HTTPS URLs are rejected.
  assert.equal(validateFileDownloadUrl('https://files.oaiusercontent.com/file-123').hostname, 'files.oaiusercontent.com');
  assert.throws(() => validateFileDownloadUrl('http://files.oaiusercontent.com/file-123'), /https/);
  assert.throws(() => validateFileDownloadUrl('https://127.0.0.1/secret'), /allowed file host/);
  assert.throws(() => validateFileDownloadUrl('https://169.254.169.254/latest/meta-data/'), /allowed file host/);
  assert.throws(() => validateFileDownloadUrl('https://evil.example.com/file.png'), /allowed file host/);
  assert.throws(() => validateFileDownloadUrl('https://user:pass@files.oaiusercontent.com/file'), /credentials/);

  // Redirect to untrusted host is blocked.
  const redirectFetch: typeof fetch = async () => new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/secret' } });
  await assert.rejects(fetchAllowedFile('https://files.oaiusercontent.com/file-1', 1024, { fetch: redirectFetch }), /allowed file host/);

  // Oversized response is blocked.
  const bigFetch: typeof fetch = async () => new Response(new Uint8Array(2048), { status: 200 });
  await assert.rejects(fetchAllowedFile('https://files.oaiusercontent.com/file-2', 1024, { fetch: bigFetch }), /too large/);

  // Safe download succeeds.
  const okFetch: typeof fetch = async () => new Response(Buffer.from('%PDF-1.4\n'), { status: 200 });
  const downloaded = await fetchAllowedFile('https://files.oaiusercontent.com/file-3', 1024, { fetch: okFetch });
  assert.equal(safeMediaMime(downloaded), 'application/pdf');
  // HTML/SVG/ZIP never sniff as inline media.
  assert.equal(safeMediaMime(Buffer.from('<svg onload=alert(1)>')), null);
  assert.equal(safeMediaMime(Buffer.from('<html><script>alert(1)</script></html>')), null);
  assert.equal(safeMediaMime(Buffer.from([0x50, 0x4b, 0x03, 0x04])), null);
});

test('single-use upload link attaches any file with addedBy and serves Range requests', async t => {
  const { directory, task } = await fixture(t);
  const { port, token } = JSON.parse(await readFile(join(directory, 'preview.json'), 'utf8')) as { port: number; token: string };
  const baseUrl = `http://127.0.0.1:${port}`;
  const callRes = await fetch(`${baseUrl}/api/goaal/call`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'create_attachment_upload', input: { targetId: task.id, name: 'clip.mp4', addedBy: 'agent:claude:claude-code' } }),
  });
  assert.equal(callRes.status, 200);
  const { result } = await callRes.json() as { result: { uploadUrl: string; method: string; maxBytes: number } };
  assert.equal(result.method, 'PUT');
  assert.match(result.uploadUrl, /\/api\/attachments\/upload\//);

  const mp4Bytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x01, 0x02, 0x03, 0x04]);
  const putRes = await fetch(result.uploadUrl, { method: 'PUT', body: mp4Bytes });
  assert.equal(putRes.status, 200);
  const attached = await putRes.json() as { nodeId: string; attachment: Attachment };
  assert.equal(attached.nodeId, task.id);
  assert.equal(attached.attachment.name, 'clip.mp4');
  assert.equal(attached.attachment.kind, 'video');
  assert.equal(attached.attachment.addedBy, 'agent:claude:claude-code');
  assert.match(attached.attachment.sha256!, /^[a-f0-9]{64}$/);

  // Single-use: a second PUT to the same URL is rejected with 404.
  const secondPut = await fetch(result.uploadUrl, { method: 'PUT', body: mp4Bytes });
  assert.equal(secondPut.status, 404);

  // Served with video/mp4 and Range (206 Partial Content) support.
  const rangeRes = await fetch(`${baseUrl}/api/attachments/${attached.attachment.sha256}`, { headers: { Range: 'bytes=0-7' } });
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get('content-type'), 'video/mp4');
  assert.equal(rangeRes.headers.get('content-range'), `bytes 0-7/${mp4Bytes.length}`);
  assert.deepEqual(Buffer.from(await rangeRes.arrayBuffer()), mp4Bytes.subarray(0, 8));
});

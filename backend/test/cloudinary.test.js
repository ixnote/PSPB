import test from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import jwt from 'jsonwebtoken';
import { v2 as cloudinary } from 'cloudinary';
import { createUpload, uploadToCloudinary, cloudinaryDownloadUrl } from '../src/lib/cloudinary.js';
import { pool } from '../src/db/index.js';

process.env.JWT_SECRET = 'cloudinary-tests-only';
const backupDir = await mkdtemp(join(tmpdir(), 'pspba-upload-test-'));
process.env.LOCAL_BACKUP_DIR = backupDir;
const { websiteRouter } = await import('../src/routes/website.js');
const { applicationsRouter } = await import('../src/routes/applications.js');
const { kmsRouter } = await import('../src/routes/kms.js');
const app = express();
app.use(express.json());
app.use('/website', websiteRouter);
app.use('/applications', applicationsRouter);
app.use('/kms', kmsRouter);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const authorization = `Bearer ${jwt.sign({ sub: 'test-user', role: 'admin' }, process.env.JWT_SECRET)}`;
const bytes = Buffer.from('test file contents');
const privateUrl = 'https://res.cloudinary.com/test-cloud/raw/authenticated/v123/pspba/documents/test.pdf';
const publicUrl = 'https://res.cloudinary.com/test-cloud/image/upload/v123/pspba/test.png';

test.beforeEach(() => {
  process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
  process.env.CLOUDINARY_API_KEY = 'test-key';
  process.env.CLOUDINARY_API_SECRET = 'test-secret';
  process.env.CLOUDINARY_FOLDER = 'pspba';
});
test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await pool.end();
  await rm(backupDir, { recursive: true, force: true });
});

function mockUpload(t, failure = false) {
  const calls = [];
  t.mock.method(cloudinary.uploader, 'upload_stream', (options, callback) => {
    const chunks = [];
    return new Writable({
      write(chunk, encoding, done) { chunks.push(chunk); done(); },
      final(done) {
        calls.push({ options, buffer: Buffer.concat(chunks) });
        callback(failure ? new Error('provider secret details') : null, {
          secure_url: options.type === 'authenticated' ? privateUrl : publicUrl,
          public_id: 'test',
        });
        done();
      },
    });
  });
  return calls;
}

test('uploads images, videos, and documents with automatic resource detection', async (t) => {
  const calls = mockUpload(t);
  for (const originalname of ['photo.png', 'clip.mp4', 'report.docx']) {
    const result = await uploadToCloudinary({ buffer: bytes, originalname }, { folder: 'media' });
    assert.equal(result.secure_url, publicUrl);
  }
  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.deepEqual(call.buffer, bytes);
    assert.equal(call.options.resource_type, 'auto');
    assert.equal(call.options.folder, 'pspba/media');
    assert.equal(call.options.type, 'upload');
  }
});

test('private uploads retain the file extension and use authenticated raw storage', async (t) => {
  const calls = mockUpload(t);
  await uploadToCloudinary({ buffer: bytes, originalname: 'My CV.docx' }, { folder: 'applications', privateFile: true });
  assert.equal(calls[0].options.resource_type, 'raw');
  assert.equal(calls[0].options.type, 'authenticated');
  assert.match(calls[0].options.public_id, /^[a-f0-9-]+\.docx$/);
});

test('missing configuration and provider failures reject uploads', async (t) => {
  delete process.env.CLOUDINARY_API_SECRET;
  await assert.rejects(uploadToCloudinary({ buffer: bytes }), /CLOUDINARY_API_SECRET/);
  process.env.CLOUDINARY_API_SECRET = 'test-secret';
  mockUpload(t, true);
  await assert.rejects(uploadToCloudinary({ buffer: bytes }), /^Error: Cloudinary upload failed$/);
});

test('private downloads use expiring signed URLs while local/public paths remain supported', () => {
  assert.equal(cloudinaryDownloadUrl('old-document.pdf'), null);
  assert.equal(cloudinaryDownloadUrl('/tmp/old-document.pdf'), null);
  assert.equal(cloudinaryDownloadUrl(publicUrl), publicUrl);
  const url = new URL(cloudinaryDownloadUrl(privateUrl));
  assert.equal(url.pathname, '/v1_1/test-cloud/raw/download');
  assert.equal(url.searchParams.get('type'), 'authenticated');
  assert.equal(url.searchParams.get('public_id'), 'pspba/documents/test.pdf');
  assert.ok(url.searchParams.get('signature'));
  assert.ok(Number(url.searchParams.get('expires_at')) > Date.now() / 1000);
  assert.ok(Number(url.searchParams.get('expires_at')) <= Date.now() / 1000 + 300);
});

test('all upload endpoints persist Cloudinary URLs, including document versions and backups', async (t) => {
  const calls = mockUpload(t);
  const queries = [];
  t.mock.method(pool, 'query', async (sql, params) => {
    queries.push({ sql, params });
    return { rows: [{ id: 'test-id', full_name: 'Test', photo_path: 'old.png', sort_order: 0 }] };
  });
  for (const [method, route, field, folder, fields] of [
    ['POST', '/website/admin/news', 'featured_image', 'news', { title: 'Test' }],
    ['PATCH', '/website/admin/news/test-id', 'featured_image', 'news', {}],
    ['POST', '/website/admin/galleries/test-id/items', 'image', 'galleries', {}],
    ['POST', '/website/team', 'photo', 'team', { full_name: 'Test' }],
    ['PATCH', '/website/team/test-id', 'photo', 'team', {}],
    ['POST', '/applications', 'attachment', 'applications', { type: 'intern', name: 'Test', email: 'test@example.com' }],
    ['POST', '/kms/documents', 'file', 'documents', { title: 'Test' }],
  ]) {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    form.set(field, new Blob([bytes]), 'test.pdf');
    const queryStart = queries.length;
    const response = await fetch(`${base}${route}`, { method, headers: { authorization }, body: form });
    assert.ok(response.ok, `${route}: ${response.status} ${await response.text()}`);
    assert.equal(calls.at(-1).options.folder, `pspba/${folder}`);
    const expected = ['applications', 'documents'].includes(folder) ? privateUrl : publicUrl;
    assert.ok(queries.slice(queryStart).some((q) => q.params?.includes(expected)), `${route} should save its Cloudinary URL`);
  }
  assert.equal(calls.length, 7);
  assert.ok(queries.some((q) => q.sql.includes('INSERT INTO document_versions') && q.params.includes(privateUrl)));
  assert.deepEqual(await readFile(join(backupDir, 'doc-test-id-v1')), bytes);
});

test('download routes enforce access before redirecting to signed Cloudinary links', async (t) => {
  t.mock.method(pool, 'query', async () => ({ rows: [{ file_path: privateUrl, attachment_path: privateUrl }] }));
  const denied = await fetch(`${base}/applications/admin/test-id/download`);
  assert.equal(denied.status, 401);
  for (const route of ['/applications/admin/test-id/download', '/website/repository/test-id/download']) {
    const response = await fetch(`${base}${route}`, { headers: { authorization }, redirect: 'manual' });
    assert.equal(response.status, 302);
    assert.ok(new URL(response.headers.get('location')).searchParams.get('signature'));
  }
});

test('Cloudinary failure prevents database writes and returns an upload error', async (t) => {
  mockUpload(t, true);
  const query = t.mock.method(pool, 'query', async () => { throw new Error('unexpected database write'); });
  const form = new FormData();
  form.set('title', 'Test');
  form.set('featured_image', new Blob([bytes]), 'test.png');
  const response = await fetch(`${base}/website/admin/news`, { method: 'POST', headers: { authorization }, body: form });
  assert.equal(response.status, 500);
  assert.equal((await response.json()).error, 'Cloudinary upload failed');
  assert.equal(query.mock.callCount(), 0);
});

test('multipart parser keeps size limits', async () => {
  const limitedApp = express();
  limitedApp.post('/', createUpload(1 / (1024 * 1024)).single('file'), (req, res) => res.sendStatus(201));
  limitedApp.use((error, req, res, next) => res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 500).end());
  const limitedServer = limitedApp.listen(0, '127.0.0.1');
  await new Promise((resolve) => limitedServer.once('listening', resolve));
  try {
    const form = new FormData();
    form.set('file', new Blob([bytes]), 'test.png');
    const response = await fetch(`http://127.0.0.1:${limitedServer.address().port}`, { method: 'POST', body: form });
    assert.equal(response.status, 413);
  } finally {
    await new Promise((resolve) => limitedServer.close(resolve));
  }
});

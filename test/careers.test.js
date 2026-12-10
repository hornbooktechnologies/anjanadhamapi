const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('career PDFs stay private on disk and are never served by the public uploads route', async () => {
  const uploadRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'careers-storage-test-'));
  process.env.UPLOAD_DIR = uploadRoot;
  process.env.VERCEL = '0';
  process.env.NODE_ENV = 'test';
  const { saveDocument, readDocument } = require('../src/modules/careers/storage');
  const app = require('../src/app');
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const buffer = Buffer.from('%PDF-1.7\nTest PDF\n%%EOF\n');
    const { filename, storage } = await saveDocument(buffer);
    assert.match(filename, /^[a-f0-9-]{36}\.pdf$/);
    assert.equal(storage, 'disk');
    assert.deepEqual(await fs.readFile(path.join(uploadRoot, '.private', 'career-applications', filename)), buffer);
    assert.deepEqual(await readDocument({ document_filename: filename, document_storage: storage }), buffer);
    await assert.rejects(readDocument({ document_filename: '../unsafe.pdf', document_storage: storage }), { statusCode: 404 });

    const api = `http://127.0.0.1:${server.address().port}`;
    for (const directory of ['.private', '%2eprivate', '.PRIVATE']) {
      const response = await fetch(`${api}/uploads/${directory}/career-applications/${filename}`);
      assert.ok([403, 404].includes(response.status));
    }
    const unauthorized = await fetch(`${api}/api/careers/admin/applications/1/document`);
    assert.equal(unauthorized.status, 401);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(uploadRoot, { recursive: true, force: true });
  }
});

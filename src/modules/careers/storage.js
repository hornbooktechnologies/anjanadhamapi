const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { put, get, del } = require('@vercel/blob');
const { getUploadRootDir } = require('../../utils/uploadStorage');
const AppError = require('../../utils/AppError');

const folder = '.private/career-applications';
const filenamePattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.pdf$/;
const diskDirectory = () => path.join(getUploadRootDir(), folder);
const blobPath = filename => `uploads/${folder}/${filename}`;

function getPrivateBlobToken() {
  const token = process.env.CAREERS_BLOB_READ_WRITE_TOKEN;
  if (!token) throw new AppError('Application document storage is not configured.', 503);
  return token;
}

async function saveDocument(buffer) {
  const filename = `${randomUUID()}.pdf`;
  if (process.env.VERCEL === '1') {
    await put(blobPath(filename), buffer, {
      token: getPrivateBlobToken(), access: 'private', contentType: 'application/pdf',
      addRandomSuffix: false, allowOverwrite: false,
    });
    return { filename, storage: 'blob' };
  }
  const directory = diskDirectory();
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(directory, filename), buffer, { flag: 'wx', mode: 0o600 });
  return { filename, storage: 'disk' };
}

async function readDocument({ document_filename: filename, document_storage: storage }) {
  if (!filenamePattern.test(filename)) throw new AppError('Application document not found.', 404);
  if (storage === 'blob') {
    const result = await get(blobPath(filename), { token: getPrivateBlobToken(), access: 'private', useCache: false });
    if (result?.statusCode !== 200) throw new AppError('Application document not found.', 404);
    return Buffer.from(await new Response(result.stream).arrayBuffer());
  }
  try {
    return await fs.readFile(path.join(diskDirectory(), filename));
  } catch (error) {
    if (error.code === 'ENOENT') throw new AppError('Application document not found.', 404);
    throw error;
  }
}

async function discardDocument({ filename, storage }) {
  try {
    if (storage === 'blob') await del(blobPath(filename), { token: getPrivateBlobToken() });
    else await fs.unlink(path.join(diskDirectory(), filename));
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Career application document cleanup failed:', error.code || error.name);
  }
}

module.exports = { saveDocument, readDocument, discardDocument };

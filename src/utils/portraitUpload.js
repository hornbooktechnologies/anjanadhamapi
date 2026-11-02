const crypto = require('node:crypto');
const { processImage } = require('../modules/admin-media/image');
const { writeProfileFile } = require('./profileStorage');
const { scheduleProfileCleanup } = require('./profileCleanup');

async function savePortrait(file) {
  // Validate real bytes and decode fully. Lossless output preserves portrait
  // pixels while removing metadata; no face or body generation happens here.
  const image = await processImage(file, { lossless: true });
  const filename = `${crypto.randomUUID()}.webp`;
  const url = `/uploads/portraits/${filename}`;
  // Clean up uploads abandoned by a closed tab or cancelled form after one day.
  await scheduleProfileCleanup(url, 24 * 60 * 60 * 1000);
  await writeProfileFile(url, image.buffer, image.mimeType);
  return url;
}
module.exports = { savePortrait };

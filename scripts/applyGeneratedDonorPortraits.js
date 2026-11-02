const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const sharp = require('sharp');
const { pool, transaction } = require('../src/config/database');
const { ensureDonorsTable } = require('../src/modules/donors/donors.service');
const { getProfileBlobUrl, writeProfileFile } = require('../src/utils/profileStorage');
const { scheduleProfileCleanup } = require('../src/utils/profileCleanup');
const { portraits } = require('../data/generated-donor-portraits.json');

async function main() {
  if (process.argv.slice(2).some(arg => arg !== '--apply')) throw new Error('Use no arguments for a dry run, or --apply.');
  const inputs = [];
  for (const portrait of portraits) {
    const file = path.resolve(__dirname, '../..', portrait.file);
    const buffer = await fs.readFile(file);
    if (crypto.createHash('sha256').update(buffer).digest('hex') !== portrait.sha256) throw new Error('Generated portrait changed: ' + portrait.name);
    const meta = await sharp(buffer, { limitInputPixels: 40000000 }).metadata();
    if (meta.format !== 'png' || meta.width !== portrait.width || meta.height !== portrait.height) throw new Error('Invalid portrait: ' + portrait.name);
    const storedPath = '/uploads/portraits/' + portrait.filename;
    const url = getProfileBlobUrl(storedPath);
    const previousUrl = getProfileBlobUrl('/uploads/portraits/' + portrait.previous_filename);
    if (!url || !previousUrl) throw new Error('Persistent public profile storage is required.');
    inputs.push({ ...portrait, buffer, storedPath, url, previousUrl });
  }
  console.log(JSON.stringify(inputs.map(p => ({ name: p.name, file: p.file, clearPosterCrop: true }))));
  if (!process.argv.includes('--apply')) { console.log('Dry run: no uploads or donor changes.'); return; }
  await ensureDonorsTable();
  const references = inputs.map(p => p.source_reference);
  const [before] = await pool.query(`SELECT * FROM donors WHERE source_reference IN (${references.map(() => '?').join(',')})`, references);
  for (const p of inputs) {
    const donor = before.find(d => d.source_reference === p.source_reference);
    if (!donor || donor.name !== p.name || ![p.previousUrl, p.url].includes(donor.photo_url)) throw new Error('Donor mapping or portrait changed: ' + p.name);
  }
  const backup = path.join(os.tmpdir(), `anjanadham-donors-before-generated-portraits-${Date.now()}.json`);
  await fs.writeFile(backup, JSON.stringify(before, null, 2), { flag: 'wx' });
  console.log('Backup saved: ' + backup);
  const pending = inputs.filter(p => before.find(d => d.source_reference === p.source_reference).photo_url !== p.url);
  for (const p of pending) {
    let response = await fetch(p.url, { signal: AbortSignal.timeout(20000) });
    if (response.status === 404) {
      await scheduleProfileCleanup(p.storedPath, 24 * 60 * 60 * 1000);
      await writeProfileFile(p.storedPath, p.buffer, 'image/png');
      response = await fetch(p.url, { signal: AbortSignal.timeout(20000) });
    }
    if (!response.ok || crypto.createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex') !== p.sha256) throw new Error('Uploaded portrait failed verification: ' + p.name);
  }
  await transaction(async connection => {
    for (const p of pending) {
      const [result] = await connection.query('UPDATE donors SET photo_url=?,photo_alt=?,photo_crop=NULL WHERE source_reference=? AND photo_url=?',
        [p.url, 'Recreated portrait of ' + p.name, p.source_reference, p.previousUrl]);
      if (result.affectedRows !== 1) throw new Error('Donor changed during upload: ' + p.name);
    }
  });
  console.log(JSON.stringify({ assigned: pending.length, retained: inputs.length - pending.length, posterCropsCleared: pending.length }));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => pool.end());

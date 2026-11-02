const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const sharp = require('sharp');
const { pool, transaction } = require('../src/config/database');
const { ensureDonorsTable } = require('../src/modules/donors/donors.service');
const { getProfileBlobUrl, writeProfileFile } = require('../src/utils/profileStorage');
const { scheduleProfileCleanup } = require('../src/utils/profileCleanup');
const { portraits } = require('../data/donor-portraits.json');

async function main() {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--apply')) throw new Error('Use no arguments for a dry run, or --apply to publish the supplied portraits.');
  const inputs = [];
  for (const portrait of portraits) {
    const buffer = await fs.readFile(path.join(os.tmpdir(), portrait.source));
    if (crypto.createHash('sha256').update(buffer).digest('hex') !== portrait.sha256) throw new Error(`Source image changed: ${portrait.source}`);
    const meta = await sharp(buffer, { limitInputPixels: 40000000 }).metadata();
    if (meta.format !== 'png' || meta.width !== portrait.crop.imageWidth || meta.height !== portrait.crop.imageHeight) throw new Error(`Unexpected image dimensions for ${portrait.name}`);
    const storedPath = '/uploads/portraits/' + portrait.filename;
    const url = getProfileBlobUrl(storedPath);
    if (!url) throw new Error('Persistent public profile storage is required.');
    inputs.push({ ...portrait, buffer, storedPath, url });
  }
  console.log(JSON.stringify(inputs.map(p => ({ name: p.name, source: p.source, crop: p.crop }))));
  if (!args.includes('--apply')) { console.log('Dry run: original files and database unchanged.'); return; }
  await ensureDonorsTable();
  const references = inputs.map(p => p.source_reference);
  const [before] = await pool.query(`SELECT * FROM donors WHERE source_reference IN (${references.map(() => '?').join(',')})`, references);
  for (const p of inputs) {
    const donor = before.find(d => d.source_reference === p.source_reference);
    if (!donor || donor.name !== p.name) throw new Error(`Donor mapping changed: ${p.name}`);
    if (donor.photo_url && donor.photo_url !== p.url) throw new Error(`A different portrait already exists for ${p.name}; it was not overwritten.`);
  }
  const backup = path.join(os.tmpdir(), `anjanadham-donor-portraits-before-${Date.now()}.json`);
  await fs.writeFile(backup, JSON.stringify(before, null, 2), { flag: 'wx' });
  console.log(`Backup saved: ${backup}`);
  const pending = inputs.filter(p => !before.find(d => d.source_reference === p.source_reference).photo_url);
  for (const p of pending) {
    // Reuse a verified orphan after an interrupted run; never overwrite a file.
    let response = await fetch(p.url, { signal: AbortSignal.timeout(20000) });
    if (response.status === 404) {
      await scheduleProfileCleanup(p.storedPath, 24 * 60 * 60 * 1000);
      // Copy exact original bytes. No re-encoding, retouching, removal or generation.
      await writeProfileFile(p.storedPath, p.buffer, 'image/png');
      response = await fetch(p.url, { signal: AbortSignal.timeout(20000) });
    }
    if (!response.ok || crypto.createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex') !== p.sha256) {
      throw new Error(`Uploaded original could not be verified: ${p.name}`);
    }
  }
  await transaction(async connection => {
    for (const p of pending) {
      const [result] = await connection.query(`UPDATE donors SET photo_url=?,photo_alt=?,photo_crop=?
        WHERE source_reference=? AND name=? AND (photo_url IS NULL OR photo_url='')`,
      [p.url, p.name + ' - original supplied photograph', JSON.stringify(p.crop), p.source_reference, p.name]);
      if (result.affectedRows !== 1) throw new Error(`Donor changed during upload: ${p.name}`);
    }
  });
  console.log(JSON.stringify({ assigned: pending.length, retained: inputs.length - pending.length, originalsVerified: true }));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => pool.end());

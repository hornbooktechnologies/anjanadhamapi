const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const data = require('../data/original-donors.json');
const { pool, transaction } = require('../src/config/database');
const { ensureDonorsTable } = require('../src/modules/donors/donors.service');
const { getEntityTranslations } = require('../src/modules/translations/translations.service');
const { importOriginalDonors } = require('../src/modules/donors/donors.import');

async function main() {
  if (process.argv.slice(2).some(arg => !['--apply', '--dry-run'].includes(arg))) throw new Error('Use --dry-run or --apply.');
  if (data.donors.length !== 41 || new Set(data.donors.map(d => d.serial)).size !== 41 ||
      data.donors.some((d, i) => d.serial !== i + 1 || !d.name || !d.gu.name || !Number.isSafeInteger(d.amount) || d.amount < 10000000)) {
    throw new Error('The reviewed source register is invalid.');
  }
  console.log(JSON.stringify({ source: data.source, sha256: data.source_sha256, donors: data.donors.length,
    totalINR: data.donors.reduce((sum, d) => sum + d.amount, 0), portraitCards: data.donors.filter(d => d.amount >= 110000000).length }));
  if (!process.argv.includes('--apply')) {
    console.log('Dry run: no database changes. Use --apply to import.');
    return;
  }
  await ensureDonorsTable();
  await getEntityTranslations('donors', 0); // Ensure the existing translation registry.
  const result = await transaction(async connection => {
    const [donors] = await connection.query('SELECT * FROM donors FOR UPDATE');
    const [translations] = await connection.query("SELECT * FROM content_translations WHERE entity_type='donors'");
    const backup = path.join(os.tmpdir(), `anjanadham-donors-before-import-${Date.now()}.json`);
    await fs.writeFile(backup, JSON.stringify({ donors, translations }, null, 2), { flag: 'wx' });
    console.log(`Backup saved: ${backup}`);
    return importOriginalDonors(connection, data.donors);
  });
  console.log(JSON.stringify(result));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => pool.end());

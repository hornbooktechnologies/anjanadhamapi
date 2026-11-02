const { query } = require('../../config/database');
const AppError = require('../../utils/AppError');
const { changeProfileWithCleanup } = require('../../utils/profileCleanup');
const { overlayEntityTranslations, saveEntityTranslations, deleteEntityTranslations } = require('../translations/translations.service');
const fields = ['name', 'location', 'native_place', 'initiative', 'photo_alt'];
let schemaPromise;
function ensureDonorsTable() {
  if (!schemaPromise) schemaPromise = (async () => {
    await query(`CREATE TABLE IF NOT EXISTS donors (
    id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(255) NOT NULL,
    location VARCHAR(255) NULL, amount DECIMAL(14,2) NOT NULL,
    native_place VARCHAR(255) NULL, source_reference VARCHAR(100) NULL UNIQUE,
    initiative VARCHAR(255) NULL, contribution_date DATE NULL,
    photo_url TEXT NULL, photo_alt VARCHAR(255) NULL, photo_crop JSON NULL,
    status ENUM('active','inactive') NOT NULL DEFAULT 'active',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_donors_status_amount (status, amount)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    const columns = await query('SELECT COLUMN_NAME, IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', ['donors']);
    const byName = new Map(columns.map(column => [column.COLUMN_NAME, column]));
    if (!byName.has('native_place')) await query('ALTER TABLE donors ADD COLUMN native_place VARCHAR(255) NULL');
    if (!byName.has('source_reference')) await query('ALTER TABLE donors ADD COLUMN source_reference VARCHAR(100) NULL UNIQUE');
    if (!byName.has('photo_crop')) await query('ALTER TABLE donors ADD COLUMN photo_crop JSON NULL');
    if (byName.get('contribution_date')?.IS_NULLABLE === 'NO') await query('ALTER TABLE donors MODIFY COLUMN contribution_date DATE NULL');
  })().catch(error => { schemaPromise = null; throw error; });
  return schemaPromise;
}
const normalize = row => ({ ...row, amount: Number(row.amount),
  photo_crop: typeof row.photo_crop === 'string' ? JSON.parse(row.photo_crop) : row.photo_crop || null,
  contribution_date: !row.contribution_date ? null : row.contribution_date instanceof Date
    ? `${row.contribution_date.getFullYear()}-${String(row.contribution_date.getMonth()+1).padStart(2,'0')}-${String(row.contribution_date.getDate()).padStart(2,'0')}`
    : String(row.contribution_date).slice(0,10),
});
async function getDonors({ status = '', search = '', lang = 'en' } = {}) {
  await ensureDonorsTable();
  const clauses = [], values = [];
  if (['active', 'inactive'].includes(status)) { clauses.push('status = ?'); values.push(status); }
  if (search.trim()) { clauses.push('(name LIKE ? OR location LIKE ? OR native_place LIKE ?)'); values.push(...Array(3).fill(`%${search.trim()}%`)); }
  const rows = await query(`SELECT donors.*, DATE_FORMAT(contribution_date, '%Y-%m-%d') AS contribution_date FROM donors ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''} ORDER BY amount DESC, contribution_date DESC, id DESC`, values);
  return overlayEntityTranslations('donors', rows.map(normalize), lang, fields);
}
async function getDonor(id, lang = 'en') {
  await ensureDonorsTable();
  const rows = await query("SELECT donors.*, DATE_FORMAT(contribution_date, '%Y-%m-%d') AS contribution_date FROM donors WHERE id = ?", [id]);
  if (!rows.length) throw new AppError('Donor not found', 404);
  return overlayEntityTranslations('donors', normalize(rows[0]), lang, fields);
}
async function saveDonor(id, data) {
  await ensureDonorsTable();
  const previous = id ? await getDonor(id) : null;
  const values = [data.name, data.location || null, data.amount, data.initiative || null,
    data.contribution_date || null, data.photo_url || null, data.photo_alt || data.name, data.status,
    data.native_place === undefined ? previous?.native_place || null : data.native_place || null,
    JSON.stringify(data.photo_crop === undefined && previous?.photo_url === (data.photo_url || null) ? previous.photo_crop : data.photo_crop || null)];
  if (id) await changeProfileWithCleanup('UPDATE donors SET name=?, location=?, amount=?, initiative=?, contribution_date=?, photo_url=?, photo_alt=?, status=?, native_place=?, photo_crop=? WHERE id=?', [...values, id], previous.photo_url !== values[5] ? previous.photo_url : null);
  else {
    const result = await query('INSERT INTO donors (name,location,amount,initiative,contribution_date,photo_url,photo_alt,status,native_place,photo_crop) VALUES (?,?,?,?,?,?,?,?,?,?)', values);
    id = result.insertId;
  }
  if (data.translations) await saveEntityTranslations('donors', id, data.translations);
  return getDonor(id);
}
async function removeDonor(id) {
  const donor = await getDonor(id);
  await changeProfileWithCleanup('DELETE FROM donors WHERE id = ?', [id], donor.photo_url);
  await deleteEntityTranslations('donors', id);
}
module.exports = { ensureDonorsTable, getDonors, getDonor, saveDonor, removeDonor };

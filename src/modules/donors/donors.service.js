const { query, transaction } = require('../../config/database');
const AppError = require('../../utils/AppError');
const { changeProfileWithCleanup } = require('../../utils/profileCleanup');
const { overlayEntityTranslations, saveEntityTranslations, deleteEntityTranslations } = require('../translations/translations.service');
const fields = ['name', 'location', 'native_place', 'initiative', 'photo_alt'];
const FEATURED_MINIMUM = 110000000;
const donorSort = 'ORDER BY amount DESC, contribution_date DESC, id DESC';
const featuredDonorRows = `SELECT id, amount, status, source_reference FROM donors WHERE status = 'active' AND amount >= ? ${donorSort}`;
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
    await query(`CREATE TABLE IF NOT EXISTS donor_featured_order (
      id TINYINT UNSIGNED PRIMARY KEY,
      donor_ids JSON NOT NULL
    ) ENGINE=InnoDB`);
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

function isFeaturedDonor(donor) {
  return donor.status === 'active' && Number(donor.amount) >= FEATURED_MINIMUM;
}

function getFeaturedOrder(rows, storedOrder) {
  const eligible = rows.filter(isFeaturedDonor);
  if (storedOrder.length) {
    const remaining = new Set(eligible.map(donor => donor.id));
    const ordered = storedOrder.filter(id => remaining.delete(id));
    return [...ordered, ...remaining];
  }

  // Start with the requested placement until an administrator saves an order.
  const kanubhai = eligible.find(donor => donor.source_reference === 'original-1cr-register:8');
  const muljibhai = eligible.find(donor => donor.source_reference === 'original-1cr-register:11');
  if (!kanubhai || !muljibhai) return eligible.map(donor => donor.id);

  return eligible.filter(donor => donor !== kanubhai)
    .flatMap(donor => donor === muljibhai ? [donor.id, kanubhai.id] : [donor.id]);
}

function readOrder(row) {
  return typeof row?.donor_ids === 'string' ? JSON.parse(row.donor_ids) : row?.donor_ids ?? [];
}

async function getDonors({ status = '', search = '', lang = 'en' } = {}) {
  await ensureDonorsTable();
  const clauses = [], values = [];
  if (['active', 'inactive'].includes(status)) { clauses.push('status = ?'); values.push(status); }
  if (search.trim()) { clauses.push('(name LIKE ? OR location LIKE ? OR native_place LIKE ?)'); values.push(...Array(3).fill(`%${search.trim()}%`)); }
  const [rows, [order]] = await Promise.all([
    query(`SELECT donors.*, DATE_FORMAT(contribution_date, '%Y-%m-%d') AS contribution_date FROM donors ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''} ${donorSort}`, values),
    query('SELECT donor_ids FROM donor_featured_order WHERE id = 1'),
  ]);
  const positions = new Map(getFeaturedOrder(rows, readOrder(order)).map((id, index) => [id, index + 1]));
  const donors = rows.map(row => ({ ...normalize(row), featured_position: positions.get(row.id) ?? null }));
  return overlayEntityTranslations('donors', donors, lang, fields);
}

async function reorderFeaturedDonors({ donorIds, previousIds }) {
  await ensureDonorsTable();
  return transaction(async connection => {
    // A single row serializes order saves, including the first save.
    await connection.query('INSERT IGNORE INTO donor_featured_order (id, donor_ids) VALUES (1, JSON_ARRAY())');
    const [[order]] = await connection.query('SELECT donor_ids FROM donor_featured_order WHERE id = 1 FOR UPDATE');
    const [rows] = await connection.query(`${featuredDonorRows} FOR UPDATE`, [FEATURED_MINIMUM]);
    const storedOrder = readOrder(order);
    const currentIds = getFeaturedOrder(rows, storedOrder);
    const eligibleIds = new Set(currentIds);
    const matchesCurrentOrder = ids => ids.length === currentIds.length && ids.every((id, index) => id === currentIds[index]);

    if (donorIds.length !== currentIds.length || donorIds.some(id => !eligibleIds.delete(id))) {
      throw new AppError('The featured donor list changed. Reload the list and try again.', 409);
    }
    if (matchesCurrentOrder(donorIds) && storedOrder.length) return donorIds;
    if (!matchesCurrentOrder(previousIds)) {
      throw new AppError('Another admin updated the donor order. Reload the list and try again.', 409);
    }

    await connection.query('UPDATE donor_featured_order SET donor_ids = ? WHERE id = 1', [JSON.stringify(donorIds)]);
    return donorIds;
  });
}
async function getDonor(id, lang = 'en') {
  await ensureDonorsTable();
  const rows = await query("SELECT donors.*, DATE_FORMAT(contribution_date, '%Y-%m-%d') AS contribution_date FROM donors WHERE id = ?", [id]);
  if (!rows.length) throw new AppError('Donor not found', 404);
  return overlayEntityTranslations('donors', normalize(rows[0]), lang, fields);
}

async function getDonorDetails(id, lang) {
  const donor = await getDonor(id, lang);
  if (!isFeaturedDonor(donor)) return { ...donor, featured_position: null };

  const [rows, [order]] = await Promise.all([
    query(featuredDonorRows, [FEATURED_MINIMUM]),
    query('SELECT donor_ids FROM donor_featured_order WHERE id = 1'),
  ]);
  const position = getFeaturedOrder(rows, readOrder(order)).indexOf(donor.id) + 1;
  return { ...donor, featured_position: position || null };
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
module.exports = { ensureDonorsTable, getDonors, getDonor, getDonorDetails, saveDonor, removeDonor, reorderFeaturedDonors };

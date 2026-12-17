const { query, transaction } = require('../../config/database');
const AppError = require('../../utils/AppError');
const { changeProfileWithCleanup } = require('../../utils/profileCleanup');
const { overlayEntityTranslations, saveEntityTranslations, deleteEntityTranslations } = require('../translations/translations.service');
const fields = ['name', 'location', 'native_place', 'initiative', 'photo_alt'];
const FEATURED_MINIMUM = 110000000;
const PORTRAIT_MINIMUM = 10000000;
const donorSort = 'ORDER BY amount DESC, contribution_date DESC, id DESC';
const featuredDonorRows = `SELECT id, amount, status, source_reference FROM donors WHERE status = 'active' AND amount >= ? ${donorSort}`;
const equalDonorRows = `SELECT id, amount, status, source_reference FROM donors WHERE status = 'active' AND amount = ? ${donorSort}`;
const donorOrders = 'SELECT 0 AS amount, donor_ids FROM donor_featured_order WHERE id = 1 UNION ALL SELECT amount, donor_ids FROM donor_amount_order';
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
    await query(`CREATE TABLE IF NOT EXISTS donor_amount_order (
      amount DECIMAL(14,2) PRIMARY KEY,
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

function getAmountOrder(rows, storedOrder, featuredOrder) {
  let defaultIds = rows.map(donor => donor.id);
  if (Number(rows[0]?.amount) >= FEATURED_MINIMUM) {
    defaultIds = getFeaturedOrder(rows, featuredOrder);
  } else {
    const nanjibhai = rows.findIndex(donor => donor.source_reference === 'original-1cr-register:17');
    const dashrathbhai = rows.findIndex(donor => donor.source_reference === 'original-1cr-register:18');
    if (dashrathbhai >= 0 && nanjibhai > dashrathbhai) {
      const [id] = defaultIds.splice(nanjibhai, 1);
      defaultIds.splice(dashrathbhai, 0, id);
    }
  }
  const remaining = new Set(defaultIds);
  return [...storedOrder.filter(id => remaining.delete(id)), ...remaining];
}

function getAmountPositions(rows, orders) {
  const groups = new Map();
  for (const row of rows) {
    if (row.status !== 'active') continue;
    const amount = Number(row.amount);
    if (!groups.has(amount)) groups.set(amount, []);
    groups.get(amount).push(row);
  }
  const positions = new Map();
  for (const [amount, group] of groups) {
    if (group.length < 2) continue;
    getAmountOrder(group, orders.get(amount) ?? [], orders.get(0) ?? [])
      .forEach((id, index) => positions.set(id, index + 1));
  }
  return positions;
}

async function getDonors({ status = '', search = '', lang = 'en', hideIneligiblePhotos = false } = {}) {
  await ensureDonorsTable();
  const clauses = [], values = [];
  if (['active', 'inactive'].includes(status)) { clauses.push('status = ?'); values.push(status); }
  if (search.trim()) { clauses.push('(name LIKE ? OR location LIKE ? OR native_place LIKE ?)'); values.push(...Array(3).fill(`%${search.trim()}%`)); }
  const [rows, savedOrders] = await Promise.all([
    query(`SELECT donors.*, DATE_FORMAT(contribution_date, '%Y-%m-%d') AS contribution_date FROM donors ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''} ${donorSort}`, values),
    query(donorOrders),
  ]);
  const orders = new Map(savedOrders.map(order => [Number(order.amount), readOrder(order)]));
  const featuredPositions = new Map(getFeaturedOrder(rows, orders.get(0) ?? []).map((id, index) => [id, index + 1]));
  const amountPositions = getAmountPositions(rows, orders);
  const donors = rows.map(row => ({
    ...normalize(row),
    featured_position: featuredPositions.get(row.id) ?? null,
    amount_position: amountPositions.get(row.id) ?? null,
  }));
  const localized = await overlayEntityTranslations('donors', donors, lang, fields);
  return hideIneligiblePhotos ? localized.map(donor => donor.amount < PORTRAIT_MINIMUM
    ? { ...donor, photo_url: null, photo_alt: null, photo_crop: null }
    : donor) : localized;
}

async function reorderDonorsByAmount({ amount, donorIds, previousIds }) {
  await ensureDonorsTable();
  return transaction(async connection => {
    await connection.query('INSERT IGNORE INTO donor_amount_order (amount, donor_ids) VALUES (?, JSON_ARRAY())', [amount]);
    const [[savedOrder]] = await connection.query('SELECT donor_ids FROM donor_amount_order WHERE amount = ? FOR UPDATE', [amount]);
    const [rows] = await connection.query(`${equalDonorRows} FOR UPDATE`, [amount]);
    const [[featuredOrder]] = amount >= FEATURED_MINIMUM
      ? await connection.query('SELECT donor_ids FROM donor_featured_order WHERE id = 1')
      : [[]];
    const storedIds = readOrder(savedOrder);
    const currentIds = getAmountOrder(rows, storedIds, readOrder(featuredOrder));
    const eligibleIds = new Set(currentIds);
    const matchesCurrentOrder = ids => ids.length === currentIds.length && ids.every((id, index) => id === currentIds[index]);

    if (donorIds.length !== currentIds.length || donorIds.some(id => !eligibleIds.delete(id))) {
      throw new AppError('The donors for this amount changed. Reload the list and try again.', 409);
    }
    if (matchesCurrentOrder(donorIds) && storedIds.length) return donorIds;
    if (!matchesCurrentOrder(previousIds)) {
      throw new AppError('Another admin updated the donor order. Reload the list and try again.', 409);
    }
    await connection.query('UPDATE donor_amount_order SET donor_ids = ? WHERE amount = ?', [JSON.stringify(donorIds), amount]);
    return donorIds;
  });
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
  if (donor.status !== 'active') return { ...donor, featured_position: null, amount_position: null };

  const featured = isFeaturedDonor(donor);
  const [rows, savedOrders] = await Promise.all([
    featured ? query(featuredDonorRows, [FEATURED_MINIMUM]) : query(equalDonorRows, [donor.amount]),
    query(donorOrders),
  ]);
  const orders = new Map(savedOrders.map(order => [Number(order.amount), readOrder(order)]));
  const featuredPosition = featured ? getFeaturedOrder(rows, orders.get(0) ?? []).indexOf(donor.id) + 1 : null;
  return { ...donor, featured_position: featuredPosition || null, amount_position: getAmountPositions(rows, orders).get(donor.id) ?? null };
}

async function saveDonor(id, data) {
  await ensureDonorsTable();
  const previous = id ? await getDonor(id) : null;
  const allowsPortrait = data.amount >= PORTRAIT_MINIMUM;
  if (!allowsPortrait && data.photo_url && data.photo_url !== previous?.photo_url) {
    throw new AppError('Donor portraits are available for contributions of ₹1 crore or more.', 400);
  }
  const photoUrl = (allowsPortrait ? data.photo_url : previous?.photo_url) || null;
  const photoAlt = allowsPortrait ? data.photo_alt || data.name : previous?.photo_alt || null;
  const photoCrop = !allowsPortrait || (data.photo_crop === undefined && previous?.photo_url === photoUrl)
    ? previous?.photo_crop
    : data.photo_crop;
  const values = [data.name, data.location || null, data.amount, data.initiative || null,
    data.contribution_date || null, photoUrl, photoAlt, data.status,
    data.native_place === undefined ? previous?.native_place || null : data.native_place || null,
    JSON.stringify(photoCrop || null)];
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
module.exports = { ensureDonorsTable, getDonors, getDonor, getDonorDetails, saveDonor, removeDonor, reorderFeaturedDonors, reorderDonorsByAmount };

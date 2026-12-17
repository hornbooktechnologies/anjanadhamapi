const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const data = require('../data/original-donors.json');
const { importOriginalDonors } = require('../src/modules/donors/donors.import');
let records, translations, changes, columns, storedOrder, amountOrders;
const servicePath = require.resolve('../src/modules/donors/donors.service');
function stub(relative, exports) {
  const filename = require.resolve(relative);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}
async function query(sql, values = []) {
  sql = sql.replace(/\s+/g, ' ').trim();
  if (sql.startsWith('CREATE TABLE')) return {};
  if (sql.includes('information_schema.COLUMNS')) return columns;
  if (sql.startsWith('ALTER TABLE')) { changes.push(sql); return {}; }
  if (sql.startsWith('SELECT 0 AS amount')) return [
    ...(storedOrder ? [{ amount: 0, donor_ids: storedOrder }] : []),
    ...Array.from(amountOrders, ([amount, donor_ids]) => ({ amount, donor_ids })),
  ];
  if (sql.startsWith('SELECT donor_ids FROM donor_amount_order')) return amountOrders.has(values[0]) ? [{ donor_ids: amountOrders.get(values[0]) }] : [];
  if (sql.startsWith('SELECT donor_ids')) return storedOrder ? [{ donor_ids: storedOrder }] : [];
  if (sql.startsWith('SELECT id, amount')) return records.filter(donor =>
    donor.status === 'active' && (sql.includes('amount >=') ? donor.amount >= values[0] : donor.amount === values[0]));
  if (sql.startsWith('SELECT donors.*')) return structuredClone(sql.includes('WHERE id = ?') ? records.filter(d => d.id === Number(values[0])) : records);
  if (sql.startsWith('INSERT INTO donors')) {
    const fields = sql.match(/\(([^)]+)\)/)[1].split(',');
    const record = { id: records.length + 1 };
    fields.forEach((field, i) => { record[field] = values[i]; });
    records.push(record); return { insertId: record.id };
  }
  if (sql.startsWith('UPDATE donors')) {
    const record = records.find(d => d.id === Number(values.at(-1)));
    sql.split('SET ')[1].split(' WHERE')[0].split(',').forEach((field, i) => { record[field.split('=')[0].trim()] = values[i]; });
    return {};
  }
  throw new Error(`Unexpected query: ${sql}`);
}
stub('../src/config/database', { query, transaction: callback => callback({ query: async (sql, values) => {
  if (sql.startsWith('INSERT IGNORE')) return [{}];
  if (sql.startsWith('UPDATE donor_featured_order')) {
    storedOrder = values[0];
    return [{}];
  }
  if (sql.startsWith('UPDATE donor_amount_order')) {
    amountOrders.set(values[1], values[0]);
    return [{}];
  }
  return [await query(sql, values)];
} }) });
stub('../src/utils/profileCleanup', { changeProfileWithCleanup: query });
stub('../src/modules/translations/translations.service', {
  overlayEntityTranslations: async (_type, values, _lang, fields) => { assert.ok(fields.includes('native_place')); return values; },
  saveEntityTranslations: async (_type, id, values) => { translations[id] = values; },
  deleteEntityTranslations: async () => {},
});
beforeEach(() => {
  records = []; translations = {}; changes = []; storedOrder = null; amountOrders = new Map();
  columns = [{ COLUMN_NAME: 'native_place' }, { COLUMN_NAME: 'source_reference' }, { COLUMN_NAME: 'photo_crop' }, { COLUMN_NAME: 'contribution_date', IS_NULLABLE: 'YES' }];
  delete require.cache[servicePath];
});

test('the reviewed register contains all 41 entries and the original contribution total', () => {
  assert.deepEqual(data.donors.map(d => d.serial), Array.from({ length: 41 }, (_, i) => i + 1));
  assert.equal(data.donors.reduce((sum, d) => sum + d.amount, 0), 3150043861);
  assert.equal(data.donors.filter(d => d.amount >= 110000000).length, 11);
  assert.equal(data.donors[23].amount, 12510528);
  assert.ok(data.donors.every(d => d.gu.name && !d.contribution_date && !d.photo_url));
  assert.equal(data.donors[30].location, '');
  assert.equal(data.donors[31].location, '');
});

test('donor create, read and edit preserve hometowns and genuinely missing dates', async () => {
  const service = require(servicePath);
  const saved = await service.saveDonor(null, { name: 'Original donor', amount: 10000000, native_place: 'Kamalpur', status: 'active', translations: { gu: { native_place: 'કમાલપુર' } } });
  assert.equal(saved.native_place, 'Kamalpur');
  assert.equal(saved.contribution_date, null);
  assert.equal(translations[saved.id].gu.native_place, 'કમાલપુર');
  const edited = await service.saveDonor(saved.id, { ...saved, native_place: undefined, contribution_date: '2026-10-13' });
  assert.equal(edited.native_place, 'Kamalpur', 'older clients must not erase a hometown');
  assert.equal(edited.contribution_date, '2026-10-13');
  assert.equal((await service.saveDonor(saved.id, { ...edited, native_place: '', contribution_date: '' })).native_place, null);
  assert.equal((await service.getDonors())[0].contribution_date, null);
});

test('the existing donor schema is upgraded once for concurrent reads', async () => {
  columns = [{ COLUMN_NAME: 'contribution_date', IS_NULLABLE: 'NO' }];
  const service = require(servicePath);
  await Promise.all([service.ensureDonorsTable(), service.ensureDonorsTable()]);
  assert.equal(changes.length, 4);
  assert.ok(changes.some(sql => sql.includes('contribution_date DATE NULL')));
});

test('older clients preserve framing for the same photo; replacing a photo clears it', async () => {
  const service = require(servicePath);
  const crop = { x: 6, y: 180, width: 425, height: 620, imageWidth: 951, imageHeight: 807 };
  const saved = await service.saveDonor(null, { name: 'Original donor', amount: 10000000, status: 'active', photo_url: 'https://example.test/original.png', photo_crop: crop });
  const { photo_crop: _framing, ...oldClient } = saved;
  assert.deepEqual((await service.saveDonor(saved.id, { ...oldClient, status: 'inactive' })).photo_crop, crop);
  assert.equal((await service.saveDonor(saved.id, { ...oldClient, photo_url: 'https://example.test/replacement.png' })).photo_crop, null);
});

test('donor portraits require at least one crore and existing portraits stay stored when hidden', async () => {
  const service = require(servicePath);
  const donor = { name: 'Donor with portrait', status: 'active', photo_url: 'https://example.test/donor.webp' };
  await assert.rejects(service.saveDonor(null, { ...donor, amount: 9999999.99 }), { statusCode: 400 });
  const saved = await service.saveDonor(null, { ...donor, amount: 10000000 });
  assert.equal((await service.getDonors({ hideIneligiblePhotos: true }))[0].photo_url, donor.photo_url);
  await service.saveDonor(saved.id, { ...saved, amount: 9999999.99, photo_url: '' });
  assert.equal((await service.getDonor(saved.id)).photo_url, donor.photo_url);
  assert.equal((await service.getDonors({ hideIneligiblePhotos: true }))[0].photo_url, null);
});

test('the original import is idempotent, stores Gujarati fields, and preserves admin edits', async () => {
  const imported = new Map();
  const gu = [];
  const connection = { query: async (sql, values) => {
    if (sql.includes('WHERE source_reference')) return [imported.has(values[0]) ? [{ id: imported.get(values[0]).id }] : []];
    if (sql.includes('WHERE name')) return [[]];
    if (sql.includes('INSERT INTO donors')) {
      const id = imported.size + 1;
      imported.set(values.at(-1), { id, name: values[0], amount: values[3] });
      assert.ok(sql.includes('NULL,NULL'));
      return [{ insertId: id }];
    }
    if (sql.includes('INSERT INTO content_translations')) { gu.push(values); return [{}]; }
    if (sql.includes('UPDATE donors')) { assert.equal(values[0], 'Shree Devendra Chaudhary (Sample)'); return [{ affectedRows: 0 }]; }
    throw new Error(sql);
  } };
  assert.equal((await importOriginalDonors(connection, data.donors)).inserted, 41);
  assert.equal(gu.length, 123);
  imported.get('original-1cr-register:1').name = 'Admin corrected name';
  const again = await importOriginalDonors(connection, data.donors);
  assert.equal(again.inserted, 0);
  assert.equal(again.skipped, 41);
  assert.equal(imported.get('original-1cr-register:1').name, 'Admin corrected name');
});

test('an existing unlinked donor name aborts instead of duplicating a donor', async () => {
  await assert.rejects(importOriginalDonors({ query: async sql => sql.includes('source_reference') ? [[]] : [[{ id: 8 }]] }, [data.donors[0]]), /already exists/);
});

test('the authenticated donor API validates optional dates, hometown translations and new media URLs', async () => {
  const express = require('express');
  stub('../src/middlewares/auth.middleware', (req, res, next) => req.headers['x-test-auth'] ? next() : res.sendStatus(401));
  stub('../src/middlewares/permission.middleware', name => (req, res, next) => req.headers['x-test-permission'] === name ? next() : res.sendStatus(403));
  delete require.cache[require.resolve('../src/modules/donors/donors.routes')];
  const app = express();
  app.use(express.json());
  app.use('/donors', require('../src/modules/donors/donors.routes'));
  app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ message: error.message }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/donors`;
  const post = (payload, permission = 'donors.create') => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-auth': 'yes', 'x-test-permission': permission }, body: JSON.stringify(payload) });
  try {
    assert.equal((await fetch(url)).status, 200);
    assert.equal((await fetch(`${url}/manage`)).status, 401);
    assert.equal((await post({ name: 'Donor', amount: 10000000 }, 'donors.view')).status, 403);
    const crop = { x: 6, y: 180, width: 425, height: 620, imageWidth: 951, imageHeight: 807 };
    const result = await post({ name: 'Donor', amount: 10000000, native_place: 'Kamalpur', contribution_date: null, photo_crop: crop,
      photo_url: '/upload/550e8400-e29b-41d4-a716-446655440000.webp', translations: { gu: { native_place: 'કમાલપુર' } } });
    assert.equal(result.status, 201);
    const saved = (await result.json()).data;
    assert.equal(saved.native_place, 'Kamalpur');
    assert.deepEqual(saved.photo_crop, crop);
    assert.equal((await post({ name: 'Invalid crop', amount: 10000000, photo_crop: { ...crop, width: 1000 } })).status, 400);
    assert.equal((await post({ name: 'Donor', amount: 10000000, contribution_date: '2026-02-30' })).status, 400);
    assert.equal((await post({ name: 'Donor', amount: 0 })).status, 400);
    assert.equal((await post({ name: 'Donor', amount: 10000000, native_place: 'x'.repeat(256) })).status, 400);
    assert.equal((await post({ name: 'No supplied date', amount: 10000000 })).status, 201);

    records = [
      { id: 17, name: 'Muljibhai', amount: 110000000, status: 'active', source_reference: 'original-1cr-register:11' },
      { id: 16, name: 'Rameshbhai', amount: 110000000, status: 'active' },
      { id: 15, name: 'Babubhai', amount: 110000000, status: 'active' },
      { id: 14, name: 'Kanubhai', amount: 110000000, status: 'active', source_reference: 'original-1cr-register:8' },
      { id: 13, name: 'Report donor', amount: 10000000, status: 'active' },
    ];
    const published = async () => (await (await fetch(url)).json()).data;
    const detail = async id => {
      const response = await fetch(`${url}/${id}`, { headers: { 'x-test-auth': 'yes', 'x-test-permission': 'donors.view' } });
      assert.equal(response.status, 200);
      return (await response.json()).data;
    };
    const initial = [17, 14, 16, 15];
    const savedOrder = [16, 17, 15, 14];
    const putOrder = (donorIds, previousIds = initial, permission = 'donors.update') => fetch(`${url}/featured-order`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', 'x-test-auth': 'yes', 'x-test-permission': permission },
      body: JSON.stringify({ donorIds, previousIds }),
    });
    const orderOf = donors => donors.filter(donor => donor.featured_position)
      .sort((a, b) => a.featured_position - b.featured_position).map(donor => donor.id);

    assert.deepEqual(orderOf(await published()), initial);
    assert.equal((await detail(14)).featured_position, 2);
    assert.equal((await detail(13)).featured_position, null);
    assert.equal((await putOrder(savedOrder, initial, 'donors.view')).status, 403);
    assert.equal((await putOrder([17, 14, 16, 16])).status, 400);
    assert.equal((await putOrder([17, 14, 16, 13])).status, 409);
    assert.equal((await putOrder(savedOrder)).status, 200);
    assert.equal((await putOrder(savedOrder)).status, 200, 'Retrying a saved order succeeds');
    assert.equal((await putOrder(initial)).status, 409, 'A stale editor cannot overwrite a newer order');
    const afterSave = await published();
    assert.deepEqual(orderOf(afterSave), savedOrder);
    assert.equal((await detail(14)).featured_position, 4);
    assert.deepEqual(afterSave.map(donor => donor.id), [17, 16, 15, 14, 13], 'Reports keep the original API order');

    const putAmountOrder = (amount, donorIds, previousIds, permission = 'donors.update') => fetch(`${url}/amount-order`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', 'x-test-auth': 'yes', 'x-test-permission': permission },
      body: JSON.stringify({ amount, donorIds, previousIds }),
    });
    const amountOrderOf = (donors, amount) => donors.filter(donor => donor.amount === amount && donor.amount_position)
      .sort((a, b) => a.amount_position - b.amount_position).map(donor => donor.id);
    const topAmount = 110000000;
    const newTopOrder = [17, 14, 16, 15];
    assert.deepEqual(amountOrderOf(afterSave, topAmount), savedOrder, 'Legacy order takes effect within tied amounts');
    assert.equal((await putAmountOrder(topAmount, newTopOrder, savedOrder, 'donors.view')).status, 403);
    assert.equal((await putAmountOrder(topAmount, [17, 16, 15, 13], savedOrder)).status, 409);
    assert.equal((await putAmountOrder(topAmount, newTopOrder, savedOrder)).status, 200);
    assert.equal((await putAmountOrder(topAmount, newTopOrder, savedOrder)).status, 200, 'Retrying the same order is safe');
    assert.equal((await putAmountOrder(topAmount, savedOrder, savedOrder)).status, 409, 'A stale order cannot overwrite a later save');
    assert.deepEqual(amountOrderOf(await published(), topAmount), newTopOrder);
    assert.equal((await detail(14)).amount_position, 2);

    const reportAmount = 25100000;
    records.push(
      { id: 20, name: 'Dashrathbhai', amount: reportAmount, status: 'active', source_reference: 'original-1cr-register:18' },
      { id: 19, name: 'Nanjibhai', amount: reportAmount, status: 'active', source_reference: 'original-1cr-register:17' },
    );
    assert.deepEqual(amountOrderOf(await published(), reportAmount), [19, 20]);
    assert.equal((await putAmountOrder(reportAmount, [20, 19], [19, 20])).status, 200);
    assert.deepEqual(amountOrderOf(await published(), reportAmount), [20, 19]);
    assert.deepEqual(amountOrderOf(await published(), topAmount), newTopOrder, 'Ordering one amount leaves the other amounts independent');
  } finally { await new Promise(resolve => server.close(resolve)); }
});

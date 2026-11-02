// The source reference makes this a one-time import: reruns preserve admin edits.
async function importOriginalDonors(connection, donors) {
  let inserted = 0;
  let skipped = 0;
  for (const donor of donors) {
    const reference = `original-1cr-register:${donor.serial}`;
    const [existing] = await connection.query('SELECT id FROM donors WHERE source_reference = ? FOR UPDATE', [reference]);
    if (existing.length) { skipped++; continue; }
    const [sameName] = await connection.query('SELECT id FROM donors WHERE name = ? LIMIT 1', [donor.name]);
    if (sameName.length) throw new Error(`Donor ${donor.serial} already exists without a source reference; review before importing.`);
    const [result] = await connection.query(`INSERT INTO donors
      (name,native_place,location,amount,contribution_date,photo_url,photo_alt,status,source_reference)
      VALUES (?,?,?,?,NULL,NULL,?,'active',?)`,
    [donor.name, donor.native_place || null, donor.location || null, donor.amount, donor.name, reference]);
    for (const [field, value] of Object.entries(donor.gu)) {
      await connection.query(`INSERT INTO content_translations
        (entity_type,entity_id,field_name,language_code,translated_value,auto_generated)
        VALUES ('donors',?,?,'gu',?,0)`, [result.insertId, field, value]);
    }
    inserted++;
  }
  // Hide only the exact fictional record previously used to demonstrate cards.
  const [hidden] = await connection.query(`UPDATE donors SET status='inactive'
    WHERE name=? AND photo_alt=? AND status='active'`, [
    'Shree Devendra Chaudhary (Sample)',
    'Fictional sample portrait of Devendra Chaudhary for demonstration.',
  ]);
  return { inserted, skipped, samplesHidden: hidden.affectedRows };
}

module.exports = { importOriginalDonors };

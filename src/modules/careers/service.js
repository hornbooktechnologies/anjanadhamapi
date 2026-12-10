const { query } = require('../../config/database');
const AppError = require('../../utils/AppError');
const { saveDocument, readDocument, discardDocument } = require('./storage');

async function listPositions(publicOnly = false) {
  const condition = publicOnly ? "WHERE status = 'open'" : '';
  try {
    return await query(`SELECT id, title, department, type, location, experience, summary, status
      FROM career_positions ${condition} ORDER BY id DESC`);
  } catch (error) {
    // No positions can have been published before the Careers migration runs.
    if (publicOnly && error.code === 'ER_NO_SUCH_TABLE') return [];
    throw error;
  }
}

async function savePosition(id, { title, department, type, location, experience, summary, status }) {
  const fields = [title, department, type, location, experience, summary, status];
  if (id) {
    const result = await query(`UPDATE career_positions
      SET title = ?, department = ?, type = ?, location = ?, experience = ?, summary = ?, status = ?
      WHERE id = ?`, [...fields, id]);
    if (!result.affectedRows) throw new AppError('Position not found.', 404);
    return id;
  }
  const result = await query(`INSERT INTO career_positions
    (title, department, type, location, experience, summary, status) VALUES (?, ?, ?, ?, ?, ?, ?)`, fields);
  return result.insertId;
}

async function submitApplication(positionId, { full_name, email, phone, description }, document) {
  const [position] = await query("SELECT id FROM career_positions WHERE id = ? AND status = 'open'", [positionId]);
  const closedPosition = () => new AppError('This position is no longer accepting applications.', 409);
  if (!position) throw closedPosition();
  const stored = await saveDocument(document);
  let result;
  try {
    result = await query(`INSERT INTO career_applications
      (position_id, full_name, email, phone, description, document_filename, document_storage)
      SELECT id, ?, ?, ?, ?, ?, ? FROM career_positions WHERE id = ? AND status = 'open'`,
    [full_name, email, phone, description, stored.filename, stored.storage, positionId]);
  } catch (error) {
    // A dropped connection can hide a successful write. Check before removing its document.
    const rows = await query('SELECT id FROM career_applications WHERE document_filename = ?', [stored.filename])
      .catch(() => null);
    if (rows?.length) return rows[0].id;
    if (rows) await discardDocument(stored);
    throw error;
  }
  if (result.affectedRows) return result.insertId;
  await discardDocument(stored);
  throw closedPosition();
}

async function listApplications({ position_id, before }) {
  const conditions = [];
  const params = [];
  if (position_id) {
    conditions.push('a.position_id = ?');
    params.push(position_id);
  }
  if (before) {
    conditions.push('a.id < ?');
    params.push(before);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const pageSize = 25;
  const rows = await query(`SELECT a.id, a.position_id, p.title AS position_title, a.full_name, a.email,
    a.phone, a.description, a.status, a.created_at
    FROM career_applications a JOIN career_positions p ON p.id = a.position_id
    ${where} ORDER BY a.id DESC LIMIT ?`, [...params, pageSize + 1]);
  const applications = rows.slice(0, pageSize);
  return { applications, next_cursor: rows.length > pageSize ? applications.at(-1).id : null };
}

async function updateApplicationStatus(id, status) {
  const result = await query('UPDATE career_applications SET status = ? WHERE id = ?', [status, id]);
  if (!result.affectedRows) throw new AppError('Application not found.', 404);
  return { id, status };
}

async function getDocument(id) {
  const [application] = await query('SELECT document_filename, document_storage FROM career_applications WHERE id = ?', [id]);
  if (!application) throw new AppError('Application not found.', 404);
  return readDocument(application);
}

module.exports = { listPositions, savePosition, submitApplication, listApplications, updateApplicationStatus, getDocument };

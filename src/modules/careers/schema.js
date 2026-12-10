const { query } = require('../../config/database');

async function enableCareers() {
  await query(`CREATE TABLE IF NOT EXISTS career_positions (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    title VARCHAR(160) NOT NULL,
    department VARCHAR(120) NOT NULL DEFAULT '',
    type VARCHAR(80) NOT NULL DEFAULT '',
    location VARCHAR(160) NOT NULL DEFAULT '',
    experience VARCHAR(120) NOT NULL DEFAULT '',
    summary TEXT NOT NULL,
    status ENUM('draft', 'open', 'closed') NOT NULL DEFAULT 'draft',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX career_positions_status (status, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  await query(`CREATE TABLE IF NOT EXISTS career_applications (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    position_id INT UNSIGNED NOT NULL,
    full_name VARCHAR(120) NOT NULL,
    email VARCHAR(254) NOT NULL,
    phone VARCHAR(30) NOT NULL,
    description TEXT NOT NULL,
    document_filename CHAR(40) NOT NULL UNIQUE,
    document_storage ENUM('disk', 'blob') NOT NULL,
    status ENUM('new', 'reviewed', 'contacted') NOT NULL DEFAULT 'new',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT career_application_position FOREIGN KEY (position_id) REFERENCES career_positions (id),
    INDEX career_applications_position (position_id, id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  await query(`INSERT INTO permissions (name, module) VALUES
    ('careers.positions.view', 'careers'), ('careers.positions.manage', 'careers'),
    ('careers.applications.view', 'careers'), ('careers.applications.update', 'careers')
    ON DUPLICATE KEY UPDATE module = VALUES(module)`);
}

module.exports = { enableCareers };

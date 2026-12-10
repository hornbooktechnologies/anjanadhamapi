const { pool } = require('../src/config/database');
const { enableCareers } = require('../src/modules/careers/schema');

enableCareers()
  .then(() => console.log('Careers tables and permissions are ready.'))
  .catch(error => { console.error(error.message); process.exitCode = 1; })
  .finally(() => pool.end());

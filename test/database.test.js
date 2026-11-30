const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');

const databasePath = require.resolve('../src/config/database');
const source = readFileSync(databasePath, 'utf8');

function loadDatabase({ vercel = '1', acquire } = {}) {
  const attempts = [];
  const pauses = [];
  const attached = [];
  const pool = {
    on() {},
    async getConnection() {
      attempts.push('acquire');
      return acquire();
    },
  };
  let options;
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module,
    process: { env: { VERCEL: vercel } },
    console: { error() {} },
    require(name) {
      if (name === 'mysql2/promise') return { createPool: config => { options = config; return pool; } };
      if (name === '@vercel/functions') return { attachDatabasePool: adapter => attached.push(adapter) };
      if (name === 'node:timers/promises') return { setTimeout: async ms => pauses.push(ms) };
      if (name === './env') return { db: { connectTimeout: 10000, queryTimeout: 15000 } };
      if (name === '../utils/AppError') return require('../src/utils/AppError');
      throw new Error(`Unexpected import ${name}`);
    },
  }, { filename: databasePath });
  return { ...module.exports, options, attempts, pauses, attached };
}

const capacityError = () => Object.assign(new Error('Account connection limit'), { code: 'ER_TOO_MANY_USER_CONNECTIONS' });

test('Vercel limits connections and registers idle cleanup for the promise pool', () => {
  const vercel = loadDatabase();
  assert.equal(vercel.options.connectionLimit, 2);
  assert.equal(vercel.options.maxIdle, 1);
  assert.equal(vercel.options.idleTimeout, 5000);
  assert.equal(vercel.options.queueLimit, 32);
  assert.equal(vercel.attached.length, 1);
  assert.equal(vercel.attached[0].config.idleTimeout, 5000);
  assert.equal(typeof vercel.attached[0].on, 'function');

  const local = loadDatabase({ vercel: '' });
  assert.equal(local.options.connectionLimit, 10);
  assert.equal(local.attached.length, 0);
});

test('connection limit failures can recover before running SQL exactly once', async () => {
  let acquisitions = 0;
  const operations = [];
  const result = [{ affectedRows: 1 }];
  const db = loadDatabase({ acquire: () => {
    if (++acquisitions < 3) throw capacityError();
    return {
      query: async ({ sql, timeout }, params) => { operations.push([sql, timeout, params]); return [result]; },
      release: () => operations.push('release'),
    };
  } });
  assert.equal(await db.query('UPDATE example SET value = ?', [3]), result);
  assert.equal(db.attempts.length, 3);
  assert.equal(db.pauses.length, 2);
  assert.deepEqual(operations, [['UPDATE example SET value = ?', 15000, [3]], 'release']);
});

test('persistent capacity and queue failures surface as a bounded HTTP 503', async () => {
  const db = loadDatabase({ acquire: () => { throw capacityError(); } });
  await assert.rejects(db.query('SELECT 1'), error => error.statusCode === 503 && error.code === 'ER_TOO_MANY_USER_CONNECTIONS');
  assert.equal(db.attempts.length, 3);

  const queued = loadDatabase({ acquire: () => { throw new Error('Queue limit reached.'); } });
  await assert.rejects(queued.query('SELECT 1'), error => error.statusCode === 503);
  assert.equal(queued.attempts.length, 1);
});

test('transactions roll back and release without replaying a failed callback', async () => {
  const steps = [];
  const db = loadDatabase({ acquire: () => ({
    beginTransaction: async () => steps.push('begin'),
    rollback: async () => steps.push('rollback'),
    release: () => steps.push('release'),
  }) });
  await assert.rejects(db.transaction(async () => {
    steps.push('write');
    throw capacityError();
  }), error => error.statusCode === 503);
  assert.equal(db.attempts.length, 1);
  assert.deepEqual(steps, ['begin', 'write', 'rollback', 'release']);
});

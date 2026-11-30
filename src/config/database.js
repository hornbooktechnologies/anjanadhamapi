const mysql = require("mysql2/promise");
const { attachDatabasePool } = require("@vercel/functions");
const { setTimeout: delay } = require("node:timers/promises");
const env = require("./env");
const AppError = require("../utils/AppError");

const runsOnVercel = process.env.VERCEL === "1";
const idleTimeout = 5_000;
const connectionRetryDelays = [150, 350];
const DB_CONNECTION_LIMIT_ERRORS = new Set(["ER_TOO_MANY_USER_CONNECTIONS", "ER_CON_COUNT_ERROR"]);

const DB_CONNECTIVITY_ERROR_CODES = new Set([
  "ETIMEDOUT",
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "PROTOCOL_CONNECTION_LOST",
  "PROTOCOL_SEQUENCE_TIMEOUT",
]);

// Create MySQL connection pool
const pool = mysql.createPool({
  host: env.db.host,
  user: env.db.user,
  password: env.db.password,
  database: env.db.database,
  port: env.db.port,
  connectTimeout: env.db.connectTimeout,
  waitForConnections: true,
  connectionLimit: runsOnVercel ? 2 : 10,
  ...(runsOnVercel ? { maxIdle: 1, idleTimeout, queueLimit: 32 } : {}),
  enableKeepAlive: true,
  keepAliveInitialDelay: 0,
});

if (runsOnVercel) {
  // The mysql2 promise pool forwards release events but does not expose config.
  attachDatabasePool({ config: { idleTimeout }, on: pool.on.bind(pool) });
}

async function acquireConnection() {
  // Only retry connection acquisition. Replaying SQL could duplicate a write.
  for (const retryDelay of connectionRetryDelays) {
    try {
      return await pool.getConnection();
    } catch (error) {
      if (!DB_CONNECTION_LIMIT_ERRORS.has(error.code)) throw error;
      await delay(retryDelay + Math.floor(Math.random() * 100));
    }
  }
  return pool.getConnection();
}

function getDatabaseErrorDetails(error) {
  return {
    message: error.message,
    code: error.code,
    errno: error.errno,
    sqlState: error.sqlState,
    fatal: error.fatal,
  };
}

function isDatabaseConnectivityError(error) {
  return DB_CONNECTIVITY_ERROR_CODES.has(error.code) || /timeout/i.test(error.message || "");
}

function toOperationalDatabaseError(error) {
  const busy = DB_CONNECTION_LIMIT_ERRORS.has(error.code) || error.message === "Queue limit reached.";
  if (!busy && !isDatabaseConnectivityError(error)) return error;

  const appError = new AppError(
    busy ? "The database is temporarily busy. Please try again." : "Database connection unavailable. Please try again.",
    503
  );
  appError.code = error.code;
  appError.cause = error;
  return appError;
}

/**
 * Reusable DB helper for parameterized queries (prevent SQL injection).
 * @param {string} sql Raw SQL query string with placeholders (?)
 * @param {Array} params Parameter values mapping to placeholders
 * @returns {Promise<Array>} Results from query execution
 */
async function query(sql, params = []) {
  let connection;
  try {
    connection = await acquireConnection();
    const [results] = await connection.query({ sql, timeout: env.db.queryTimeout }, params);
    return results;
  } catch (error) {
    // The server may still be processing a command after a local query timeout.
    if (error.code === "PROTOCOL_SEQUENCE_TIMEOUT") connection?.destroy();
    console.error("Database query error:", {
      sql,
      dbHost: env.db.host,
      dbName: env.db.database,
      error: getDatabaseErrorDetails(error),
    });
    throw toOperationalDatabaseError(error);
  } finally {
    connection?.release();
  }
}

/**
 * Execute multiple database operations within a transaction.
 * @param {Function} callback Async callback function receiving connection object
 */
async function transaction(callback) {
  let connection;
  try {
    connection = await acquireConnection();
    await connection.beginTransaction();
    const result = await callback(connection);
    await connection.commit();
    return result;
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        connection.destroy();
        console.error("Database rollback error:", {
          dbHost: env.db.host,
          dbName: env.db.database,
          error: getDatabaseErrorDetails(rollbackError),
        });
      }
    }
    console.error("Database transaction error:", {
      dbHost: env.db.host,
      dbName: env.db.database,
      error: getDatabaseErrorDetails(error),
    });
    throw toOperationalDatabaseError(error);
  } finally {
    if (connection) {
      connection.release();
    }
  }
}

module.exports = {
  pool,
  query,
  transaction,
};

import path from 'path';
import { getConfig } from '../config';

const config = (() => {
  try {
    return getConfig();
  } catch {
    // Allow knexfile to be used before env is fully loaded
    return {
      databaseDriver: process.env['DATABASE_DRIVER'] || 'sqlite',
      databaseUrl: process.env['DATABASE_URL'] || './data/verdict.sqlite',
    };
  }
})();

const knexConfig: Record<string, object> = {
  development: {
    client: 'better-sqlite3',
    connection: {
      filename: config.databaseUrl,
    },
    useNullAsDefault: true,
    migrations: {
      directory: path.join(__dirname, 'migrations'),
      extension: 'ts',
    },
  },
  production: {
    client: 'pg',
    connection: config.databaseUrl,
    pool: { min: 2, max: 10 },
    migrations: {
      directory: path.join(__dirname, 'migrations'),
      extension: 'ts',
    },
  },
};

export default knexConfig;
module.exports = knexConfig;

import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

const MINIMAL_ENV = { DATABASE_URL: 'postgres://user:pass@localhost:5432/sports' };

describe('loadConfig', () => {
  it('applies safe defaults when only the database URL is given', () => {
    const config = loadConfig(MINIMAL_ENV);
    expect(config.http.port).toBe(3000);
    expect(config.database.poolMax).toBe(10);
    expect(config.database.statementTimeoutMs).toBe(5_000);
    expect(config.idempotencyKeyTtlHours).toBe(24);
  });

  it('coerces numeric variables from strings', () => {
    const config = loadConfig({ ...MINIMAL_ENV, PORT: '8080', DATABASE_POOL_MAX: '25' });
    expect(config.http.port).toBe(8080);
    expect(config.database.poolMax).toBe(25);
  });

  it('fails fast and names every invalid variable', () => {
    expect(() => loadConfig({ PORT: 'eighty', DATABASE_POOL_MAX: '0' })).toThrow(ConfigError);
    try {
      loadConfig({ PORT: 'eighty', DATABASE_POOL_MAX: '0' });
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain('DATABASE_URL');
      expect(message).toContain('PORT');
      expect(message).toContain('DATABASE_POOL_MAX');
    }
  });

  it('rejects a non-PostgreSQL database URL', () => {
    expect(() => loadConfig({ DATABASE_URL: 'mysql://localhost/sports' })).toThrow(ConfigError);
  });
});

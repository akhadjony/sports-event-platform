import { SPORT_KEYS } from '../../domain/sport/sport-registry.js';
import type { Database } from './database.js';

/**
 * Sports live in code (typed rules per sport) AND in the `sports` table (foreign-key target). A
 * deploy where the two disagree would fail later on inserts or reads, so the process refuses to
 * start instead, with a message that says what to fix.
 */
export async function verifySportRegistry(db: Database): Promise<void> {
  const rows = await db.selectFrom('sports').select('key').execute();
  const inDatabase = new Set(rows.map((row) => row.key));
  const inCode = new Set<string>(SPORT_KEYS);
  const missing = [...inCode].filter((key) => !inDatabase.has(key));
  const unknown = [...inDatabase].filter((key) => !inCode.has(key));
  if (missing.length > 0 || unknown.length > 0) {
    throw new Error(
      `Sport registry and database disagree: missing from the database [${missing.join(', ')}], ` +
        `unknown to this build [${unknown.join(', ')}]. Run the migrations that match this build.`,
    );
  }
}

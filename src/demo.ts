import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './server/store.js';
import { runRace } from './server/race.js';

const directory = mkdtempSync(join(tmpdir(), 'holdfast-check-'));
const store = new Store(join(directory, 'verify.db'));
try {
  const result = await runRace(store);
  mkdirSync('artifacts', { recursive: true });
  writeFileSync(
    'artifacts/contention.json',
    JSON.stringify({ generatedAt: new Date().toISOString(), ...result }, null, 2),
  );
  console.log(JSON.stringify(result, null, 2));
  if (!result.passed) process.exitCode = 1;
} finally {
  store.close();
  rmSync(directory, { recursive: true, force: true });
}

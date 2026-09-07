import { Worker } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';
import { Store } from './store.js';
import type { RaceResult } from '../shared/types.js';

function cleanup(store: Store, show: string, clients: number) {
  store.db.exec('BEGIN IMMEDIATE');
  try {
    store.db.prepare('DELETE FROM seats WHERE show_id=?').run(show);
    store.db
      .prepare('DELETE FROM hold_seats WHERE hold_id IN (SELECT id FROM holds WHERE show_id=?)')
      .run(show);
    store.db.prepare('DELETE FROM holds WHERE show_id=?').run(show);
    store.db.prepare('DELETE FROM shows WHERE id=?').run(show);
    store.db.prepare('DELETE FROM requests WHERE key=?').run(show);
    for (let i = 0; i < clients; i++)
      store.db.prepare('DELETE FROM activity WHERE owner=?').run(`race-client-${i}`);
    store.db.exec('COMMIT');
  } catch (error) {
    store.db.exec('ROLLBACK');
    throw error;
  }
}

export async function runRace(store: Store, clients = 8): Promise<RaceResult> {
  if (store.path === ':memory:') throw new Error('The race requires a file database.');
  const show = `race-${randomUUID()}`;
  store.db.prepare('INSERT INTO shows VALUES(?)').run(show);
  store.db.prepare("INSERT INTO seats VALUES(?,'A1','A',1,5800,NULL)").run(show);
  const moduleUrl = new URL('./store.ts', import.meta.url).href.replace(
    /store\.ts$/,
    import.meta.url.endsWith('.js') ? 'store.js' : 'store.ts',
  );
  const workers: Worker[] = [];
  try {
    const tasks = Array.from({ length: clients }, (_, client) => {
      let ready!: () => void;
      let complete!: (result: RaceResult['outcomes'][number]) => void;
      let reject!: (error: Error) => void;
      const started = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const result = new Promise<RaceResult['outcomes'][number]>((resolve, fail) => {
        complete = resolve;
        reject = fail;
      });
      const worker = new Worker(
        `
        const { parentPort, workerData } = require('node:worker_threads');
        (async () => {
          const { tsImport } = await import('tsx/esm/api');
          const { Store } = await tsImport(workerData.moduleUrl, { parentURL: workerData.moduleUrl });
          const store = new Store(workerData.path, Date.now, 120000, false);
          parentPort.postMessage({ ready: true });
          parentPort.once('message', () => {
            let outcome;
            try { store.hold('race-client-' + workerData.client, workerData.show, ['A1'], workerData.show); outcome = 'HELD'; }
            catch (error) { outcome = error.code === 'SEAT_TAKEN' ? 'CONFLICT' : 'ERROR'; }
            store.close();
            parentPort.postMessage({ outcome });
            parentPort.close();
          });
        })().catch(error => { throw error; });
      `,
        { eval: true, execArgv: [], workerData: { path: store.path, show, client, moduleUrl } },
      );
      workers.push(worker);
      const timer = setTimeout(() => {
        ready();
        reject(new Error('Race worker timed out.'));
        void worker.terminate();
      }, 15000);
      worker.on('message', (message) => {
        if (message.ready) ready();
        else {
          clearTimeout(timer);
          complete({ client: client + 1, outcome: message.outcome });
        }
      });
      worker.on('error', (error) => {
        clearTimeout(timer);
        ready();
        reject(error);
      });
      worker.on('exit', (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          ready();
          reject(new Error(`Race worker exited with code ${code}.`));
        }
      });
      return { worker, started, result };
    });
    const [, outcomes] = await Promise.all([
      Promise.all(tasks.map((task) => task.started)).then(() =>
        tasks.forEach((task) => task.worker.postMessage('compete')),
      ),
      Promise.all(tasks.map((task) => task.result)),
    ]);
    const winners = outcomes.filter((o) => o.outcome === 'HELD').length;
    const conflicts = outcomes.filter((o) => o.outcome === 'CONFLICT').length;
    const errors = outcomes.filter((o) => o.outcome === 'ERROR').length;
    const occupied = store.db
      .prepare('SELECT COUNT(*) AS n FROM seats WHERE show_id=? AND hold_id IS NOT NULL')
      .get(show)!;
    const occupiedSeats = Number(occupied.n);
    return {
      clients,
      winners,
      conflicts,
      errors,
      occupiedSeats,
      passed: winners === 1 && conflicts === clients - 1 && occupiedSeats === 1 && errors === 0,
      outcomes,
    };
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
    cleanup(store, show, clients);
  }
}

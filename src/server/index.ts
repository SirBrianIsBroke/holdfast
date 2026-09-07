import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Store } from './store.js';
import { createApp } from './app.js';

const path = resolve(process.env.DB_PATH ?? 'data/holdfast.db');
mkdirSync(dirname(path), { recursive: true });
const store = new Store(path);
const app = await createApp(
  store,
  process.env.PUBLIC_ORIGIN ? [process.env.PUBLIC_ORIGIN] : undefined,
);
await app.listen({ host: '127.0.0.1', port: Number(process.env.PORT ?? 3010) });
console.log('Holdfast box office listening on', app.server.address());
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close();
    store.close();
    process.exit(0);
  });
}

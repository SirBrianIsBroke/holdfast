import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { Store, DomainError } from './store.js';
import { runRace } from './race.js';

const keySchema = z.string().regex(/^[a-zA-Z0-9-]{8,100}$/);
const holdSchema = z
  .object({
    seats: z
      .array(z.string().regex(/^[A-F][1-8]$/))
      .min(1)
      .max(4),
  })
  .strict();
const idSchema = z.object({ holdId: z.string().uuid() }).strict();

export async function createApp(
  store: Store,
  origins = ['http://127.0.0.1:5179', 'http://127.0.0.1:3010'],
) {
  const app = Fastify({ bodyLimit: 4096 });
  await app.register(rateLimit, { max: 180, timeWindow: '1 minute' });
  let raceRunning = false;

  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('X-Frame-Options', 'DENY');
    if (!request.url.startsWith('/api/')) return;
    reply.header('Cache-Control', 'no-store');
    if (request.method === 'POST') {
      if (request.headers.origin && !origins.includes(request.headers.origin)) {
        return reply
          .code(403)
          .send({ code: 'ORIGIN', error: 'This origin cannot change reservations.' });
      }
      if (
        request.headers['sec-fetch-site'] === 'cross-site' ||
        !request.headers['content-type']?.startsWith('application/json')
      ) {
        return reply.code(403).send({ code: 'ORIGIN', error: 'Use a same-origin JSON request.' });
      }
    }
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof DomainError)
      return reply.code(error.status).send({ code: error.code, error: error.message });
    if (error instanceof z.ZodError)
      return reply
        .code(400)
        .send({ code: 'INVALID', error: 'Check the seats and retry key, then try again.' });
    const status = (error as { statusCode?: number }).statusCode;
    if (status && status < 500)
      return reply.code(status).send({
        code: 'REQUEST',
        error: status === 429 ? 'Too many requests. Try again shortly.' : 'Invalid request.',
      });
    app.log.error(error);
    return reply.code(503).send({
      code: 'UNAVAILABLE',
      error: 'The box office is busy. Retry your request with the same key.',
    });
  });

  const owner = (cookie: string | undefined) => {
    const session = /(?:^|;\s*)hf_session=([a-f0-9]{64})(?:;|$)/.exec(cookie ?? '')?.[1];
    if (!session)
      throw new DomainError(401, 'SESSION', 'Refresh the page to start a reservation session.');
    return session;
  };

  app.get('/api/health', async () => ({ status: 'ok', service: 'holdfast' }));
  app.get('/api/state', async (request, reply) => {
    let session: string;
    try {
      session = owner(request.headers.cookie);
    } catch {
      session = randomBytes(32).toString('hex');
      const secure = origins.some((origin) => origin.startsWith('https://')) ? '; Secure' : '';
      reply.header(
        'Set-Cookie',
        `hf_session=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${secure}`,
      );
    }
    return store.state(session);
  });
  app.post('/api/holds', async (request) =>
    store.hold(
      owner(request.headers.cookie),
      keySchema.parse(request.headers['idempotency-key']),
      holdSchema.parse(request.body).seats,
    ),
  );
  app.post('/api/confirm', async (request) =>
    store.confirm(
      owner(request.headers.cookie),
      keySchema.parse(request.headers['idempotency-key']),
      idSchema.parse(request.body).holdId,
    ),
  );
  app.post('/api/release', async (request) =>
    store.release(
      owner(request.headers.cookie),
      keySchema.parse(request.headers['idempotency-key']),
      idSchema.parse(request.body).holdId,
    ),
  );
  app.post(
    '/api/race',
    { config: { rateLimit: { max: 3, timeWindow: '1 minute' } } },
    async (request, reply) => {
      owner(request.headers.cookie);
      if (raceRunning)
        return reply
          .code(409)
          .send({ code: 'BUSY', error: 'A race is already running. Try again in a moment.' });
      raceRunning = true;
      try {
        return await runRace(store);
      } finally {
        raceRunning = false;
      }
    },
  );

  const staticRoot = resolve('dist/client');
  if (existsSync(staticRoot)) await app.register(fastifyStatic, { root: staticRoot });
  return app;
}

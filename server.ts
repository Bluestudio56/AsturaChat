import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { authRouter } from './server/routes/authRoutes.ts';
import { chatRouter } from './server/routes/chatRoutes.ts';
import { setupWebSocket } from './server/ws.ts';

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);

  const server = http.createServer(app);
  setupWebSocket(server);

  app.use(express.json({ limit: '55mb' }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Simple in-memory rate limiter for auth endpoints
  const authHits = new Map<string, { count: number; resetAt: number }>();
  app.use('/api/auth', (req, res, next) => {
    const key = req.ip || 'unknown';
    const now = Date.now();
    const record = authHits.get(key);
    if (!record || record.resetAt < now) {
      authHits.set(key, { count: 1, resetAt: now + 60_000 });
      next();
      return;
    }
    record.count += 1;
    if (record.count > 90) {
      res.status(429).json({ error: 'Too many requests. Please slow down.' });
      return;
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'AsturaChat' });
  });

  app.use('/api/auth', authRouter);
  app.use('/api', chatRouter);

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const PORT = 3000;
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`AsturaChat server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start AsturaChat server:', err);
  process.exit(1);
});

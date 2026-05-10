import express, { type Request, type Response, type NextFunction } from 'express';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import type { Fleet } from './fleet.js';
import type { IRobot, Position } from './types.js';

function getRobot(fleet: Fleet, id: string, res: Response): IRobot | null {
  const robot = fleet.get(id);
  if (!robot) {
    res.status(404).json({ error: `robot ${id} not found` });
    return null;
  }
  return robot;
}

function jobAck(job: ReturnType<IRobot['move']>) {
  return { job_id: job.id, status: job.status, eta_seconds: job.etaSeconds, robot_id: job.robotId };
}

export function createApp(fleet: Fleet) {
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    // Permissive CORS — this is a dev/internal API; tighten later if exposed.
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    next();
  });
  app.options('*', (_req, res) => res.status(204).end());

  // ---- Fleet ----

  // GET /robots — list every robot with current status
  app.get('/robots', (_req, res) => {
    res.json({ data: fleet.list().map((r) => r.getStatus()) });
  });

  // ---- Per-robot ----

  app.get('/robots/:id/status', (req, res) => {
    const r = getRobot(fleet, req.params.id, res); if (!r) return;
    res.json(r.getStatus());
  });

  app.get('/robots/:id/position', (req, res) => {
    const r = getRobot(fleet, req.params.id, res); if (!r) return;
    res.json(r.getPosition());
  });

  app.post('/robots/:id/move', (req, res) => {
    const { x, y } = req.body ?? {};
    if (typeof x !== 'number' || typeof y !== 'number' || !isFinite(x) || !isFinite(y)) {
      return res.status(400).json({ error: 'x and y must be finite numbers' });
    }
    const r = getRobot(fleet, req.params.id, res); if (!r) return;
    const target: Position = { x, y };
    try { res.status(202).json(jobAck(r.move(target))); }
    catch (err) { res.status(409).json({ error: (err as Error).message }); }
  });

  app.post('/robots/:id/pick', (req, res) => {
    const shelfId = req.body?.shelf_id;
    if (typeof shelfId !== 'string' || !shelfId.trim()) {
      return res.status(400).json({ error: 'shelf_id is required' });
    }
    const r = getRobot(fleet, req.params.id, res); if (!r) return;
    try { res.status(202).json(jobAck(r.pick(shelfId.trim()))); }
    catch (err) { res.status(409).json({ error: (err as Error).message }); }
  });

  app.post('/robots/:id/drop', (req, res) => {
    const zone = req.body?.zone;
    if (typeof zone !== 'string' || !zone.trim()) {
      return res.status(400).json({ error: 'zone is required' });
    }
    const r = getRobot(fleet, req.params.id, res); if (!r) return;
    try { res.status(202).json(jobAck(r.drop(zone.trim()))); }
    catch (err) { res.status(409).json({ error: (err as Error).message }); }
  });

  app.get('/robots/:id/jobs/:jobId', (req, res) => {
    const r = getRobot(fleet, req.params.id, res); if (!r) return;
    const job = r.getJob(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'job not found' });
    res.json(job);
  });

  app.post('/robots/:id/jobs/:jobId/cancel', (req, res) => {
    const r = getRobot(fleet, req.params.id, res); if (!r) return;
    try { res.json(r.cancel(req.params.jobId)); }
    catch (err) {
      const msg = (err as Error).message;
      const code = msg === 'job not found' ? 404 : 409;
      res.status(code).json({ error: msg });
    }
  });

  app.post('/robots/:id/clear-error', (req, res) => {
    const r = getRobot(fleet, req.params.id, res); if (!r) return;
    r.clearError();
    res.json(r.getStatus());
  });

  // ---- Backwards-compat shims (single-robot URLs map to first robot) ----

  const defaultRobotId = () => fleet.list()[0]?.id;
  app.get('/robot/status',   (_req, res) => res.redirect(307, `/robots/${defaultRobotId()}/status`));
  app.get('/robot/position', (_req, res) => res.redirect(307, `/robots/${defaultRobotId()}/position`));
  app.post('/robot/move',    (_req, res) => res.redirect(307, `/robots/${defaultRobotId()}/move`));
  app.post('/robot/pick',    (_req, res) => res.redirect(307, `/robots/${defaultRobotId()}/pick`));
  app.post('/robot/drop',    (_req, res) => res.redirect(307, `/robots/${defaultRobotId()}/drop`));

  // ---- Health ----
  app.get('/health', (_req, res) => res.json({ ok: true, robots: fleet.list().map((r) => r.id) }));

  // ---- 404 + error handler ----
  app.use((req: Request, res: Response) => {
    res.status(404).json({ error: `unknown endpoint: ${req.method} ${req.path}` });
  });
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: err.message });
  });

  return app;
}

export function startServer(fleet: Fleet, port: number) {
  const app = createApp(fleet);
  const httpServer = createServer(app);

  // ---- WebSocket /robots/stream — broadcasts all robots' status + jobs ----
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    if (req.url === '/robots/stream' || req.url === '/robot/stream') {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    } else {
      socket.destroy();
    }
  });

  wss.on('connection', (ws) => {
    // Send initial snapshot of every robot
    for (const r of fleet.list()) {
      ws.send(JSON.stringify({ type: 'status', data: r.getStatus() }));
    }
    const unsubscribe = fleet.onChange((msg) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
    });
    ws.on('close', unsubscribe);
  });

  return new Promise<void>((resolve) => {
    httpServer.listen(port, () => {
      const ids = fleet.list().map((r) => r.id).join(', ');
      console.log(`[mock-robot-api] listening on http://localhost:${port}`);
      console.log(`[mock-robot-api] WebSocket on ws://localhost:${port}/robots/stream`);
      console.log(`[mock-robot-api] fleet: ${ids}`);
      resolve();
    });
  });
}

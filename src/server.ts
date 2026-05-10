import express, { type Request, type Response, type NextFunction } from 'express';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import type { IRobot, Position } from './types.js';

export function createApp(robot: IRobot) {
  const app = express();
  app.use(express.json());

  // ---- REST ----

  // GET /robot/status
  app.get('/robot/status', (_req, res) => {
    res.json(robot.getStatus());
  });

  // GET /robot/position
  app.get('/robot/position', (_req, res) => {
    res.json(robot.getPosition());
  });

  // POST /robot/move  { x: number, y: number }
  app.post('/robot/move', (req, res) => {
    const { x, y } = req.body ?? {};
    if (typeof x !== 'number' || typeof y !== 'number' || !isFinite(x) || !isFinite(y)) {
      return res.status(400).json({ error: 'x and y must be finite numbers' });
    }
    const target: Position = { x, y };
    try {
      const job = robot.move(target);
      res.status(202).json({ job_id: job.id, status: job.status, eta_seconds: job.etaSeconds });
    } catch (err) {
      res.status(409).json({ error: (err as Error).message });
    }
  });

  // POST /robot/pick  { shelf_id: string }
  app.post('/robot/pick', (req, res) => {
    const shelfId = req.body?.shelf_id;
    if (typeof shelfId !== 'string' || !shelfId.trim()) {
      return res.status(400).json({ error: 'shelf_id is required' });
    }
    try {
      const job = robot.pick(shelfId.trim());
      res.status(202).json({ job_id: job.id, status: job.status, eta_seconds: job.etaSeconds });
    } catch (err) {
      res.status(409).json({ error: (err as Error).message });
    }
  });

  // POST /robot/drop  { zone: string }
  app.post('/robot/drop', (req, res) => {
    const zone = req.body?.zone;
    if (typeof zone !== 'string' || !zone.trim()) {
      return res.status(400).json({ error: 'zone is required' });
    }
    try {
      const job = robot.drop(zone.trim());
      res.status(202).json({ job_id: job.id, status: job.status, eta_seconds: job.etaSeconds });
    } catch (err) {
      res.status(409).json({ error: (err as Error).message });
    }
  });

  // GET /robot/jobs/:id  — poll an individual job's terminal state
  app.get('/robot/jobs/:id', (req, res) => {
    const job = robot.getJob(req.params.id);
    if (!job) return res.status(404).json({ error: 'job not found' });
    res.json(job);
  });

  // Health
  app.get('/health', (_req, res) => res.json({ ok: true }));

  // 404
  app.use((req: Request, res: Response) => {
    res.status(404).json({ error: `unknown endpoint: ${req.method} ${req.path}` });
  });

  // Error handler
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: err.message });
  });

  return app;
}

export function startServer(robot: IRobot, port: number) {
  const app = createApp(robot);
  const httpServer = createServer(app);

  // ---- WebSocket /robot/stream ----
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    if (req.url === '/robot/stream') {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    } else {
      socket.destroy();
    }
  });

  wss.on('connection', (ws) => {
    // Send initial snapshot so the client doesn't have to poll once
    ws.send(JSON.stringify({ type: 'status', data: robot.getStatus() }));
    const unsubscribe = robot.onChange((msg) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
    });
    ws.on('close', unsubscribe);
  });

  return new Promise<void>((resolve) => {
    httpServer.listen(port, () => {
      console.log(`[mock-robot-api] listening on http://localhost:${port}`);
      console.log(`[mock-robot-api] WebSocket on ws://localhost:${port}/robot/stream`);
      resolve();
    });
  });
}

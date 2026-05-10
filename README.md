# mock-robot-api

Local mock REST + WebSocket API that simulates a warehouse AMR (autonomous mobile robot). Use it to develop the inventory webapp's robot-control flow before the real robot SDK is available.

The whole API is behind a single `IRobot` interface ([src/types.ts](src/types.ts)) — when the real SDK lands, drop in a `RealRobot` adapter and the routes don't change.

## Run

```bash
npm install
npm run dev          # tsx watch — restart on file change, port 4000
# or
npm run build && npm start
```

Override port with `PORT=5000 npm run dev`.

Health check: `curl http://localhost:4000/health` → `{"ok":true}`

## Robot model

- State machine: `idle` → (`moving` | `picking` | `dropping`) → `idle` (or `error`)
- Move: ETA = distance between current and target, clamped to 2–6 s
- Pick / Drop: 1.5 s each
- Robot rejects new commands while busy or in `error` state (HTTP 409)
- `pick` requires nothing currently held; `drop` requires currently holding something

## REST endpoints

All POSTs return **HTTP 202** with a job acknowledgement; the actual work happens async. Poll `GET /robot/jobs/:id` or subscribe to the WebSocket for completion.

### `GET /robot/status`

```json
{
  "state": "idle",
  "position": { "x": 0, "y": 0 },
  "carrying": null,
  "currentJobId": null,
  "error": null,
  "updatedAt": "2026-05-08T01:00:00.000Z"
}
```

### `GET /robot/position`

```json
{ "x": 0, "y": 0 }
```

### `POST /robot/move`

```bash
curl -X POST http://localhost:4000/robot/move \
  -H 'Content-Type: application/json' \
  -d '{"x": 5, "y": 3}'
```

```json
{ "job_id": "abc123-...", "status": "accepted", "eta_seconds": 5.83 }
```

### `POST /robot/pick`

```bash
curl -X POST http://localhost:4000/robot/pick \
  -H 'Content-Type: application/json' \
  -d '{"shelf_id": "A-12"}'
```

```json
{ "job_id": "def456-...", "status": "accepted", "eta_seconds": 1.5 }
```

### `POST /robot/drop`

```bash
curl -X POST http://localhost:4000/robot/drop \
  -H 'Content-Type: application/json' \
  -d '{"zone": "Z-OUT-1"}'
```

```json
{ "job_id": "ghi789-...", "status": "accepted", "eta_seconds": 1.5 }
```

### `GET /robot/jobs/:id`

```json
{
  "id": "abc123-...",
  "type": "move",
  "status": "completed",
  "etaSeconds": 5.83,
  "startedAt": "2026-05-08T01:00:00.000Z",
  "completedAt": "2026-05-08T01:00:05.830Z",
  "request": { "target": { "x": 5, "y": 3 } },
  "result": { "position": { "x": 5, "y": 3 }, "carrying": null },
  "error": null
}
```

### Error responses

- `400` invalid payload (`{ "error": "shelf_id is required" }`)
- `404` unknown job id or unknown route
- `409` robot busy / in error / illegal pre-condition (`{ "error": "robot is busy (state=moving); cannot accept move" }`)

## WebSocket — `ws://localhost:4000/robot/stream`

Connect to receive real-time status + job updates. The server sends one initial `status` snapshot on connect, then pushes on every state change.

```js
const ws = new WebSocket('ws://localhost:4000/robot/stream');
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  if (msg.type === 'status') console.log('robot status', msg.data);
  if (msg.type === 'job')    console.log('job update', msg.data);
};
```

Message envelope:

```ts
type StreamMessage =
  | { type: 'status'; data: RobotStatus }
  | { type: 'job';    data: Job };
```

## Architecture — swapping in the real SDK

Consumers only depend on the `IRobot` interface in [src/types.ts](src/types.ts). When the real SDK is ready:

1. Add a new file `src/realRobot.ts` exporting a class that implements `IRobot` and delegates to the SDK.
2. Swap the constructor in [src/index.ts](src/index.ts):

   ```diff
   - const robot = new MockRobot();
   + const robot = new RealRobot({ host: process.env.ROBOT_HOST });
   ```

3. Routes, WS protocol, response shapes, and any webapp code that talked to the mock all keep working unchanged.

## Quick smoke test

```bash
# move to (3, 4) — distance 5 → ~5s
curl -X POST localhost:4000/robot/move -H 'Content-Type: application/json' -d '{"x":3,"y":4}'

# wait, then check
sleep 6 && curl localhost:4000/robot/status

# pick from shelf A-12
curl -X POST localhost:4000/robot/pick -H 'Content-Type: application/json' -d '{"shelf_id":"A-12"}'

# attempt second pick while picking — should 409
curl -X POST localhost:4000/robot/pick -H 'Content-Type: application/json' -d '{"shelf_id":"A-13"}'
```

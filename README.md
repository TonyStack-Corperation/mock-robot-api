# mock-robot-api

Local mock REST + WebSocket API simulating a fleet of warehouse AMRs (autonomous mobile robots). Use it to develop the inventory webapp's robot-control flow before the real robot SDK is available.

The whole API is behind a single `IRobot` interface ([src/types.ts](src/types.ts)) — when the real SDK lands, drop in a `RealRobot` adapter and the routes don't change.

## Run

```bash
npm install
npm run dev          # tsx watch — restart on file change, port 4000
# or
npm run build && npm start
```

Override port with `PORT=5000 npm run dev`.

Spawn multiple robots via env var:

```bash
ROBOT_IDS=R1,R2,R3 npm run dev
```

Default is a single robot named `R1`. Health check: `curl http://localhost:4000/health` → `{"ok":true,"robots":["R1","R2","R3"]}`.

## Robot model

- State machine per robot: `idle` → (`moving` | `picking` | `dropping`) → `idle` (or `error`)
- Move ETA = distance between current and target, clamped to 2–6 s
- Pick / Drop: 1.5 s each
- A robot rejects new commands while busy or in `error` state (HTTP 409)
- `pick` requires nothing currently held; `drop` requires currently holding something

## REST endpoints

All POSTs that start work return **HTTP 202** with a job acknowledgement; the actual work happens async. Poll `GET /robots/:id/jobs/:jobId` or subscribe to the WebSocket for completion.

Job acknowledgement shape:

```json
{ "job_id": "abc123-...", "status": "accepted", "eta_seconds": 1.5, "robot_id": "R1" }
```

### Fleet

`GET /robots` → list all robot statuses

```json
{ "data": [ { "robotId": "R1", "state": "idle", "position": {"x":0,"y":0}, ... }, ... ] }
```

### Per-robot

| Method | Path | Body | Purpose |
|---|---|---|---|
| GET | `/robots/:id/status` | — | current state, position, carrying, currentJobId |
| GET | `/robots/:id/position` | — | `{x, y}` |
| POST | `/robots/:id/move` | `{x, y}` | drive to coordinate |
| POST | `/robots/:id/pick` | `{shelf_id}` | pick from shelf |
| POST | `/robots/:id/drop` | `{zone}` | drop at zone |
| GET | `/robots/:id/jobs/:jobId` | — | poll a single job's terminal state |
| POST | `/robots/:id/jobs/:jobId/cancel` | — | cancel an accepted/in-progress job |
| POST | `/robots/:id/clear-error` | — | clear `error` state and resume `idle` |

### Cancel

Returns the cancelled `Job` with `status: "cancelled"`. Cancelling a `completed` / `failed` / `cancelled` job returns 409. The robot returns to `idle` and the side-effect (move/pick/drop) does **not** apply.

```bash
curl -X POST http://localhost:4000/robots/R1/jobs/<jobId>/cancel
```

### Backwards-compat (single-robot URLs)

`/robot/status`, `/robot/position`, `/robot/move`, `/robot/pick`, `/robot/drop` 307-redirect to the first robot in the fleet.

### Error responses

- `400` invalid payload (`{ "error": "shelf_id is required" }`)
- `404` unknown robot id, unknown job id, unknown route
- `409` robot busy / in error / illegal pre-condition / job already terminal

## WebSocket — `ws://localhost:4000/robots/stream`

Connect to receive real-time status + job updates from **every** robot. The server sends one initial `status` snapshot per robot on connect, then pushes on every state change.

```js
const ws = new WebSocket('ws://localhost:4000/robots/stream');
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  // msg.data.robotId tells you which robot
  if (msg.type === 'status') console.log(msg.data.robotId, 'status', msg.data);
  if (msg.type === 'job')    console.log(msg.data.robotId, 'job', msg.data);
};
```

Message envelope:

```ts
type StreamMessage =
  | { type: 'status'; data: RobotStatus }  // RobotStatus.robotId tags the source
  | { type: 'job';    data: Job };          // Job.robotId tags the source
```

`/robot/stream` (singular) is also accepted as an alias.

## Architecture — swapping in the real SDK

Consumers only depend on the `IRobot` interface in [src/types.ts](src/types.ts). When the real SDK is ready:

1. Add `src/realRobot.ts` exporting a class that implements `IRobot` and delegates to the SDK.
2. Swap the spawn in [src/index.ts](src/index.ts):

   ```diff
   - const fleet = Fleet.spawn(ROBOT_IDS);
   + const fleet = new Fleet();
   + for (const id of ROBOT_IDS) fleet.add(new RealRobot(id, { host: process.env.ROBOT_HOST }));
   ```

3. Routes, WS protocol, response shapes, and any consumer code that talked to the mock all keep working unchanged.

## Quick smoke test

```bash
ROBOT_IDS=R1,R2,R3 npm run dev
# in another terminal:
curl localhost:4000/robots                                                           # list
curl -X POST localhost:4000/robots/R1/move -H 'Content-Type: application/json' -d '{"x":3,"y":4}'
JOB=$(curl -sX POST localhost:4000/robots/R2/move -H 'Content-Type: application/json' -d '{"x":99,"y":99}' | jq -r .job_id)
curl -X POST "localhost:4000/robots/R2/jobs/$JOB/cancel"                             # cancel mid-flight
curl localhost:4000/robots/R2/status                                                 # should be idle, position (0,0)
```

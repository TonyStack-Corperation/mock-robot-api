import { randomUUID } from 'node:crypto';
import type {
  IRobot, Job, JobType, Position, RobotState, RobotStatus, StreamMessage,
} from './types.js';

const PICK_DROP_DURATION_SEC = 1.5;
const MOVE_SPEED_UNITS_PER_SEC = 1.0; // 1 unit of distance = 1 second
const MIN_MOVE_DURATION_SEC = 2;       // floor so move always takes ≥2s per spec
const MAX_MOVE_DURATION_SEC = 6;       // cap so a wild target doesn't hang forever

const nowIso = () => new Date().toISOString();

function distance(a: Position, b: Position): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export class MockRobot implements IRobot {
  readonly id: string;

  private state: RobotState = 'idle';
  private position: Position;
  private carrying: string | null = null;
  private currentJobId: string | null = null;
  private error: string | null = null;
  private updatedAt: string = nowIso();

  private jobs = new Map<string, Job>();
  private listeners = new Set<(msg: StreamMessage) => void>();

  // Track in-flight timers so cancel() can clear them
  private startTimer: ReturnType<typeof setTimeout> | null = null;
  private completeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(id: string, startPosition: Position = { x: 0, y: 0 }) {
    this.id = id;
    this.position = { ...startPosition };
  }

  // ---- Public API ----

  getStatus(): RobotStatus {
    return {
      robotId: this.id,
      state: this.state,
      position: { ...this.position },
      carrying: this.carrying,
      currentJobId: this.currentJobId,
      error: this.error,
      updatedAt: this.updatedAt,
    };
  }

  getPosition(): Position {
    return { ...this.position };
  }

  getJob(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  move(target: Position): Job {
    this.assertIdle('move');
    const eta = Math.min(
      MAX_MOVE_DURATION_SEC,
      Math.max(MIN_MOVE_DURATION_SEC, distance(this.position, target) / MOVE_SPEED_UNITS_PER_SEC)
    );
    const job = this.acceptJob('move', { target }, eta);
    this.runJob(job, 'moving', () => {
      this.position = { ...target };
    });
    return job;
  }

  pick(shelfId: string): Job {
    this.assertIdle('pick');
    if (this.carrying) {
      throw new Error(`already carrying ${this.carrying}; drop first`);
    }
    const job = this.acceptJob('pick', { shelfId }, PICK_DROP_DURATION_SEC);
    this.runJob(job, 'picking', () => {
      this.carrying = shelfId;
    });
    return job;
  }

  drop(zone: string): Job {
    this.assertIdle('drop');
    if (!this.carrying) {
      throw new Error('robot is not carrying anything');
    }
    const job = this.acceptJob('drop', { zone }, PICK_DROP_DURATION_SEC);
    this.runJob(job, 'dropping', () => {
      this.carrying = null;
    });
    return job;
  }

  cancel(jobId: string): Job {
    const job = this.jobs.get(jobId);
    if (!job) throw new Error('job not found');
    if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
      throw new Error(`job is already ${job.status}; cannot cancel`);
    }

    if (this.currentJobId === jobId) {
      // Clear pending timers so the side-effect doesn't fire
      if (this.startTimer) { clearTimeout(this.startTimer); this.startTimer = null; }
      if (this.completeTimer) { clearTimeout(this.completeTimer); this.completeTimer = null; }
    }

    const updated = this.updateJob(jobId, {
      status: 'cancelled',
      completedAt: nowIso(),
      error: 'cancelled',
    })!;
    if (this.currentJobId === jobId) this.setState('idle', null);
    return updated;
  }

  clearError() {
    this.error = null;
    if (this.state === 'error') this.setState('idle', null);
  }

  onChange(listener: (msg: StreamMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ---- Internals ----

  private assertIdle(cmd: string) {
    if (this.state !== 'idle') {
      throw new Error(`robot is busy (state=${this.state}); cannot accept ${cmd}`);
    }
    if (this.error) {
      throw new Error(`robot in error state: ${this.error}; clear error before sending commands`);
    }
  }

  private acceptJob(type: JobType, request: Record<string, unknown>, etaSeconds: number): Job {
    const job: Job = {
      id: randomUUID(),
      robotId: this.id,
      type,
      status: 'accepted',
      etaSeconds: Number(etaSeconds.toFixed(2)),
      startedAt: nowIso(),
      completedAt: null,
      request,
      result: null,
      error: null,
    };
    this.jobs.set(job.id, job);
    this.emit({ type: 'job', data: job });
    return job;
  }

  private runJob(job: Job, busyState: RobotState, onComplete: () => void) {
    this.startTimer = setTimeout(() => {
      this.startTimer = null;
      this.setState(busyState, job.id);
      this.updateJob(job.id, { status: 'in_progress' });
    }, 0);

    this.completeTimer = setTimeout(() => {
      this.completeTimer = null;
      try {
        onComplete();
        this.updateJob(job.id, {
          status: 'completed',
          completedAt: nowIso(),
          result: this.snapshotResult(),
        });
        this.setState('idle', null);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.updateJob(job.id, { status: 'failed', completedAt: nowIso(), error: msg });
        this.error = msg;
        this.setState('error', null);
      }
    }, job.etaSeconds * 1000);
  }

  private snapshotResult(): Record<string, unknown> {
    return {
      position: { ...this.position },
      carrying: this.carrying,
    };
  }

  private setState(state: RobotState, jobId: string | null) {
    this.state = state;
    this.currentJobId = jobId;
    this.updatedAt = nowIso();
    this.emit({ type: 'status', data: this.getStatus() });
  }

  private updateJob(id: string, patch: Partial<Job>): Job | null {
    const existing = this.jobs.get(id);
    if (!existing) return null;
    const updated = { ...existing, ...patch };
    this.jobs.set(id, updated);
    this.emit({ type: 'job', data: updated });
    return updated;
  }

  private emit(msg: StreamMessage) {
    for (const l of this.listeners) {
      try { l(msg); } catch { /* ignore one bad subscriber */ }
    }
  }
}

// Shared types for the mock robot API.
// These shapes are stable so that swapping MockRobot for a real SDK adapter
// only requires implementing IRobot — no consumer changes.

export type RobotState = 'idle' | 'moving' | 'picking' | 'dropping' | 'error';

export type JobType = 'move' | 'pick' | 'drop';
export type JobStatus = 'accepted' | 'in_progress' | 'completed' | 'failed' | 'cancelled';

export interface Position {
  x: number;
  y: number;
}

export interface RobotStatus {
  robotId: string;
  state: RobotState;
  position: Position;
  carrying: string | null;       // shelfId currently held, null if empty
  currentJobId: string | null;
  error: string | null;
  updatedAt: string;             // ISO timestamp
}

export interface Job {
  id: string;
  robotId: string;
  type: JobType;
  status: JobStatus;
  etaSeconds: number;
  startedAt: string;
  completedAt: string | null;
  request: Record<string, unknown>;
  result: Record<string, unknown> | null;
  error: string | null;
}

// WebSocket message envelope sent on /robots/stream
export type StreamMessage =
  | { type: 'status'; data: RobotStatus }
  | { type: 'job'; data: Job };

// Robot abstraction. The webapp / consumers depend only on this interface.
// MockRobot implements it for development; a real SDK adapter would too.
export interface IRobot {
  readonly id: string;
  getStatus(): RobotStatus;
  getPosition(): Position;
  move(target: Position): Job;
  pick(shelfId: string): Job;
  drop(zone: string): Job;
  cancel(jobId: string): Job;
  clearError(): void;
  getJob(id: string): Job | undefined;
  onChange(listener: (msg: StreamMessage) => void): () => void; // returns unsubscribe
}

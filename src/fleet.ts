import type { IRobot, StreamMessage } from './types.js';
import { MockRobot } from './robot.js';

// Manages multiple robots and a single broadcast subscription so the
// HTTP/WS layer can address robots by id and stream all robots' updates
// over one WebSocket without N×N subscriptions.
export class Fleet {
  private robots = new Map<string, IRobot>();
  private listeners = new Set<(msg: StreamMessage) => void>();

  add(robot: IRobot) {
    this.robots.set(robot.id, robot);
    // Forward this robot's events to fleet-level listeners
    robot.onChange((msg) => {
      for (const l of this.listeners) {
        try { l(msg); } catch { /* one bad subscriber shouldn't break the rest */ }
      }
    });
  }

  get(id: string): IRobot | undefined {
    return this.robots.get(id);
  }

  list(): IRobot[] {
    return [...this.robots.values()];
  }

  onChange(listener: (msg: StreamMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  static spawn(ids: string[]): Fleet {
    const fleet = new Fleet();
    for (const id of ids) fleet.add(new MockRobot(id));
    return fleet;
  }
}

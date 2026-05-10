import { Fleet } from './fleet.js';
import { startServer } from './server.js';

const PORT = Number(process.env.PORT ?? 4000);

// Comma-separated list, e.g. ROBOT_IDS=R1,R2,R3 — defaults to a single R1
const ROBOT_IDS = (process.env.ROBOT_IDS ?? 'R1')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const fleet = Fleet.spawn(ROBOT_IDS);
startServer(fleet, PORT);

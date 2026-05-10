import { MockRobot } from './robot.js';
import { startServer } from './server.js';

const PORT = Number(process.env.PORT ?? 4000);

const robot = new MockRobot();
startServer(robot, PORT);

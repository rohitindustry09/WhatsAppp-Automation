// Asks the running worker to restart: it exits and `npm run dev` / `npm start` (concurrently) starts it again.
// Same thing as the dashboard's "Restart the worker" button, from the command line.
//
//   npm run restart:worker
import "dotenv/config";
import { db } from "../src/lib/db";
import { getWorkspace } from "../src/lib/workspace";

const WORKER_ALIVE_MS = 30_000;

const workspace = await getWorkspace();
const account = await db.whatsAppAccount.findFirstOrThrow({ where: { workspaceId: workspace.id } });
const alive = account.heartbeatAt && Date.now() - account.heartbeatAt.getTime() <= WORKER_ALIVE_MS;
if (!alive) {
  console.error("The worker isn't running (no heartbeat). Start it with: npm run dev");
  process.exit(1);
}
await db.whatsAppAccount.update({ where: { id: account.id }, data: { command: "RESTART" } });
console.log("Restart requested — the worker will be back in a few seconds (WhatsApp reconnects by itself).");
await db.$disconnect();

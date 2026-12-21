import dotenv from "dotenv";
import { resolve } from "node:path";
dotenv.config({ path: resolve(process.cwd(), ".env") });
dotenv.config({ path: resolve(process.cwd(), "../../.env") });
import { getPrisma, disconnectPrisma } from "@twiggy/database";
import { OrderSimulator, loadCommerceConfig } from "@twiggy/commerce";
import { buildApiServer } from "./app.js";

const port = Number.parseInt(process.env.API_PORT ?? "4000", 10);
const host = process.env.API_HOST ?? "0.0.0.0";

const prisma = getPrisma();
const config = loadCommerceConfig();
const simulator = new OrderSimulator(prisma, {
  pollIntervalMs: config.simulatorPollIntervalMs,
  stepDelayMs: config.simulatorStepDelayMs,
});

const app = await buildApiServer({ prisma, simulator, logger: true });

if (config.simulatorEnabled) {
  simulator.start();
}

await app.listen({ port, host });
app.log.info(`Twiggy Commerce API listening on http://${host}:${port}`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void (async () => {
      simulator.stop();
      await app.close();
      await disconnectPrisma();
      process.exit(0);
    })();
  });
}

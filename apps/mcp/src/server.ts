import dotenv from "dotenv";
import { resolve } from "node:path";
dotenv.config({ path: resolve(process.cwd(), ".env") });
dotenv.config({ path: resolve(process.cwd(), "../../.env") });
import { getPrisma, disconnectPrisma } from "@twiggy/database";
import { createMcpHttpServer } from "./http.js";

const port = Number.parseInt(process.env.MCP_PORT ?? "4100", 10);
const host = process.env.MCP_HOST ?? "0.0.0.0";

const prisma = getPrisma();
const mcpApp = createMcpHttpServer(prisma);

mcpApp.server.listen(port, host, () => {
  console.log(
    JSON.stringify({
      level: "info",
      service: "twiggy-genie-mcp",
      msg: `MCP Streamable HTTP server listening on http://${host}:${port}/mcp`,
    })
  );
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void (async () => {
      await mcpApp.close();
      await disconnectPrisma();
      process.exit(0);
    })();
  });
}

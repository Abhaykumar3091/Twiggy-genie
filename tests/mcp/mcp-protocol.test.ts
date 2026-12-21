import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { getPrisma, disconnectPrisma, type PrismaClient } from "@twiggy/database";
import { createEvalUserToken, seedDatabaseFromDir, signAuthToken } from "@twiggy/commerce";
import { createMcpHttpServer, REQUIRED_MCP_TOOLS } from "../../apps/mcp/src/index.js";

const prisma = getPrisma();

describe("MCP Streamable HTTP protocol integration", () => {
  let mcpApp: ReturnType<typeof createMcpHttpServer>;
  let mcpUrl: string;

  beforeAll(async () => {
    if ((await prisma.restaurant.count()) < 120) {
      await seedDatabaseFromDir(prisma);
    }
    mcpApp = createMcpHttpServer(prisma);
    await new Promise<void>((resolve) => mcpApp.server.listen(0, "127.0.0.1", resolve));
    const addr = mcpApp.server.address() as { port: number };
    mcpUrl = `http://127.0.0.1:${addr.port}/mcp`;
  });

  afterAll(async () => {
    await mcpApp?.close();
    await disconnectPrisma();
  });

  it("rejects unauthenticated requests to /mcp with 401", async () => {
    const res = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
  });

  it("rejects invalid and malformed Bearer tokens with 401", async () => {
    const malformed = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer not-a-valid-jwt",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(malformed.status).toBe(401);
    const malformedJson = (await malformed.json()) as { error: { code: string } };
    expect(malformedJson.error.code).toBe("UNAUTHORIZED");

    const wrongScheme = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Basic dXNlcjpwYXNz",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(wrongScheme.status).toBe(401);
  });

  it("returns 503 without leaking internal details when database fails during auth", async () => {
    const failingPrisma = {
      user: {
        findUnique: async () => {
          throw new Error("SECRET_DB_PASSWORD=supersecret connection refused 10.0.0.1:5432");
        },
      },
    } as unknown as PrismaClient;

    const failingApp = createMcpHttpServer(failingPrisma);
    await new Promise<void>((resolve) => failingApp.server.listen(0, "127.0.0.1", resolve));
    const addr = failingApp.server.address() as { port: number };
    const failingUrl = `http://127.0.0.1:${addr.port}/mcp`;

    try {
      const validToken = signAuthToken({
        sub: "user_db_down_test",
        email: "dbdown@twiggy.local",
        tv: 1,
      });
      const res = await fetch(failingUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${validToken}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });

      expect(res.status).toBe(503);
      const rawText = await res.text();
      expect(rawText).not.toContain("SECRET_DB_PASSWORD");
      expect(rawText).not.toContain("10.0.0.1");
      expect(rawText).not.toContain("connection refused");
      const json = JSON.parse(rawText) as { error: { code: string; message: string } };
      expect(json.error.code).toBe("SERVICE_UNAVAILABLE");
    } finally {
      await failingApp.close();
    }
  });

  it("connects a real MCP SDK client, discovers all 8 tools, and executes end-to-end order flow", async () => {
    const evalTok = await createEvalUserToken(prisma, {
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 1000,
    });

    const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${evalTok.token}`,
        },
      },
    });
    const client = new Client({ name: "vitest-mcp-client", version: "1.0.0" });
    await client.connect(transport);

    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name);
    for (const required of REQUIRED_MCP_TOOLS) {
      expect(names).toContain(required);
    }

    // Dataset contract: get_menu on R001 and add_to_cart with D0001 (Mysore Masala Dosa, veg, no peanuts)
    const menuCall = await client.callTool({ name: "get_menu", arguments: { restaurant_id: "R001" } });
    expect(menuCall.isError).toBeFalsy();
    const menuJson = JSON.parse((menuCall.content as Array<{ text: string }>)[0]!.text);
    expect(menuJson.restaurant.id).toBe("R001");

    const addCall = await client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: "D0001", quantity: 1 },
    });
    expect(addCall.isError).toBeFalsy();

    // view_cart
    const cartCall = await client.callTool({ name: "view_cart", arguments: {} });
    const cartJson = JSON.parse((cartCall.content as Array<{ text: string }>)[0]!.text);
    expect(cartJson.items[0].dish_id).toBe("D0001");

    // preview_order -> confirmation_id
    const previewCall = await client.callTool({ name: "preview_order", arguments: {} });
    expect(previewCall.isError).toBeFalsy();
    const previewJson = JSON.parse((previewCall.content as Array<{ text: string }>)[0]!.text);
    expect(previewJson.confirmation_id).toMatch(/^cfm_/);

    // place_order with confirmation_id
    const placeCall = await client.callTool({
      name: "place_order",
      arguments: { confirmation_id: previewJson.confirmation_id },
    });
    expect(placeCall.isError).toBeFalsy();
    const orderJson = JSON.parse((placeCall.content as Array<{ text: string }>)[0]!.text);
    expect(orderJson.status).toBe("PLACED");

    // track_order
    const trackCall = await client.callTool({
      name: "track_order",
      arguments: { order_id: orderJson.order_id },
    });
    expect(trackCall.isError).toBeFalsy();

    // cancel_order
    const cancelCall = await client.callTool({
      name: "cancel_order",
      arguments: { order_id: orderJson.order_id, reason: "MCP test cleanup" },
    });
    expect(cancelCall.isError).toBeFalsy();
    const cancelJson = JSON.parse((cancelCall.content as Array<{ text: string }>)[0]!.text);
    expect(cancelJson.status).toBe("CANCELLED");

    await client.close();
  });
});

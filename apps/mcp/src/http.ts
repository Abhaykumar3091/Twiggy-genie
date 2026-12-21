import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { PrismaClient } from "@twiggy/database";
import { authenticateBearerToken, createEvalUserToken } from "@twiggy/commerce";
import { AppError, isAppError } from "@twiggy/shared";
import { createTwiggyMcpServer, REQUIRED_MCP_TOOLS } from "./tools.js";

interface SessionEntry {
  transport: StreamableHTTPServerTransport;
  userId: string;
  createdAt: number;
  lastSeenAt: number;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, X-Eval-Admin-Key",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Expose-Headers": "Mcp-Session-Id",
  });
  res.end(body);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > 2 * 1024 * 1024) {
      throw new AppError("VALIDATION_ERROR", "Request body too large.");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) return undefined;
  return JSON.parse(raw);
}

export function createMcpHttpServer(prisma: PrismaClient) {
  const sessions = new Map<string, SessionEntry>();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");

    // CORS preflight
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, X-Eval-Admin-Key",
        "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
        "Access-Control-Expose-Headers": "Mcp-Session-Id",
      });
      res.end();
      return;
    }

    if (url.pathname === "/health" && req.method === "GET") {
      sendJson(res, 200, {
        status: "ok",
        service: "twiggy-genie-mcp",
        tools: REQUIRED_MCP_TOOLS,
        active_sessions: sessions.size,
      });
      return;
    }

    // Optional eval token endpoint on MCP server too so single-URL MCP deployments work seamlessly
    if (url.pathname === "/api/eval/token" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const adminKey = req.headers["x-eval-admin-key"];
        const result = await createEvalUserToken(
          prisma,
          body,
          typeof adminKey === "string" ? adminKey : null
        );
        sendJson(res, 201, { token: result.token, userId: result.userId, profile: result.profile });
      } catch (err) {
        if (isAppError(err)) {
          sendJson(res, err.statusCode, err.toJSON());
        } else if (err instanceof SyntaxError) {
          sendJson(res, 400, { error: { code: "VALIDATION_ERROR", message: "Invalid JSON body." } });
        } else {
          console.error("[mcp] Eval token error:", err instanceof Error ? err.name : "UnknownError");
          sendJson(res, 503, {
            error: {
              code: "SERVICE_UNAVAILABLE",
              message: "Service temporarily unavailable.",
            },
          });
        }
      }
      return;
    }

    if (url.pathname !== "/mcp") {
      sendJson(res, 404, { error: { code: "NOT_FOUND", message: "Use POST /mcp for MCP requests." } });
      return;
    }

    // Every MCP request MUST carry a valid Bearer token
    let user;
    try {
      const authHeader = req.headers.authorization;
      user = await authenticateBearerToken(prisma, typeof authHeader === "string" ? authHeader : undefined);
    } catch (err) {
      if (isAppError(err)) {
        sendJson(res, err.statusCode, err.toJSON());
      } else {
        console.error("[mcp] Auth backend error:", err instanceof Error ? err.name : "UnknownError");
        sendJson(res, 503, {
          error: {
            code: "SERVICE_UNAVAILABLE",
            message: "Authentication service temporarily unavailable.",
          },
        });
      }
      return;
    }

    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");

    const sessionIdHeader = req.headers["mcp-session-id"];
    const sessionId = typeof sessionIdHeader === "string" ? sessionIdHeader : undefined;

    try {
      if (req.method === "POST") {
        const body = await readJsonBody(req);

        // Existing session path
        if (sessionId && sessions.has(sessionId)) {
          const entry = sessions.get(sessionId)!;
          if (entry.userId !== user.userId) {
            sendJson(res, 403, {
              error: { code: "FORBIDDEN", message: "MCP session belongs to a different user." },
            });
            return;
          }
          entry.lastSeenAt = Date.now();
          await entry.transport.handleRequest(req, res, body);
          return;
        }

        // Stateless / Initialize request: create a fresh MCP Server + StreamableHTTP transport
        const isInit =
          body &&
          typeof body === "object" &&
          ("method" in body
            ? (body as { method?: string }).method === "initialize"
            : Array.isArray(body) &&
              body.some((m) => m && typeof m === "object" && (m as { method?: string }).method === "initialize"));

        if (isInit) {
          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: (sid) => {
              sessions.set(sid, {
                transport,
                userId: user.userId,
                createdAt: Date.now(),
                lastSeenAt: Date.now(),
              });
            },
          });

          transport.onclose = () => {
            if (transport.sessionId) {
              sessions.delete(transport.sessionId);
            }
          };

          const mcpServer = createTwiggyMcpServer(prisma, user);
          await mcpServer.connect(transport);
          await transport.handleRequest(req, res, body);
          return;
        }

        // Stateless single-shot JSON-RPC fallback for clients that do not pass Mcp-Session-Id
        const statelessTransport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
        });
        const statelessServer = createTwiggyMcpServer(prisma, user);
        await statelessServer.connect(statelessTransport);
        res.on("close", () => {
          void statelessTransport.close();
          void statelessServer.close();
        });
        await statelessTransport.handleRequest(req, res, body);
        return;
      }

      if (req.method === "GET" || req.method === "DELETE") {
        if (!sessionId || !sessions.has(sessionId)) {
          sendJson(res, 400, {
            error: { code: "VALIDATION_ERROR", message: "Missing or invalid Mcp-Session-Id." },
          });
          return;
        }
        const entry = sessions.get(sessionId)!;
        if (entry.userId !== user.userId) {
          sendJson(res, 403, {
            error: { code: "FORBIDDEN", message: "MCP session belongs to a different user." },
          });
          return;
        }
        entry.lastSeenAt = Date.now();
        await entry.transport.handleRequest(req, res);
        return;
      }

      sendJson(res, 405, { error: { code: "VALIDATION_ERROR", message: "Method not allowed." } });
    } catch (err) {
      if (!res.headersSent) {
        if (isAppError(err)) {
          sendJson(res, err.statusCode, err.toJSON());
        } else if (err instanceof SyntaxError) {
          sendJson(res, 400, { error: { code: "VALIDATION_ERROR", message: "Invalid JSON body." } });
        } else {
          console.error("[mcp] Transport error:", err instanceof Error ? err.name : "UnknownError");
          sendJson(res, 500, {
            error: {
              code: "INTERNAL_ERROR",
              message: "An internal server error occurred.",
            },
          });
        }
      }
    }
  });

  // Periodically clean up idle sessions (>30 min)
  const cleanupTimer = setInterval(() => {
    const cutoff = Date.now() - 30 * 60 * 1000;
    for (const [sid, entry] of sessions.entries()) {
      if (entry.lastSeenAt < cutoff) {
        void entry.transport.close();
        sessions.delete(sid);
      }
    }
  }, 5 * 60 * 1000);
  cleanupTimer.unref?.();

  return {
    server,
    sessions,
    close: async () => {
      clearInterval(cleanupTimer);
      for (const entry of sessions.values()) {
        await entry.transport.close();
      }
      sessions.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

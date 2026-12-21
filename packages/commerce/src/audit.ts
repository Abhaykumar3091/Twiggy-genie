import type { PrismaClient } from "@twiggy/database";
import { isAppError } from "@twiggy/shared";

export async function recordToolAudit(
  prisma: PrismaClient,
  params: {
    userId: string | null;
    source: "api" | "mcp" | "agent" | "eval";
    toolName: string;
    args: unknown;
    resultCode: string;
    success: boolean;
    latencyMs: number;
    errorMsg?: string | null;
  }
): Promise<void> {
  try {
    await prisma.toolAuditLog.create({
      data: {
        userId: params.userId,
        source: params.source,
        toolName: params.toolName,
        args: (params.args && typeof params.args === "object" ? params.args : {}) as object,
        resultCode: params.resultCode,
        success: params.success,
        latencyMs: Math.max(0, Math.round(params.latencyMs)),
        errorMsg: params.errorMsg ?? null,
      },
    });
  } catch {
    // Audit logging must never crash a request path
  }
}

export async function withToolAudit<T>(
  prisma: PrismaClient,
  meta: {
    userId: string | null;
    source: "api" | "mcp" | "agent" | "eval";
    toolName: string;
    args: unknown;
  },
  fn: () => Promise<T>
): Promise<T> {
  const started = Date.now();
  try {
    const result = await fn();
    await recordToolAudit(prisma, {
      ...meta,
      resultCode: "OK",
      success: true,
      latencyMs: Date.now() - started,
    });
    return result;
  } catch (err) {
    const code = isAppError(err) ? err.code : "INTERNAL_ERROR";
    const msg = err instanceof Error ? err.message : String(err);
    await recordToolAudit(prisma, {
      ...meta,
      resultCode: code,
      success: false,
      latencyMs: Date.now() - started,
      errorMsg: msg.slice(0, 500),
    });
    throw err;
  }
}

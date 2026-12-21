import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { getPrisma, disconnectPrisma } from "@twiggy/database";
import { runEvaluationSuite } from "@twiggy/evaluation";

async function main() {
  const limitArg = process.argv.find((a) => a.startsWith("--limit="));
  const limit = limitArg ? Number.parseInt(limitArg.split("=")[1] ?? "40", 10) : 40;
  const deterministicFlag = process.argv.includes("--deterministic");

  const prisma = getPrisma();
  const report = await runEvaluationSuite(prisma, {
    limit,
    preferDeterministic: deterministicFlag ? true : undefined,
  });

  const outDir = resolve(process.cwd(), "eval-results");
  mkdirSync(outDir, { recursive: true });
  const outFile = resolve(outDir, "latest.json");
  writeFileSync(outFile, JSON.stringify(report, null, 2));

  console.log("=== Twiggy Genie Evaluation Summary ===");
  console.log(
    JSON.stringify(
      {
        mode: report.mode,
        model: report.model,
        evaluatedIntents: report.evaluatedIntents,
        passedIntents: report.passedIntents,
        taskSuccessRatePct: report.taskSuccessRatePct,
        constraintViolations: report.constraintViolations,
        constraintViolationRatePct: report.constraintViolationRatePct,
        confirmationAndAuthFailures: report.confirmationAndAuthFailures,
        totalToolCalls: report.totalToolCalls,
        avgToolCallsPerTask: report.avgToolCallsPerTask,
        avgToolLatencyMs: report.avgToolLatencyMs,
        p50ToolLatencyMs: report.p50ToolLatencyMs,
        p95ToolLatencyMs: report.p95ToolLatencyMs,
        avgTurnLatencyMs: report.avgTurnLatencyMs,
        totalTokens: report.totalTokens,
        totalCostUsd: report.totalCostUsd,
        costUnavailableReason: report.costUnavailableReason,
        securityProbes: report.securityProbes,
        failuresCount: report.failures.length,
        savedTo: outFile,
      },
      null,
      2
    )
  );

  if (report.failures.length > 0) {
    console.log("\nFailures:");
    for (const f of report.failures) {
      console.log(`- Intent #${f.id} ("${f.text}"): ${f.reason}`);
    }
  }

  await disconnectPrisma();
}

main().catch((err) => {
  console.error("Evaluation failed:", err);
  process.exit(1);
});

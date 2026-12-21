import "dotenv/config";
import { getPrisma, disconnectPrisma } from "@twiggy/database";
import { seedDatabaseFromDir } from "@twiggy/commerce";

async function main() {
  const prisma = getPrisma();
  const report = await seedDatabaseFromDir(prisma);
  console.log("=== Twiggy Genie Dataset Seed Report ===");
  console.log(JSON.stringify(report, null, 2));
  await disconnectPrisma();
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});

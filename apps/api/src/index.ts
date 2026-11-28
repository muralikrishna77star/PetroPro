import { buildApp } from "./app.js";
import { config } from "./config.js";
import { startBackupScheduler } from "./services/backup.js";
import { applySuperAdminRecovery } from "./services/superAdminRecovery.js";

const app = await buildApp();

if (config.superAdminRecovery) {
  const recovery = applySuperAdminRecovery(config.superAdminRecovery);
  // User ids only — the e-mail addresses stay out of the logs.
  app.log.warn(
    { promoted: recovery.promoted, alreadySuperAdmin: recovery.alreadySuperAdmin, unmatched: recovery.unmatched.length },
    "SUPER_ADMIN_RECOVERY applied — remove the secret now that it has done its job",
  );
}

try {
  await app.listen({ port: config.port, host: config.host });
  startBackupScheduler();
} catch (err) {
  app.log.error(err);
  process.exit(1);
}

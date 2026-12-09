import path from "node:path";

const apiPublicUrl = process.env.API_PUBLIC_URL ?? `http://localhost:${process.env.PORT ?? 4000}`;
const dbPath = process.env.DB_PATH ?? path.resolve(process.cwd(), "data", "petropro.db");

function pumpPhotoDirFor(db: string): string {
  const base = path.basename(db, path.extname(db));
  return path.join(path.dirname(path.resolve(db)), base === "petropro" ? "pump-photos" : `${base}-pump-photos`);
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  host: process.env.HOST ?? "0.0.0.0",
  jwtSecret: process.env.JWT_SECRET ?? "petropro-dev-secret-change-me",
  dbPath,
  // Pump meter photos (services/pumpPhotos.ts): files beside the database, on the same volume. The
  // station's own petropro.db uses pump-photos; any other database (demo.db) gets its own folder,
  // so demo photos never mix with a real station's.
  pumpPhotoDir: process.env.PUMP_PHOTO_DIR ?? pumpPhotoDirFor(dbPath),
  // Backups the daily automatic backup keeps (services/backup.ts); older ones are deleted. The
  // data volume is small, so one by default. Never below 1: the backup just taken always stays.
  backupRetention: Math.max(1, Math.floor(Number(process.env.BACKUP_RETENTION ?? 1)) || 1),
  // Where the browser lands after Google sign-in (see routes/googleAuth.ts) — the web app's own
  // origin, not the API's.
  webAppUrl: process.env.WEB_APP_URL ?? "http://localhost:3000",
  /** The station's own clock, which bills and printed receipts show. The server itself runs in UTC. */
  stationTimeZone: process.env.STATION_TIME_ZONE ?? "Asia/Kolkata",
  // Google Sign-In is entirely optional — routes/googleAuth.ts checks these are both set before
  // doing anything, so a deployment that never configures Google just doesn't offer the button.
  googleClientId: process.env.GOOGLE_CLIENT_ID ?? "",
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
  googleRedirectUri: process.env.GOOGLE_OAUTH_REDIRECT_URI ?? `${apiPublicUrl}/auth/google/callback`,
  // Staff sessions (services/sessions.ts): a short-lived access token, renewed by a refresh cookie
  // until the session has been idle this long or reached its absolute limit.
  accessTokenTtlSeconds: Number(process.env.ACCESS_TOKEN_TTL_SECONDS ?? 15 * 60),
  sessionIdleDays: Number(process.env.SESSION_IDLE_DAYS ?? 7),
  sessionAbsoluteDays: Number(process.env.SESSION_ABSOLUTE_DAYS ?? 30),
  // Technology dashboard provider checks (services/techDashboard.ts) — all optional, read-only,
  // and never sent to the browser. Blank means that check shows "Not configured".
  vercelApiToken: process.env.VERCEL_API_TOKEN ?? "",
  vercelTeamId: process.env.VERCEL_TEAM_ID ?? "",
  githubToken: process.env.GITHUB_TOKEN ?? "",
  // Break-glass: e-mails or user ids made Super Admin at startup (services/superAdminRecovery.ts).
  // Set as a Fly secret only while needed, then remove it.
  superAdminRecovery: process.env.SUPER_ADMIN_RECOVERY ?? "",
};

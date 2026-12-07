import { getMigrations } from "better-auth/db/migration";
import { auth, authPool } from "./auth.js";

async function migrate(): Promise<void> {
  console.log("Running Better Auth schema migrations into auth schema...");
  const { toBeCreated, toBeAdded, runMigrations } = await getMigrations(auth.options);
  console.log(
    `Tables to create: ${toBeCreated.length}, tables to alter: ${toBeAdded.length}`
  );
  if (toBeCreated.length > 0 || toBeAdded.length > 0) {
    await runMigrations();
  }

  console.log("Ensuring auth.session_mfa_assurance and audit constraints...");
  await authPool.query(`
    CREATE TABLE IF NOT EXISTS auth.session_mfa_assurance (
      session_id text PRIMARY KEY REFERENCES auth.session(id) ON DELETE CASCADE,
      user_id text NOT NULL REFERENCES auth."user"(id) ON DELETE CASCADE,
      verified_at timestamptz NOT NULL DEFAULT NOW(),
      method text NOT NULL CHECK (method IN ('totp'))
    );
    CREATE INDEX IF NOT EXISTS idx_session_mfa_user
      ON auth.session_mfa_assurance(user_id);
  `);

  console.log("Better Auth migrations complete.");
}

migrate()
  .catch((err) => {
    console.error("Auth migration failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await authPool.end();
  });

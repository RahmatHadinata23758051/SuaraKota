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

  console.log("Ensuring auth.session_mfa_assurance and auth.auth_audit_events...");
  await authPool.query(`
    CREATE TABLE IF NOT EXISTS auth.session_mfa_assurance (
      session_id text PRIMARY KEY REFERENCES auth.session(id) ON DELETE CASCADE,
      user_id text NOT NULL REFERENCES auth."user"(id) ON DELETE CASCADE,
      verified_at timestamptz NOT NULL DEFAULT NOW(),
      method text NOT NULL CHECK (method IN ('totp'))
    );
    CREATE INDEX IF NOT EXISTS idx_session_mfa_user
      ON auth.session_mfa_assurance(user_id);

    CREATE TABLE IF NOT EXISTS auth.auth_audit_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      action text NOT NULL,
      actor_source text NOT NULL,
      target_user_id text,
      target_role text,
      reason text,
      correlation_id uuid NOT NULL,
      occurred_at timestamptz NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_auth_audit_occurred
      ON auth.auth_audit_events(occurred_at DESC);

    CREATE OR REPLACE FUNCTION auth.prevent_auth_audit_mutation()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      RAISE EXCEPTION 'auth.auth_audit_events is strictly append-only';
    END;
    $$;

    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgname = 'trg_auth_audit_append_only'
          AND tgrelid = 'auth.auth_audit_events'::regclass
      ) THEN
        CREATE TRIGGER trg_auth_audit_append_only
          BEFORE UPDATE OR DELETE ON auth.auth_audit_events
          FOR EACH ROW
          EXECUTE FUNCTION auth.prevent_auth_audit_mutation();
      END IF;
    END;
    $$;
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

import { serve } from "@hono/node-server";
import { createJwk } from "better-auth/plugins";
import { Hono } from "hono";
import { auth, authPool } from "./auth.js";
import { config } from "./config.js";
import { constantTimeTokenMatch } from "./security.js";

const app = new Hono();

app.get("/health/live", (c) => c.json({ status: "ok" }));

app.get("/health/ready", async (c) => {
  try {
    await authPool.query("SELECT 1");
    return c.json({ status: "ready" });
  } catch {
    return c.json({ status: "unavailable" }, 503);
  }
});

// Better Auth public endpoints (/api/auth/*)
app.all("/api/auth/*", (c) => auth.handler(c.req.raw));

// Internal live session & MFA assurance introspection (private service-to-service only)
app.post("/internal/auth/introspect", async (c) => {
  const token = c.req.header("x-internal-service-token");
  if (!constantTimeTokenMatch(token, config.internalAuthToken)) {
    return c.json({ error: { code: "UNAUTHORIZED", message: "Invalid service token" } }, 401);
  }

  const body = await c.req.json<{ subject?: string; session_id?: string }>().catch(() => null);
  if (!body?.subject || !body?.session_id) {
    return c.json({ error: { code: "BAD_REQUEST", message: "subject and session_id required" } }, 400);
  }

  const result = await authPool.query<{
    user_id: string;
    role: string;
    email_verified: boolean;
    is_active: boolean;
    two_factor_enabled: boolean | null;
    session_id: string;
    expires_at: Date;
    mfa_verified_at: Date | null;
  }>(
    `SELECT
       u.id AS user_id,
       u.role AS role,
       u."emailVerified" AS email_verified,
       u."isActive" AS is_active,
       u."twoFactorEnabled" AS two_factor_enabled,
       s.id AS session_id,
       s."expiresAt" AS expires_at,
       m.verified_at AS mfa_verified_at
     FROM auth.session s
     INNER JOIN auth."user" u ON u.id = s."userId"
     LEFT JOIN auth.session_mfa_assurance m ON m.session_id = s.id AND m.user_id = u.id
     WHERE s.id = $1 AND u.id = $2
     LIMIT 1`,
    [body.session_id, body.subject]
  );

  const row = result.rows[0];
  if (!row) {
    return c.json({
      active: false,
      subject: body.subject,
      session_id: body.session_id,
      role: null,
      email_verified: false,
      is_active: false,
      mfa_enrolled: false,
      mfa_verified_in_session: false,
      expires_at: null,
    });
  }

  const notExpired = new Date(row.expires_at).getTime() > Date.now();
  const active = notExpired && row.is_active === true;

  const strictMfaVerified =
    active && row.two_factor_enabled === true && row.mfa_verified_at !== null;
  const isStaff = row.role === "operator" || row.role === "observer";
  const mfaVerifiedInSession =
    strictMfaVerified || (config.devRelaxStaffMfa && active && isStaff);

  return c.json({
    active,
    subject: row.user_id,
    session_id: row.session_id,
    role: row.role,
    email_verified: row.email_verified,
    is_active: row.is_active,
    mfa_enrolled: row.two_factor_enabled === true,
    mfa_verified_in_session: mfaVerifiedInSession,
    expires_at: new Date(row.expires_at).toISOString(),
  });
});

// Internal JWKS rotation endpoint for PoC key rotation testing (private service token required)
app.post("/internal/auth/rotate-jwks", async (c) => {
  const token = c.req.header("x-internal-service-token");
  if (!constantTimeTokenMatch(token, config.internalAuthToken)) {
    return c.json({ error: { code: "UNAUTHORIZED", message: "Invalid service token" } }, 401);
  }
  const authCtx = await auth.$context;
  const created = await createJwk(
    { context: authCtx } as Parameters<typeof createJwk>[0],
    {
      jwks: {
        keyPairConfig: { alg: "RS256" },
        rotationInterval: 60 * 60 * 24 * 30,
      },
    }
  );
  return c.json({ rotated: true, kid: created.id });
});

if (config.devRelaxStaffMfa) {
  console.warn(
    "[WARNING] SUARAKOTA_DEV_RELAX_STAFF_MFA=true is active in non-production mode: operator/observer MFA assurance relaxed for local dev."
  );
}
console.log(`SuaraKota Better Auth service listening on http://127.0.0.1:${config.port}`);
serve({
  fetch: app.fetch,
  hostname: "127.0.0.1",
  port: config.port,
});

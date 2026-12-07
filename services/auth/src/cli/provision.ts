import crypto from "node:crypto";
import { auth, authPool } from "../auth.js";
import { isAllowedAppRole, parseCliArgs } from "../security.js";

async function recordAuthAudit(params: {
  action: string;
  targetUserId: string | null;
  targetRole: string | null;
  reason?: string;
  correlationId: string;
}): Promise<void> {
  await authPool.query(
    `INSERT INTO auth.auth_audit_events (
       action, actor_source, target_user_id, target_role, reason, correlation_id
     ) VALUES ($1, 'cli_provision', $2, $3, $4, $5)`,
    [
      params.action,
      params.targetUserId,
      params.targetRole,
      params.reason ?? null,
      params.correlationId,
    ]
  );
}

async function createStaffAccount(args: Record<string, string>): Promise<void> {
  const email = args.email;
  const name = args.name;
  const phone = args.phone;
  const role = args.role;
  const password = args.password;
  const reason = args.reason ?? "cli_account_creation";

  if (!email || !name || !phone || !password || !isAllowedAppRole(role)) {
    throw new Error(
      "Usage: provision.ts --action create --email <email> --name <name> --phone <phone> --role <operator|observer|citizen> --password <min8> [--reason <text>]"
    );
  }

  const res = await auth.api.signUpEmail({
    body: {
      email,
      password,
      name,
      phone,
    },
  });

  if (!res?.user?.id) {
    throw new Error("Failed to create user via Better Auth API");
  }

  await authPool.query(
    `UPDATE auth."user"
     SET role = $1, "emailVerified" = true, "isActive" = true, "updatedAt" = NOW()
     WHERE id = $2`,
    [role, res.user.id]
  );

  const correlationId = crypto.randomUUID();
  await recordAuthAudit({
    action: "provision_create",
    targetUserId: res.user.id,
    targetRole: role,
    reason,
    correlationId,
  });

  console.log(
    JSON.stringify({
      action: "create",
      user_id: res.user.id,
      email,
      role,
      email_verified: true,
      is_active: true,
      audit_correlation: correlationId,
    })
  );
}

async function setRole(args: Record<string, string>): Promise<void> {
  const email = args.email;
  const role = args.role;
  const reason = args.reason ?? "cli_role_update";
  if (!email || !isAllowedAppRole(role)) {
    throw new Error(
      "Usage: provision.ts --action set-role --email <email> --role <citizen|operator|observer> [--reason <text>]"
    );
  }
  const updated = await authPool.query<{ id: string }>(
    `UPDATE auth."user" SET role = $1, "updatedAt" = NOW() WHERE email = $2 RETURNING id`,
    [role, email]
  );
  if (updated.rowCount === 0) throw new Error(`User not found: ${email}`);

  const correlationId = crypto.randomUUID();
  await recordAuthAudit({
    action: "provision_set_role",
    targetUserId: updated.rows[0].id,
    targetRole: role,
    reason,
    correlationId,
  });

  console.log(
    JSON.stringify({
      action: "set-role",
      user_id: updated.rows[0].id,
      email,
      role,
      audit_correlation: correlationId,
    })
  );
}

async function deactivateUser(args: Record<string, string>): Promise<void> {
  const email = args.email;
  const reason = args.reason ?? "cli_deactivation";
  if (!email) {
    throw new Error("Usage: provision.ts --action deactivate --email <email> [--reason <text>]");
  }
  const updated = await authPool.query<{ id: string; role: string }>(
    `UPDATE auth."user" SET "isActive" = false, "updatedAt" = NOW() WHERE email = $1 RETURNING id, role`,
    [email]
  );
  if (updated.rowCount === 0) throw new Error(`User not found: ${email}`);
  const userId = updated.rows[0].id;

  const delMfa = await authPool.query(
    `DELETE FROM auth.session_mfa_assurance WHERE user_id = $1`,
    [userId]
  );
  const delSessions = await authPool.query(
    `DELETE FROM auth.session WHERE "userId" = $1`,
    [userId]
  );

  const correlationId = crypto.randomUUID();
  await recordAuthAudit({
    action: "provision_deactivate",
    targetUserId: userId,
    targetRole: updated.rows[0].role,
    reason,
    correlationId,
  });

  console.log(
    JSON.stringify({
      action: "deactivate",
      user_id: userId,
      email,
      revoked_sessions: delSessions.rowCount ?? 0,
      revoked_mfa_assurances: delMfa.rowCount ?? 0,
      audit_correlation: correlationId,
    })
  );
}

async function listAccounts(): Promise<void> {
  const res = await authPool.query<{
    id: string;
    role: string;
    emailVerified: boolean;
    isActive: boolean;
    twoFactorEnabled: boolean | null;
    createdAt: Date;
  }>(
    `SELECT id, role, "emailVerified", "isActive", "twoFactorEnabled", "createdAt"
     FROM auth."user"
     ORDER BY "createdAt" DESC
     LIMIT 100`
  );
  console.log(JSON.stringify({ action: "list", count: res.rows.length, accounts: res.rows }));
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const action = args.action;
  if (action === "create") {
    await createStaffAccount(args);
  } else if (action === "set-role") {
    await setRole(args);
  } else if (action === "deactivate") {
    await deactivateUser(args);
  } else if (action === "list") {
    await listAccounts();
  } else {
    throw new Error("Unknown --action. Expected create | set-role | deactivate | list");
  }
}

main()
  .catch((err) => {
    console.error("Provision CLI error:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await authPool.end();
  });

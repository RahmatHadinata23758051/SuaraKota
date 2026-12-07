import crypto from "node:crypto";
import { auth, authPool } from "../auth.js";

type AppRole = "citizen" | "operator" | "observer";

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const val = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
      out[key] = val;
    }
  }
  return out;
}

async function createStaffAccount(args: Record<string, string>): Promise<void> {
  const email = args.email;
  const name = args.name;
  const phone = args.phone;
  const role = args.role as AppRole;
  const password = args.password;

  if (!email || !name || !phone || !password || !["operator", "observer", "citizen"].includes(role)) {
    throw new Error(
      "Usage: provision.ts --action create --email <email> --name <name> --phone <phone> --role <operator|observer|citizen> --password <min8>"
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

  console.log(
    JSON.stringify({
      action: "create",
      user_id: res.user.id,
      email,
      role,
      email_verified: true,
      is_active: true,
    })
  );
}

async function setRole(args: Record<string, string>): Promise<void> {
  const email = args.email;
  const role = args.role as AppRole;
  if (!email || !["operator", "observer", "citizen"].includes(role)) {
    throw new Error("Usage: provision.ts --action set-role --email <email> --role <citizen|operator|observer>");
  }
  const updated = await authPool.query<{ id: string }>(
    `UPDATE auth."user" SET role = $1, "updatedAt" = NOW() WHERE email = $2 RETURNING id`,
    [role, email]
  );
  if (updated.rowCount === 0) throw new Error(`User not found: ${email}`);
  console.log(JSON.stringify({ action: "set-role", user_id: updated.rows[0].id, email, role }));
}

async function deactivateUser(args: Record<string, string>): Promise<void> {
  const email = args.email;
  if (!email) {
    throw new Error("Usage: provision.ts --action deactivate --email <email>");
  }
  const updated = await authPool.query<{ id: string }>(
    `UPDATE auth."user" SET "isActive" = false, "updatedAt" = NOW() WHERE email = $1 RETURNING id`,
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

  console.log(
    JSON.stringify({
      action: "deactivate",
      user_id: userId,
      email,
      revoked_sessions: delSessions.rowCount ?? 0,
      revoked_mfa_assurances: delMfa.rowCount ?? 0,
      audit_correlation: crypto.randomUUID(),
    })
  );
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const action = args.action;
  if (action === "create") {
    await createStaffAccount(args);
  } else if (action === "set-role") {
    await setRole(args);
  } else if (action === "deactivate") {
    await deactivateUser(args);
  } else {
    throw new Error("Unknown --action. Expected create | set-role | deactivate");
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

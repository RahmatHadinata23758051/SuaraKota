import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../infra/.env") });

function requireEnv(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export const config = {
  port: Number(process.env.AUTH_PORT ?? 3001),
  databaseUrl: requireEnv("DATABASE_AUTH_URL"),
  betterAuthSecret: requireEnv("BETTER_AUTH_SECRET"),
  betterAuthUrl: requireEnv("BETTER_AUTH_URL", "http://127.0.0.1:8088"),
  internalAuthToken: requireEnv("INTERNAL_AUTH_SERVICE_TOKEN"),
  smtpHost: process.env.SMTP_HOST ?? "127.0.0.1",
  smtpPort: Number(process.env.SMTP_PORT ?? 1025),
  devRelaxStaffMfa:
    process.env.NODE_ENV !== "production" &&
    process.env.SUARAKOTA_DEV_RELAX_STAFF_MFA === "true",
};

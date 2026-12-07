import { betterAuth } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { jwt, twoFactor } from "better-auth/plugins";
import nodemailer from "nodemailer";
import { Pool } from "pg";
import { config } from "./config.js";

export const authPool = new Pool({
  connectionString: config.databaseUrl,
  max: 10,
});

const mailTransport = nodemailer.createTransport({
  host: config.smtpHost,
  port: config.smtpPort,
  secure: false,
});

export const auth = betterAuth({
  database: authPool,
  appName: "SuaraKota",
  secret: config.betterAuthSecret,
  baseURL: config.betterAuthUrl,
  basePath: "/api/auth",
  trustedOrigins: [
    config.betterAuthUrl,
    `http://127.0.0.1:${config.port}`,
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    "http://localhost:8088",
  ],
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
    minPasswordLength: 8,
  },
  emailVerification: {
    sendOnSignUp: true,
    autoSignInAfterVerification: false,
    sendVerificationEmail: async ({ user, url }) => {
      await mailTransport.sendMail({
        from: "no-reply@suarakota.local",
        to: user.email,
        subject: "Verifikasi Email SuaraKota",
        text: `Klik tautan berikut untuk memverifikasi akun Anda: ${url}`,
      });
    },
  },
  user: {
    additionalFields: {
      phone: {
        type: "string",
        required: true,
        input: true,
      },
      role: {
        type: "string",
        required: true,
        defaultValue: "citizen",
        input: false,
      },
      isActive: {
        type: "boolean",
        required: true,
        defaultValue: true,
        input: false,
      },
    },
  },
  plugins: [
    jwt({
      jwks: {
        keyPairConfig: {
          alg: "RS256",
        },
        rotationInterval: 60 * 60 * 24 * 30,
      },
      jwt: {
        issuer: "suarakota-auth",
        audience: "suarakota-core",
        expirationTime: "5m",
        definePayload: ({ user, session }) => ({
          sub: user.id,
          sid: session.id,
        }),
      },
    }),
    twoFactor({
      issuer: "SuaraKota",
      skipVerificationOnEnable: false,
    }),
  ],
  hooks: {
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path === "/two-factor/verify-totp") {
        const returned = ctx.context.returned as
          | { token?: string; user?: { id?: string } }
          | undefined;
        if (returned?.token && returned?.user?.id) {
          const res = await authPool.query<{ id: string; userId: string }>(
            `SELECT id, "userId" FROM auth.session WHERE token = $1 LIMIT 1`,
            [returned.token]
          );
          const sessionRow = res.rows[0];
          if (sessionRow) {
            await authPool.query(
              `INSERT INTO auth.session_mfa_assurance (session_id, user_id, verified_at, method)
               VALUES ($1, $2, NOW(), 'totp')
               ON CONFLICT (session_id)
               DO UPDATE SET verified_at = NOW(), method = 'totp'`,
              [sessionRow.id, sessionRow.userId]
            );
          }
        }
      }

      if (ctx.path === "/sign-out") {
        const currentSession = ctx.context.session;
        if (currentSession?.session?.id) {
          await authPool.query(
            `DELETE FROM auth.session_mfa_assurance WHERE session_id = $1`,
            [currentSession.session.id]
          );
        }
      }
    }),
  },
});

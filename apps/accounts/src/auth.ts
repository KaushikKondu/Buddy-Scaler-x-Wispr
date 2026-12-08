import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer } from "better-auth/plugins/bearer";
import { username } from "better-auth/plugins/username";
import { oneTimeToken } from "better-auth/plugins/one-time-token";
import { hash as argon2Hash, verify as argon2Verify } from "@node-rs/argon2";
import { authSchema, type Db } from "@buddy/db";
import type { AccountsConfig } from "./config.js";
import { resetPassword, verifyEmail, type Mailer } from "./mailer.js";

/** Points an email link's after-click page at `page`. */
const landOn = (link: string, page: string) => { const u = new URL(link); u.searchParams.set("callbackURL", page); return u.toString(); };

export const USERNAME_RE = /^[a-z0-9_]{3,30}$/;
const DAY = 24 * 3600;

export function createAuth(db: Db, cfg: AccountsConfig, mailer: Mailer, opts: { rateLimit?: boolean } = {}) {
  const google = cfg.GOOGLE_CLIENT_ID && cfg.GOOGLE_CLIENT_SECRET ? { clientId: cfg.GOOGLE_CLIENT_ID, clientSecret: cfg.GOOGLE_CLIENT_SECRET } : undefined;
  return betterAuth({
    appName: "Buddy",
    baseURL: cfg.ACCOUNTS_PUBLIC_URL,
    basePath: "/api/auth",
    secret: cfg.authSecret,
    database: drizzleAdapter(db, { provider: "pg", schema: authSchema }),
    telemetry: { enabled: false },
    advanced: { ipAddress: { ipAddressHeaders: ["x-buddy-client-ip"] } },
    trustedOrigins: [cfg.ACCOUNTS_PUBLIC_URL, `${cfg.APP_SCHEME}://`],
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      requireEmailVerification: true, // no session until the email is verified: the app stays on the login screen
      resetPasswordTokenExpiresIn: 3600,
      revokeSessionsOnPasswordReset: true,
      password: {
        hash: (password) => argon2Hash(password, { algorithm: 2 /* Argon2id */ }),
        verify: ({ hash, password }) => argon2Verify(hash, password),
      },
      // The link always lands on Buddy's own reset page, whatever the request asked for.
      sendResetPassword: async ({ user, url }) => { await mailer.send(resetPassword(user.email, landOn(url, `${cfg.ACCOUNTS_PUBLIC_URL}/reset-password`))); },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      expiresIn: DAY,
      sendVerificationEmail: async ({ user, url }) => { await mailer.send(verifyEmail(user.email, landOn(url, `${cfg.ACCOUNTS_PUBLIC_URL}/verified`))); },
    },
    session: { expiresIn: 30 * DAY, updateAge: DAY }, // 30-day rolling
    account: { accountLinking: { enabled: true, trustedProviders: ["google"] } },
    socialProviders: google ? { google: { ...google, scope: ["openid", "email", "profile"] } } : undefined,
    rateLimit: {
      enabled: opts.rateLimit ?? true,
      storage: "memory",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 900, max: 5 },
        "/sign-in/username": { window: 900, max: 5 },
        "/sign-up/email": { window: 3600, max: 10 },
        "/send-verification-email": { window: 3600, max: 3 },
        "/request-password-reset": { window: 3600, max: 3 },
      },
    },
    plugins: [
      username({ minUsernameLength: 3, maxUsernameLength: 30, usernameValidator: (u) => USERNAME_RE.test(u) }),
      bearer(), // the desktop app sends its session token as "Authorization: Bearer …"
      oneTimeToken({ expiresIn: 3 }), // minutes; hands a Google sign-in from the browser back to the app
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

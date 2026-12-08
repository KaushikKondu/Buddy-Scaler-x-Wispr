import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer } from "better-auth/plugins/bearer";
import { username } from "better-auth/plugins/username";
import { oneTimeToken } from "better-auth/plugins/one-time-token";
import { emailOTP } from "better-auth/plugins/email-otp";
import { hash as argon2Hash, verify as argon2Verify } from "@node-rs/argon2";
import { authSchema, type Db } from "@buddy/db";
import type { AccountsConfig } from "./config.js";
import { resetCode, verifyCode, type Mailer } from "./mailer.js";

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
      // No reset links: a forgotten password is reset in the app with an emailed code (emailOTP below).
    },
    emailVerification: {
      sendOnSignUp: true, // sends a 6-digit code (emailOTP overrides the link), typed into the app
      autoSignInAfterVerification: true, // the right code returns a session: no second login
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
        "/email-otp/send-verification-otp": { window: 3600, max: 5 },
        "/email-otp/request-password-reset": { window: 3600, max: 5 },
        "/email-otp/verify-email": { window: 900, max: 10 },
        "/email-otp/reset-password": { window: 900, max: 10 },
      },
    },
    plugins: [
      username({ minUsernameLength: 3, maxUsernameLength: 30, usernameValidator: (u) => USERNAME_RE.test(u) }),
      bearer(), // the desktop app sends its session token as "Authorization: Bearer …"
      oneTimeToken({ expiresIn: 3 }), // minutes; hands a Google sign-in from the browser back to the app
      // Email verification and password reset by 6-digit code, typed into the app (no links, no browser pages).
      // Codes are stored hashed, live 10 minutes and allow 5 tries; a new one replaces the old.
      emailOTP({
        otpLength: 6,
        expiresIn: 600,
        allowedAttempts: 5,
        storeOTP: "hashed",
        overrideDefaultEmailVerification: true,
        disableSignUp: true, // codes never create accounts: sign-up needs a username and password
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type === "email-verification") await mailer.send(verifyCode(email, otp));
          else if (type === "forget-password") await mailer.send(resetCode(email, otp));
        },
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

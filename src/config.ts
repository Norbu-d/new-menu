import { z } from "zod";

const EnvSchema = z.object({
  DATABASE_URL: z.string().url(),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
  COOKIE_SECRET: z.string().min(32, "COOKIE_SECRET must be at least 32 characters"),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().default("0.0.0.0"),
  TZ: z.literal("Asia/Thimphu"),
  /** Origin printed into table QR codes, e.g. https://menu.example.bt (no trailing slash). */
  PUBLIC_BASE_URL: z
    .string()
    .url()
    .regex(/[^/]$/, "no trailing slash")
    // It goes into every printed QR code, so it must be the site's own web address. A database URL
    // pasted here by mistake once put the database password into the QR codes.
    .refine((v) => {
      const u = new URL(v);
      return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password && u.pathname === "/" && !u.search;
    }, "must be the site's own web address, like https://menu.example.bt (no path, no login)")
    .optional(),
  /** Sink tier (Phase 8): the platform's one Telegram bot. Server-side only, never sent to a browser,
   *  never stored in the DB, never logged. Unset = Telegram forwarding unavailable. */
  TELEGRAM_BOT_TOKEN: z.preprocess(
    (v) => (v === "" ? undefined : v), // compose passes "" when unset
    z.string().regex(/^\d+:[A-Za-z0-9_-]{30,}$/, "not a bot token").optional(),
  ),
});

export type Config = z.infer<typeof EnvSchema> & { PUBLIC_BASE_URL: string };

function loadConfig(): Config {
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    // Fail fast: print which variables are wrong (names only, never values) and exit.
    const problems = parsed.error.issues
      .map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    process.stderr.write(`Invalid environment configuration:\n${problems}\n`);
    process.exit(1);
  }
  return { ...parsed.data, PUBLIC_BASE_URL: parsed.data.PUBLIC_BASE_URL ?? `http://localhost:${parsed.data.PORT}` };
}

export const config: Config = loadConfig();
export const isProd = config.NODE_ENV === "production";

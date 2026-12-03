import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { Router, type IRouter } from "express";
import { getPool } from "../lib/database.js";
import { HttpError } from "../lib/errors.js";
import {
  clearSessionCookie,
  findSessionParticipant,
  requireParticipant,
  SESSION_COOKIE,
  SESSION_MAX_AGE_MS,
  setSessionCookie,
} from "../middleware/auth.js";

const router: IRouter = Router();
const scryptAsync = promisify(scrypt);
const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,24}$/;
const DUMMY_SALT = Buffer.from("little-secret-login-check");

type ParticipantRow = {
  id: string;
  username: string;
  password_hash?: string;
};

function readCredentials(body: unknown): { username: string; password: string } {
  if (!body || typeof body !== "object") {
    throw new HttpError(400, "Enter a username and password.");
  }

  const values = body as Record<string, unknown>;
  const username = typeof values.username === "string" ? values.username.trim() : "";
  const password = typeof values.password === "string" ? values.password : "";

  if (!USERNAME_PATTERN.test(username)) {
    throw new HttpError(
      400,
      "Usernames must be 3–24 characters using letters, numbers, or underscores.",
    );
  }
  if (password.length < 6 || password.length > 128) {
    throw new HttpError(400, "Passwords must be between 6 and 128 characters.");
  }

  return { username, password };
}

async function enforceAuthRateLimit(ip: string, username: string): Promise<void> {
  const pool = getPool();
  await pool.query(
    `DELETE FROM auth_rate_limits
      WHERE window_started_at < now() - interval '1 day'`,
  );

  const buckets = [
    {
      hash: createHash("sha256").update(`ip:${ip}`).digest("hex"),
      limit: 60,
    },
    {
      hash: createHash("sha256")
        .update(`username:${username.toLowerCase()}`)
        .digest("hex"),
      limit: 20,
    },
  ];

  for (const bucket of buckets) {
    const result = await pool.query<{ attempts: number }>(
      `INSERT INTO auth_rate_limits (bucket_hash, window_started_at, attempts)
       VALUES ($1, now(), 1)
       ON CONFLICT (bucket_hash) DO UPDATE
         SET attempts = CASE
               WHEN auth_rate_limits.window_started_at <
                    now() - interval '15 minutes' THEN 1
               ELSE auth_rate_limits.attempts + 1
             END,
             window_started_at = CASE
               WHEN auth_rate_limits.window_started_at <
                    now() - interval '15 minutes' THEN now()
               ELSE auth_rate_limits.window_started_at
             END
       RETURNING attempts`,
      [bucket.hash],
    );
    if (Number(result.rows[0]?.attempts ?? 0) > bucket.limit) {
      throw new HttpError(429, "Too many sign-in attempts. Wait 15 minutes and try again.");
    }
  }
}

async function derivePassword(password: string, salt: Buffer): Promise<Buffer> {
  return (await scryptAsync(password, salt, 64)) as Buffer;
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derivePassword(password, salt);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algorithm, saltHex, hashHex] = stored.split("$");
  if (algorithm !== "scrypt" || !saltHex || !hashHex) return false;

  const salt = Buffer.from(saltHex, "hex");
  const expected = Buffer.from(hashHex, "hex");
  if (salt.length !== 16 || expected.length !== 64) return false;

  const actual = await derivePassword(password, salt);
  return timingSafeEqual(expected, actual);
}

async function createSession(
  participant: ParticipantRow,
  res: Parameters<typeof setSessionCookie>[0],
): Promise<void> {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const expiresAt = new Date(Date.now() + SESSION_MAX_AGE_MS);

  await getPool().query(
    `INSERT INTO sessions (token_hash, participant_id, expires_at)
     VALUES ($1, $2, $3)`,
    [tokenHash, participant.id, expiresAt],
  );
  setSessionCookie(res, token);
}

router.post("/auth/signup", async (req, res) => {
  const { username, password } = readCredentials(req.body);
  await enforceAuthRateLimit(req.ip || "unknown", username);
  const passwordHash = await hashPassword(password);

  try {
    const result = await getPool().query<ParticipantRow>(
      `INSERT INTO participants (id, username, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id, username`,
      [randomUUID(), username, passwordHash],
    );
    const participant = result.rows[0];
    await createSession(participant, res);
    res.status(201).json({ id: participant.id, username: participant.username });
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "23505"
    ) {
      throw new HttpError(409, "That username is already taken.");
    }
    throw error;
  }
});

router.post("/auth/login", async (req, res) => {
  const { username, password } = readCredentials(req.body);
  await enforceAuthRateLimit(req.ip || "unknown", username);
  const result = await getPool().query<ParticipantRow>(
    `SELECT id, username, password_hash
       FROM participants
      WHERE lower(username) = lower($1)
      LIMIT 1`,
    [username],
  );
  const participant = result.rows[0];

  if (!participant?.password_hash) {
    await derivePassword(password, DUMMY_SALT);
    throw new HttpError(401, "That username or password is not correct.");
  }

  const passwordMatches = await verifyPassword(password, participant.password_hash);
  if (!passwordMatches) {
    throw new HttpError(401, "That username or password is not correct.");
  }

  await createSession(participant, res);
  res.json({ id: participant.id, username: participant.username });
});

router.get("/auth/me", async (req, res) => {
  const participant = await findSessionParticipant(
    req.cookies?.[SESSION_COOKIE],
  );
  res.json({ participant });
});

router.post("/auth/logout", requireParticipant, async (req, res) => {
  const token = req.cookies?.[SESSION_COOKIE];
  if (typeof token === "string") {
    const digest = createHash("sha256").update(token).digest("hex");
    await getPool().query("DELETE FROM sessions WHERE token_hash = $1", [digest]);
  }
  clearSessionCookie(res);
  res.status(204).end();
});

export default router;

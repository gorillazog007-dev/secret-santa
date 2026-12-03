import { createHash } from "node:crypto";
import type { RequestHandler, Response } from "express";
import { getPool } from "../lib/database.js";

export const SESSION_COOKIE = "little_secret_session";
export const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export type Participant = {
  id: string;
  username: string;
};

function tokenDigest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function setSessionCookie(res: Response, token: string): void {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV !== "development",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_MS,
  });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    secure: process.env.NODE_ENV !== "development",
    sameSite: "lax",
    path: "/",
  });
}

export async function findSessionParticipant(
  token: unknown,
): Promise<Participant | null> {
  if (typeof token !== "string" || token.length < 32 || token.length > 128) {
    return null;
  }

  const result = await getPool().query<Participant>(
    `SELECT p.id, p.username
       FROM sessions s
       JOIN participants p ON p.id = s.participant_id
      WHERE s.token_hash = $1
        AND s.expires_at > now()
      LIMIT 1`,
    [tokenDigest(token)],
  );

  return result.rows[0] ?? null;
}

export const requireParticipant: RequestHandler = async (req, res, next) => {
  try {
    const participant = await findSessionParticipant(
      req.cookies?.[SESSION_COOKIE],
    );
    if (!participant) {
      return res.status(401).json({ error: "Please sign in to continue." });
    }
    res.locals.participant = participant;
    return next();
  } catch (error) {
    return next(error);
  }
};

export function currentParticipant(res: Response): Participant {
  return res.locals.participant as Participant;
}

import { Pool } from "@neondatabase/serverless";
import { HttpError } from "./errors.js";

let pool: Pool | undefined;

export function getPool(): Pool {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new HttpError(
      503,
      "The database is not connected yet. Add DATABASE_URL in Vercel, then deploy again.",
    );
  }

  if (!pool) {
    pool = new Pool({
      connectionString,
      max: 5,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 5_000,
    });
  }

  return pool;
}

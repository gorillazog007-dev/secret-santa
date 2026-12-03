import type { Request, Response } from "express";
import app from "../src/app.js";   // ← added .js

// Vercel rewrites all /api/* requests here and carries the original path in
// the __path query parameter so one function can serve the complete API.
export default function handler(req: Request, res: Response): void {
  const incomingUrl = new URL(
    req.url ?? "/",
    `https://${req.headers.host ?? "localhost"}`,
  );
  const routedPath = incomingUrl.searchParams.get("__path");

  if (routedPath !== null) {
    incomingUrl.searchParams.delete("__path");
    const originalQuery = incomingUrl.searchParams.toString();
    const endpoint = `/api/${routedPath.replace(/^\/+/, "")}`;
    req.url = originalQuery ? `${endpoint}?${originalQuery}` : endpoint;
    req.originalUrl = req.url;
  }

  app(req, res);
}
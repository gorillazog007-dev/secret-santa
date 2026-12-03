import express, { type Express } from "express";
import cookieParser from "cookie-parser";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import pinoHttp from "pino-http";
import router from "./routes/index.js";
import { logger } from "./lib/logger.js";
import { HttpError } from "./lib/errors.js";

const app: Express = express();
const frontendPath = fileURLToPath(new URL("../public/index.html", import.meta.url));

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(cookieParser());
app.use(express.json({ limit: "24kb" }));

app.use("/api", (req, _res, next) => {
  const isMutation = !["GET", "HEAD", "OPTIONS"].includes(req.method);
  const origin = req.get("origin");
  const host = req.get("x-forwarded-host")?.split(",")[0]?.trim() || req.get("host");

  if (isMutation && origin && host) {
    try {
      if (new URL(origin).host.toLowerCase() !== host.toLowerCase()) {
        throw new HttpError(403, "This request came from a different website.");
      }
    } catch (error) {
      if (error instanceof HttpError) return next(error);
      return next(new HttpError(403, "This request came from a different website."));
    }
  }

  next();
});
app.use("/api", router);

app.get(["/", "/api", "/party/:partyId", "/api/party/:partyId"], async (_req, res, next) => {
  if (process.env.VERCEL) return next();
  try {
    const html = await readFile(frontendPath, "utf8");
    res.type("html").send(
      html.replace(
        '<meta name="app-base" content="/" />',
        '<meta name="app-base" content="/api" />',
      ),
    );
  } catch (error) {
    next(error);
  }
});

app.use((_req, res) => {
  res.status(404).json({ error: "That endpoint does not exist." });
});

app.use((error: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) return next(error);

  const status = error instanceof HttpError ? error.status : 500;
  const message =
    error instanceof HttpError
      ? error.message
      : "Something went wrong. Please try again.";

  if (status >= 500) {
    req.log.error({ err: error }, "API request failed");
  }
  res.status(status).json({ error: message });
});

export default app;

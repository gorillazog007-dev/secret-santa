import { Router, type IRouter } from "express";
import authRouter from "./auth.js";
import healthRouter from "./health.js";
import partiesRouter from "./parties.js";

const router: IRouter = Router();

router.use(authRouter);
router.use(partiesRouter);
router.use(healthRouter);

export default router;

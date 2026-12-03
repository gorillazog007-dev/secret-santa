import { Router, type IRouter } from "express";
import authRouter from "./auth";
import healthRouter from "./health";
import partiesRouter from "./parties";

const router: IRouter = Router();

router.use(authRouter);
router.use(partiesRouter);
router.use(healthRouter);

export default router;

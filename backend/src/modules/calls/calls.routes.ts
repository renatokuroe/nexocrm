import { Router } from "express";
import { authenticate } from "../../middleware/auth.middleware";
import { CallsController } from "./calls.controller";

const router = Router();
const controller = new CallsController();

// API4Com webhook (legacy) must stay above authenticate
router.post("/webhook", controller.webhook);

router.use(authenticate);
router.get("/", controller.list);
router.post("/", controller.start);
// Embedded 3C Plus softphone: URL, agent state polling, hang up and qualification
router.get("/softphone", controller.softphone);
router.get("/agent-state", controller.agentState);
router.post("/hangup", controller.hangup);
router.get("/qualifications", controller.qualifications);
router.post("/qualify", controller.qualify);
router.get("/:id/recording", controller.recording);

export default router;

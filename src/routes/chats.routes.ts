import { Router } from "express";
import { adaptHandler } from "../infrastructure/express/lambda-adapter";
import {
  getChatMessages,
  sendChatMessageHttp,
} from "../modules/messaging/presentation/chat-http.controller";

const router = Router();

router.get("/:jobId/:candidateId/messages", adaptHandler(getChatMessages));
router.post("/:jobId/:candidateId/messages", adaptHandler(sendChatMessageHttp));

export default router;

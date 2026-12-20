import type { PostConfirmationTriggerHandler } from "aws-lambda";
import { registerUser } from "../application/register-user.usecase";

/** Cognito PostConfirmation trigger controller. */
export const handler: PostConfirmationTriggerHandler = async (event) => {
  await registerUser(event);
  return event;
};

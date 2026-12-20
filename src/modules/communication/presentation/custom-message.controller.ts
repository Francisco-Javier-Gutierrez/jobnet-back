import type { CustomMessageTriggerEvent, CustomMessageTriggerHandler } from "aws-lambda";
import { getEnv } from "../../../config/env";
import { buildJobNetHtmlEmail } from "../../../utils/emailTemplate";
import {
  CUSTOM_MESSAGE_TEMPLATES,
  escapeHtml,
} from "../templates/cognito/custom-message.templates";

/** Cognito CustomMessage trigger: builds branded JobNet HTML emails for auth flows. */
export const handler: CustomMessageTriggerHandler = async (
  event: CustomMessageTriggerEvent,
): Promise<CustomMessageTriggerEvent> => {
  const templateConfig = CUSTOM_MESSAGE_TEMPLATES[event.triggerSource];
  if (!templateConfig) return event;

  const attrs = event.request.userAttributes || {};
  const rawName = attrs.name || attrs.given_name || "";
  const recipientName = rawName ? escapeHtml(String(rawName).trim()) : undefined;

  const emailOptions = templateConfig.buildOptions({
    codeParameter: event.request.codeParameter,
    usernameParameter: event.request.usernameParameter ?? undefined,
    recipientName,
    appBaseUrl: getEnv().appBaseUrl,
  });

  event.response.emailSubject = templateConfig.subject;
  event.response.emailMessage = buildJobNetHtmlEmail(emailOptions);
  return event;
};

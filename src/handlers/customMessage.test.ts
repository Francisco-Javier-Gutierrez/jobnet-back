import { describe, it, expect } from "vitest";
import { CustomMessageTriggerEvent } from "aws-lambda";
import { handler } from "./customMessage";

function buildEvent(
  triggerSource: CustomMessageTriggerEvent["triggerSource"],
  overrides: Partial<CustomMessageTriggerEvent["request"]> = {},
): CustomMessageTriggerEvent {
  return {
    version: "1",
    region: "us-east-1",
    userPoolId: "us-east-1_testpool",
    userName: "user-123",
    callerContext: {
      awsSdkVersion: "aws-sdk-unknown-unknown",
      clientId: "client-123",
    },
    triggerSource,
    request: {
      userAttributes: {
        sub: "user-123",
        email: "dev@jobnet.test",
        name: "Sofía Dev",
      },
      codeParameter: "{####}",
      usernameParameter: "dev@jobnet.test",
      ...overrides,
    },
    response: {
      smsMessage: null,
      emailMessage: null,
      emailSubject: null,
    },
  };
}

describe("Cognito CustomMessage Lambda Trigger", () => {
  it.each([
    ["CustomMessage_SignUp", "JobNet · Confirma tu cuenta", "Confirma tu correo electrónico"],
    [
      "CustomMessage_ResendCode",
      "JobNet · Nuevo código de confirmación",
      "Tu nuevo código de verificación",
    ],
    [
      "CustomMessage_ForgotPassword",
      "JobNet · Restablece tu contraseña",
      "Recuperación de contraseña",
    ],
    [
      "CustomMessage_UpdateUserAttribute",
      "JobNet · Verifica tu nuevo correo electrónico",
      "Verificación de cambio de correo",
    ],
    [
      "CustomMessage_VerifyUserAttribute",
      "JobNet · Verifica tu correo electrónico",
      "Verificación de correo electrónico",
    ],
    [
      "CustomMessage_AdminCreateUser",
      "JobNet · Bienvenido a la plataforma",
      "Tu cuenta en JobNet está lista",
    ],
  ] as const)(
    "generates branded JobNet HTML email under Cognito 20KB limit for %s",
    async (triggerSource, expectedSubject, expectedTitle) => {
      const event = buildEvent(triggerSource);
      const result = (await handler(event, {} as any, () => {})) as CustomMessageTriggerEvent;

      expect(result.response.emailSubject).toBe(expectedSubject);
      expect(result.response.emailMessage).toContain("<!DOCTYPE html>");
      expect(result.response.emailMessage).toContain("logotipo.png");
      expect(result.response.emailMessage).toContain(expectedTitle);
      expect(result.response.emailMessage).toContain("Sofía Dev");
      expect(result.response.emailMessage).toContain("{####}");
      expect((result.response.emailMessage || "").length).toBeLessThan(20000);
    },
  );

  it("escapes HTML characters in recipient name", async () => {
    const event = buildEvent("CustomMessage_SignUp", {
      userAttributes: {
        sub: "user-xss",
        email: "xss@jobnet.test",
        name: '<script>alert("xss")</script>',
      },
    });
    const result = (await handler(event, {} as any, () => {})) as CustomMessageTriggerEvent;

    expect(result.response.emailMessage).not.toContain("<script>");
    expect(result.response.emailMessage).toContain("&lt;script&gt;");
  });

  it("leaves response untouched for unsupported trigger sources", async () => {
    const event = buildEvent("CustomMessage_Authentication");
    const result = (await handler(event, {} as any, () => {})) as CustomMessageTriggerEvent;

    expect(result.response.emailSubject).toBeNull();
    expect(result.response.emailMessage).toBeNull();
  });
});

import type { JobNetEmailOptions } from "../../../../utils/emailTemplate";

export interface CustomMessageTemplateInput {
  codeParameter: string;
  usernameParameter?: string;
  recipientName?: string;
  appBaseUrl: string;
}

export interface CustomMessageTemplate {
  subject: string;
  codeLabel: string;
  buildOptions: (input: CustomMessageTemplateInput) => JobNetEmailOptions;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const CUSTOM_MESSAGE_TEMPLATES: Record<string, CustomMessageTemplate> = {
  CustomMessage_SignUp: {
    subject: "JobNet · Confirma tu cuenta",
    codeLabel: "Código de confirmación",
    buildOptions: ({ codeParameter, recipientName, appBaseUrl }) => ({
      title: "Confirma tu correo electrónico",
      preheader: "Usa este código para activar tu cuenta en JobNet.",
      badgeText: "Verificación de Cuenta",
      badgeType: "info",
      recipientName,
      paragraphs: [
        "Gracias por registrarte en <strong>JobNet</strong>. Para completar tu registro y activar tu cuenta, ingresa el siguiente código de verificación en la plataforma:",
      ],
      codeBox: { label: "Código de confirmación", code: codeParameter },
      cta: { text: "Ir a JobNet", url: `${appBaseUrl}/verify-otp` },
      secondaryNotice:
        "Si no creaste una cuenta en JobNet, puedes ignorar este mensaje de forma segura.",
    }),
  },
  CustomMessage_ResendCode: {
    subject: "JobNet · Nuevo código de confirmación",
    codeLabel: "Nuevo código de confirmación",
    buildOptions: ({ codeParameter, recipientName, appBaseUrl }) => ({
      title: "Tu nuevo código de verificación",
      preheader: "Solicitaste un nuevo código para confirmar tu cuenta en JobNet.",
      badgeText: "Nuevo Código",
      badgeType: "info",
      recipientName,
      paragraphs: [
        "Generamos un nuevo código de verificación para confirmar tu cuenta en <strong>JobNet</strong>. Ingrésalo en la pantalla de verificación:",
      ],
      codeBox: { label: "Nuevo código de confirmación", code: codeParameter },
      cta: { text: "Verificar Cuenta", url: `${appBaseUrl}/verify-otp` },
      secondaryNotice:
        "Los códigos anteriores han dejado de ser válidos. Si no solicitaste este reenvío, ignora este correo.",
    }),
  },
  CustomMessage_ForgotPassword: {
    subject: "JobNet · Restablece tu contraseña",
    codeLabel: "Código de recuperación",
    buildOptions: ({ codeParameter, recipientName, appBaseUrl }) => ({
      title: "Recuperación de contraseña",
      preheader: "Usa este código para restablecer tu contraseña en JobNet.",
      badgeText: "Seguridad",
      badgeType: "warning",
      recipientName,
      paragraphs: [
        "Recibimos una solicitud para restablecer la contraseña de tu cuenta en <strong>JobNet</strong>. Ingresa el siguiente código en el formulario de recuperación:",
      ],
      codeBox: { label: "Código de recuperación", code: codeParameter },
      cta: { text: "Restablecer Contraseña", url: `${appBaseUrl}/reset-password` },
      secondaryNotice:
        "Si no solicitaste restablecer tu contraseña, ignora este mensaje y tu clave actual permanecerá sin cambios.",
    }),
  },
  CustomMessage_UpdateUserAttribute: {
    subject: "JobNet · Verifica tu nuevo correo electrónico",
    codeLabel: "Código de verificación",
    buildOptions: ({ codeParameter, recipientName }) => ({
      title: "Verificación de cambio de correo",
      preheader: "Confirma la actualización de tu correo electrónico en JobNet.",
      badgeText: "Actualización de Perfil",
      badgeType: "info",
      recipientName,
      paragraphs: [
        "Solicitaste actualizar tu dirección de correo electrónico en <strong>JobNet</strong>. Ingresa este código para confirmar el cambio:",
      ],
      codeBox: { label: "Código de verificación", code: codeParameter },
      secondaryNotice: "Si no solicitaste actualizar tu correo electrónico, ignora este mensaje.",
    }),
  },
  CustomMessage_VerifyUserAttribute: {
    subject: "JobNet · Verifica tu correo electrónico",
    codeLabel: "Código de verificación",
    buildOptions: ({ codeParameter, recipientName }) => ({
      title: "Verificación de correo electrónico",
      preheader: "Confirma tu dirección de correo electrónico en JobNet.",
      badgeText: "Verificación",
      badgeType: "info",
      recipientName,
      paragraphs: [
        "Para verificar tu dirección de correo electrónico en <strong>JobNet</strong>, ingresa el siguiente código:",
      ],
      codeBox: { label: "Código de verificación", code: codeParameter },
      secondaryNotice: "Si no solicitaste esta verificación, puedes ignorar este correo.",
    }),
  },
  CustomMessage_AdminCreateUser: {
    subject: "JobNet · Bienvenido a la plataforma",
    codeLabel: "Contraseña temporal",
    buildOptions: ({ codeParameter, usernameParameter, recipientName, appBaseUrl }) => ({
      title: "Tu cuenta en JobNet está lista",
      preheader: "Credenciales temporales de acceso a JobNet.",
      badgeText: "Acceso Inicial",
      badgeType: "success",
      recipientName,
      paragraphs: [
        "Se ha creado tu cuenta en <strong>JobNet</strong>. Utiliza tus credenciales temporales para iniciar sesión por primera vez:",
      ],
      codeBox: { label: "Contraseña temporal", code: codeParameter },
      details: usernameParameter
        ? [{ label: "Usuario", value: escapeHtml(usernameParameter) }]
        : [],
      cta: { text: "Iniciar Sesión", url: `${appBaseUrl}/login` },
      secondaryNotice:
        "Por tu seguridad, deberás cambiar tu contraseña temporal en tu primer inicio de sesión.",
    }),
  },
};

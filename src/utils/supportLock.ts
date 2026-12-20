export const CLOSED_SUPPORT_STATUSES = [
  "RESUELTO",
  "CERRADO",
  "RECHAZADO",
  "APROBADO",
  "BLOQUEADO",
] as const;

export interface SupportConversationLockState {
  locked: boolean;
  reason: string | null;
}

export function isSupportTicketClosedStatus(status?: string | null): boolean {
  const normalized = String(status || "")
    .trim()
    .toUpperCase();
  return (CLOSED_SUPPORT_STATUSES as readonly string[]).includes(normalized);
}

export function getSupportConversationLock(
  ticket:
    | {
        status?: string | null;
        chatBlocked?: boolean | null;
      }
    | null
    | undefined,
): SupportConversationLockState {
  if (!ticket) return { locked: false, reason: null };

  if (ticket.chatBlocked === true) {
    return {
      locked: true,
      reason:
        "Forbidden: La conversación de este ticket ha sido bloqueada por moderación y es de solo lectura.",
    };
  }

  if (isSupportTicketClosedStatus(ticket.status)) {
    return {
      locked: true,
      reason: "Forbidden: El ticket de soporte ha sido cerrado y el chat es de solo lectura.",
    };
  }

  return { locked: false, reason: null };
}

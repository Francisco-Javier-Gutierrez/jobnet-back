/**
 * LEGACY FACADE: support ticket handlers now live in
 * `src/modules/messaging/presentation/support.controller.ts`.
 */
export {
  createSupportTicket,
  getMySupportTickets,
  getAllSupportTickets,
  getSupportTicketMessages,
  sendSupportTicketMessage,
  claimSupportTicket,
  blockSupportTicket,
  resolveSupportTicket,
} from "../../modules/messaging/presentation/support.controller";

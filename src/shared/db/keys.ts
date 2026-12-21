/**
 * Single source of truth for Single Table Design (STD) key construction.
 * No other module should concatenate entity prefixes manually.
 *
 * NOTE: Some builders still expose legacy shapes (e.g. JOB#<id> applications) that are
 * migrated to canonical VACANCY# keys in F2/F5; both are centralized here so the
 * migration touches a single file.
 */

export const Prefix = {
  USER: "USER",
  VACANCY: "VACANCY",
  JOB: "JOB",
  CHAT: "CHAT",
  POST: "POST",
  CATALOG: "CATALOG",
  INCIDENT: "INCIDENT",
  SUPPORT: "SUPPORT",
  APPEAL_CHAT: "APPEAL_CHAT",
  AUDIT: "AUDIT",
  SUSPENSION: "SUSPENSION",
  VACANCY_SUSPENSION: "VACANCY_SUSPENSION",
  VERIFICATION: "VERIFICATION",
  VERIFICATION_REQUEST: "VERIFICATION_REQUEST",
  BLOCKED_DOMAIN: "BLOCKED_DOMAIN",
  CONFIG: "CONFIG",
  WS_CONNECTION: "WS_CONNECTION",
  ROLE: "ROLE",
  PROFILE_INDEX: "PROFILE",
  VACANCIES_INDEX: "VACANCIES",
  BOOKMARK: "BOOKMARK",
  POSTS_INDEX: "POSTS",
  SUPPORT_TICKETS_INDEX: "SUPPORT_TICKETS",
  CATALOG_INDEX: "CATALOG",
  INCIDENTS_INDEX: "INCIDENTS",
  AUDIT_LOGS_INDEX: "AUDIT_LOGS",
  VERIFICATIONS_INDEX: "VERIFICATIONS",
  PUSH_SUBSCRIBERS_INDEX: "PUSH_SUBSCRIBERS",
  BLOCKED_DOMAINS_INDEX: "BLOCKED_DOMAINS",
  SUGGESTION: "SUGGESTION",
  SUGGESTIONS_INDEX: "SUGGESTIONS",
  UPLOAD_ACCESS: "UPLOAD_ACCESS",
  TERMS_BROADCAST: "TERMS_BROADCAST",
  TERMS_BROADCASTS_INDEX: "TERMS_BROADCASTS",
} as const;

export type KeyPair = { PK: string; SK: string };

/** Sort-key prefix for WebSocket connection records (`WS_CONNECTION#<connectionId>`). */
export const WS_CONNECTION_SK_PREFIX = `${Prefix.WS_CONNECTION}#`;

/** Rejects empty segments and STD delimiter injection ('#') in IDs. */
export function assertKeySegment(value: string, label: string): string {
  if (!value || value.trim().length === 0) {
    throw new Error(`Invalid ${label}: empty key segment`);
  }
  if (value.includes("#")) {
    throw new Error(`Invalid ${label}: '#' delimiter is not allowed`);
  }
  return value;
}

export const pk = (prefix: string, id: string): string =>
  `${prefix}#${assertKeySegment(id, `${prefix} id`)}`;

export const sk = (prefix: string, value?: string): string =>
  value === undefined ? prefix : `${prefix}#${assertKeySegment(value, `${prefix} sort value`)}`;

export const Keys = {
  // Identity
  user: (userId: string): { PK: string } => ({ PK: pk(Prefix.USER, userId) }),
  profile: (userId: string): KeyPair => ({ PK: pk(Prefix.USER, userId), SK: "PROFILE" }),
  profileRoleIndex: (role: string, status: string): { GSI1PK: string; GSI1SK: string } => ({
    GSI1PK: Prefix.PROFILE_INDEX,
    GSI1SK: `ROLE#${assertKeySegment(role, "role")}#STATUS#${assertKeySegment(status, "status")}`,
  }),
  notification: (userId: string, createdAt: string, notificationId: string): KeyPair => ({
    PK: pk(Prefix.USER, userId),
    SK: `NOTIFICATION#${assertKeySegment(createdAt, "createdAt")}#${assertKeySegment(notificationId, "notificationId")}`,
  }),
  pushSubscription: (userId: string, endpointHash: string): KeyPair => ({
    PK: pk(Prefix.USER, userId),
    SK: `PUSH_SUB#${assertKeySegment(endpointHash, "endpointHash")}`,
  }),

  // WebSocket connections
  wsConnection: (connectionId: string): KeyPair => ({
    PK: pk(Prefix.WS_CONNECTION, connectionId),
    SK: "METADATA",
  }),
  userWsConnection: (userId: string, connectionId: string): KeyPair => ({
    PK: pk(Prefix.USER, userId),
    SK: `WS_CONNECTION#${assertKeySegment(connectionId, "connectionId")}`,
  }),
  moderatorGroupPk: (): string => "ROLE#MODERATOR",
  moderatorWsConnection: (connectionId: string): KeyPair => ({
    PK: "ROLE#MODERATOR",
    SK: `WS_CONNECTION#${assertKeySegment(connectionId, "connectionId")}`,
  }),

  // Vacancies
  vacancy: (jobId: string): KeyPair => ({ PK: pk(Prefix.VACANCY, jobId), SK: "METADATA" }),
  /** Legacy metadata key for old `JOB#<id>` vacancy records (read-only compatibility during migration). */
  legacyJobMetadata: (jobId: string): KeyPair => ({ PK: pk(Prefix.JOB, jobId), SK: "METADATA" }),
  vacancyIndex: (createdAt: string): { GSI1PK: string; GSI1SK: string } => ({
    GSI1PK: Prefix.VACANCIES_INDEX,
    GSI1SK: assertKeySegment(createdAt, "createdAt"),
  }),
  vacancyLike: (jobId: string, userId: string): KeyPair => ({
    PK: pk(Prefix.VACANCY, jobId),
    SK: `LIKE#${assertKeySegment(userId, "userId")}`,
  }),
  vacancyBookmark: (
    jobId: string,
    userId: string,
  ): KeyPair & { GSI1PK: string; GSI1SK: string } => ({
    PK: pk(Prefix.VACANCY, jobId),
    SK: `BOOKMARK#${assertKeySegment(userId, "userId")}`,
    GSI1PK: `BOOKMARK#${assertKeySegment(userId, "userId")}`,
    GSI1SK: pk(Prefix.VACANCY, jobId),
  }),
  vacancyComment: (jobId: string, createdAt: string, commentId?: string): KeyPair => ({
    PK: pk(Prefix.VACANCY, jobId),
    SK: commentId
      ? `COMMENT#${assertKeySegment(createdAt, "createdAt")}#${assertKeySegment(commentId, "commentId")}`
      : `COMMENT#${assertKeySegment(createdAt, "createdAt")}`,
  }),

  // Applications (legacy JOB# copy + candidate mirror; canonical target is VACANCY# with GSI)
  applicationByJob: (jobId: string, candidateId: string): KeyPair => ({
    PK: pk(Prefix.VACANCY, jobId),
    SK: `APP#${assertKeySegment(candidateId, "candidateId")}`,
  }),
  legacyApplicationByJob: (jobId: string, candidateId: string): KeyPair => ({
    PK: pk(Prefix.JOB, jobId),
    SK: `APP#${assertKeySegment(candidateId, "candidateId")}`,
  }),
  applicationByCandidate: (candidateId: string, jobId: string): KeyPair => ({
    PK: pk(Prefix.USER, candidateId),
    SK: `APP#${assertKeySegment(jobId, "jobId")}`,
  }),
  aiRanking: (jobId: string): KeyPair => ({ PK: pk(Prefix.VACANCY, jobId), SK: "AI_RANKING" }),
  vacancyAiCooldown: (jobId: string): KeyPair => ({
    PK: pk(Prefix.VACANCY, jobId),
    SK: "AI_COOLDOWN",
  }),
  userAiCooldown: (userId: string): KeyPair => ({ PK: pk(Prefix.USER, userId), SK: "AI_COOLDOWN" }),

  // Messaging
  chatRoomPk: (jobId: string, candidateId: string): string =>
    `CHAT#${assertKeySegment(jobId, "jobId")}#${assertKeySegment(candidateId, "candidateId")}`,
  chatMessage: (
    jobId: string,
    candidateId: string,
    createdAt: string,
    messageId: string,
  ): KeyPair => ({
    PK: Keys.chatRoomPk(jobId, candidateId),
    SK: `MSG#${assertKeySegment(createdAt, "createdAt")}#${assertKeySegment(messageId, "messageId")}`,
  }),
  appealThreadPk: (appealId: string): string => pk(Prefix.APPEAL_CHAT, appealId),
  appealMessage: (appealId: string, createdAt: string, messageId: string): KeyPair => ({
    PK: pk(Prefix.APPEAL_CHAT, appealId),
    SK: `MSG#${assertKeySegment(createdAt, "createdAt")}#${assertKeySegment(messageId, "messageId")}`,
  }),
  supportTicket: (ticketId: string): KeyPair => ({
    PK: pk(Prefix.SUPPORT, ticketId),
    SK: "METADATA",
  }),
  supportMessage: (ticketId: string, createdAt: string, messageId: string): KeyPair => ({
    PK: pk(Prefix.SUPPORT, ticketId),
    SK: `MSG#${assertKeySegment(createdAt, "createdAt")}#${assertKeySegment(messageId, "messageId")}`,
  }),

  // Social
  post: (postId: string): KeyPair => ({ PK: pk(Prefix.POST, postId), SK: "METADATA" }),
  postIndex: (authorUuid: string, postId: string): { GSI1PK: string; GSI1SK: string } => ({
    GSI1PK: `${Prefix.POSTS_INDEX}#${assertKeySegment(authorUuid, "authorUuid")}`,
    GSI1SK: pk(Prefix.POST, postId),
  }),
  postLike: (postId: string, userId: string): KeyPair => ({
    PK: pk(Prefix.POST, postId),
    SK: `LIKE#${assertKeySegment(userId, "userId")}`,
  }),
  postBookmark: (postId: string, userId: string): KeyPair & { GSI1PK: string; GSI1SK: string } => ({
    PK: pk(Prefix.POST, postId),
    SK: `BOOKMARK#${assertKeySegment(userId, "userId")}`,
    GSI1PK: `BOOKMARK#${assertKeySegment(userId, "userId")}`,
    GSI1SK: pk(Prefix.POST, postId),
  }),
  postComment: (postId: string, createdAt: string, commentId?: string): KeyPair => ({
    PK: pk(Prefix.POST, postId),
    SK: commentId
      ? `COMMENT#${assertKeySegment(createdAt, "createdAt")}#${assertKeySegment(commentId, "commentId")}`
      : `COMMENT#${assertKeySegment(createdAt, "createdAt")}`,
  }),

  // Catalog / moderation / admin
  catalogItem: (itemId: string): KeyPair => ({ PK: pk(Prefix.CATALOG, itemId), SK: "CATALOG" }),
  catalogIndex: (category: string): { GSI1PK: string; GSI1SK: string } => ({
    GSI1PK: Prefix.CATALOG_INDEX,
    GSI1SK: `CATEGORY#${assertKeySegment(category, "category")}`,
  }),
  skillSuggestion: (
    category: "Habilidad" | "Sector",
    suggestionId: string,
  ): KeyPair & { GSI1PK: string; GSI1SK: string } => ({
    PK: pk(`${Prefix.SUGGESTION}#${category === "Sector" ? "SECTOR" : "SKILL"}`, suggestionId),
    SK: "METADATA",
    GSI1PK: Prefix.SUGGESTIONS_INDEX,
    GSI1SK: `${assertKeySegment(category, "category")}#${assertKeySegment(suggestionId, "suggestionId")}`,
  }),
  incident: (incidentId: string): KeyPair => ({
    PK: pk(Prefix.INCIDENT, incidentId),
    SK: "METADATA",
  }),
  incidentIndex: (status: string, createdAt: string): { GSI1PK: string; GSI1SK: string } => ({
    GSI1PK: Prefix.INCIDENTS_INDEX,
    GSI1SK: `STATUS#${assertKeySegment(status, "status")}#${assertKeySegment(createdAt, "createdAt")}`,
  }),
  auditLog: (auditId: string): KeyPair => ({ PK: pk(Prefix.AUDIT, auditId), SK: "METADATA" }),
  auditLogIndex: (timestamp: string): { GSI1PK: string; GSI1SK: string } => ({
    GSI1PK: Prefix.AUDIT_LOGS_INDEX,
    GSI1SK: assertKeySegment(timestamp, "timestamp"),
  }),
  suspension: (companyId: string): KeyPair => ({
    PK: pk(Prefix.SUSPENSION, companyId),
    SK: "GRACE_PERIOD",
  }),
  vacancySuspension: (jobId: string): KeyPair => ({
    PK: pk(Prefix.VACANCY_SUSPENSION, jobId),
    SK: "GRACE_PERIOD",
  }),
  verification: (companyId: string): KeyPair => ({
    PK: pk(Prefix.VERIFICATION, companyId),
    SK: "METADATA",
  }),
  /** Legacy appeal/verification request record (read-only compatibility during migration). */
  legacyVerificationRequest: (appealId: string): KeyPair => ({
    PK: pk(Prefix.VERIFICATION_REQUEST, appealId),
    SK: "METADATA",
  }),
  verificationIndex: (status: string, createdAt: string): { GSI1PK: string; GSI1SK: string } => ({
    GSI1PK: Prefix.VERIFICATIONS_INDEX,
    GSI1SK: `STATUS#${assertKeySegment(status, "status")}#${assertKeySegment(createdAt, "createdAt")}`,
  }),
  supportTicketIndex: (status: string, createdAt: string): { GSI1PK: string; GSI1SK: string } => ({
    GSI1PK: Prefix.SUPPORT_TICKETS_INDEX,
    GSI1SK: `STATUS#${assertKeySegment(status, "status")}#DATE#${assertKeySegment(createdAt, "createdAt")}`,
  }),
  blockedDomain: (domain: string): KeyPair => ({
    PK: pk(Prefix.BLOCKED_DOMAIN, domain),
    SK: "METADATA",
  }),
  termsCurrent: (): KeyPair => ({ PK: "CONFIG#TERMS", SK: "CURRENT" }),
  termsVersion: (versionTimestamp: string): KeyPair => ({
    PK: "CONFIG#TERMS",
    SK: `VERSION#${assertKeySegment(versionTimestamp, "versionTimestamp")}`,
  }),
  termsBroadcast: (
    version: string,
  ): KeyPair & { GSI1PK: string; GSI1SK: string } => ({
    PK: pk(Prefix.TERMS_BROADCAST, version),
    SK: "METADATA",
    GSI1PK: Prefix.TERMS_BROADCASTS_INDEX,
    GSI1SK: assertKeySegment(version, "version"),
  }),
  uploadAccess: (uploadKey: string, userId: string): KeyPair => ({
    PK: pk(Prefix.UPLOAD_ACCESS, uploadKey),
    SK: pk(Prefix.USER, userId),
  }),
} as const;

/** Returns true when a PK starts with `${prefix}#`. */
export function hasPkPrefix(pkValue: string, prefix: string): boolean {
  return pkValue.startsWith(`${prefix}#`);
}

/** Extracts the entity ID from a PK built with `pk(prefix, id)`. */
export function extractIdFromPk(pkValue: string, prefix: string): string {
  const expected = `${prefix}#`;
  return pkValue.startsWith(expected) ? pkValue.slice(expected.length) : "";
}

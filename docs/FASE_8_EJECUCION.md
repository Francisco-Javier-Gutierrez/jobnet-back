# Fase 8 — Moderación, Administración, Triggers e IA (ejecución)

> Fecha: 2026-12-20 · Estado: **Triggers, Admin, Moderación, Disputas/Incidencias, Analítica e IA consolidados en módulos**. `typecheck`, `lint` y `build` verdes; **65 archivos de test / 734 tests pasando** (contrato HTTP y tests de caracterización preservados).

## Archivos nuevos / migrados

| Archivo                                                                                                                                                                                  | Rol                                                                                                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/modules/communication/templates/cognito/custom-message.templates.ts` + `presentation/custom-message.controller.ts`                                                                  | Plantillas puras de CustomMessage con `escapeHtml` y `appBaseUrl` inyectado; trigger tipado.                                                                                           |
| `src/modules/identity/application/register-user.usecase.ts` + `presentation/post-confirmation.controller.ts`                                                                             | Perfil de registro Cognito (roles, aspirantes, Google, organización auto-verificada, bloqueo RF-74); usa `Keys.profile`/`profileRoleIndex` y logger.                                   |
| `src/infrastructure/lambda/ws-router.ts` + `suspension-expiry.ts`                                                                                                                        | Router WebSocket tipado con switch exhaustivo y entrypoint `DynamoDBStreamEvent`.                                                                                                      |
| `src/modules/moderation/presentation/{appeals-admin,governance,verifications,skills,suspensions,incidents,disputes}.controller.ts`                                                       | Moderación migrada a módulos estrictos: apelaciones, auditoría/dominios/concurrencia, verificaciones, sugerencias de skills, suspensiones (HTTP + TTL stream), incidencias y disputas. |
| `src/modules/moderation/application/dispute-baselines.ts`                                                                                                                                | Evidencia baseline de disputas extraída del handler (se conserva el fallback que esperan los tests).                                                                                   |
| `src/modules/admin/application/{terms.service,analytics.service}.ts` + `presentation/{terms,analytics}.controller.ts`                                                                    | Términos (publicación/sync/histórico/notificaciones) y analítica admin (KPIs, regiones, skills, modalidades, verificaciones, aplicaciones, anomalías).                                 |
| `src/modules/ai/domain/{ai,moderation,ranking}.ts` + `infrastructure/{ai-config,deepseek.provider,gemini.provider,providers}.ts` + `application/{moderation.service,ranking.service}.ts` | IA consolidada: contrato `AiProvider`, providers DeepSeek/Gemini con Zod, fallback transparente, prompts/formato de ranking, `ModerationService` (pre-AI → IA texto → S3 media).       |
| `src/config/env.ts`                                                                                                                                                                      | `getFreshEnv()`, `getOptionalDynamoDbTable()` y `getFreshAiEnv()`/`mapAiEnv` para configuración IA/triggers.                                                                           |

## Fachadas legacy (mismos exports)

- `handlers/customMessage.ts`, `handlers/postConfirmation.ts`, `handlers/moderator/{appeals,governance,verifications,skills,suspensions,incidents,disputes}.ts`, `handlers/admin/{terms,analytics}.ts`, `lambdaWs.ts`, `lambdaSuspensionExpiry.ts`.
- `utils/{aiConfig,deepseekService,aiModeration}.ts` delegan en `modules/ai/**`; `geminiModeration.ts` re-exporta `aiModeration`.
- `routes/{admin,misc,moderator}.routes.ts` importan directamente los controllers de módulo donde aplica.

## Otros cambios

- `moderator/common.ts`: `saveAuditLog`/`blockCorporateDomain` escriben `GSI1PK` (`AUDIT_LOGS`/`BLOCKED_DOMAINS`); `broadcastAppealResolved`/`broadcastSupportEvent` delegan en `WebSocketBroadcaster` (sin `ApiGatewayManagementApiClient` fuera de `src/infrastructure/aws`); `getEndpoint` delega en `resolveWsEndpoint`.
- `moderatorNotifier.ts`: sin fallback `Scan`, `Math.random` reemplazado por `newId()`.
- `keys.ts`: nuevos `Prefix`/builders (`PUSH_SUBSCRIBERS_INDEX`, `BLOCKED_DOMAINS_INDEX`, `SUGGESTION(S)`, `Keys.skillSuggestion`, `Keys.legacyVerificationRequest`).
- Tests añadidos: `tests/unit/ai-domain.test.ts` (2).

## Deuda residual

1. **`handlers/moderator/common.ts`**: aún concentra `saveAuditLog`, `blockCorporateDomain`, `syncCompanyIncidents`, `executeOrgSuspensionInitiation`, `sendEmailToCompany` y helpers de disputas; pendiente extraer servicios dedicados (`AuditService`, `BlockedDomainService`, `IncidentSyncService`, `SuspensionService`, `EmailService`) y eliminar `any`/`console.*` legacy.
2. **Scans heredados**: `incidents` conserva `Scan` temporal (caracterización con `queueScan` y conteo RF-72 mockeado secuencialmente); `analytics.service` conserva Scans legacy de aplicaciones/incidentes y fallback Scan local de vacantes/organizaciones; `disputes` conserva el fallback baseline de mensajes cuando DynamoDB está vacío.
3. **Históricos sin GSI**: auditoría, dominios bloqueados y sugerencias antiguas requieren backfill de `GSI1PK` (`AUDIT_LOGS`, `BLOCKED_DOMAINS`, `SUGGESTIONS`); los registros nuevos ya lo escriben.
4. **`syncPublishedTerms`** sigue exportado desde términos; moverlo a un job/entrypoint dedicado.
5. **IA**: `utils/preAiFilter.ts` y `utils/s3ModerationHelper.ts` siguen legacy (consumidos por `ModerationService`); el `ModerationService` aún no está cableado en los controllers existentes (siguen usando fachadas para preservar contrato).
6. **`moderatorNotifier.ts`** pendiente migrar a `NotificationService` y módulo estricto.
7. **Triggers**: `postConfirmation` conserva el comportamiento legacy de omitir guardado si falta `DYNAMODB_TABLE` por contrato de tests.

## Verificación

- `npm run typecheck`, `npm run lint`, `npm run build`: OK.
- `npm test`: 65 archivos / 734 tests passed.
- Archivos nuevos/modificados formateados con Prettier.

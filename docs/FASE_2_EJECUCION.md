# Fase 2 — Modelo de dominio, mappers, repositorios y migración (ejecución)

> Fecha: 2026-12-19 · Estado: **Capa de dominio/infraestructura creada y testeada**. `typecheck`, `lint` y `build` verdes; **60 archivos de test / 699 tests pasando** (675 previos + 24 de repositorios).

## 1. Base de repositorios

- `src/shared/db/repository.ts`: `DynamoRepository` con `get`, `put`, `putIfAbsent` (`attribute_not_exists(PK)`), `update` (`ReturnValues: ALL_NEW`, condiciones opcionales), `delete`, `queryPage` y `queryAll` (con `queryAllPages` y límite de páginas). Inyección de dependencias vía `RepositoryDeps { client, tableName }`.
- `src/infrastructure/aws/dynamo.client.ts`: `getRepositoryDeps()` (cliente singleton + tabla validada por `getEnv()`).
- `src/shared/db/keys.ts`: nuevos builders/índices para el modelo canónico: `legacyJobMetadata`, `moderatorGroupPk`, `WS_CONNECTION_SK_PREFIX`, `hasPkPrefix`, `incidentIndex`, `auditLogIndex`, `verificationIndex`, `supportTicketIndex`, y `Prefix.*_INDEX` (`INCIDENTS_INDEX`, `AUDIT_LOGS_INDEX`, `VERIFICATIONS_INDEX`).

## 2. Módulos creados (F2)

| Módulo          | Dominio (`domain/`)                                                                                                                 | Mapper (`infrastructure/`)                                                                     | Repositorios (`infrastructure/`)                                                                                                                                                                                           |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `identity`      | `user-profile.ts` (`AccountStatus`, `VerificationStatus`, `UserProfile`)                                                            | `user-profile.mapper.ts` (tolera `tipoUsuario`, `estadoCuenta`, `nombre*`, `fotoPerfil`, etc.) | `UserRepository` (get/save/createIfAbsent/update/listByRole/listAll)                                                                                                                                                       |
| `jobs`          | `vacancy.ts` (`VacancyStatus`, `VacancyModality`, `Vacancy`)                                                                        | `vacancy.mapper.ts` (normaliza estado/modalidad, lee alias ES/EN, escribe canónico + GSI1)     | `VacancyRepository` (lectura canónica con fallback `JOB#`, save/create/updateFields/softDelete/listByIndexPage)                                                                                                            |
| `applications`  | `application.ts` (`ApplicationStatus`, `APPLICATION_STATUSES`, `Application`, `CooldownStatus`)                                     | `application.mapper.ts` (vista empleador canónica, legacy y espejo candidato)                  | `ApplicationRepository` (dual-read `VACANCY#`/`JOB#`, create con `putIfAbsent` + espejo, listByJob/listByCandidate, updateStatus en ambas vistas, putLegacyMirror), `CooldownRepository` (job/user TTL, expiración lógica) |
| `social`        | `social.ts` (`InteractionTargetType`, `Post`, `Comment`, `TargetInteractions`)                                                      | `post.mapper.ts`                                                                               | `PostRepository` (save/get/update/deleteById/listByAuthor GSI), `InteractionRepository` genérico para `POST`/`VACANCY` (likes, bookmarks con GSI, comentarios, soft-delete, listado por partición)                         |
| `notifications` | `notification.ts` (`Notification`, `CreateNotificationInput`, `PushSubscription`)                                                   | `notification.mapper.ts` (`targetUrl`→`url`, metadata extra)                                   | `NotificationRepository` (create con `newId()`/`nowIso()`, listByUser, markRead, markAllRead, deleteOne, deleteAll), `PushSubscriptionRepository` (hash SHA-256, save/list/remove)                                         |
| `catalog`       | `catalog-item.ts`                                                                                                                   | inline en repositorio (`fromCatalogItem`/`toCatalogItem`)                                      | `CatalogRepository` (get/save/deleteById/listAll/listByCategory/existsByName)                                                                                                                                              |
| `moderation`    | `moderation.ts` (`IncidentStatus`, `Incident`, `AuditEntry`, `BlockedDomainRecord`, `SuspensionGraceRecord`, `VerificationRequest`) | `moderation.mapper.ts` (tolera `estatus`, `fechaCreacion`, `infraccion`; escribe GSI)          | `IncidentRepository` (create/get/save/updateIncident/listByStatus GSI), `AuditRepository` (save con `newId`, listRecent GSI), `BlockedDomainRepository`, `SuspensionRepository`, `VerificationRepository`                  |
| `messaging`     | `messaging.ts` (`ChatMessage`, `AppealMessage`, `SupportTicket`, `SupportMessage`, `SupportTicketStatus`, `WsConnection`)           | `messaging.mapper.ts`                                                                          | `ChatRepository` (chat y apelación, `putIfAbsent` idempotente), `SupportRepository` (ticket, mensajes, update, listByStatus GSI), `WsConnectionRepository` (conexiones usuario/moderador, lookup y limpieza)               |
| `admin`         | `terms.ts` (`TermsVersion`)                                                                                                         | `terms.repository.ts` (mappers incluidos)                                                      | `TermsRepository` (getCurrent, saveVersion actual+histórico, listHistory)                                                                                                                                                  |

## 3. Tests añadidos (`tests/repository/`, +24 tests)

- `identity-jobs.test.ts`: mapeo legacy→canónico, escritura canónica + GSI, CRUD perfil, unicidad, listados por rol/estado; vacantes: normalización estado/modalidad, aliases ES, fallback `JOB#`, update, soft-delete y paginación de índice.
- `applications-social.test.ts`: creación canónica + espejo candidato, duplicado 409, lectura legacy `JOB#`, listados, `updateStatus` en ambas vistas; cooldowns TTL/expiración; posts con GSI; interacciones genéricas POST/VACANCY (like/bookmark/comment/soft-delete).
- `notifications-moderation.test.ts`: normalización `targetUrl`, create/list/markRead/markAllRead/delete; suscripciones push; catálogo (duplicados, categorías, delete); incidencias canónicas + GSI + lectura legacy; auditoría, dominios bloqueados, suspensión, verificaciones; chat/apelación idempotentes; tickets de soporte; conexiones WS; términos (actual + histórico).
- El fake `tests/fakes/in-memory-dynamo.ts` ahora soporta comandos reales del SDK (`command.input`) además de los mocks con `.params`.

## 4. Documentación y migración

- **`docs/DATA_MODEL.md`**: catálogo canónico de entidades, claves/GSI, tabla de aliases legacy por entidad, convenciones de persistencia, estrategia de backfills y lista de backfills pendientes. `docs/architecture.md` queda marcado como referencia histórica.
- **`scripts/migrations/backfill-canonical-fields.mjs`** (dry-run por defecto, `--apply` para escribir; `--table` o `DYNAMODB_TABLE`):
  - Notificaciones: `targetUrl` → `url` (condición `attribute_not_exists(url)`).
  - Aplicaciones: copia canónica `JOB#<jobId>/APP#<cand>` → `VACANCY#<jobId>/APP#<cand>` si no existe.
  - Ranking/cooldown IA: `JOB#<jobId>/AI_RANKING|AI_COOLDOWN` → `VACANCY#<jobId>/...`.
  - Incidencias: añade `GSI1PK=INCIDENTS`, `GSI1SK=STATUS#<status>#<createdAt>`, `status` canónico.

## 5. Pendiente / notas para F3+

- Los repositorios nuevos aún **no están cableados** a los handlers (eso ocurre en F4–F8). Los handlers legacy siguen funcionando con sus claves/alias actuales; el dual-read de `ApplicationRepository`/`VacancyRepository` y los backfills preparan la transición.
- Backfills pendientes documentados en `docs/DATA_MODEL.md §4` (perfiles a campos canónicos, `VERIFICATION_REQUEST#`→`VERIFICATION#`, chat de apelación, `VACANCY_SUSPENSION#`, limpieza estado de vacantes).
- `createApplication`/`updateStatus` escriben dos ítems sin transacción todavía; F5 los moverá a `TransactWriteCommand`.
- Quedan repositorios específicos para F6–F8: broadcast/push gateway, `NotificationService`, `SupportTicket` por usuario con GSI, disputas/auditoría de chats, `VACANCY_SUSPENSION#`.

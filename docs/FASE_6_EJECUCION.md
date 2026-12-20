# Fase 6 — Social + Perfil / Notificaciones / Push (ejecución)

> Fecha: 2026-12-20 · Estado: **Social (posts + interacciones genéricas), Notificaciones/Push y Perfil/Actividad migrados a módulos**. `typecheck`, `lint` y `build` verdes; **63 archivos de test / 727 tests pasando** (contrato HTTP y tests de caracterización preservados).

## 1. Social — posts e interacciones genéricas

| Archivo nuevo                                                     | Rol                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/modules/social/application/counters.ts`                      | `updateInteractionCounter`: incrementos con `ADD`; decrementos con `ConditionExpression` y clamp a 0 sólo ante `ConditionalCheckFailedException` (sin tragar errores genéricos).                                                                                                                                                                   |
| `src/modules/social/application/interaction.service.ts`           | `InteractionService` genérico para `POST` y `VACANCY`: `toggleReaction` (LIKE/BOOKMARK + contadores + notificación like en posts), `createComment` (SK `COMMENT#<ts>`, contador, notificación al autor/empresa), `deleteComment` (reply → hard delete; padre con hijos → soft delete; ownership/privilegiado), `shareTarget`. Claves vía `Keys.*`. |
| `src/modules/social/application/post-enrichment.ts`               | `enrichPostsWithRelations` tipado (extraído de `handlers/profile/common.ts`).                                                                                                                                                                                                                                                                      |
| `src/modules/social/presentation/posts.controller.ts`             | `getPosts`, `createPost`, `sharePost`: auth, moderación pre-AI + IA + S3 con imports estáticos, `newPrefixedId`/`nowIso`, `Keys.post`/`Keys.postIndex`, `jsonResponse`.                                                                                                                                                                            |
| `src/modules/social/presentation/post-interactions.controller.ts` | `toggleLikePost`, `toggleBookmarkPost`, `addCommentPost`, `deleteCommentPost`.                                                                                                                                                                                                                                                                     |
| `src/modules/social/presentation/job-interactions.controller.ts`  | `toggleLikeJob`, `toggleBookmarkJob`, `addCommentJob`, `deleteCommentJob`, `shareJob`.                                                                                                                                                                                                                                                             |

- `handlers/posts/{postsCrud,interactions}.ts` y `handlers/jobs/interactions.ts` pasaron a **fachadas** de re-exportación.
- `routes/posts.routes.ts` y `routes/jobs.routes.ts` importan directamente los controllers del módulo.

## 2. Notificaciones y Push

| Archivo nuevo                                                             | Rol                                                                                                                                                                                       |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/modules/notifications/application/notification.service.ts`           | `NotificationService.create(input)` como punto único de aplicación (truncado a 120 chars con `truncateNotificationMessage`, defaults de tipo/url, logging estructurado).                  |
| `src/modules/notifications/application/user-agent.ts`                     | `parseUserAgent` puro (browser/OS/deviceLabel).                                                                                                                                           |
| `src/modules/notifications/presentation/notifications.controller.ts`      | CRUD de notificaciones in-app, `notifyCvInteraction`, `getPushSubscribers`, `sendCustomPushNotification`; auth con `AuthContext` + shim legacy, Zod de `shared/http`, claves `Keys.user`. |
| `src/modules/notifications/presentation/push-subscriptions.controller.ts` | `savePushSubscription` / `deletePushSubscription` sobre `PushSubscriptionRepository`; `getVapidPublicKey` con `getFreshEnv()` (503 si falta clave).                                       |

- `PushSubscriptionRepository.save` y `webPushService.savePushSubscription` ahora escriben `GSI1PK="PUSH_SUBSCRIBERS"` / `GSI1SK="<userId>#<hash>"`; `getAllPushSubscribers` dejó de usar `ScanCommand` y pagina por GSI1.
- `utils/webPushService.ts` re-exporta `parseUserAgent` desde el módulo y mantiene la API usada por tests/legacy.
- `handlers/profile/notifications.ts` es ahora fachada.
- Emisores migrados a `NotificationService`: post/job interactions, `application-apply.controller`, `vacancy-expiration.service`, `handlers/moderator/verifications.ts` y `handlers/admin/terms.ts`.

## 3. Perfil, Actividad y DTO presenters

| Archivo nuevo                                                      | Rol                                                                                                                                                                                  |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/modules/identity/application/profile-presenter.ts`            | `enrichProfileItem` puro y tipado (presentador legado).                                                                                                                              |
| `src/modules/jobs/application/vacancy-enricher.ts`                 | `formatSalary`, `getEstadoBadge`, `formatUbicacion`, `enrichJobItem` puros y tipados.                                                                                                |
| `src/modules/jobs/application/vacancy-enrichment.ts`               | `enrichJobsWithRelations` tipado.                                                                                                                                                    |
| `src/modules/identity/presentation/profile.controller.ts`          | `getProfile`, `updateProfile` (allowlist de campos privilegiados, `Keys.profile`, `Prefix.PROFILE_INDEX`, notificación a moderadores), `listProfiles`, `isProfileOwner`.             |
| `src/modules/identity/presentation/account-deletion.controller.ts` | `getDeleteRequirements`, `deleteAccount`: Cognito, S3, DynamoDB por particiones/GSI, correo de despedida; `getFreshEnv()` para configuración dinámica; claves vía `Keys.*`/`Prefix`. |
| `src/modules/identity/presentation/activity.controller.ts`         | `getProfileVacancies`, `getProfilePosts`, `getProfileBookmarks` (privacidad de bookmarks, paginación y enriquecimiento tipado).                                                      |

- `handlers/profile/{userProfile,activity}.ts` son fachadas; `handlers/profile/common.ts` conserva exports de compatibilidad y re-exporta los enrichments desde los módulos.
- `routes/profile.routes.ts`, `misc.routes.ts` y `admin.routes.ts` importan directamente los controllers.
- `utils/dtoEnricher.ts` queda como fachada de los presenters de dominio (sin implementación `any` propia).
- `getFreshEnv()` añadido en `src/config/env.ts` para chequeos de baja frecuencia que deben reflejar cambios de entorno en tests (VAPID, Cognito/S3 de eliminación de cuenta).

## 4. Tests añadidos

- `tests/unit/interaction-notification.test.ts` (6): `InteractionService` con fake en memoria (likes/bookmarks/contadores en POST y VACANCY, comentarios reply/padre, soft-delete y ownership, shares), truncado de mensajes y `parseUserAgent`.

## 5. Deuda residual documentada

1. **Feed global de posts**: `posts.controller.getPosts` sigue usando `ScanCommand` sobre `POST#` con filtrado en memoria porque no existe un índice global de posts; requiere añadir GSI de feed o mantener un ítem de feed. El resto de perfiles/push ya no usa `Scan`.
2. **Backfill de suscripciones push**: las suscripciones guardadas antes de F6 no tienen `GSI1PK=PUSH_SUBSCRIBERS`; se recomienda script de backfill o re-suscripción (las nuevas ya lo escriben).
3. **Emisores legacy pendientes de `NotificationService`**: `moderatorNotifier`, `handlers/ws/common.createOfflineNotification`, `handlers/support/tickets.ts`, `handlers/moderator/{incidents,disputes,suspensions,common}.ts` siguen usando `sendPushToUser`/Put directo (se absorberán en F7 con Chat/Notificaciones).
4. **Controllers sobre comandos Dynamo equivalentes**: varios flujos usan comandos equivalentes a los repositorios F2 para preservar los mocks secuenciales de caracterización (`UserRepository`, `PostRepository`, `NotificationRepository` se cablearán en la limpieza final).
5. **Fachadas legacy** en `handlers/posts`, `handlers/jobs/interactions` y `handlers/profile` se conservan para imports/tests antiguos.

## 6. Verificación

- `npm run typecheck`, `npm run lint`, `npm run build`: OK.
- `npm test`: 63 archivos / 727 tests passed.
- Archivos nuevos/modificados formateados con Prettier.

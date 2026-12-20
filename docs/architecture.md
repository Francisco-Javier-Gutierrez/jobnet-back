# JobNet Backend — Arquitectura (post F0–F9)

## Capas

```text
src/
  config/            # env validado con Zod (getEnv / getFreshEnv / getFreshAiEnv / getOptionalDynamoDbTable)
  shared/            # kernel HTTP, auth, errores, DB (Keys/Prefix, DynamoRepository), ids, time, logger
  infrastructure/    # clientes AWS cacheados (DynamoDB, S3, SES, APIGW WS), adapter Express→Lambda, entrypoints lambda/*
  modules/           # dominio por bounded context
    ai/              # AiProvider, DeepSeek/Gemini providers, ModerationService, ranking
    admin/           # terms, analytics
    applications/    # apply/query/command controllers, cooldown, screening, milestones
    catalog/         # CRUD catálogo
    communication/   # templates (emails de estado, Cognito CustomMessage)
    health/          # health/root payload
    identity/        # perfil, registro Cognito, actividad, eliminación de cuenta
    jobs/            # vacantes, enriquecimiento, expiraciones
    messaging/       # ChatService, SupportTicketService, WebSocketBroadcaster, controllers WS/HTTP
    moderation/      # governance, verifications, skills, suspensions, incidents, disputes, appeals-admin
    notifications/   # NotificationService, push subscriptions, offline chat
    social/          # posts, interacciones genéricas POST/VACANCY, enriquecimiento
    storage/         # política uploads + presigned URLs
  routes/            # routers Express que apuntan a controllers de modules/**
  handlers/          # fachadas legacy mínimas (re-export) para tests/imports antiguos
  utils/             # utilidades legacy/fachadas (emailTemplate, webPushService, preAiFilter, s3ModerationHelper...)
```

## Reglas clave

- **Configuración**: `process.env` sólo en `src/config/env.ts` y entrypoints; el resto usa `getEnv()`/`getFreshEnv()`/`getFreshAiEnv()`.
- **Claves DynamoDB**: únicas en `src/shared/db/keys.ts` (`Keys.*`, `Prefix`, `pk`, `sk`). Prohibido concatenar prefijos `USER#`, `VACANCY#`, etc. en módulos.
- **Límites HTTP**: controllers en `modules/**/presentation` delegan lógica de aplicación en `modules/**/application`; el adapter Express→Lambda vive en `src/infrastructure/express/lambda-adapter.ts`.
- **Realtime**: todo broadcast WS pasa por `WebSocketBroadcaster` + `getApiGatewayManagementClient`; ningún módulo instancia `ApiGatewayManagementApiClient`.
- **Notificaciones**: `NotificationService` para in-app/push; `offline-notification.service` conserva el formato legacy de chat.
- **IA**: `AiProvider` (`modules/ai/domain/ai.ts`), providers con Zod, `ModerationService` (pre-AI → IA texto → S3 media); `utils/ai*` son fachadas compatibles.
- **Logging**: `logger` estructurado (`src/shared/logger.ts` / `shared/logging`); prohibido `console.*` en `modules/**`, `shared/**`, `config/**`, `infrastructure/**`. Utils legacy pendientes de F9+.
- **Errores**: `mapErrorToHttp` en `runHttpHandler` / `shared/errors`; los controllers devuelven `jsonResponse`/`fail` del kernel HTTP.
- **Tiempo/IDs**: `nowIso()`/`newId()`/`newPrefixedId()`; sin `Math.random()` en código nuevo.
- **Scripts operativos**: viven en `scripts/` (fuera de `tsconfig`/bundle) y no contienen correos personales (usan variables de entorno).

## Deuda conocida (documentada por fase)

Ver `docs/FASE_4_EJECUCION.md` … `docs/FASE_8_EJECUCION.md`. Principales pendientes:

- extracción final de `handlers/moderator/common.ts` a servicios;
- Scans heredados en analytics/incidents/disputes y backfill de `GSI1PK` históricos;
- migración de `utils/moderatorNotifier.ts`, `preAiFilter`/`s3ModerationHelper` y cableado pleno de `ModerationService`;
- fachadas legacy (`handlers/**`, `utils/validator.ts`, `utils/dtoEnricher.ts`) mantenidas temporalmente por compatibilidad.

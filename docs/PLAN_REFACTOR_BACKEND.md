# Plan de Refactor del Backend — JobNet (`jobnet-back`)

> **Estado:** Propuesta para revisión del equipo · **Fecha:** 2026-12-19
> **Alcance:** `jobnet-back/src/**`, configuración de calidad (`eslint`, `tsconfig`, `vitest`), plantillas de entorno y documentación técnica asociada. No incluye refactor del frontend ni cambios de infraestructura Terraform (salvo ajustes de variables/handlers descritos en F10).
> **Objetivo:** Eliminar la ausencia de abstracciones, los nombres específicos/hardcodeados, los modelos obsoletos/duplicados, el uso de `any` y los antipatrones; dejar una base mantenible, tipada, segura y testeable sin romper los contratos HTTP/WebSocket que consume `jobnet-front`.

---

## 1. Resumen ejecutivo

### 1.1 Diagnóstico en una frase

El backend funciona (91 handlers, 595 tests), pero está construido como **91 funciones monolíticas que hablan directamente con DynamoDB/AWS SDK**, con **8 copias de los clientes de DynamoDB**, **8 definiciones distintas de `tableName`**, **319 `TableName:` escritos a mano**, **235 `any` en código fuente (1,094 en tests)**, **431 respuestas HTTP construidas a mano**, **66 verificaciones de rol hechas a mano**, **81 lecturas de cabeceras `x-user-*`**, **20 `ScanCommand` en 12 archivos**, **38 IDs generados con `Math.random()`**, secretos y URLs de producción incrustados en el código, y **modelos de datos divergentes** entre sí y respecto a `docs/architecture.md`.

### 1.2 Números que resumen el problema

| Métrica (solo `src/**/*.ts` no-test, 86 archivos / 20,992 líneas) | Valor actual                                                                             | Objetivo tras refactor                                                         |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Ocurrencias de `any` / `as any` / `any[]`                         | **235** (tests: 1,094)                                                                   | **0** en `src/`, `< 20` en tests (fixtures tipados)                            |
| Clientes `DynamoDBClient` / `DynamoDBDocumentClient` instanciados | **8 módulos** (`*/common.ts`, `catalog.ts`, `postConfirmation.ts`, `ws/common.ts`, etc.) | **1** singleton en `infrastructure/aws/dynamo.client.ts`                       |
| Definiciones de `tableName`                                       | **8** con fallback `"jobnet-jobs-prod"`                                                  | **1** en `config/env.ts` (sin fallback mágico)                                 |
| Ocurrencias de `TableName:`                                       | **319**                                                                                  | 0 en handlers; solo en repositorios                                            |
| Llamadas `docClient.send(...)`                                    | **329**                                                                                  | Encapsuladas en repositorios/helpers                                           |
| `ScanCommand`                                                     | **20** en **12 archivos**                                                                | **0** en rutas de request; solo scripts de migración/analytics batch aprobados |
| `statusCode:` literales                                           | **431**                                                                                  | 0 en handlers; `http.ok/created/error` centralizado                            |
| `JSON.stringify` en handlers                                      | **433**                                                                                  | Centralizado en `httpResponse`/serializador                                    |
| Cabeceras CORS literales (`Access-Control-Allow-Origin`)          | **56**                                                                                   | **1** política CORS                                                            |
| Handlers `APIGatewayProxyHandler`                                 | **91**                                                                                   | Controladores delgados + casos de uso                                          |
| Llamadas a `extractAuthContext`                                   | **46**                                                                                   | Middleware/guard único                                                         |
| Lecturas de cabeceras `x-user-*`                                  | **81**                                                                                   | 0 fuera de `auth` (solo modo offline controlado)                               |
| Chequeos manuales de rol (`auth.isAdmin                           |                                                                                          | ...`)                                                                          | **66** | Guards `requireRole`/`requireOwner` |
| `catch` totales / `statusCode: 500`                               | **194 / 90**                                                                             | Jerarquía `AppError` + `mapErrorToResponse`                                    |
| Accesos `process.env`                                             | **123** (42 en `aiConfig.ts`)                                                            | Solo en `config/env.ts`                                                        |
| `Math.random().toString(36)` para IDs                             | **38**                                                                                   | `randomUUID()`/ULID centralizado                                               |
| `console.log/error/warn`                                          | **26 / 89 / 62**                                                                         | Logger estructurado con `requestId`                                            |
| Imports dinámicos `await import(...)`                             | **15**                                                                                   | Imports estáticos; lazy singletons donde aplique                               |
| Ocurrencias de `JSON.parse`                                       | **19** (10 sin `try/catch` en handlers/utils)                                            | Solo en `parseJson` seguro / adaptadores IA                                    |
| Cobertura de tests                                                | 47 archivos / 595 tests; 12+ módulos sin test directo                                    | ≥ 85–90% líneas en dominio/aplicación, 100% en shared                          |

### 1.3 Resultado esperado

- **Arquitectura por capas** (interfaces → aplicación → dominio ← infraestructura) con reglas de dependencia verificables por ESLint.
- **Un solo kernel compartido** (`config`, `logger`, `errors`, `http`, `auth`, `db`, `ids`, `time`, `pagination`) que elimina la duplicación de `common.ts` y `headers`.
- **Repositorios por agregado** con claves DynamoDB centralizadas (`keys.ts`), consultas paginadas correctas y sin `Scan` en caliente.
- **Servicios de aplicación reutilizables**: notificaciones, moderación, interacciones (like/bookmark/comment genéricos), chat (compartido WS/HTTP), auditoría, suspensión, analítica.
- **Adaptadores de infraestructura con interfaz**: email (SES), almacenamiento (S3), tiempo real (API Gateway WS), push (web-push), IA (proveedor intercambiable), identidad (Cognito).
- **Seguridad**: identidad solo desde Cognito/JWT verificado en producción, autorización explícita por recurso, sin secretos ni URLs de producción en código, errores sin fuga de detalles internos.
- **Contrato público intacto**: mismas rutas, mismos códigos y formas de respuesta, misma compatibilidad con alias legacy durante la transición (documentada y con fecha de retiro).
- **Calidad automatizada**: `@typescript-eslint/no-explicit-any: error`, `no-console`, `no-floating-promises`, `no-restricted-syntax` para `process.env`, cobertura con umbral por capa, CI bloqueante.

---

## 2. Inventario y línea base

### 2.1 Estructura actual de `src/` (86 archivos TS no-test)

```
src/
├── app.ts, server.ts                     # Express + CORS manual + rutas
├── lambda.ts, lambdaWs.ts, lambdaSuspensionExpiry.ts   # entrypoints Lambda (event: any)
├── middlewares/adapter.ts                # adapta Lambda handler -> Express
├── routes/ (12 archivos)                 # 1 router por dominio; monta handlers Lambda
├── handlers/
│   ├── admin/{analytics,terms}.ts        # 529 + 399 líneas
│   ├── applications/{apply,management,common}.ts  # 475 + 861 + 46
│   ├── jobs/{vacancies,interactions,uploads,common}.ts  # 1333 + 481 + 253 + 75
│   ├── moderator/{common,appeals,disputes,governance,incidents,skills,suspensions,verifications}.ts  # 691+132+766+252+1370+349+741+177
│   ├── posts/{postsCrud,interactions,common}.ts   # 367 + 468 + 25
│   ├── profile/{userProfile,notifications,activity,common}.ts  # 993 + 771 + 291 + 183
│   ├── support/tickets.ts                # 1313
│   ├── ws/{connection,messaging,chatHttp,appealHttp,common}.ts  # 126+631+380+344+93
│   ├── catalog.ts (353), customMessage.ts (192), postConfirmation.ts (227), wsAuthorizer.ts (131)
│   └── *.ts barrels (applications.ts, jobs.ts, moderator.ts, posts.ts, profile.ts, wsHandlers.ts)
├── utils/ (31 archivos)                  # authHelper, validator, aiConfig, aiModeration, deepseekService,
│                                         # webPushService, emailTemplate, dtoEnricher, counterHelper, ...
└── scripts/ (3 archivos)                 # se empaquetan potencialmente y tienen correos personales
```

Tests: 47 archivos `*.test.ts` junto al código (co-locados), 595 casos, 13,287 líneas.

### 2.2 Archivos más grandes (señal de "fat handlers")

| Líneas | Archivo                               | Responsabilidad actual                                                                            |
| -----: | ------------------------------------- | ------------------------------------------------------------------------------------------------- |
|  1,370 | `handlers/moderator/incidents.ts`     | listar/crear/resolver incidencias + auto-suspensión + emails + push + WS                          |
|  1,333 | `handlers/jobs/vacancies.ts`          | CRUD vacantes + expiraciones + moderación + búsqueda/paginación + enriquecimiento                 |
|  1,313 | `handlers/support/tickets.ts`         | 8 handlers de tickets + mensajes + broadcasts + notificaciones                                    |
|    993 | `handlers/profile/userProfile.ts`     | perfil + listado + borrado de cuenta + Cognito + S3 + email despedida                             |
|    861 | `handlers/applications/management.ts` | postulantes + mis postulaciones + cambio de estado + ATS IA + cooldowns                           |
|    771 | `handlers/profile/notifications.ts`   | notificaciones in-app + push + broadcast                                                          |
|    766 | `handlers/moderator/disputes.ts`      | auditoría de chats + dictamen + datos mock `BASELINE_DISPUTE_CHATS`                               |
|    741 | `handlers/moderator/suspensions.ts`   | iniciar/cancelar/confirmar suspensión + stream TTL                                                |
|    691 | `handlers/moderator/common.ts`        | clientes AWS + WS broadcast + auditoría + dominio bloqueado + sincronización + suspensión + email |
|    631 | `handlers/ws/messaging.ts`            | 3 flujos de chat (apelación, soporte, postulación) + fan-out WS                                   |
|    553 | `utils/deepseekService.ts`            | moderación texto/imagen/doc + ranking ATS + cliente Gemini embebido                               |
|    543 | `utils/aiModeration.ts`               | 3 funciones Gemini duplicadas + fallback DeepSeek/Gemini                                          |

### 2.3 Mapa de dependencias actual (acoplamientos indebidos)

```
utils/emailTemplate.ts ──► handlers/applications/common.ts (sesClient)      ← util depende de handler
utils/webPushService.ts ──► handlers/profile/common.ts (docClient, tableName) ← util depende de handler
utils/moderatorNotifier.ts ──► handlers/moderator/common.ts (docClient, tableName) ← util depende de handler
utils/s3ModerationHelper.ts ──► handlers/jobs/common.ts (s3Client, bucketName) ← util depende de handler
handlers/admin/terms.ts ──► handlers/moderator/common.ts (saveAuditLog) + handlers/jobs/common.ts
handlers/admin/analytics.ts ──► handlers/jobs/common.ts + utils/anomalyDetector
handlers/support/tickets.ts ──► handlers/moderator/common.ts (broadcastSupportEvent, docClient, tableName)
handlers/profile/userProfile.ts ──► handlers/jobs/common.ts (s3Client, bucketName) + profile/common
handlers/catalog.ts, postConfirmation.ts, wsAuthorizer.ts, ws/common.ts ──► clientes propios duplicados
```

Esto rompe cualquier intento de testear unidades sin mocks globales y crea **8 "common" distintos** con copias de la misma configuración.

---

## 3. Hallazgos detallados (con evidencia)

> Severidad: **S1 Crítico** (seguridad/pérdida de datos), **S2 Alto** (bloquea mantenibilidad/rendimiento), **S3 Medio** (deuda que multiplica errores), **S4 Bajo** (estilo/limpieza).

### 3.1 Ausencia de abstracciones (S2)

| #   | Hallazgo                                                                                                                                                                                                                                                                                                                           | Evidencia                                                                                                                                                                                                                              | Impacto                                                                                                                                        |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | **8 clientes DynamoDB** creados en módulos distintos con la misma lógica `isOffline ? localhost:8000 : {}`                                                                                                                                                                                                                         | `handlers/{applications,jobs,posts,profile,ws,moderator}/common.ts`, `catalog.ts:14-25`, `postConfirmation.ts:8-19`                                                                                                                    | Conexiones duplicadas, configuración inconsistente, difícil instrumentar                                                                       |
| A2  | **8 `tableName`** con fallback `process.env.DYNAMODB_TABLE \|\| "jobnet-jobs-prod"`                                                                                                                                                                                                                                                | mismos archivos + `postConfirmation.ts:185`                                                                                                                                                                                            | Si falta env var, escribe silenciosamente en tabla de prod                                                                                     |
| A3  | **8 bloques `headers`** distintos (algunos con `Allow-Headers`/`Allow-Methods`, otros no; `corsHeaders` en `ws/common.ts`; `defaultCorsHeaders` en `validator.ts`) + **56 literales inline**                                                                                                                                       | `validator.ts:4-8`, `applications/common.ts:41-45`, `jobs/common.ts:68-72`, `posts/common.ts:20-24`, `profile/common.ts:21-28`, `ws/common.ts:88-92`, `moderator/common.ts:48-52`, y decenas de objetos en `catalog.ts`/`vacancies.ts` | CORS incoherente; cambiar una cabecera exige tocar 60+ sitios                                                                                  |
| A4  | **Respuesta HTTP armada a mano 431 veces**: `{ statusCode, headers, body: JSON.stringify(...) }`                                                                                                                                                                                                                                   | todos los handlers                                                                                                                                                                                                                     | Sin forma de garantizar formato de error, requestId, headers o serialización                                                                   |
| A5  | **Validación manual ad-hoc** en lugar de Zod en la mayoría de handlers: `if (!name \|\| typeof name !== "string")`, límites de longitud repetidos, `parseInt` sin validar                                                                                                                                                          | `catalog.ts:80-106`, `applications/apply.ts:47-55`, `ws/chatHttp.ts:121-170`, `support/tickets.ts:54-90`, `jobs/uploads.ts:16-127`                                                                                                     | Reglas inconsistentes, bypass de límites, código repetido                                                                                      |
| A6  | **`JSON.parse(event.body \|\| "{}")` sin proteger** (rompe con 500 ante JSON inválido)                                                                                                                                                                                                                                             | `applications/management.ts:209`, `catalog.ts:199`, `jobs/uploads.ts:159`, `moderator/disputes.ts:550`, `moderator/incidents.ts:408`, `moderator/skills.ts:111,185`, `ws/appealHttp.ts:96`, `ws/chatHttp.ts:123`, `ws/messaging.ts:22` | Viola `rules.md §4A`; errores 500 no controlados                                                                                               |
| A7  | **Lógica de interacciones duplicada** casi línea a línea entre jobs y posts: toggle like, add/delete comment (con soft-delete de padre), toggle bookmark                                                                                                                                                                           | `jobs/interactions.ts` (481) vs `posts/interactions.ts` (468)                                                                                                                                                                          | Cualquier fix se hace dos veces; ya divergen en detalles                                                                                       |
| A8  | **Lógica de chat duplicada 2× (WS vs HTTP) y 3 flujos dentro de `sendMessage`**: apelación, soporte, postulación; cada uno reimplementa idempotencia, persistencia y fan-out WS                                                                                                                                                    | `ws/messaging.ts:36-225, 227-..., 400-580`, `ws/chatHttp.ts`, `ws/appealHttp.ts`, `moderator/common.ts:70-128`                                                                                                                         | 631 líneas en una función; bugs de seguridad corregidos solo en una copia (p. ej. `sendChatMessageHttp` acepta `body.senderId` si no hay auth) |
| A9  | **Notificaciones creadas por 4 vías distintas**: `createUserNotification` (utils), `createOfflineNotification` (`ws/common.ts:37-86`), `PutCommand` manual en `management.ts:503-520`, `moderatorNotifier.ts:88-123`, `moderator/common.ts:487-518`, `suspensions.ts:630-646`, `incidents.ts:249-268`                              | formatos divergentes: `url` vs `targetUrl`, `type` libre, `id` con `Math.random`, longitudes de mensaje 80 vs 120 vs sin truncar                                                                                                       | Inconsistencia de bandeja/push y difícil mantenimiento                                                                                         |
| A10 | **Envío de correo por 3 caminos**: `sendStyledJobNetEmail` con y sin `client`, `source` distinto según archivo (`noreply@` default, `contacto@` en moderación, `SES_FROM_EMAIL` en perfil), `SendEmailCommand` importado sin usar en varios sitios                                                                                 | `utils/emailTemplate.ts:420-440`, `moderator/common.ts:584-602`, `profile/userProfile.ts:621-624`, imports muertos en `apply.ts:3`, `uploads.ts:4`, `incidents.ts:10`                                                                  | Remitentes inconsistentes (posible rechazo SES), código muerto                                                                                 |
| A11 | **`ApiGatewayManagementApiClient` instanciado 6 veces** dentro de funciones (uno por request)                                                                                                                                                                                                                                      | `moderator/common.ts:77,148`, `ws/chatHttp.ts:296`, `ws/appealHttp.ts:257`, `ws/messaging.ts:158,367,554`                                                                                                                              | Coste de construcción y conexión por mensaje                                                                                                   |
| A12 | **Cálculo manual de `getEndpoint` WS duplicado y hardcodeado** (`WS_API_ID` fallback `"v9b53l2zr2"`, región `us-east-1` fija)                                                                                                                                                                                                      | `ws/common.ts:21-35`, `moderator/common.ts:54-68`, `ws/chatHttp.ts:291-294`                                                                                                                                                            | Rompe multi-entorno/multi-región                                                                                                               |
| A13 | **`queryAllItems` y `queryAll`/`scanAll` reimplementados** en 3+ archivos con distintos límites y manejo de `LastEvaluatedKey`                                                                                                                                                                                                     | `admin/analytics.ts:100-138`, `profile/userProfile.ts:269-289`, `vacancies.ts:77-93,117-134`, `terms.ts:45-68`                                                                                                                         | Paginación inconsistente (algunos truncan a 50 páginas, otros no)                                                                              |
| A14 | **Enriquecimiento de entidades copiado**: mapeo `VacancyItem → DTO` repetido en `getJobs` (136-185) y `getJobById` (398-441); `enrichPostsWithRelations` (`profile/common.ts:30-102`) duplica `getPosts` (`postsCrud.ts:28-136`); `enrichJobsWithRelations` (`profile/common.ts:104-180`) duplica lógica de `vacancies.ts:246-299` | 4 implementaciones del mismo enriquecimiento                                                                                                                                                                                           | Campos nuevos se olvidan en copias (ya ocurre: `commentsCount` cuenta borrados distinto en un lugar)                                           |
| A15 | **Utilidades "genéricas" que dependen de handlers específicos**: `webPushService` importa `profile/common`; `emailTemplate` importa `applications/common`; `moderatorNotifier` y `s3ModerationHelper` importan `moderator/common` y `jobs/common`                                                                                  | ver §2.3                                                                                                                                                                                                                               | Ciclos implícitos y tests frágiles con mocks de módulo                                                                                         |
| A16 | **`utils/validator.ts`**: `parseJsonBody<T = any>`, `headers: Record<string, any>`, firma `rawBody: string` pero chequea `typeof rawBody === "object"`, `defaultCorsHeaders` con `*` + `credentials: true` (combinación inválida en navegadores)                                                                                   | `validator.ts:4-42, 51, 86`                                                                                                                                                                                                            | Tipado débil y CORS inválido                                                                                                                   |
| A17 | **`authHelper.ts`**: `verifierInstance: any`, `extractAuthContext(event: any)`, 3 caminos de extracción (authorizer/JWT/headers) con lógica de grupos/scopes copiada, `getVerifier` duplicado en `wsAuthorizer.ts` (sin caché)                                                                                                     | `authHelper.ts:3-25, 52-200`, `wsAuthorizer.ts:4-18`                                                                                                                                                                                   | Dos fuentes de verdad de autorización, verificación distinta entre HTTP y WS                                                                   |
| A18 | **Email/plantillas HTML gigantes** embebidas en handlers (cadenas de 40–60 líneas por caso)                                                                                                                                                                                                                                        | `applications/management.ts:327-500` (4 plantillas), `apply.ts:335-430`, `moderator/incidents.ts`, `moderator/suspensions.ts`, `profile/userProfile.ts:625-650`                                                                        | Imposible mantener copy sin tocar lógica; testear es costoso                                                                                   |
| A19 | **`counterHelper.updateAtomicCounter(docClient: any)`** captura cualquier error del decremento y luego hace `SET attr = 0`                                                                                                                                                                                                         | `utils/counterHelper.ts:31-60`                                                                                                                                                                                                         | Un error transitorio de DynamoDB sobrescribe el contador real a 0 (corrupción de datos)                                                        |

### 3.2 Nombres específicos que deberían ser genéricos / secretos y configuración incrustada (S1/S2)

| #   | Dato específico                                                                                                                                                                                                                                                                      | Dónde está incrustado                                                                                                                                                                                                                                          | Debería ser                                                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| N1  | **Clave privada VAPID** `oJXO_P5wuj45JaC8taPC1E3pPR8Hu1zi_kAiv5yAaNg` (y pública/subject por defecto)                                                                                                                                                                                | `utils/webPushService.ts:33-36`                                                                                                                                                                                                                                | Variable de entorno obligatoria; **rotar la clave** (está en el repo/historial)                                                                     |
| N2  | URL frontend `https://dsty3j5u0b31g.cloudfront.net`                                                                                                                                                                                                                                  | `app.ts:18`, `apply.ts:357,388,427`, `management.ts:359,427,460,493`, `uploads.ts:172`, `moderator/common.ts:597`, `moderator/incidents.ts:890,1051,1149`, `profile/userProfile.ts:648`, `customMessage.ts:14`, `emailTemplate.ts:167,420`, `scripts/send*.ts` | `config.appBaseUrl` (`APP_BASE_URL`)                                                                                                                |
| N3  | Dominio personal `franciscojgh.com` y correos `contacto@franciscojgh.com`, `noreply@franciscojgh.com`, `franciscojavierg.h.051130@gmail.com`                                                                                                                                         | `app.ts:19,34`, `moderator/common.ts:587`, `profile/userProfile.ts:623`, `emailTemplate.ts:432`, `webPushService.ts:36`, `scripts/sendShowcaseEmails.ts:4`                                                                                                     | `config.appBaseUrl`, `config.emailFrom`, allowlist de CORS desde env                                                                                |
| N4  | Nombre de tabla `jobnet-jobs-prod`, bucket `jobnet-uploads-prod` como fallback                                                                                                                                                                                                       | 8 archivos `common.ts`/handlers                                                                                                                                                                                                                                | `config.dynamoTableName`, `config.s3BucketName` obligatorios                                                                                        |
| N5  | `WS_API_ID` fallback `"v9b53l2zr2"` y región fija `us-east-1`                                                                                                                                                                                                                        | `ws/common.ts:25,34`, `moderator/common.ts:58,67`, `ws/chatHttp.ts:291,294`                                                                                                                                                                                    | `config.wsApiId`, `config.awsRegion`                                                                                                                |
| N6  | IDs de prueba/fake en código de producción: `"org-recruiter-99"`, `"cand-maria-77"`, `"mock-user-id"`, `"authenticated-user"`, `"user@jobnet.com"`, `"123456789012"`, `"jobnet-express-api"`                                                                                         | `moderator/common.ts:676-678`, `wsAuthorizer.ts:44-46`, `authHelper.ts:182-183`, `adapter.ts:47-48`                                                                                                                                                            | Eliminados; fixtures solo en tests                                                                                                                  |
| N7  | Región/geo cultural fija: `"Toluca"`, `"Estado de México"`, `19.2826/-99.6557`, regiones `["Toluca","Metepec","Naucalpan","Ciudad de México","Querétaro","Remoto Nacional"]`                                                                                                         | `vacancies.ts:151,411,609,659-663`, `dtoEnricher.ts:157-161`, `analytics.ts:69-81`                                                                                                                                                                             | Configurable (`DEFAULT_LOCATION`, catálogo de regiones) o derivado de datos                                                                         |
| N8  | Reglas de negocio mágicas: `50` postulantes alerta, `5` cada lote, `3` días vigencia, `10` vacantes/hora, `5` reportes/hora, `12` horas, `5` reportes RF-72, `15` días gracia, `3` mensajes org, `24h` cooldown, `5MB`, `15mb` body, `30` días vencimiento                           | `apply.ts:322-395`, `vacancies.ts:673,1199-1219`, `anomalyDetector.ts:23,50,98`, `incidents.ts:279-306`, `moderator/common.ts:419`, `suspensions.ts:183`, `aiCooldownHelper.ts:8`, `uploads.ts:120`, `app.ts:71-72`, `dtoEnricher.ts:169`                      | Constantes con nombre en `domain/<module>/constants.ts` o config                                                                                    |
| N9  | Proveedores de IA con nombres en el código: archivo `deepseekService.ts` contiene cliente Gemini; `geminiModeration.ts` deprecado; constantes `DEEPSEEK_*` exportadas; `getDeepSeekApiKey()`                                                                                         | `utils/deepseekService.ts`, `utils/aiModeration.ts`, `utils/geminiModeration.ts`                                                                                                                                                                               | `AiProvider` genérico con adaptadores `DeepSeekProvider`, `GeminiProvider` (y `OpenAiCompatibleProvider`); nombres de proveedor solo en adaptadores |
| N10 | Nombres de rol/estado en español e inglés mezclados: `CANDIDATO`/`CANDIDATE`, `ORGANIZACION`/`COMPANY`/`EMPRESA`/`ORGANIZATION`, `MODERADOR`/`MODERATOR`, `USER`/`BLANK`, `PENDIENTE_ROL`, `"En revisión"`, `"Suspendida"`, `SUSPENDIDA_TEMPORAL`                                    | `authHelper.ts:43-50`, `postConfirmation.ts:37-81`, `governance.ts:130-142`, `suspensions.ts:436-440,589-595`, `userProfile.ts:142,496`                                                                                                                        | Enum canónico único `Role` y `AccountStatus`/`VacancyStatus`/`ApplicationStatus`; normalizador solo en el borde (mapper)                            |
| N11 | Variables de entorno desalineadas: `.env.example` define `TABLE_NAME` y `S3_BUCKET_NAME`, el código lee `DYNAMODB_TABLE` y `S3_UPLOAD_BUCKET`; `.env.example` no documenta `WS_API_ID`, `VAPID_*`, `SES_FROM_EMAIL`, `STAGE`, `COGNITO_CLIENT_ID`, `COGNITO_USER_POOL_ID`, `PORT` sí | `.env.example` vs código y `terraform/modules/compute/main.tf` (`DYNAMODB_TABLE`, `S3_UPLOAD_BUCKET`)                                                                                                                                                          | `config/env.ts` con esquema Zod y `.env.example` generado desde el esquema                                                                          |
| N12 | `source: "contacto@franciscojgh.com"` hardcodeado en `sendEmailToCompany` mientras `emailTemplate` usa `noreply@franciscojgh.com` y `userProfile` usa `SES_FROM_EMAIL`                                                                                                               | `moderator/common.ts:587`, `emailTemplate.ts:432`, `userProfile.ts:623`                                                                                                                                                                                        | Único `config.emailFrom`                                                                                                                            |
| N13 | Colección de "baseline" de datos de demo en producción: `BASELINE_DISPUTE_CHATS` con chats `SALARIO/ACOSO/FRAUDE`; `BASELINE_ANOMALIES = []`                                                                                                                                         | `moderator/disputes.ts:29,463-467`, `utils/anomalyDetector.ts:17`                                                                                                                                                                                              | Mover a fixtures de test; borrar de `src/`                                                                                                          |

### 3.3 Modelos obsoletos e inconsistentes (S1/S2)

#### 3.3.1 Contradicciones entre `docs/architecture.md` y el código real

| Entidad                       | Documentado (`docs/architecture.md`)                                                                                           | Código real                                                                                                                                                                                                                                                                                                                                                         | Problema                                                                                                                                                                                                |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Notificación                  | `USER#<uuid>` / `NOTIF#<ts>`; campos `notificationUuid, tipo, titulo, mensaje, leida`                                          | `USER#<uuid>` / `NOTIFICATION#<ts>#<id>`; campos `id, type, title, message, url\|targetUrl, read, createdAt`                                                                                                                                                                                                                                                        | Modelo documentado obsoleto; además `url` vs `targetUrl` conviven (se leen ambos en `notifications.ts:61`, se escriben ambos según el emisor)                                                           |
| Post guardado                 | `USER#<uuid>` / `SAVE#<postUuid>`                                                                                              | `POST#<id>` / `BOOKMARK#<user>` + `GSI1PK=BOOKMARK#<user>`, `GSI1SK=<POST#\|VACANCY#>`                                                                                                                                                                                                                                                                              | Clave y nombre obsoletos en docs                                                                                                                                                                        |
| Postulación                   | `VACANCY#<uuid>` / `APP#<cand>` ; campos `applicationUuid, estado, urlCurriculumEnviado, fechaPostulacion, fechaActualizacion` | Se escribe en **dos copias**: `JOB#<jobId>` / `APP#<candidateId>` y `USER#<candidateId>` / `APP#<jobId>`; campos `jobId, candidateId, status, appliedAt, updatedAt, coverLetter, ...`                                                                                                                                                                               | Docs desactualizados; **doble escritura no transaccional** (`apply.ts:198-220`, `management.ts:271-296`) y actualización en dos `UpdateCommand` separados → riesgo de divergencia; `JOB#` vs `VACANCY#` |
| Sala de chat                  | `CHAT#<chatUuid>` / `METADATA`; `CHAT#<chatUuid>` / `MSG#<ts>`                                                                 | `CHAT#<jobId>#<candidateId>` / `MSG#<ts>` (sin `METADATA`); apelaciones `APPEAL_CHAT#<id>` / `MSG#<ts>#<msgId>`; soporte `SUPPORT#<ticketId>` / `MSG#<ts>#<msgId>`; además `sendMessage` inserta mensajes con PK `APPEAL_CHAT#<appealId>` mientras `executeOrgSuspensionInitiation` usa `APPEAL_CHAT#<companyId>` (`moderator/common.ts:475` vs `messaging.ts:117`) | **Dos convenciones de PK para el mismo chat de apelación** (`appealId` vs `companyId`); docs desactualizados                                                                                            |
| Catálogo                      | `CATALOG#SKILLS` / `SKILL#<uuid>`                                                                                              | `CATALOG#<id>` / `CATALOG` + `GSI1PK=CATALOG`, `GSI1SK=CATEGORY#<cat>`                                                                                                                                                                                                                                                                                              | Docs desactualizados                                                                                                                                                                                    |
| Incidencia                    | `INCIDENT#<uuid>` / `METADATA`; campos `denuncianteUuid, tipoEntidad, entidadUuid, motivo, estado`                             | Mismos PK/SK pero campos `reporterId, targetType, targetId, reason, estatus, fechaCreacion, infraccion, severity, auditState, ...`                                                                                                                                                                                                                                  | Docs desactualizados; estados `estatus` (masculino) vs `estado` en vacantes                                                                                                                             |
| Verificación                  | `VERIFICATION#<empresaUuid>` / `METADATA`                                                                                      | `VERIFICATION_REQUEST#<id>` / `METADATA` (`messaging.ts:63`) + `VERIFICATION#...` en otros lugares                                                                                                                                                                                                                                                                  | Dos prefijos para la misma entidad                                                                                                                                                                      |
| Empresa                       | `tipoUsuario (EMPRESA)`                                                                                                        | `ORGANIZACION` en todo el código                                                                                                                                                                                                                                                                                                                                    | Doc obsoleto                                                                                                                                                                                            |
| OpenSearch / DynamoDB streams | Documentados como parte de la arquitectura                                                                                     | No hay ningún código de OpenSearch; solo `lambdaSuspensionExpiry` consume streams                                                                                                                                                                                                                                                                                   | Documentación aspiracional vs realidad                                                                                                                                                                  |

#### 3.3.2 Entidades legacy/duplicadas en DynamoDB

- **Vacante**: convive `VACANCY#<id>` (canónico en `vacancies.ts`) y `JOB#<id>` (usado por postulaciones, ATS y analytics). `apply.ts:61-79` hace fallback `VACANCY#` → `JOB#`, y luego escribe postulaciones bajo `JOB#<jobId>` (`apply.ts:202`). `analytics.ts:221-238` escanea `JOB#`+`APP#`. `suspensions.ts:611-624` (TTL) solo actualiza `item.PK.startsWith("JOB#")` y escribe campos `estatus/suspendida` que **no** son los que usa `vacancies.ts` (`estado/isDeleted/isDeleted/oculta`). `vacancies.ts` crea ítems con `PK: VACANCY#` y **nunca** crea `JOB#`, por lo que el flujo de expiración de suspensión TTL sobre vacantes no encuentra nada. Es un **modelo roto/obsoleto**.
- **Aplicaciones**: dos copias denormalizadas (`JOB#` y `USER#`). Además `getJobAiRanking` y el ranking ATS escriben `JOB#<jobId>` / `SK: AI_RANKING` y `AI_COOLDOWN` bajo `JOB#<jobId>` (`management.ts:702-712`, `aiCooldownHelper.ts:59,110,169`) mientras la vacante vive en `VACANCY#<jobId>`. `rankJobApplicantsWithAi` consulta `JOB#<id>`/`APP#`. Si una vacante se borra por `deleteAccount`, se intenta borrar `JOB#<vacancyId>` (`userProfile.ts:924`) aunque no exista si solo hay `VACANCY#`.
- **Suspensión de vacante**: prefijo `VACANCY_SUSPENSION#` referenciado en `suspensions.ts:677`, `incidents.ts`, `userProfile.ts:935`, pero la creación de ese registro no está garantizada en los flujos revisados (solo `SUSPENSION#<companyId>` en `moderator/common.ts:455`); el handler TTL espera `GRACE_PERIOD` bajo `VACANCY_SUSPENSION#` → modelo huérfano.
- **Notificaciones**: formatos mezclados: `url` (mayoría) vs `targetUrl` (`ws/common.ts:68`, leído en `notifications.ts:61`), `type: "APPLICATION_UPDATE"` vs `"application"` vs `"system"`, truncado 80/120 caracteres, `id` con `Math.random`.
- **Interacciones**: likes/bookmarks/comments existen bajo `VACANCY#` y `POST#` con estructuras casi idénticas pero forkadas; los contadores viven en `METADATA` (`counterHelper.ts`) y el fallback de conteo recorre ítems (`profile/common.ts:30-180`).
- **Campos alias** (modelo "bilingüe" heredado): `titulo/title`, `descripcion/description`, `modalidad/modality`, `habilidadesRequeridas/skills`, `preguntasFiltro/screeningQuestions`, `salarioConfidencial/isSalaryConfidential`, `fechaCreacion/createdAt`, `fechaCierre/fechaVigencia/expirationDate`, `empresaUuid/companyId/empresaId/userId/usuarioUuid/createdBy`, `empresaNombre/company/empresaNombre/nombreEmpresa`, `nombre/name/nombreComercial`, `tipoUsuario/role`, `estatus/estado/status/estadoCuenta`, `usuarioUuid/id/linkedGoogleSub`, `correo/email`, `fotoPerfil/avatarUrl/avatar`, `enlacesWeb/links`, `documentosAdicionales/documentosProfesionales`. Se resuelven con cadenas de `||` esparcidas por todo el código (el `dtoEnricher` es el ejemplo máximo).
- **`adjuntar` en soporte**: mensajes guardan `text` y `message` duplicados (`messaging.ts:313-314`, `tickets.ts:136-137`).
- **Deprecated**: `utils/geminiModeration.ts` es solo `export * from "./aiModeration"` con `@deprecated`; `deepseekService.ts:447` alias `rankCandidatesForVacancyWithDeepSeek = rankCandidatesForVacancyWithAi`; `getJobAiRanking` devuelve `userCooldown` duplicando `jobCooldown` por "compatibilidad retroactiva" (`management.ts:798,810`); `routes/index.ts:190` monta `applicationsRoutes` dos veces (`/applications` y `/candidate/my-applications`), y `applications.routes.ts` expone `/` y `/my-applications`; `routes/misc.routes.ts:267` duplica `/ai/cooldown` ya existente en `routes/ai.routes.ts:117`.
- **Código muerto / no usado**: `AI_RANKING_COOLDOWN_MS` (`management.ts:20`), `BASELINE_ANOMALIES`, `estadoVacanteEnum` y `userRoleEnum` (`validator.ts:162-172`), `SendEmailCommand` importado sin uso en 4 archivos, `buildJobNetTextEmail` probablemente solo testeado, barrels `handlers/{applications,jobs,moderator,posts,profile,wsHandlers}.ts` que ocultan imports reales, `src/scripts/*` (correos personales/plantillas demo) dentro de `src/` que se compila con `tsc` (`rootDir: ./src`).

### 3.4 `any` y tipado débil (S2/S3)

**235 ocurrencias en `src/`** (sin contar tests). Archivos con más concentración:

| Archivo                                                     | `any` aprox. | Ejemplos                                                                                                                        |
| ----------------------------------------------------------- | -----------: | ------------------------------------------------------------------------------------------------------------------------------- |
| `handlers/jobs/vacancies.ts`                                |           22 | `profilesItems: any[]`, `lastEvaluatedKey: any`, `bodyContent: any`, `item: Record<string, any>`, `event.requestContext as any` |
| `handlers/admin/analytics.ts`                               |           18 | `vacancy: any` en 5 helpers, `queryAll/scanAll → Promise<any[]>`                                                                |
| `handlers/profile/activity.ts`                              |           16 | `items: any[]`, `requestContext as any`, `error: any`                                                                           |
| `handlers/support/tickets.ts`                               |           16 | `event: any, auth: any`, `tickets: any[]`, `(a: any, b: any)`                                                                   |
| `handlers/wsAuthorizer.ts`                                  |           14 | `event: any`, `(event as any).queryStringParameters`, `payload as any`                                                          |
| `handlers/moderator/common.ts`                              |           11 | `getEndpoint(event: any)`, `payload: any`, `catch (err: any)`, `items: any[]`                                                   |
| `handlers/profile/userProfile.ts`                           |           11 | `Record<string, any>`, `updatedItem: any`, `catch (err: any)`                                                                   |
| `utils/deepseekService.ts`                                  |           11 | `experience?: any[]`, `(await response.json()) as any`, `parsed: any`                                                           |
| `handlers/posts/postsCrud.ts`                               |           10 | `postsMap: Record<string, any>`, `(p: any)` en cada filter/map                                                                  |
| `handlers/moderator/governance.ts`                          |            8 | `attrs: any`, `vacanciesItems: any[]`                                                                                           |
| `utils/aiModeration.ts`                                     |            3 | `data as any` ×3 + `JSON.parse(...) as ModerationAiResult` sin validar                                                          |
| `utils/dtoEnricher.ts`                                      |            4 | `[key: string]: any` en `JobItemInput` y `EnrichedJobItem`, `enrichProfileItem(item: any): any`                                 |
| `utils/validator.ts`                                        |            3 | `Record<string, any>` para headers, `T = any` por defecto                                                                       |
| `handlers/ws/{chatHttp,appealHttp,messaging,connection}.ts` |      5–7 c/u | `event: any`, `body: any`, `messageItem: any`, `catch (error: any)`                                                             |
| Resto                                                       |          ~80 | `catch (err: any)` en 20+ sitios, `(error as any).name` en `apply.ts:461`, etc.                                                 |

**Causas raíz:**

1. No existen tipos de entidades de dominio ni de ítems DynamoDB (`UserProfileItem`, `VacancyItem`, `ApplicationItem`, ...).
2. `event` de API Gateway se tipa como `any` en lugar de `APIGatewayProxyEventV2`/`APIGatewayProxyEvent` con `requestContext.authorizer` tipado.
3. Errores se manejan como `unknown` y se castean a `any` para leer `.name/.statusCode/.message`.
4. Respuestas de SDK (`docClient.send`) son genéricas y se indexan libremente.
5. `eslint.config.mjs:21` desactiva `@typescript-eslint/no-explicit-any: "off"`.

### 3.5 Antipatrones (catálogo completo)

#### A. Estructurales / arquitectónicos

1. **Fat handlers**: handlers de 300–1,370 líneas con validación + orquestación + acceso a datos + notificaciones + emails + WS. (`incidents.ts`, `vacancies.ts`, `tickets.ts`, `userProfile.ts`, `management.ts`, `messaging.ts`).
2. **Dependencias invertidas**: `utils/*` importan `handlers/*/common` (§2.3).
3. **Múltiples fuentes de verdad**: clientes AWS, `tableName`, `headers`, reglas de auth, modelos de notificación, formatos de chat, mapeos de entidades.
4. **Barrel files que filtran todo**: `handlers/*/index.ts` hacen `export *` de `common` (clientes, tableName) y de handlers; `routes` importan del barrel, acoplando routing a implementación.
5. **Adapter Lambda→Express sintético** (`middlewares/adapter.ts`): construye un `APIGatewayProxyEvent` falso con valores inventados (`accountId: "123456789012"`, `apiId: "jobnet-express-api"`), re-serializa el body con `JSON.stringify`, y vuelve a parsear la respuesta con `JSON.parse` para `res.json`. En local se pierde streaming/status real y se paga doble serialización; en Lambda se usa `@codegenie/serverless-express` sobre el mismo Express. Útil como puente, pero debe aislarse tras una interfaz `HttpAdapter` y dejar de filtrar `any`.
6. **Dos mecanismos de despliegue/ejecución** (Express local vs Lambda) compartiendo handlers acoplados a `APIGatewayProxyEvent`; `lambda.ts` mezcla una "acción interna" `SYNC_TERMS` por `event.jobnetInternalAction` en el handler HTTP.
7. **`dotenv.config()` dentro de utilidades** (`aiConfig.ts:10-13`, `server.ts:2`) y `process.env` leído en el momento de importar el módulo (`DEFAULT_DEEPSEEK_API_KEY` en `aiConfig.ts:18`, `DEEPSEEK_API_URL/MODEL` en `deepseekService.ts:70-71`, `webPushService.ts:48` autoconfigura al cargar) → configuración congelada y tests dependientes del orden de imports.
8. **Imports dinámicos `await import(...)` dentro de hot paths** para evitar (supuestamente) ciclos: `vacancies.ts` 7, `postsCrud.ts` 3, `interactions.ts` ×2, `appeals.ts`, `skills.ts`, `userProfile.ts` (import flotante sin await). Rompen tree-shaking/lazy bundling, complican tests y son señal de ciclos de dependencia.

#### B. Acceso a datos / DynamoDB

9. **`ScanCommand` en rutas de usuario** (20 usos en 12 archivos): `postsCrud.getPosts`, `support.getMySupportTickets`, `support.getAllSupportTickets`, `moderator.{appeals,governance,incidents,skills,suspensions,verifications}`, `admin/analytics`, `moderator/common.syncCompanyIncidents` (3 scans), `moderatorNotifier` fallback, `webPushService.getAllPushSubscribers`. Coste O(tabla), throttling y latencia.
10. **N+1 queries**: `getJobs` hace query GSI1 de todas las vacantes y **luego un `QueryCommand` por cada vacante** para likes/bookmarks/comments (`vacancies.ts:246-299`), más query completa de perfiles para empresas suspendidas (`vacancies.ts:77-110`). `getPosts` hace Scan de toda la tabla y luego un `Get` por autor (`postsCrud.ts:108-136`). `getAllPushSubscribers` Scan + `Get` por usuario (`webPushService.ts:371-396`). `getProfileBookmarks` N gets por bookmark. `updateApplicationStatus` 2 updates + 2 gets secuenciales.
11. **Paginación/filtrado en memoria**: `getJobs` trae **todas** las vacantes y perfiles y filtra/pagina en memoria (`vacancies.ts:114-243`); `getPosts` filtra autor/bookmarks en memoria; `getAllSupportTickets` ordena en memoria; `profile/activity` pagina IDs en memoria. `queryAll` de analytics corta a 50 páginas (truncado silencioso).
12. **Búsqueda con `new RegExp(q, "i")` sobre input del usuario** (`vacancies.ts:207`) → ReDoS/errores de sintaxis con `[`, `(`; además no usa índice.
13. **Sin transacciones** (`TransactWriteCommand` no se usa en ningún lugar): postulación escribe 3 ítems + 2 copias de aplicación + mensaje de chat por separado (`apply.ts:198-235`); si falla el segundo `Put` queda inconsistencia. `updateApplicationStatus` actualiza dos copias por separado. Registro de suspensión crea 5 ítems sin transacción (`moderator/common.ts:429-510`). Cancelaciones/borrados parciales.
14. **Sin idempotencia salvo parches**: chats revisan duplicados con `Query + FilterExpression messageId` (`messaging.ts:88-114`), no con `ConditionExpression` sobre la clave; ids con `Math.random().toString(36)` (colisiones posibles, 38 usos vs 6 `randomUUID`).
15. **Escrituras que sobreescriben sin condición**: `updateProfile` hace `PutCommand` con `{...baseItem, ...safeBody}` (`userProfile.ts:164-180`) → lost updates; `updateCatalogItem` igual (`catalog.ts:266-278`); no hay `ConditionExpression`/versionado.
16. **Claves construidas por concatenación de strings en cada archivo** (319 `TableName`, `VACANCY#`, `USER#`, ...). Sin `keys.ts`; algunos handlers aceptan ids con `#` (p. ej. `catalog.ts` valida id solo en create, no en update/delete; `interactions.ts` no valida `id` con `safeIdSchema`) → inyección de delimitadores en claves.
17. **Fallbacks "silenciosos" que ocultan errores**: `getJobs` ignora errores de interacciones (`catch {}` línea 295); `profile/common.ts:137` catch vacío; `support/tickets.ts:288` catch vacío para caer a Scan; `management.ts:664` catch vacío; `appealHttp.ts:254`, `messaging.ts:154,363`; `moderator/common.ts:144`.
18. **Degradación a Scan si GSI falla**: `analytics.ts` (2 fallbacks), `support/tickets.ts:292-304`, `moderatorNotifier.ts:55-76` — enmascara errores de índice/datos y multiplica coste.
19. **Campos "estado" conflictivos en la misma entidad**: vacante guarda `estado` (Activa/PAUSADA/CERRADA/EVALUACION/Eliminada) pero TTL de suspensión escribe `estatus: "Oculta"` y `suspendida`; analytics normaliza `estado` a minúsculas; `vacancies.getJobs` compara `estado === "PAUSADA"` (mayúsculas) mientras `createJob` guarda `"Activa"` (capitalizado) y filtros usan `j.estado === "CERRADA"`. Inconsistencia de casing que ya produce filtros que no coinciden.
20. **Contadores atómicos mal implementados**: ver A19; además `shareJob`/`sharePost` usan `ADD sharesCount` sobre `METADATA` pero `getJobs` lee `item.sharesCount` del mismo ítem OK; `counterHelper` usa `SK: "METADATA"` hardcodeado, acoplado al layout.

#### C. Manejo de errores, validación y respuestas

21. **`catch (error) { return { statusCode: 500, body: JSON.stringify({ error: (error as Error).message }) } }`** repetido en 90 handlers → filtra mensajes internos de AWS/DynamoDB al cliente y no distingue 4xx de 5xx.
22. **Códigos de estado semánticamente inconsistentes**: `applyToJob` devuelve 400 para vacante cerrada/pausada/límite (debería 409/422), `ConditionalCheckFailedException` 409 ok; `catalog.create` 400 para duplicado (409); `interactions` 400 para faltantes y algunos handlers devuelven 200 con `{success:false}`; `authHelper` falla abierto en algunos flujos (p. ej. `updateApplicationStatus` no verifica auth en absoluto; `getJobApplicants` no verifica auth; `createJob` permite `empresaUuid` del body sin exigir sesión).
23. **Mensajes de error mezclando inglés/español** (`"Missing path parameter 'id'"`, `"Falta el parámetro 'id' de la vacante"`, `"Job not found"`, `"Vacante no encontrada"`, `"Invalid JSON body"`). Sin código de error estable (`code`) salvo en `validator.ts`.
24. **Validación de entrada incompleta y duplicada**: schemas Zod solo en ~10 handlers; alias aceptados a mano (`title || titulo`); `safeIdSchema` se usa en unos endpoints y no en otros; `limit`/`page` con `Number(...)` sin comprobar NaN/negativos (`vacancies.ts:58-59`); `size` con `parseInt` sin tope superior de dígitos; `validateSchema` crea respuestas con headers por defecto.
25. **Body limit 15mb global** para JSON/urlencoded (`app.ts:71-72`) aunque los uploads van por presigned URL (5MB); sobredimensionado y riesgo de memoria.

#### D. Seguridad / autorización

26. **`authHelper` acepta cabeceras `x-user-id`/`x-user-role`/`x-user-email` en cualquier entorno** (sin comprobar `IS_OFFLINE`/`NODE_ENV`), contradiciendo `rules.md §4B` ("En producción debe ser ignorada"). Cualquier cliente que alcance la API sin authorizer puede suplantar ADMIN/MODERATOR con 3 cabeceras (`authHelper.ts:168-190`). Agravado por `app.ts` CORS permisivo (`callback(null, true)` siempre, línea 38) y por `updateProfile`/`createJob` que confían en ello.
27. **Endpoints sin autorización**: `updateApplicationStatus` (`management.ts:194-546`) no llama a `extractAuthContext` → cualquiera con `jobId`/`candidateId` puede cambiar el estado, disparar emails/push y meter mensajes al chat como empresa; `getJobApplicants` (`management.ts:26-71`) expone cartas de presentación de todos los postulantes sin auth; `applyToJob` toma `body.candidateId` si no hay auth (`apply.ts:36`); `getJobs` acepta `companyId` arbitrario para incluir pausadas; `listProfiles` público devuelve todos los perfiles (incluido email) sin paginar (`userProfile.ts:213-264`); `getUploadPresignedUrl` no exige auth y confía en `query.userId`/`folder` para construir la key (`uploads.ts:11-14,132`) → cualquiera puede pedir URLs firmadas de subida en nombre de otro; `sendNotificationEmail` no exige auth y permite enviar emails arbitrarios con la plantilla oficial (`uploads.ts:157-188`) → vector de phishing; `getAllSupportTickets`/otros confían en cabecera `x-user-role` manual (`tickets.ts:247-258`, `governance.ts:182-197`, `disputes.ts:362,519`, `incidents.ts:372-395`, `vacancies.ts:783-802,1104-1131`, `profile/activity.ts:145-155`).
28. **Chequeos de rol con substring**: `groups.some(g => g.toUpperCase().includes("MOD"))` y `scopes.some(s => s.toLowerCase().includes("admin"))` / `includes("mod")` (`authHelper.ts:84-89,143-148`, `wsAuthorizer.ts:79,83-86`) → un scope `jobnet/administration-read` o grupo `MODEL_TEAM` conceden privilegios.
29. **Verificador JWT sin restricciones de cliente/token**: `CognitoJwtVerifier.create({ userPoolId, tokenUse: null, clientId: null })` (`authHelper.ts:18-22`, `wsAuthorizer.ts:13-17`); `wsAuthorizer.getVerifier()` no cachea instancia (crea verificador por conexión). En local, `wsAuthorizer` permite `Allow` como `mock-user-id` sin token y toma `role` desde query string/header (`wsAuthorizer.ts:35-50`).
30. **Bypass de test en código de producción**: `NODE_ENV === "test"` / `isTest` leído en 11 archivos (66 menciones) para saltar autorización o usar `candidateId` del path (`chatHttp.ts:29-40`, `notifications.ts:29-34`, `terms.ts:293-294`, `moderator/verifications.ts:12`, `suspensions.ts:38,126,309`, `governance.ts:96`, `incidents.ts:370-384`, `uploads.ts:203-205`, `vacancies.ts:65,795`). Si `NODE_ENV` se configura mal en despliegue, se desactiva la seguridad.
31. **Privacidad de datos en logs**: `console.log("PostConfirmation Trigger Event:", JSON.stringify(event))`, `wsAuthorizer` loguea el evento completo (incluye token en query/header), `lambdaSuspensionExpiry` loguea todo el evento, `messaging.ts` loguea conexiones. PII/tokens en CloudWatch.
32. **Secretos en código**: clave privada VAPID (N1), `DEFAULT_DEEPSEEK_API_KEY` exportado aunque vacío por env, `.env` real presente en disco y `deploy-back.ps1` copia `.env` dentro del ZIP desplegado (`deploy-back.ps1:70-73`) → credenciales de IA/terceros viajan en el paquete Lambda si el `.env` las incluye.
33. **CORS**: `allowedOrigins` incluye CloudFront/localhost fijos; `origin.endsWith(".cloudfront.net")` y `.franciscojgh.com` aceptan cualquier subdominio de terceros en CloudFront; y el fallback devuelve `true` para todos, así que la allowlist es decorativa (`app.ts:17-39`). Con `credentials: true` y `Allow-Origin: *` en respuestas de handlers hay incoherencia.
34. **`getViewPresignedUrl`** solo comprueba `auth.isAuthenticated` (cualquier usuario autenticado puede firmar cualquier key `uploads/...` de otro usuario) (`uploads.ts:202-239`); no valida pertenencia del prefijo `uploads/<folder>/<userId>/...`.
35. **`postConfirmation`**: si `DYNAMODB_TABLE` no está definido no guarda el usuario (`postConfirmation.ts:210`) y no devuelve error; usa `event.request.clientMetadata` como rol/`solicitudRol` sin validar permitidos; `rfc`, `razonSocial`, `RFC` sin sanitizar; errores de DynamoDB distintos de RF-74 se silencian (`catch` vacío en líneas 201-206).
36. **`verifyNativeAccountPassword`** usa `InitiateAuth USER_PASSWORD_AUTH` para validar contraseña; OK funcionalmente, pero se crea un `CognitoIdentityProviderClient` nuevo por llamada (`getCognitoClient()` en `userProfile.ts:429-432`).
37. **Upload presigned**: `ContentType: query.contentType || undefined` sin allowlist de MIME; `folder` sin allowlist; `userId` del query; `publicUrl` asume bucket público; extensión `gif` permitida en chat sin moderación; no valida doble extensión de forma exhaustiva (`knownExtensions` no incluye `pdf`? sí; pero lista `exe/bat` y luego chequea `parts.length > 2`).
38. **`sendChatMessageHttp`** permite `body.senderId` cuando no hay auth si `isTestMode` o `senderId` viene en body (línea 135: `if (!auth.isAuthenticated && !isTestMode && !body.senderId)` → si hay `body.senderId` no exige token), y usa `senderId = auth.userId || body.senderId`.

#### E. Observabilidad / calidad

39. **Logging con `console.*`** y mensajes ad hoc; sin `requestId`, sin niveles, sin correlación, sin redacción de PII.
40. **ESLint desactiva `no-explicit-any`**; no hay reglas de `no-floating-promises` (varias promesas sin await/catch: `vacancies.ts:433`, `apply.ts:433-449` `.catch` sí, pero `moderator/incidents.ts` varias), ni `no-misused-promises`.
41. **`tsconfig.json` débil**: sin `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noUnusedLocals`, `noUnusedParameters`.
42. **Cobertura**: `vitest.config.ts` exige 100% líneas/funciones/ramas/statements pero 20+ módulos fuente no tienen test directo (p. ej. `moderator/common.ts`, `anomalyDetector`, `moderatorNotifier`, `webPushService`, `aiConfig`, `middlewares/adapter`, `lambda*.ts`); si el umbral se aplica de verdad, hay líneas excluidas o no se está ejecutando; si no, es una falsa garantía. Los tests están fuertemente acoplados a mocks de `docClient.send` en orden.
43. **Scripts y artefactos**: `src/scripts/*.ts` y `.py` dentro de `src/`; `scripts/` en raíz con JS sueltos (`cleanup.js`, `delete_data.mjs`, `truncate-db-except-profiles.js`, etc.) peligrosos sin guardas; `dist/`, `coverage/`, `public/` en el repo sin política clara.
44. **Duplicación de rutas / aliases confusos**: ver §3.3.2 (último bullet) y `routes/misc.routes.ts` (que además monta `/profiles`, `/terms/version`, `/push/vapid-key`, `/upload-url`, `/notify` en la raíz sin prefijo de dominio).

---

## 4. Arquitectura objetivo

### 4.1 Principios

1. **Interfaces delgadas, aplicación rica**: el handler/controller solo adapta transporte (HTTP/WS/Lambda trigger) → valida con Zod → llama a un caso de uso → mapea resultado/error a respuesta. Cero SDK de AWS en `interfaces/`.
2. **El dominio no sabe de AWS, Express ni Lambda**: entidades, enums, errores de dominio, reglas puras.
3. **La infraestructura implementa puertos**: repositorios DynamoDB, email SES, storage S3, push, WS, IA. Se inyectan por composición (factories por defecto, fáciles de sustituir en tests).
4. **Dependencias hacia adentro**: `interfaces → application → domain`; `infrastructure → domain` (implementa puertos definidos en `domain` o `application`); `shared` no importa nada de `modules/`.
5. **Un único kernel transversal** (`src/shared/`): config, logger, errors, http, auth, ids, time, pagination, validation.
6. **Compatibilidad explícita**: los DTO de respuesta preservan la forma actual (incluidos alias legacy de campos) mediante mappers en `interfaces/http/mappers` o `modules/*/presentation`; el dominio trabaja con nombres canónicos.
7. **Fail fast**: configuración validada al arranque (Zod), errores no silenciados, sin fallbacks a valores de producción.

### 4.2 Estructura de carpetas propuesta

```
src/
├── config/
│   └── env.ts                       # Zod schema de entorno + export `env` tipado (única lectura de process.env)
├── shared/
│   ├── errors/
│   │   ├── app-error.ts             # AppError, ValidationError, UnauthorizedError, ForbiddenError, NotFoundError, ConflictError, TooManyRequestsError, UpstreamError, InternalError
│   │   └── error-mapper.ts          # toHttpResponse(err, requestId)
│   ├── http/
│   │   ├── response.ts              # ok(data, status?), created(data), noContent(), fail(code, message, details?)
│   │   ├── handler.ts               # withHttp(handler, { schema?, auth?, roles? }) wrapper
│   │   ├── request-parsers.ts       # parseBody(schema), parseQuery(schema), parseParams(schema)
│   │   └── cors.ts                  # buildCorsHeaders(origin), resolveCorsOrigin(origin)
│   ├── auth/
│   │   ├── roles.ts                 # enum Role { CANDIDATE, ORGANIZATION, ADMIN, MODERATOR, PENDING }
│   │   ├── auth-context.ts          # tipos AuthContext, AuthSource
│   │   ├── token-verifier.ts        # singleton CognitoJwtVerifier + verifyBearerToken()
│   │   ├── resolve-auth.ts          # resolveAuthContext(event) desde authorizer/JWT (cabeceras solo si env.offline)
│   │   └── guards.ts                # requireAuth, requireRole, requireOwnerOrRole, assertSameUser
│   ├── db/
│   │   ├── client.ts                # singleton DynamoDBDocumentClient
│   │   ├── table.ts                 # getTableName(), nombres de GSI
│   │   ├── keys.ts                  # builders: userPk, notificationSk, vacancyPk, applicationSk...
│   │   ├── pagination.ts            # queryAllPages, queryPage, encode/decode cursor
│   │   ├── updates.ts               # buildUpdateExpression(partial), buildCondition(...)
│   │   └── errors.ts                # isConditionalCheckFailed(err), isTransactionCanceled(err)
│   ├── ids.ts                       # newId(prefix?) = randomUUID()/ULID; deterministic ids
│   ├── time.ts                      # nowIso, toEpochSeconds, addDays, daysBetween
│   ├── logger.ts                    # logger.info/warn/error({ requestId, module, ... })
│   ├── result.ts                    # Result<T,E> (opcional) para casos de uso
│   └── validation/
│       ├── schemas.ts               # safeIdSchema, safeText, paginationSchema, mongo/date schemas
│       └── enums.ts                 # RoleEnum, VacancyStatusEnum, ModalityEnum, ApplicationStatusEnum, ...
├── modules/                         # vertical slices por dominio
│   ├── identity/
│   │   ├── domain/                  # User, Profile, roles, policies
│   │   ├── application/             # getProfile, updateProfile, listProfiles, deleteAccount, registerUser (postConfirmation)
│   │   ├── infrastructure/          # user.repository.ts, cognito.service.ts, profile.mapper.ts
│   │   └── presentation/            # controllers (http handlers) + schemas + routes
│   ├── jobs/
│   │   ├── domain/                  # Vacancy, VacancyStatus, VacancyErrors, expiration rules
│   │   ├── application/             # create/update/delete/get/list, expireVacancies, vacancy-permissions
│   │   ├── infrastructure/          # vacancy.repository.ts, catalog.repository.ts
│   │   └── presentation/            # controllers, schemas, routes
│   ├── applications/
│   │   ├── domain/                  # Application, ApplicationStatus, cooldown rules, ATS ranking types
│   │   ├── application/             # applyToJob, listJobApplicants, listMyApplications, updateStatus, rankApplicants, getRanking, cooldown
│   │   ├── infrastructure/          # application.repository.ts, ai-ranking.repository.ts, cooldown.repository.ts
│   │   └── presentation/
│   ├── social/                      # posts + interacciones genéricas
│   │   ├── domain/                  # Post, Comment, Reaction (targetType = POST | VACANCY)
│   │   ├── application/             # posts-crud, toggle-reaction, comments, share
│   │   ├── infrastructure/          # post.repository.ts, interaction.repository.ts
│   │   └── presentation/
│   ├── messaging/                   # chat 1:1, soporte y apelaciones
│   │   ├── domain/                  # ChatMessage, SupportTicket, AppealThread, locks
│   │   ├── application/             # chat.service.ts (shared by WS + HTTP), support-ticket.service.ts, appeal.service.ts
│   │   ├── infrastructure/          # chat.repository.ts, support.repository.ts, appeal.repository.ts, ws-broadcaster.ts
│   │   └── presentation/            # http controllers + ws route handlers (connection, sendMessage)
│   ├── moderation/
│   │   ├── domain/                  # Incident, Suspension, Verification, SkillSuggestion, AuditLog, policies
│   │   ├── application/             # incidents, suspensions, disputes, governance, verifications, skills, audit.service.ts
│   │   ├── infrastructure/          # incident.repository.ts, suspension.repository.ts, audit.repository.ts, verification.repository.ts
│   │   └── presentation/
│   ├── notifications/
│   │   ├── domain/                  # Notification, PushSubscription
│   │   ├── application/             # notification.service.ts (crear + push), list/read/delete, broadcast, push-subscriptions
│   │   ├── infrastructure/          # notification.repository.ts, push-subscription.repository.ts, web-push.gateway.ts
│   │   └── presentation/
│   ├── ai/                          # moderación + ranking (puertos + adaptadores)
│   │   ├── domain/                  # ModerationResult, ModerationContext, RankingResult
│   │   ├── application/             # moderation.service.ts (prefiltro → IA → media), ranking.service.ts
│   │   └── infrastructure/          # providers/{deepseek.provider.ts, gemini.provider.ts, provider.router.ts}, prompts.ts
│   ├── catalog/                     # catálogo de habilidades/categorías
│   ├── admin/                       # analytics, terms
│   ├── storage/                     # presigned URLs, moderación de media, borrado S3
│   └── communication/               # email service (SES) + templates (jobsnet-email.layout.ts + templates por caso)
├── infrastructure/
│   ├── aws/
│   │   ├── dynamo.client.ts         # singleton (incluye modo offline)
│   │   ├── ses.client.ts            # singleton
│   │   ├── s3.client.ts             # singleton
│   │   ├── cognito.client.ts        # singleton
│   │   └── apigw-ws.client.ts       # factory por endpoint con caché
│   ├── express/
│   │   ├── app.ts                   # helmet, cors desde config, json limit 1mb, health, router, error handler
│   │   ├── lambda-adapter.ts        # adaptHandler tipado (APIGatewayProxyEvent/Result)
│   │   └── router.ts                # monta routers de módulos (sin barrels)
│   └── lambda/
│       ├── http.ts                  # entrypoint API (serverless-express + internal actions separadas)
│       ├── ws.ts                    # router WS tipado
│       ├── ws-authorizer.ts
│       ├── post-confirmation.ts
│       ├── custom-message.ts
│       └── suspension-expiry.ts     # DynamoDB Stream handler tipado
├── routes/                          # (opcional) se mantiene si se prefiere composition root delgado;
│                                    # en la estructura objetivo los routers viven en modules/*/presentation
└── scripts/                         # solo utilidades de migración/backfill con guardas de entorno (fuera del bundle)
```

> **Nota de migración**: no hace falta mover todo de golpe. Los archivos actuales se convierten progresivamente en _fachadas_ que delegan en los nuevos módulos, manteniendo las rutas y los nombres de export de los handlers hasta completar cada dominio. Así los tests existentes siguen pasando y se eliminan al final.

### 4.3 Flujo de una petición (objetivo)

```
API Gateway / Express local
  └─ lambda-adapter (convierte a HttpRequest normalizado: method, path, params, query, headers, body, auth)
       └─ withHttp(controller, { schema?, auth?, roles? })
            ├─ resolveAuthContext(event)  [solo authorizer/JWT; headers x-user-* únicamente si env.offline]
            ├─ guards (requireAuth / requireRole / requireOwner)
            ├─ parseBody/Query/Params con Zod (400 VALIDATION_ERROR uniforme)
            ├─ useCase.execute(input, { actor })  ← aplicación
            │     ├─ domain rules
            │     ├─ repository (DynamoDB) / gateway (S3, SES, push, WS, IA)
            │     └─ lanza AppError tipado o devuelve Result
            └─ http.ok(dto) | error-mapper → { statusCode, headers, body }
```

Regla ESLint: `interfaces/**` no puede importar `@aws-sdk/*`; `application/**` no puede importar `@aws-sdk/*` ni `express`; `domain/**` no puede importar nada fuera de `domain/` y `shared/errors`.

### 4.4 Convenciones de nombres

| Ámbito                  | Regla                                                                                                                                                      | Ejemplos                                                                                                                                    |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Archivos                | `kebab-case` con sufijo por rol                                                                                                                            | `vacancy.repository.ts`, `apply-to-job.usecase.ts`, `create-vacancy.schema.ts`, `vacancy.controller.ts`, `vacancy.mapper.ts`, `ds-error.ts` |
| Carpetas                | `kebab-case` plural para módulos                                                                                                                           | `modules/applications/`, `shared/http/`                                                                                                     |
| Tipos/interfaces        | `PascalCase`, sin prefijo `I`                                                                                                                              | `Vacancy`, `AuthContext`, `NotificationRepository`                                                                                          |
| Constantes              | `SCREAMING_SNAKE_CASE`                                                                                                                                     | `MAX_ACTIVE_VACANCIES_PER_HOUR`, `AI_COOLDOWN_SECONDS`                                                                                      |
| Funciones/vars          | `camelCase` en inglés                                                                                                                                      | `buildVacancyKeys`, `assertVacancyOwner`, `sendStyledEmail`                                                                                 |
| Código                  | **inglés** para identificadores, comentarios y errores técnicos; mensajes de usuario final permanecen en español (i18n-ready por `messages.ts` por módulo) | `NotFoundError("VACANCY_NOT_FOUND", "Vacante no encontrada")`                                                                               |
| Dominio vs persistencia | Dominio en inglés canónico; mappers convierten a/desde el shape persistido/HTTP legacy                                                                     | `Vacancy.title` ↔ `titulo`/`title`; `Vacancy.modality` ↔ `modalidad`/`modality`                                                             |
| Rutas/HTTP              | recursos en inglés o se mantienen las actuales por contrato (no romper frontend)                                                                           | mantener `/jobs`, `/profile`, `/support`, `/moderator`                                                                                      |
| Colecciones/estados     | enums en `UPPER_SNAKE_CASE`                                                                                                                                | `VacancyStatus.ACTIVE = "ACTIVA"` (valor de wire)                                                                                           |
| Tests                   | `*.spec.ts` o `*.test.ts` co-locado con el archivo probado; fixtures en `testing/fixtures/`                                                                | `apply-to-job.usecase.test.ts` con `InMemoryApplicationRepository`                                                                          |

### 4.5 Nombres específicos → nombres genéricos (renombres concretos)

| Actual                                                                                           | Nuevo                                                                                                                                                                     | Motivo                                                   |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `deepseekService.ts` (con código Gemini y ATS)                                                   | `modules/ai/infrastructure/providers/{deepseek.provider.ts, gemini.provider.ts}` + `modules/ai/application/{moderation.service.ts, ranking.service.ts}`                   | Desacoplar proveedor de capacidad                        |
| `aiModeration.ts`                                                                                | `modules/ai/application/moderation.service.ts` (`moderateText`, `moderateImage`, `moderateDocument`)                                                                      | Nombre genérico; proveedor detrás de puerto `AiProvider` |
| `geminiModeration.ts`                                                                            | **Eliminar**                                                                                                                                                              | Alias `@deprecated`                                      |
| `getDeepSeekApiKey`, `DEFAULT_DEEPSEEK_API_KEY`, `DEEPSEEK_API_URL`, `DEEPSEEK_MODEL`            | `ProviderConfig` interno en `aiConfig`/`providers/*`; no exportar desde barrels                                                                                           | Específico de proveedor                                  |
| `rankCandidatesForVacancyWithDeepSeek` / `...WithAi`                                             | `rankCandidates(usecase)` + `RankingProvider`                                                                                                                             | Un solo nombre                                           |
| `moderateTextWithDeepSeek/Gemini`, `moderateImageWith...`, `moderateDocumentWith...`             | métodos privados de cada `AiProvider` (`moderateText`, `moderateImage`, `moderateDocument`)                                                                               | Contrato uniforme                                        |
| `getAdminAnalytics` → `analytics.controller.ts#getAdminAnalytics`                                | `getAdminAnalyticsController` (o `handleGetAnalytics`) + `GetAdminAnalyticsUseCase`                                                                                       | Rol explícito                                            |
| `handler` genérico en `wsAuthorizer.ts`, `postConfirmation.ts`, `customMessage.ts`, `lambda*.ts` | `handleWsAuthorize`, `handlePostConfirmation`, `handleCustomMessage`, `handleHttp`, `handleWsEvent`, `handleSuspensionExpiry` y export `handler` como alias de entrypoint | Trazabilidad                                             |
| `resolveModeratorRoleContext` (solo soporte)                                                     | `resolveActorRole` en `shared/auth` (usado por todos)                                                                                                                     | Genérico y único                                         |
| `resolveChatIncidentParties`                                                                     | `ChatPartiesResolver` en módulo messaging/moderation                                                                                                                      | Elimina fallback fake                                    |
| `isOffline` (8 copias)                                                                           | `env.isOffline`                                                                                                                                                           | Único                                                    |
| `headers`, `corsHeaders`, `defaultCorsHeaders`                                                   | `buildResponseHeaders(origin)` en `shared/http/cors.ts`                                                                                                                   | Único                                                    |
| `tableName`, `bucketName` (8+ copias)                                                            | `env.dynamoTableName`, `env.s3BucketName`                                                                                                                                 | Único                                                    |
| `APP_BASE_URL` (local en `customMessage.ts`)                                                     | `env.appBaseUrl`                                                                                                                                                          | Único                                                    |
| `getEndpoint` (3 copias)                                                                         | `WsBroadcaster.endpointFor(requestContext)`                                                                                                                               | Único                                                    |
| `resolveRegion` con ciudades hardcodeadas                                                        | `GeoCatalog.resolveRegion(location)` configurable / `config.geo.regions`                                                                                                  | Genérico                                                 |
| `Toluca`/`Estado de México` defaults                                                             | `env.defaultLocation` / constante de dominio configurable                                                                                                                 | Genérico                                                 |
| `CounterAttribute` (4 contadores de posts y vacantes)                                            | `ReactionCounters = "likesCount" \| "bookmarksCount" \| "commentsCount" \| "sharesCount"` + `InteractionTarget = "POST" \| "VACANCY"`                                     | Genérico                                                 |
| `JOB#` (legacy)                                                                                  | `VACANCY#` (canónico) en todo el dominio; adapter de lectura soporta `JOB#` temporalmente                                                                                 | Modelo obsoleto                                          |
| `BASELINE_DISPUTE_CHATS`, `BASELINE_ANOMALIES`                                                   | Eliminados de `src/`; fixtures en `testing/fixtures`                                                                                                                      | Datos demo en prod                                       |
| `solicitudRol`, `rolEsperado` (postConfirmation)                                                 | `RoleRequest`, mapeo desde `clientMetadata` validado                                                                                                                      | Nombres canónicos                                        |

### 4.6 Kernel compartido — diseño de abstracciones clave

#### `config/env.ts`

```ts
const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  IS_OFFLINE: z.enum(["true", "false"]).default("false"),
  PORT: z.coerce.number().int().positive().default(3001),
  AWS_REGION: z.string().default("us-east-1"),
  DYNAMODB_TABLE: z.string().min(1), // obligatorio; sin fallback a prod
  S3_UPLOAD_BUCKET: z.string().min(1),
  APP_BASE_URL: z.string().url(),
  CORS_ORIGINS: z.string().transform((s) =>
    s
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean),
  ),
  SES_FROM_EMAIL: z.string().email(),
  COGNITO_USER_POOL_ID: z.string().min(1).optional(),
  COGNITO_CLIENT_ID: z.string().min(1).optional(),
  WS_API_ID: z.string().optional(),
  WS_ENDPOINT_OVERRIDE: z.string().url().optional(), // tests/offline
  VAPID_PUBLIC_KEY: z.string().min(1),
  VAPID_PRIVATE_KEY: z.string().min(1),
  VAPID_SUBJECT: z.string().min(1),
  AI_PROVIDER: z.enum(["deepseek", "gemini", "openai"]).default("deepseek"),
  // resto de variables IA con claves opcionales por proveedor
});
export const env = EnvSchema.parse(process.env); // falla al arrancar si falta algo crítico
```

- Eliminar `dotenv.config()` de utilidades (solo en entrypoints: `server.ts`, `infrastructure/lambda/*` si aplica; en Lambda las env vienen de Terraform).
- `tests/setup.ts` define las variables mínimas antes de importar la app (Vitest `setupFiles`).
- `.env.example` se actualiza y se documenta cada variable; renombrar/usar `DYNAMODB_TABLE` y `S3_UPLOAD_BUCKET` (coincidir con Terraform) y eliminar `TABLE_NAME`/`S3_BUCKET_NAME` o mapearlas en un único punto si hay consumidores externos.

#### `shared/errors/app-error.ts`

```ts
export type ErrorCode =
  | "VALIDATION_ERROR"
  | "INVALID_JSON"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "TOO_MANY_REQUESTS"
  | "UPSTREAM_ERROR"
  | "INTERNAL_ERROR"
  | "VACANCY_NOT_FOUND"
  | "ALREADY_APPLIED"
  | "APPLICATION_LIMIT_REACHED"; /* ... */

export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly statusCode = 500,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}
export class ValidationError extends AppError {
  /* 400 */
}
export class UnauthorizedError extends AppError {
  /* 401 */
}
export class ForbiddenError extends AppError {
  /* 403 */
}
export class NotFoundError extends AppError {
  /* 404 */
}
export class ConflictError extends AppError {
  /* 409 */
}
export class TooManyRequestsError extends AppError {
  /* 429 + retryAfterSeconds */
}
```

- `error-mapper.ts`: `ConditionalCheckFailedException → ConflictError`, `GoneException`, errores de Zod → 400 con `details[]`, y **cualquier error no esperado → 500 `INTERNAL_ERROR` con mensaje genérico**; el detalle se loguea con `requestId` (nunca se devuelve `error.message` de AWS).

#### `shared/http/response.ts` + `shared/http/handler.ts`

```ts
export const ok = <T>(data: T, headers?: Record<string, string>) => response(200, data, headers);
export const created = <T>(data: T, headers?) => response(201, data, headers);
export const noContent = () => response(204, undefined);
export const fail = (err: AppError, requestId: string) =>
  response(err.statusCode, {
    error: err.message,
    code: err.code,
    ...(err.details ? { details: err.details } : {}),
    requestId,
  });
```

- `withHttp(fn, opts)` centraliza: try/catch, `resolveAuthContext`, guards, parse Zod, logging, `error-mapper`. Los handlers existentes se reescriben a ~10–30 líneas.
- `CORS` se genera en un único lugar a partir de `env.corsOrigins`; en API Gateway el header lo fija el gateway, pero el adapter local debe ser coherente.

#### `shared/auth`

```ts
export enum Role {
  CANDIDATE = "CANDIDATO",
  ORGANIZATION = "ORGANIZACION",
  ADMIN = "ADMIN",
  MODERATOR = "MODERATOR",
  PENDING = "PENDIENTE",
}
export interface AuthContext {
  userId: string;
  email?: string;
  role: Role | null;
  roles: Role[];
  isAuthenticated: boolean;
  source: "authorizer" | "jwt" | "offline-header" | "none";
}
```

- `resolveAuthContext(event: APIGatewayProxyEventV2 | APIGatewayProxyEvent)` tipado; **las cabeceras `x-user-*` solo se leen si `env.isOffline`**; `x-user-role` nunca en producción.
- `guards.ts`: `requireAuth(auth)`, `requireRole(auth, [Role.ADMIN])`, `requireAnyRole`, `requireOwnerOrRole(auth, ownerId, [Role.ADMIN, Role.MODERATOR])`.
- Roles desde `custom:role`/`custom:tipoUsuario`/`cognito:groups`/scopes con **match exacto** sobre valores permitidos (sin `.includes("MOD")`).
- Un único verificador Cognito (`token-verifier.ts`) cacheado y compartido por HTTP y WS; `tokenUse: "access" | "id"` y `clientId` según env (documentar decisión).
- Política offline/desarrollo: `env.isOffline` permite cabeceras y usuario mock explícito (`offlineAuthEnabled`), con log de advertencia al arrancar; jamás controlado por `NODE_ENV`.

#### `shared/db/keys.ts` (fuente única del modelo STD)

```ts
export const Keys = {
  user: (id: string) => ({ PK: `USER#${id}` }),
  profile: (id: string) => ({ PK: `USER#${id}`, SK: "PROFILE" }),
  notification: (userId: string, id: string, createdAt: string) => ({
    PK: `USER#${userId}`,
    SK: `NOTIFICATION#${createdAt}#${id}`,
  }),
  pushSubscription: (userId: string, hash: string) => ({
    PK: `USER#${userId}`,
    SK: `PUSH_SUB#${hash}`,
  }),
  wsConnection: (connectionId: string) => ({ PK: `WS_CONNECTION#${connectionId}`, SK: "METADATA" }),
  userWsConnection: (userId: string, connectionId: string) => ({
    PK: `USER#${userId}`,
    SK: `WS_CONNECTION#${connectionId}`,
  }),
  vacancy: (id: string) => ({ PK: `VACANCY#${id}`, SK: "METADATA" }),
  applicationByJob: (jobId: string, candidateId: string) => ({
    PK: `VACANCY#${jobId}`,
    SK: `APP#${candidateId}`,
  }), // decisión: migrar JOB#→VACANCY#
  applicationByCandidate: (candidateId: string, jobId: string) => ({
    PK: `USER#${candidateId}`,
    SK: `APP#${jobId}`,
  }),
  chatMessage: (jobId: string, candidateId: string, createdAt: string, messageId: string) => ({
    PK: `CHAT#${jobId}#${candidateId}`,
    SK: `MSG#${createdAt}#${messageId}`,
  }),
  // ...
};
```

- Todas las claves pasan por builders; `safeIdSchema` se aplica en el borde y los builders rechazan `#` en segmentos.
- `pagination.ts`: `queryPage({ index?, pk, skPrefix?, limit, cursor })` devuelve `{ items, nextCursor, count }`; `queryAllPages()` solo para jobs internos/backfills con límite explícito y error si excede.
- `updates.ts`: `updateFields(key, fields, { condition? })` evita construir expresiones a mano y filtra `undefined`.
- `transactWrite(items)` para invariantes multi-ítem.

#### `domain` por módulo (entidades canónicas)

```ts
// modules/jobs/domain/vacancy.ts
export enum VacancyStatus {
  DRAFT = "BORRADOR",
  ACTIVE = "ACTIVA",
  PAUSED = "PAUSADA",
  CLOSED = "CERRADA",
  UNDER_REVIEW = "EVALUACION",
  SUSPENDED = "SUSPENDIDA",
  DELETED = "ELIMINADA",
}
export interface Vacancy {
  id: string;
  title: string;
  description: string;
  companyId: string;
  companyName: string;
  modality: "PRESENCIAL" | "HIBRIDO" | "REMOTO";
  salary?: number;
  salaryMin?: number;
  salaryMax?: number;
  confidentialSalary: boolean;
  location: { municipality?: string; state?: string; lat?: number; lng?: number };
  skills: string[];
  sectors: string[];
  screeningQuestions: string[];
  status: VacancyStatus;
  availablePositions: number;
  maxApplicants?: number;
  createdAt: string;
  closingAt: string;
  updatedAt: string;
  flags: {
    expiryAlertSent: boolean;
    highDemandAlertSent: boolean;
    hidden: boolean;
    deleted: boolean;
  };
  counters: { shares: number; likes: number; bookmarks: number; comments: number };
}
```

- Mappers `vacancy.mapper.ts`: `fromItem(item: Record<string, unknown>): Vacancy` (tolera aliases legacy al leer: `titulo/title`, `VACANCY#/JOB#`, etc.) y `toItem(vacancy)` que escribe **un solo shape canónico**. Durante la transición, `toLegacyResponse(vacancy)` reproduce los alias que espera el frontend (`title`+`titulo`, etc.) de forma deliberada y documentada.

### 4.7 Catálogo objetivo de entidades y claves DynamoDB

| Entidad                       | PK                                  | SK                                                                                                                              | GSI1PK / GSI1SK                                                                                         | Notas                                                                                                                            |
| ----------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Perfil                        | `USER#<userId>`                     | `PROFILE`                                                                                                                       | `PROFILE` / `ROLE#<role>#STATUS#<accountStatus>`                                                        | Campos canónicos: `role`, `accountStatus`, `name`, `email`, `verification`, ... ; mapper lee `tipoUsuario/estadoCuenta` legacy   |
| Notificación                  | `USER#<userId>`                     | `NOTIFICATION#<createdAt>#<id>`                                                                                                 | —                                                                                                       | Un solo formato (`url`, `read`, `type`), ids UUID/ULID                                                                           |
| Suscripción push              | `USER#<userId>`                     | `PUSH_SUB#<sha256(endpoint)>`                                                                                                   | —                                                                                                       | —                                                                                                                                |
| Conexión WS                   | `WS_CONNECTION#<connId>`            | `METADATA`                                                                                                                      | —                                                                                                       | + `USER#<userId>`/`WS_CONNECTION#<connId>` y `ROLE#MODERATOR`/`WS_CONNECTION#<connId>`                                           |
| Vacante                       | `VACANCY#<id>`                      | `METADATA`                                                                                                                      | `VACANCIES` / `<createdAt>`                                                                             | **Retirar `JOB#`** (ver §6 migración)                                                                                            |
| Interacción vacante           | `VACANCY#<id>`                      | `LIKE#<userId>` / `BOOKMARK#<userId>` (+ `GSI1PK=BOOKMARK#<userId>`, `GSI1SK=VACANCY#<id>`) / `COMMENT#<createdAt>#<commentId>` | —                                                                                                       | Contadores en `METADATA`                                                                                                         |
| Postulación                   | `VACANCY#<jobId>`                   | `APP#<candidateId>`                                                                                                             | GSI2: `CANDIDATE#<candidateId>` / `APP#<appliedAt>#<jobId>` (o copia `USER#` mantenida por transacción) | **Una fuente de verdad**; la vista del candidato se resuelve por GSI (recomendado) o por `TransactWrite` si se conserva la copia |
| Ranking IA                    | `VACANCY#<jobId>`                   | `AI_RANKING`                                                                                                                    | —                                                                                                       | —                                                                                                                                |
| Cooldown IA (vacante/usuario) | `VACANCY#<jobId>` / `USER#<userId>` | `AI_COOLDOWN`                                                                                                                   | —                                                                                                       | TTL `ttl` epoch segundos                                                                                                         |
| Chat 1:1                      | `CHAT#<jobId>#<candidateId>`        | `MSG#<createdAt>#<messageId>`                                                                                                   | —                                                                                                       | Sin `METADATA` obligatorio; idempotencia por `ConditionExpression: attribute_not_exists(PK)`                                     |
| Chat apelación                | `APPEAL_CHAT#<appealId>`            | `MSG#<createdAt>#<msgId>`                                                                                                       | —                                                                                                       | **Decidir una sola PK** (`appealId` canónico; migrar `APPEAL_CHAT#<companyId>` existente)                                        |
| Ticket soporte                | `SUPPORT#<ticketId>`                | `METADATA`                                                                                                                      | `SUPPORT_TICKETS` / `STATUS#<status>#DATE#<ts>`                                                         | —                                                                                                                                |
| Mensaje soporte               | `SUPPORT#<ticketId>`                | `MSG#<createdAt>#<msgId>`                                                                                                       | —                                                                                                       | Sin duplicar `text`/`message`                                                                                                    |
| Post                          | `POST#<id>`                         | `METADATA`                                                                                                                      | `PROFILE`?/ mejor: GSI1 `POSTS#<authorUuid>` / `POST#<createdAt>#<id>`                                  | Añadir GSI para listar por autor y por fecha (elimina Scan de `getPosts`)                                                        |
| Interacción post              | `POST#<id>`                         | `LIKE#`, `BOOKMARK#`, `COMMENT#`                                                                                                | `BOOKMARK#<userId>` / `POST#<id>`                                                                       | Igual que vacante (servicio genérico)                                                                                            |
| Catálogo                      | `CATALOG#<id>`                      | `CATALOG`                                                                                                                       | `CATALOG` / `CATEGORY#<category>`                                                                       | —                                                                                                                                |
| Incidencia                    | `INCIDENT#<id>`                     | `METADATA`                                                                                                                      | GSI1 `INCIDENTS` / `STATUS#<status>#<createdAt>` (nuevo)                                                | Estados `PENDIENTE/EVALUACION/BLOQUEADO/RESUELTO`; elimina scans de moderación                                                   |
| Verificación                  | `VERIFICATION#<companyId>`          | `METADATA`                                                                                                                      | GSI1 `VERIFICATIONS` / `STATUS#<status>#<ts>`                                                           | Unificar prefijo (`VERIFICATION_REQUEST#` → `VERIFICATION#` o alias de lectura)                                                  |
| Suspensión (org)              | `SUSPENSION#<companyId>`            | `GRACE_PERIOD`                                                                                                                  | —                                                                                                       | TTL; estado en `status`                                                                                                          |
| Suspensión (vacante)          | `VACANCY_SUSPENSION#<jobId>`        | `GRACE_PERIOD`                                                                                                                  | —                                                                                                       | **Implementar creación** o retirar la rama TTL huérfana                                                                          |
| Auditoría                     | `AUDIT#<id>`                        | `METADATA`                                                                                                                      | GSI1 `AUDIT_LOGS` / `<timestamp>` (nuevo)                                                               | —                                                                                                                                |
| Términos                      | `CONFIG#TERMS`                      | `CURRENT` / `VERSION#<ts>`                                                                                                      | —                                                                                                       | —                                                                                                                                |
| Dominio bloqueado             | `BLOCKED_DOMAIN#<domain>`           | `METADATA`                                                                                                                      | —                                                                                                       | —                                                                                                                                |

**Reglas de persistencia**: no escribir atributos `null`/`undefined`/`""` (usar `cleanItem` centralizado en `shared/db/sanitize.ts`, obligatorio en repositorios); fechas ISO-8601 UTC en campos canónicos; TTL en segundos epoch; contadores atómicos con `ConditionExpression` correcta y propagación de errores reales (solo tratar `ConditionalCheckFailedException` en decremento, nunca capturar todo).

---

## 5. Plan de ejecución por fases

> Metodología: **refactor strangler** en PRs pequeños hacia `develop` (según `rules.md`), cada fase deja el sistema verde (`npm run check`) y desplegable. Los handlers actuales se conservan como fachada hasta que su dominio quede migrado y los tests de caracterización validen el contrato. Estimación en días-desarrollador (dd) asumiendo 1 dev familiarizado; paralelizable donde se indica.

### Fase 0 — Red de seguridad y línea base (3–4 dd)

**Objetivo:** poder refactorizar sin romper contratos ni producción.

1. **Congelar contrato**: generar un inventario automático de las 60+ rutas Express (`routes/*.ts`) con método, path, handler, auth efectiva, códigos de respuesta y forma de payload (script `scripts/contract-snapshot.ts` o tabla manual en `docs/API_CONTRACT.md`).
2. **Tests de caracterización**: para los flujos críticos (auth, apply, update status, posts, chat WS/HTTP, moderación) añadir tests de integración HTTP contra `app` con mocks de DynamoDB (patrón ya usado en los 595 tests): asegurar status + JSON clave (no snapshots frágiles de todo el body).
3. **Qualidad base**: activar `@typescript-eslint/no-explicit-any: "error"` **solo para archivos nuevos/migrados** vía overrides (o `warn` global + `error` por carpeta `modules/**`), añadir `no-floating-promises`, `no-misused-promises`, `no-console` (con excepción `shared/logger.ts` y scripts), `no-restricted-syntax` para `process.env` fuera de `config/env.ts`.
4. **tsconfig endurecido** por etapas: activar `noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`, `noFallthroughCasesInSwitch`; después `noUncheckedIndexedAccess` y `exactOptionalPropertyTypes` (esta última al final por volumen de fixes).
5. **Seguridad inmediata (hotfix, aunque sea fuera del refactor)**: rotar clave VAPID y moverla a env; eliminar fallback de cabeceras `x-user-*` en producción (`authHelper`); proteger `updateApplicationStatus`, `getJobApplicants`, `getUploadPresignedUrl`, `sendNotificationEmail`; dejar de copiar `.env` en el ZIP de Lambda (`deploy-back.ps1`) y revisar qué variables se inyectan desde Terraform/SSM.
6. **Crear infraestructura de test**: `tests/setup.ts` (env mínimas), `testing/fixtures/{user,vacancy,application,post,...}.ts`, `testing/fakes/` (repositorios en memoria), helper `invokeHandler(handler, event)` tipado.

**Criterios de aceptación F0:** contrato documentado; `npm run check` verde; hotfixes de seguridad desplegados/PR aparte; lint nuevo activo en `src/modules` (aún vacío) y en archivos tocados.

### Fase 1 — Kernel compartido (`src/config`, `src/shared`) (4–5 dd)

**Tareas:**

1. `config/env.ts` con Zod + `config/index.ts`; sustituir progresivamente `process.env` y `dotenv` en `server.ts`, `aiConfig.ts`, `authHelper.ts`, `webPushService.ts`, `deepseekService.ts`, `handlers/**/common.ts`, `wsAuthorizer.ts`, `postConfirmation.ts`, `userProfile.ts`, `notifications.ts`.
2. `shared/logger.ts` (JSON estructurado: `{ level, time, module, requestId, msg, ...meta }`, redacción de `authorization`, `token`, `password`, `email`); reemplazar `console.*` por etapas (primero módulos migrados).
3. `shared/errors/*` + `shared/http/{response,handler,request-parsers,cors}.ts` + tests unitarios (100%).
4. `shared/auth/{roles,auth-context,token-verifier,resolve-auth,guards}.ts`; eliminar duplicación con `wsAuthorizer.ts`; tests de matriz de roles/scopes/grupos (exact match, sin substring).
5. `shared/db/{client,table,keys,pagination,updates,errors,sanitize}.ts`; los 8 `common.ts` actuales pasan a re-exportar desde aquí (misma API pública para no tocar handlers todavía) y se marcan `@deprecated`; luego se eliminan.
6. `shared/ids.ts`, `shared/time.ts`, `shared/validation/{schemas,enums}.ts` (mover `safeIdSchema`, etc. desde `utils/validator.ts`; dejar fachada).
7. `shared/http/cors.ts` + configurar `app.ts` con `env.corsOrigins`, `helmet`, límite body razonable (1–2mb para JSON; uploads por S3).
8. Tests del kernel.

**Criterios de aceptación F1:** un solo cliente DynamoDB, un solo `tableName`, un solo `headers` builder; 0 `process.env` fuera de `config/env.ts` y entrypoints; `extractAuthContext` delega en `shared/auth`; `rules.md` actualizado con las nuevas convenciones; cobertura ≥ 95% en `shared/` y `config/`.

### Fase 2 — Modelo de dominio, mappers y repositorios (5–6 dd)

**Tareas:**

1. Definir entidades y enums canónicos por módulo en `modules/*/domain/` (Vacancy, UserProfile, Application, Post, Notification, Incident, Suspension, SupportTicket, ChatMessage, CatalogItem, AuditLog, ...).
2. Escribir `*.mapper.ts` de lectura tolerante (aliases legacy) y escritura canónica; tabla de compatibilidad de campos en `docs/DATA_MODEL.md` (reemplaza/actualiza `docs/architecture.md`).
3. Repositorios DynamoDB por agregado con interfaz en `domain`/`application` e implementación en `infrastructure`:
   - `UserRepository`, `VacancyRepository`, `ApplicationRepository`, `PostRepository`, `InteractionRepository` (genérico por `targetType`), `NotificationRepository`, `PushSubscriptionRepository`, `ChatRepository`, `SupportTicketRepository`, `AppealRepository`, `IncidentRepository`, `SuspensionRepository`, `VerificationRepository`, `AuditRepository`, `CatalogRepository`, `TermsRepository`, `CooldownRepository`, `BlockedDomainRepository`, `WsConnectionRepository`.
4. `keys.ts` como única fuente de prefijos; validación de segmentos; `sanitize` de atributos vacíos/nulos.
5. Índices nuevos necesarios (documentar en `docs/DATA_MODEL.md` y Terraform en F10): GSI para posts por autor/fecha, incidencias por estado/fecha, verificaciones, auditoría, aplicaciones por candidato (si se opta por GSI en vez de doble escritura), tickets por usuario.
6. Scripts de migración/backfill idempotentes en `scripts/migrations/` (con dry-run y `--confirm`): `JOB#` → `VACANCY#` (aplicaciones, rankings, cooldowns), `targetUrl` → `url`, `NOTIFICATION` unificación, `VERIFICATION_REQUEST#` → `VERIFICATION#`, `APPEAL_CHAT#<companyId>` → `APPEAL_CHAT#<appealId>`, `VACANCY_SUSPENSION#` creación/limpieza, campos `estatus` en vacantes → `estado` canónico.
7. Tests de repositorio con `aws-sdk-client-mock` (o DynamoDB Local) por operación.

**Criterios de aceptación F2:** 0 claves hardcodeadas fuera de `keys.ts` (verificable con grep/ESLint `no-restricted-syntax` sobre `"USER#"`/`"VACANCY#"`/`"JOB#"` en `modules/**`); repositorios con paginación real; contratos de lectura compatibles con datos existentes.

### Fase 3 — Autenticación, autorización y seguridad aplicada (3–4 dd)

**Tareas:**

1. Aplicar `withHttp({ auth: "required" | roles: [...] })` a todos los endpoints con política explícita documentada en una matriz (`docs/AUTHZ_MATRIX.md`):
   - Público: catálogo GET, terms version, vapid key, listado público de vacantes/perfiles con campos públicos limitados.
   - Autenticado: perfil propio, notificaciones propias, postulaciones propias, chat donde participa, uploads en su prefijo, push subscriptions propias.
   - Organización dueña o privilegiado: CRUD vacante, postulantes, ranking IA, cambio de estado de postulación.
   - Moderador/Admin: rutas `/moderator/*`, `/admin/*`, soporte global.
   - Admin: analytics, terms update/history.
2. Corregir los endpoints sin autorización listados en §3.5 (26–28, 38) y añadir tests negativos (401/403) para cada uno.
3. `requireOwnerOrRole` con comparación de propietario canónica (unificar `empresaUuid`, `authorUuid`, `usuarioUuid` desde mapper).
4. `postConfirmation`: validar `clientMetadata` contra enum de roles permitidos, sanitizar RFC/nombres, exigir `env.dynamoTableName` (sin `if (DYNAMODB_TABLE)`), no silenciar errores.
5. `wsAuthorizer`: usar `tokenVerifier` compartido; en local permitir mock solo si `env.isOffline`; no loguear tokens; devolver contexto con `role` canónico.
6. Uploads: validar `folder` contra allowlist, derivar `userId` de `auth` (nunca del query en producción), validar MIME/extensión, añadir autorización por prefijo en `getViewPresignedUrl`; `sendNotificationEmail` restringido a admin/interno o eliminado si no se usa.
7. CORS definitivo desde `env.corsOrigins` (sin `endsWith` comodín ni fallback permisivo).
8. Revisar logs para quitar PII/tokens; añadir helper de redacción.

**Criterios de aceptación F3:** matriz de autorización implementada y testeada (cada endpoint tiene al menos un test 401/403/200); `x-user-*` solo se acepta con `IS_OFFLINE=true`; `NODE_ENV === "test"` no aparece en `src/` de producción; sin secretos en código.

### Fase 4 — Dominio Jobs/Vacantes + Catálogo + Uploads (4–5 dd)

**Archivos a refactorizar:** `handlers/jobs/vacancies.ts` (1,333), `handlers/jobs/interactions.ts` (compartido con social), `handlers/jobs/uploads.ts`, `handlers/jobs/common.ts`, `handlers/catalog.ts`, `routes/jobs.routes.ts`, `routes/catalog.routes.ts`, `routes/misc.routes.ts` (parte de uploads).
**Tareas:**

1. `modules/jobs/application/`: `create-vacancy`, `update-vacancy`, `delete-vacancy` (soft delete), `get-vacancy`, `list-vacancies` (búsqueda/paginación real con query params validados; filtro de texto sin `new RegExp(userInput)` — usar normalización + `contains` seguro o campo normalizado), `expire-vacancies`, `moderate-vacancy-content` (invoca `ModerationService`).
2. `list-vacancies`: dejar de traer toda la tabla y todos los perfiles; query GSI1 paginada con `Limit`/`ExclusiveStartKey`; relación de empresas suspendidas vía `UserRepository` (o campo denormalizado actualizado por evento); contadores leídos del `METADATA` sin N+1 (o batch `BatchGetItem` de enriquecimiento acotado a la página).
3. `create/update`: normalizar aliases de entrada en un solo esquema Zod (`createVacancySchema` completo con todos los campos reales que hoy se cuelan sin validar: `aptitudes`, `experienciaAnos`, `companyId`, `company`, etc.), pipeline de moderación unificado (`PreAiFilter → moderateText → moderateS3Media`), autorización de propietario, fechas ISO validadas.
4. `handlers/catalog.ts`: controladores + `CatalogRepository`; validar `id` en update/delete con `safeIdSchema`; sustituir `Put` por `Update` condicional; respuestas con helpers; eliminar `any` y duplicación de headers.
5. `uploads`: `StorageService` (S3) con `createUploadUrl`, `createDownloadUrl`, validaciones centralizadas; separar `sendNotificationEmail` a módulo admin/communication o retirarlo.
6. Mantener fachadas en los archivos viejos (`export const getJobs = ...` llamando al nuevo controller) hasta actualizar rutas y tests; luego borrar fachadas.

**DoD F4:** archivo `vacancies.ts` desaparece dividido en ≥6 archivos <200 líneas; 0 `any`; 0 `Scan`; 1 query por página de listado + batch acotado; tests de caracterización y unitarios verdes.

### Fase 5 — Aplicaciones + ATS IA (4–5 dd)

**Archivos:** `handlers/applications/{apply,management,common}.ts`, `utils/aiCooldownHelper.ts`, `utils/deepseekService.ts` (parte ranking), `routes/{applications,ai}.routes.ts`, `routes/jobs.routes.ts` (aplicaciones).
**Tareas:**

1. `modules/applications` con casos de uso: `ApplyToJobUseCase` (validación, límite `maxPostulantes` con transacción/condición atómica, respuestas filtro validadas por Zod, creación de postulación + mensaje de chat inicial + notificación en `TransactWrite` o compensación), `GetJobApplicantsUseCase` (autorización dueño/privilegiado, paginación), `GetMyApplicationsUseCase` (auth de candidato, sin leer cabeceras manuales; usar `AuthContext`), `UpdateApplicationStatusUseCase` (autorización dueño/privilegiado, transición de estados validada, actualización atómica, notificaciones/emails a través de servicios), `RankApplicantsUseCase`, `GetRankingUseCase`, `GetAiCooldownUseCase`.
2. **Modelo de postulaciones**: eliminar doble escritura no transaccional; opción recomendada: una sola copia bajo `VACANCY#<jobId>/APP#<candidateId>` + GSI2 para vista del candidato (`CANDIDATE#<candidateId>` / `APP#<appliedAt>#<jobId>`). Si no se puede añadir GSI en el corto plazo, usar `TransactWriteCommand` para ambas copias y actualizaciones. Actualizar `getMyApplications`, `analytics`, `userProfile.deleteAccount` y ranking a las claves nuevas (`VACANCY#`, `AI_RANKING`, `AI_COOLDOWN`).
3. Mover las 4 plantillas de email de cambio de estado a `modules/communication/templates/application-status/*` con funciones puras y datos tipados; los casos de uso llaman `NotificationService` y `EmailService` (no `sesClient` directo).
4. Mover lógica de hitos (1ª postulación, cada 5, 50, alerta alta demanda) y umbrales a constantes de dominio (`APPLICATION_MILESTONES`) con tests; hacer el envío de alerta de alta demanda con `ConditionExpression` (`attribute_not_exists(alertaAltaDemandaEnviada)`) para evitar duplicados por concurrencia.
5. `aiCooldownHelper` → `CooldownRepository` (mismas claves, `VACANCY#`/`USER#`), tests de TTL y expiración lógica.
6. Eliminar ruta duplicada de `applications` (`/candidate/my-applications` y `/ai/cooldown` duplicado); decidir una sola y mantener alias documentado si el frontend lo usa.
7. Eliminar `AI_RANKING_COOLDOWN_MS`, `userCooldown` (o mantenerlo como campo documentado de compatibilidad), `safeIdSchema` aplicado a `jobId` y `candidateId`.

**DoD F5:** `management.ts` y `apply.ts` desaparecen; `updateApplicationStatus` y `getJobApplicants` protegidos y testeados; sin `JSON.parse` directo; emails en templates testeables; 0 `any`.

### Fase 6 — Social (Posts + Interacciones genéricas) y Perfil/Notificaciones/Push (5–6 dd)

**Archivos:** `handlers/posts/{postsCrud,interactions,common}.ts`, `handlers/jobs/interactions.ts`, `handlers/profile/{userProfile,notifications,activity,common}.ts`, `utils/{webPushService,moderatorNotifier,dtoEnricher}.ts`, `routes/{posts,profile}.routes.ts`.
**Tareas:**

1. **Interacciones genéricas** (`modules/social/application/interaction.service.ts`): `toggleReaction({ targetType: "POST"|"VACANCY", targetId, userId, kind: "LIKE"|"BOOKMARK" })`, `addComment`, `deleteComment` (reglas de nivel 2/soft-delete padre), `share`. Un solo repositorio y una sola clave builders. Corregir contador atómico (sin capturar errores genéricos; `ConditionExpression` en decremento y solo tratar `ConditionalCheckFailedException`). Autenticación: `userId` desde `auth`, no desde body `userUuid` (compatibilidad: aceptar body solo si coincide o en offline).
2. **Posts**: `GetPostsUseCase` con query por GSI (autor/fecha) o paginación real; eliminar `ScanCommand`; enriquecimiento de avatar con `BatchGetItem` acotado; crear post con moderación (`ModerationService`), validación Zod y `authorUuid` desde auth; `sharePost` con contador atómico.
3. **Perfil**: dividir `userProfile.ts` en `get-profile`, `update-profile` (actualización parcial con `UpdateCommand` y allowlist de campos por rol; nunca `Put` con spread del body), `list-profiles` (público con proyección de campos públicos y paginación), `get-delete-requirements`, `delete-account` (orquestador `DeleteAccountUseCase` que coordina `UserRepository`, `StorageService`, `CognitoService`, `EmailService`; sin queries de toda la tabla: usar GSI por dueño; borrar en orden seguro y con reporte de fallos parciales), `authorizeProfileSelfAction` → guard reutilizable.
4. **Notificaciones**: un único `NotificationService.create(userId, { type, title, message, url, extra })` que persiste + push; migrar todos los emisores (`ws/common.createOfflineNotification`, `moderatorNotifier`, `moderator/common`, `incidents`, `suspensions`, `management`, `tickets`, `applications.apply`, `interactions`) a este servicio; formato canónico `url`, truncado con constante; `GetNotificationsUseCase` con paginación real (cursor) y validación.
5. **Push**: `WebPushGateway` con VAPID desde `env`; `PushSubscriptionRepository`; `getAllPushSubscribers` sin `Scan` (query por `SK begins_with PUSH_SUB#` no es posible sin GSI → añadir GSI `PUSH_SUBSCRIBERS` / `SUBSCRIPTIONS` con `GSI1PK="PUSH_SUB"`, `GSI1SK=<userId>#<hash>` o mantener solo si es admin batch); `parseUserAgent` puro testeado; `sendCustomPushNotification` con auth admin y paginación.
6. `dtoEnricher.ts` → `modules/jobs/infrastructure/vacancy.mapper.ts` y `modules/identity/infrastructure/profile.mapper.ts`; eliminar `[key: string]: any`; defaults de ubicación desde `config`.
7. `enrichPostsWithRelations`/`enrichJobsWithRelations` en `profile/common.ts` se reemplazan por las versiones únicas de los módulos respectivos.

**DoD F6:** un solo camino para notificaciones y push; interactions 100% genéricas (sin duplicado jobs/posts); sin `Scan` en posts/perfil/push; `userProfile.ts` y `notifications.ts` fraccionados; `dtoEnricher` eliminado o reducido a mappers puros sin `any`.

### Fase 7 — Mensajería en tiempo real: Chat 1:1, Soporte, Apelaciones (4–5 dd)

**Archivos:** `handlers/ws/{connection,messaging,chatHttp,appealHttp,common}.ts`, `handlers/support/tickets.ts`, `handlers/moderator/{appeals,common}.ts` (parte chat/apelación), `middlewares`/`lambdaWs.ts`, `wsAuthorizer.ts`.
**Tareas:**

1. **`ChatService`** único (aplicación) que recibe `{ conversationType: "APPLICATION" | "SUPPORT" | "APPEAL", conversationId, sender, text, attachments, clientMessageId }` y resuelve: autorización de participación, estado cerrado/bloqueado, auto-asignación de moderador (soporte), idempotencia (`ConditionExpression attribute_not_exists` con SK determinística `MSG#<createdAt>#<clientMessageId>`), persistencia, actualización de metadatos del ticket (lastMessage...), y evento de dominio `MessageCreated`.
2. **`ChatRepository`** con builders por tipo de conversación y una sola convención de PK para apelaciones (definir `APPEAL_CHAT#<appealId>`; migrar datos de `APPEAL_CHAT#<companyId>` o alias de lectura).
3. **`WebSocketBroadcaster`** (`infrastructure/aws/apigw-ws.client.ts` + `modules/messaging/application/ws-broadcaster.ts`): cliente cacheado por endpoint, `postToConnections(pkKeys, payload, { excludeConnectionId, excludeUserId })`, limpieza de conexiones `410/GoneException`, `getEndpoint` desde `env.wsEndpoint`/`requestContext` una sola vez; reemplazar 6 instanciaciones y 3 `getEndpoint`.
4. Controladores delgados: `ws/connection.ts` (connect/disconnect/default tipados, auth desde authorizer, sin logs ruidosos), `ws/messaging.ts` (solo parsea con Zod y delega en `ChatService` + broadcaster), `chatHttp.ts` y `appealHttp.ts` (misma capa de aplicación, solo difieren en transporte); ambos usan `parseJsonBody` y auth real (eliminar `body.senderId` como bypass).
5. **Soporte**: `SupportTicketService` con casos de uso `create`, `listMine` (GSI `USER#`/`SUPPORT#` o GSI1 por usuario en vez de Scan), `listAll` (GSI1 `SUPPORT_TICKETS` paginado, sin fallback a Scan), `getMessages`, `sendMessage` (delegado a `ChatService`), `claim` (condición atómica `attribute_not_exists(assignedModeratorId)`), `block`, `resolve`; `resolveModeratorRoleContext` eliminado → guard.
6. `moderator/common.broadcastSupportEvent` / `broadcastAppealResolved` se reemplazan por `WebSocketBroadcaster`.
7. Tests: paridad WS vs HTTP (mismos efectos), idempotencia, locks de ticket, autorización de participantes/mod.

**DoD F7:** una sola implementación de mensajería; sin `ApiGatewayManagementApiClient` fuera de infraestructura; sin `Scan` en soporte; 0 `any` en ws/support; `tickets.ts` (1,313 líneas) dividido en casos de uso y controladores.

### Fase 8 — Moderación, Administración y Triggers (5–6 dd)

**Archivos:** `handlers/moderator/{common,appeals,disputes,governance,incidents,skills,suspensions,verifications}.ts`, `handlers/admin/{analytics,terms}.ts`, `utils/{anomalyDetector,moderatorNotifier,supportLock,domainVerifier,textNormalizer,preAiFilter}.ts`, `handlers/{postConfirmation,customMessage}.ts`, `lambda*.ts`.
**Tareas:**

1. `moderator/common.ts` se descompone: `AuditService.save`, `BlockedDomainService.block`, `IncidentSyncService`, `SuspensionService.initiate` (con `TransactWrite` donde aplique), `EmailService.sendToCompany`, `ChatPartiesResolver` (sin IDs fake de fallback; si faltan datos devolver `null`/404). El archivo desaparece.
2. **Incidencias** (`incidents.ts` 1,370): casos de uso `listIncidents` (GSI por estado en vez de Scan), `createIncident` (validación Zod completa, deducción de partes, regla RF-72 con query indexada por `jobId`+fecha o contador atómico en la vacante en vez de Scan), `resolveIncident` (autorización guard, transiciones validadas, efectos vía servicios: auditoría, suspensión, email, push, WS), `openAudit`, `getAuditChat`, `submitDictum`. Plantillas de email a `modules/communication/templates`.
3. **Disputes**: eliminar `BASELINE_DISPUTE_CHATS` (fixtures en tests); casos de uso con repositorio de chat; sin `JSON.parse` directo; sin lógica de push duplicada.
4. **Suspensions**: casos de uso `initiate`, `cancel`, `confirm`, `getStatus` con guards y condiciones atómicas; `handleSuspensionExpiry(StreamEvent)` tipado (`DynamoDBStreamEvent`), usando repositorios y `Trusted` keys; corregir la rama `VACANCY_SUSPENSION#`/`JOB#` (crear el registro donde corresponda y actualizar `VACANCY#<id>` con `estado`/`isDeleted`/`oculta` canónicos) o retirarla si el flujo ya no existe (decisión con producto).
5. **Governance/Appeals/Verifications/Skills**: reemplazar Scans por GSIs; guards consistentes (hoy `getModeratorConcurrencyAlerts` confía solo en cabecera `x-user-role`, `governance.ts:182-197`); `skills.ts` con Zod y sin `JSON.parse` directo; `verifications.ts` con guard uniforme.
6. **Admin analytics**: `AnalyticsService` con agregaciones acotadas o lecturas por GSI; eliminar el fallback silencioso a Scan (o moverlo a un job batch); regiones/geo desde config; `queryAll/scanAll` al kernel; tests con datasets representativos; acotar explícitamente páginas y reportar truncamiento.
7. **Terms**: `TermsService` con `publish`, `syncPublished` (el trigger interno se mueve a un entrypoint/job dedicado, no dentro de `lambda.ts` HTTP, o se protege con secreto/rol), `getVersion`, `getHistory`; guards admin con `requireRole`; sin excepciones de test.
8. **Triggers**: `postConfirmation.ts` → `modules/identity/application/register-user.usecase.ts` + controller trigger tipado; `customMessage.ts` → `modules/communication/templates/cognito/*` (usa `env.appBaseUrl`, sin `any`); `lambdaSuspensionExpiry.ts` → `infrastructure/lambda/suspension-expiry.ts` con `DynamoDBStreamEvent`; `lambdaWs.ts` con `APIGatewayWebSocketEvent` tipado (switch exhaustivo sin `as any`).
9. **IA**: consolidar `aiModeration.ts` + `deepseekService.ts` en `modules/ai`:
   - `AiProvider` interface: `moderateText(text, ctx)`, `moderateImage(input, mime)`, `moderateDocument(input, text?)`, `rankCandidates(vacancy, candidates)`.
   - `DeepSeekProvider` y `GeminiProvider` (adaptando el código existente, con respuestas parseadas con Zod en vez de `as any`: `ModerationAiResultSchema`, `RankingResponseSchema`).
   - `providers.ts` selecciona por tarea (`moderation`/`reasoning`) y hace fallback ordenado; la política "fallo ⇒ safe=true" debe ser explícita y testeada (o configurable `failOpen`).
   - `ModerationService` = prefiltro determinístico (`preAiFilter`, `textNormalizer`, `profanityDictionary`) → proveedor IA → moderación de media S3 (`StorageService`).
   - Eliminar `geminiModeration.ts`, alias `...WithDeepSeek`, constantes específicas de proveedor y `dotenv` interno.

**DoD F8:** `moderator/common.ts` eliminado; 0 `ScanCommand` en `modules/**` (solo `scripts/`); `deepseekService.ts`/`aiModeration.ts`/`anomalyDetector.ts` reemplazados por módulos; triggers tipados; 0 `any`.

### Fase 9 — Limpieza, rendimiento y deuda residual (3–4 dd)

1. Eliminar barrels `handlers/*.ts`, `handlers/*/index.ts`, `handlers/*/common.ts` y `utils/validator.ts` (o dejar re-export mínimo deprecado por 1 release). Actualizar imports a rutas explícitas.
2. Eliminar `src/scripts/*` del árbol compilado: mover scripts operativos a `scripts/` en raíz (excluidos de `tsconfig`/bundle), con guardas de entorno (`confirmProduction()`), sin correos personales.
3. Reemplazar todos los `console.*` restantes por logger; revisar `catch` vacíos y `.catch(() => {})` para decidir log/telemetría.
4. Revisar `app.ts`: CORS/helmet/body limit; mover health/root a controlador; `error handler` global usa `AppError`.
5. `middlewares/adapter.ts` → `infrastructure/express/lambda-adapter.ts` tipado (event/result), sin `JSON.parse` inseguro (usar parse seguro) y con `requestId` propagado; `lambda.ts` separa el mantenimiento `SYNC_TERMS` a un handler de evento dedicado o lo mantiene con tipo guard.
6. `vitest.config.ts`: umbrales realistas por capa (p. ej. `src/modules/**/application/**` y `domain/**` ≥ 90%, `shared/**` 95%, `interfaces/**` 80%) en lugar de 100% global irreal; excluir entrypoints/tipos.
7. Actualizar `docs/architecture.md` (o reemplazar por `docs/DATA_MODEL.md` + `docs/ARCHITECTURE.md`) y `rules.md` con nuevas convenciones, prohibición de `any`, de `Scan` en request path, de `process.env` directo, de cabeceras de identidad en prod, y guía de contribución.
8. Revisar `package.json`/`tsconfig` (scripts `check`, `lint`, etc.), `.prettierignore` (excluir `dist`, `coverage`, `node_modules`).

**DoD F9:** árbol de `src` refleja solo la arquitectura objetivo; documentación coherente; `npm run check` verde con reglas estrictas; `grep` de control: `any`≈0 en `src`, `ScanCommand` solo scripts, `console.` solo logger, `process.env` solo config/entrypoints, `Math.random().toString(36)` 0.

### Fase 10 — Terraform/CI/CD, despliegue y validación final (2–3 dd)

1. Actualizar `terraform/modules/compute/main.tf` y `environments/prod` con las nuevas variables de entorno (VAPID, APP_BASE_URL, CORS_ORIGINS, SES_FROM_EMAIL, etc.), GSIs nuevos y permisos IAM necesarios (si se añaden tablas/índices).
2. Actualizar `deploy-back.ps1`: entrypoints renombrados si cambian (`src/infrastructure/lambda/*.ts`), NO copiar `.env` dentro de los ZIP; inyectar variables por Terraform/SSM/Secrets Manager; verificar `handler = "index.handler"`.
3. `Jenkinsfile` / `.github/workflows`: ejecutar `npm run check`, tests, build; opcional `eslint --max-warnings 0`.
4. Ejecutar migraciones/backfills en staging → producción con monitoreo (dry-run, validación de conteos, idempotencia).
5. Validación funcional E2E con `jobnet-front` en staging (login Cognito, aplicar, chat WS/HTTP, notificaciones push, moderación, admin) y monitoreo de errores/latencia en CloudWatch.
6. Plan de rollback: los despliegues Lambda conservan versión anterior; las migraciones son aditivas (no borran campos legacy hasta F9+1 release); feature flags por env si se requiere (p. ej. `USE_NEW_APPLICATION_MODEL`).

---

## 6. Estrategia de migración de datos y compatibilidad

1. **Lectura tolerante, escritura canónica**: durante F2–F8 los mappers leen ambos formatos (`JOB#`/`VACANCY#`, `titulo`/`title`, `url`/`targetUrl`, `estado`/`estatus`, etc.) y escriben el canónico. Esto permite desplegar sin parar la app.
2. **Backfills idempotentes** (dry-run + `--apply`), ejecutados por lotes con `LastEvaluatedKey`:
   - `applications`: copiar/crear `VACANCY#<jobId>/APP#<candidateId>` desde `JOB#`; actualizar GSI de candidato; borrar `JOB#` solo tras validar conteos y tras desplegar lectores nuevos. Actualizar `AI_RANKING` y `AI_COOLDOWN` de `JOB#` a `VACANCY#`.
   - `notifications`: normalizar `targetUrl` → `url` (mantener ambos en lectura hasta limpieza); estandarizar `type`.
   - `verifications`: unificar `VERIFICATION_REQUEST#` → `VERIFICATION#`.
   - `appeal chats`: decidir PK definitiva (`APPEAL_CHAT#<appealId>`) y migrar mensajes creados con `APPEAL_CHAT#<companyId>` (o mantener mapper de lectura para ambos).
   - `vacancy status/estatus`: limpiar campos contradictorios (`estatus: "Oculta"`, `suspendida`) a `estado: "CERRADA"|"ELIMINADA"`, `isDeleted`, `oculta`.
   - `VACANCY_SUSPENSION#`: si se mantiene el flujo, crearlo al iniciar evaluación; si no, eliminar el handler huérfano.
3. **Transición de contrato HTTP**: los DTO de salida mantienen los campos actuales (incluidos alias que use el frontend). Cualquier renombrado de campo de respuesta se hace en dos releases: release A añade campo nuevo + mantiene viejo; release B elimina viejo tras verificar frontend.
4. **Rutas duplicadas**: marcar como deprecated las duplicadas (`/applications` vs `/candidate/my-applications`, `/ai/cooldown` en `ai.routes` vs `misc.routes`), medir uso en API Gateway/CloudWatch y consolidar.

---

## 7. Mapa archivo actual → destino

| Archivo actual                                                                                                                         | Destino / acción                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app.ts`                                                                                                                               | `infrastructure/express/app.ts` + `shared/http/cors.ts`; `env` para CORS/limit                                                                                                                                 |
| `server.ts`                                                                                                                            | entrypoint local usando `env`                                                                                                                                                                                  |
| `lambda.ts`                                                                                                                            | `infrastructure/lambda/http.ts` (tipado; acciones internas fuera o con guard)                                                                                                                                  |
| `lambdaWs.ts`                                                                                                                          | `infrastructure/lambda/ws.ts` (event WS tipado, router exhaustivo)                                                                                                                                             |
| `lambdaSuspensionExpiry.ts`                                                                                                            | `infrastructure/lambda/suspension-expiry.ts`                                                                                                                                                                   |
| `middlewares/adapter.ts`                                                                                                               | `infrastructure/express/lambda-adapter.ts`                                                                                                                                                                     |
| `routes/*.routes.ts`, `routes/index.ts`                                                                                                | routers en `modules/*/presentation/*.routes.ts` o `routes/` importando controllers (sin barrels); eliminar duplicados                                                                                          |
| `handlers/applications/{apply,management}.ts`                                                                                          | `modules/applications/application/*.usecase.ts` + `presentation/*.controller.ts`; **eliminar**                                                                                                                 |
| `handlers/applications/common.ts`                                                                                                      | `infrastructure/aws/*` + `shared/db/*` + `config/env.ts`; **eliminar**                                                                                                                                         |
| `handlers/jobs/vacancies.ts`                                                                                                           | `modules/jobs/*` (usecases, controller, schemas, mapper, repository); **eliminar**                                                                                                                             |
| `handlers/jobs/interactions.ts`                                                                                                        | `modules/social/application/interaction.service.ts` + controller genérico                                                                                                                                      |
| `handlers/jobs/uploads.ts`                                                                                                             | `modules/storage/*` + controller; `sendNotificationEmail` → `modules/communication` o retirar                                                                                                                  |
| `handlers/jobs/common.ts`                                                                                                              | `infrastructure/aws/{dynamo,s3,ses}.client.ts`; **eliminar**                                                                                                                                                   |
| `handlers/posts/{postsCrud,interactions,common}.ts`                                                                                    | `modules/social/*` (posts CRUD + interactions genéricas); **eliminar**                                                                                                                                         |
| `handlers/profile/userProfile.ts`                                                                                                      | `modules/identity/application/*` + `presentation/*` + `infrastructure/cognito.service.ts`                                                                                                                      |
| `handlers/profile/notifications.ts`                                                                                                    | `modules/notifications/*`                                                                                                                                                                                      |
| `handlers/profile/activity.ts`                                                                                                         | `modules/identity/application/get-profile-activity.usecase.ts` (o `modules/social`)                                                                                                                            |
| `handlers/profile/common.ts`                                                                                                           | eliminado; enriquecimiento en mappers de jobs/social                                                                                                                                                           |
| `handlers/ws/*`                                                                                                                        | `modules/messaging/{application,infrastructure,presentation}` + `infrastructure/lambda/ws.ts`                                                                                                                  |
| `handlers/wsAuthorizer.ts`                                                                                                             | `infrastructure/lambda/ws-authorizer.ts` usando `shared/auth/token-verifier.ts`                                                                                                                                |
| `handlers/moderator/common.ts`                                                                                                         | descompuesto en servicios/repositorios (`AuditService`, `SuspensionService`, `WebSocketBroadcaster`, ...); **eliminar**                                                                                        |
| `handlers/moderator/{appeals,disputes,governance,incidents,skills,suspensions,verifications}.ts`                                       | `modules/moderation/{application,infrastructure,presentation}`                                                                                                                                                 |
| `handlers/admin/analytics.ts`                                                                                                          | `modules/admin/application/get-analytics.usecase.ts`                                                                                                                                                           |
| `handlers/admin/terms.ts`                                                                                                              | `modules/admin/application/terms/*`                                                                                                                                                                            |
| `handlers/catalog.ts`                                                                                                                  | `modules/catalog/*`                                                                                                                                                                                            |
| `handlers/postConfirmation.ts`                                                                                                         | `modules/identity/application/register-user.usecase.ts` + trigger                                                                                                                                              |
| `handlers/customMessage.ts`                                                                                                            | `infrastructure/lambda/custom-message.ts` + `modules/communication/templates/cognito/*`                                                                                                                        |
| `handlers/*.ts` barrels, `handlers/*/index.ts`                                                                                         | **eliminar** en F9                                                                                                                                                                                             |
| `utils/authHelper.ts`                                                                                                                  | `shared/auth/*`; fachada temporal                                                                                                                                                                              |
| `utils/validator.ts`                                                                                                                   | `shared/validation/*` + `shared/http/request-parsers.ts`; fachada temporal                                                                                                                                     |
| `utils/aiConfig.ts`, `utils/aiModeration.ts`, `utils/deepseekService.ts`, `utils/geminiModeration.ts`                                  | `modules/ai/*`; `geminiModeration.ts` **eliminar**                                                                                                                                                             |
| `utils/preAiFilter.ts`, `textNormalizer.ts`, `profanityDictionary.ts`                                                                  | `modules/ai/domain/moderation/*` (o `modules/moderation/domain`)                                                                                                                                               |
| `utils/s3ModerationHelper.ts`, `utils/counterHelper.ts`, `utils/supportLock.ts`, `utils/domainVerifier.ts`, `utils/anomalyDetector.ts` | `modules/storage`, `modules/social/domain`, `modules/messaging/domain/support-lock.ts`, `modules/identity/domain/domain-verifier.ts`, `modules/admin/domain/anomaly-detector.ts` (sin `any`, sin `BASELINE_*`) |
| `utils/webPushService.ts`                                                                                                              | `modules/notifications/infrastructure/web-push.gateway.ts` + repositorios; sin claves VAPID hardcodeadas                                                                                                       |
| `utils/emailTemplate.ts`                                                                                                               | `modules/communication/infrastructure/ses-email.service.ts` + `templates/layout.ts`; sin importar handlers                                                                                                     |
| `utils/moderatorNotifier.ts`                                                                                                           | `modules/notifications/application/notify-moderators.usecase.ts` (usa `NotificationRepository`, `PushGateway`, sin Scan fallback)                                                                              |
| `utils/dtoEnricher.ts`                                                                                                                 | `modules/jobs/infrastructure/vacancy.mapper.ts` + `modules/identity/infrastructure/profile.mapper.ts`; **eliminar**                                                                                            |
| `utils/aiCooldownHelper.ts`                                                                                                            | `modules/applications/infrastructure/cooldown.repository.ts`                                                                                                                                                   |
| `scripts/*.ts`, `scripts/*.py`                                                                                                         | mover a `scripts/` raíz fuera de `src`; sin datos personales; guardas de entorno                                                                                                                               |

---

## 8. Calidad, linting y configuración objetivo

### 8.1 ESLint (nuevo `eslint.config.mjs`)

- `@typescript-eslint/no-explicit-any: "error"` (global; tests con override permitido solo en mocks de SDK si es imprescindible, idealmente 0).
- `@typescript-eslint/no-floating-promises: "error"`, `@typescript-eslint/no-misused-promises: "error"`, `@typescript-eslint/consistent-type-imports: "error"`, `@typescript-eslint/no-unused-vars: ["error", { argsIgnorePattern: "^_" }]`.
- `no-console: ["error", { allow: [] }]` con excepción para `src/shared/logger.ts` y `scripts/`.
- `no-restricted-syntax`:
  - `process.env` fuera de `src/config/env.ts`, `src/infrastructure/lambda/*` y `vitest` setup.
  - literales de claves `"USER#"`, `"VACANCY#"`, `"JOB#"`, `"CHAT#"`, `"SUPPORT#"`, `"INCIDENT#"` fuera de `src/shared/db/keys.ts` y mappers de compatibilidad.
  - `new RegExp(` en `src/modules/**`.
  - `Math.random().toString(36)` (usar `shared/ids.ts`).
- `no-restricted-imports` por capa (usando `files`/`ignores` o `eslint-plugin-boundaries`/`import/no-restricted-paths` si se añade dependencia):
  - `src/modules/*/domain/**`: prohibido `@aws-sdk/*`, `express`, `../infrastructure/*`, `../presentation/*`.
  - `src/modules/*/application/**`: prohibido `@aws-sdk/*`, `express`, `../presentation/*`.
  - `src/modules/*/presentation/**`: prohibido `@aws-sdk/*` (solo aplicación/domain/DTO).
- `eqeqeq`, `prefer-const`, `no-var`, `curly` (consistencia).

### 8.2 TypeScript (`tsconfig.json`)

```jsonc
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "CommonJS",
    "lib": ["ES2022"],
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "noImplicitReturns": true,
    "noFallthroughCasesInSwitch": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "noImplicitOverride": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,
    "outDir": "./dist",
    "rootDir": "./src",
  },
  "include": ["src/**/*"],
  "exclude": ["src/**/*.test.ts", "src/**/__tests__/**"],
}
```

- Añadir tipos propios para eventos (`src/infrastructure/lambda/events.ts` o `@types/aws-lambda`): `HttpEvent`, `WsEvent`, `WsAuthorizerEvent`, `DynamoStreamEvent`.
- Tipos de respuesta de IA validados con Zod (`z.infer<typeof ModerationSchema>`), nunca `as any`.

### 8.3 Vitest

- `setupFiles: ["tests/setup.ts"]` con env mínimas de test (sin depender de `.env` real).
- Cobertura por capa (umbrales realistas y crecientes):
  - `src/shared/**`, `src/config/**`: 95–100%.
  - `src/modules/*/domain/**` y `application/**`: 90%.
  - `src/modules/*/presentation/**`: 80% (controllers delgados + authorization tests).
  - `src/infrastructure/**`: excluido o 70% con tests de contrato.
- Convención de tests: unitarios de dominio/usecases con fakes en memoria; integración de controllers con `invokeHandler` y repositorios fake; contrato de adaptadores (DynamoDB/SES/S3/WS/IA) con mocks del SDK; tests de caracterización por endpoint crítico.

---

## 9. Riesgos y mitigaciones

| Riesgo                                                                                    | Probabilidad | Impacto | Mitigación                                                                                                             |
| ----------------------------------------------------------------------------------------- | ------------ | ------- | ---------------------------------------------------------------------------------------------------------------------- |
| Romper contrato con `jobnet-front` (campos alias, rutas duplicadas)                       | Alta         | Alto    | Tests de caracterización + DTO de compatibilidad + no eliminar aliases hasta 1 release después; coordinar con frontend |
| Migración de datos deja ítems huérfanos (`JOB#`, `APPEAL_CHAT#`, `VERIFICATION_REQUEST#`) | Media        | Alto    | Backfills idempotentes con dry-run, doble lectura, validación de conteos, no borrar legacy hasta validar               |
| Caída de moderación IA / cambio de proveedor                                              | Media        | Medio   | Interfaz `AiProvider` + adaptadores + tests de contrato; estado de fallback explícito y monitoreado                    |
| Regresión de rendimiento en listados al cambiar índices                                   | Media        | Medio   | Medir latencias antes/después con datos realistas; añadir GSIs en Terraform antes de cambiar queries                   |
| Tests existentes (595) acoplados a mocks de `docClient.send`                              | Alta         | Medio   | Fase 0 crea red de seguridad; los tests se migran por dominio a fakes de repositorio; no borrar hasta paridad          |
| Fuga de secretos (VAPID ya expuesta)                                                      | Confirmada   | Alto    | Rotar clave, purgar de `.env` empaquetado, mover secretos a SSM/Secrets Manager; revisar historial git si aplica       |
| Alcance grande → refactor eterno                                                          | Alta         | Medio   | Strangler + PRs pequeños por fase/dominio, fachadas temporales, métricas de avance por fase, no mezclar features       |
| Variables de entorno mal configuradas tumban arranque (`env.parse`)                       | Baja         | Medio   | Documentar `.env.example`, tests con `setup.ts`, despliegue progresivo staging→prod, logs claros de qué variable falta |
| Endpoints "públicos" legítimos bloqueados por guards nuevos                               | Media        | Medio   | Matriz de autorización revisada con producto/frontend antes de F3; tests por endpoint; período de observación          |

---

## 10. Estimación y orden de PRs

**Esfuerzo total estimado:** ~42–51 días-desarrollador (≈ 9–11 semanas con 1 dev; ~5–6 semanas con 2 devs en paralelo tras F1–F2). Fases paralelizables tras F2: F4/F5/F6/F7/F8 por dominios distintos una vez estabilizado el kernel.

**Secuencia sugerida de Pull Requests (todos a `develop`, `npm run check` verde):**

1. `chore/quality-gates` (ESLint/tsconfig/vitest setup, overrides por carpeta) — F0
2. `fix/security-hotfixes` (authHelper, VAPID, updateApplicationStatus/getJobApplicants/uploads/notify, deploy `.env`) — F0
3. `test/characterization-*` (lotes por dominio) — F0
4. `feat/shared-config-logger-errors-http` — F1
5. `feat/shared-auth-guards` — F1/F3
6. `feat/shared-db-kernel` + migrar `common.ts` a fachadas — F1
7. `docs/data-model-contract` (entidades, keys, aliases, mappers) — F2
8. `feat/domain-jobs-repository-usecases` — F2/F4
9. `feat/jobs-controllers-catalog-uploads` — F4
10. `feat/applications-usecases` + `feat/ai-providers-moderation` (parte) — F5/F8
11. `feat/applications-atomic-model` + migración/backfill — F5/F6
12. `feat/social-interactions-generic` — F6
13. `feat/posts-profile-notifications-push` — F6
14. `feat/messaging-chat-service-broadcaster` — F7
15. `feat/support-tickets-service` — F7
16. `feat/moderation-services` (incidents, disputes, suspensions, governance, verifications, skills) — F8
17. `feat/admin-analytics-terms` + triggers tipados — F8
18. `feat/ai-module-final` (eliminar deepseekService/geminiModeration/alias) — F8
19. `refactor/remove-barrels-utils-deadcode` + scripts fuera de src — F9
20. `docs/architecture-update` + coverage thresholds — F9
21. `chore/terraform-env-lambdas` + deploy script — F10
22. `chore/backfills-prod` (PRs de scripts + ejecución controlada) — F10

---

## 11. Definición de Terminado (DoD global) y métricas de éxito

Un módulo se considera refactorizado cuando:

- [ ] No contiene `any`, `as any` ni `@ts-ignore`.
- [ ] El controller solo valida/mapea/delega; la lógica está en casos de uso/dominio.
- [ ] No importa `@aws-sdk/*` fuera de `infrastructure/`.
- [ ] Usa `shared/http`, `shared/errors`, `shared/auth`, `shared/db/keys` y `config/env`; no define clientes, tablas, headers ni claves.
- [ ] No usa `ScanCommand`, `Math.random` para IDs, `JSON.parse` sin proteger ni `process.env`.
- [ ] Todos los endpoints tienen tests de autorización (401/403), validación (400) y camino feliz; casos de uso con tests unitarios.
- [ ] No hay `console.*`, `catch` vacíos ni mensajes de error internos filtrados al cliente.
- [ ] Contrato HTTP validado contra el snapshot de F0; documentado si añade deprecated.

**Tablero de métricas finales esperado:**

| KPI                               |            Antes |                                           Después |
| --------------------------------- | ---------------: | ------------------------------------------------: |
| `any` en `src/`                   |              235 |                                                 0 |
| `ScanCommand` en `src/modules/**` | 20 (12 archivos) |                                                 0 |
| Clientes DynamoDB / `tableName`   |            8 / 8 |                                             1 / 1 |
| `statusCode:` literales           |              431 |                            0 (solo `shared/http`) |
| Cabeceras CORS literales          |               56 |                                                 1 |
| Chequeos de rol manuales          |               66 |                                        0 (guards) |
| Lecturas `x-user-*`               |               81 |            0 en prod (solo `shared/auth` offline) |
| `process.env` en `src/`           |              123 | solo `config/env.ts` (+ entrypoints justificados) |
| `console.*`                       |              177 |                           solo `shared/logger.ts` |
| Imports dinámicos                 |               15 |                                                 0 |
| Archivos > 400 líneas en handlers |               13 |                    0 (controllers/usecases < 250) |
| Dependencias `utils → handlers`   |                4 |                                                 0 |
| Secretos/URLs/IDs hardcodeados    |    13 categorías |                          0 (todo en `env`/config) |

---

## 12. Decisiones abiertas (a confirmar antes/durante F2–F3)

1. **Idioma canónico en dominio y persistencia**: se propone dominio en inglés + mappers que preservan wire/legacy. ¿Se acepta o el equipo prefiere mantener español como canónico en DynamoDB para evitar backfills de campos?
2. **Modelo de postulaciones**: ¿añadimos GSI2 para vista del candidato (recomendado, una sola copia) o mantenemos doble copia con `TransactWrite`?
3. **`JOB#` → `VACANCY#`**: ¿se migran los datos existentes o se deja `VACANCY#` como canónico con lectura legacy de `JOB#` hasta expiración natural de datos?
4. **Chat de apelación**: ¿la PK canónica es `APPEAL_CHAT#<appealId>` o `APPEAL_CHAT#<companyId>`? Hay datos/escrituras con ambas.
5. **Flujo `VACANCY_SUSPENSION#`**: ¿sigue vigente la suspensión/apelación de vacantes por TTL? Si sí, hay que implementar su creación y corregir el handler; si no, se elimina.
6. **`sendNotificationEmail` (`POST /notify`)**: ¿lo usa el frontend? Si no, eliminarlo; si sí, restringir a admin/interno.
7. **Rutas duplicadas** (`/applications` vs `/candidate/my-applications`, `/ai/cooldown` x2): confirmar cuáles consume el frontend para dejar una sola.
8. **Fallback de proveedor IA**: hoy un error ⇒ `safe: true` (fail-open). ¿Se mantiene fail-open (disponibilidad) o fail-closed para moderación en producción? Debe ser una decisión explícita y configurable.
9. **VAPID**: rotar la pareja de claves y actualizar suscripciones existentes (los endpoints guardados pueden invalidarse; planificar comunicación/reapertura de suscripciones).
10. **OpenSearch / DynamoDB Streams**: confirmar si la arquitectura documentada sigue siendo el rumbo; si no, actualizar `docs/architecture.md` y retirar referencias.

---

_Fin del plan. Cualquier cambio de alcance debe reflejarse en las fases y en el tablero de métricas para medir el avance del refactor._

# Fase 4 — Migración de Jobs/Vacantes + Catálogo + Uploads (ejecución)

> Fecha: 2026-12-19 · Estado: **Catálogo, Storage/Uploads y Jobs/Vacantes migrados a módulos** (controllers + servicios + presenters + fachadas legacy). `typecheck`, `lint` y `build` verdes; **61 archivos de test / 709 tests pasando** (se mantiene el contrato HTTP y los tests de caracterización existentes).

## 1. Catálogo — migración completa

| Archivo nuevo                                            | Rol                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/modules/catalog/application/catalog.usecases.ts`    | `CatalogUseCases` sobre `CatalogRepository`: `list`, `create` (dup check, `newId()`, `nowIso()`), `update` (not-found/duplicado), `remove`. Devuelve `CatalogItemDto` y resultados tipados (sin lanzar errores de negocio).                                              |
| `src/modules/catalog/presentation/catalog.controller.ts` | `getCatalog`, `createCatalogItem`, `updateCatalogItem`, `deleteCatalogItem` con `parseJsonBody`, Zod, `safeIdSchema`, auth admin (o shim legacy de tests), helpers `ok/fail/jsonResponse` de `shared/http`. Sin `any`, sin `Math.random`, sin acceso directo a DynamoDB. |
| `src/handlers/catalog.ts`                                | **Fachada** de 11 líneas que re-exporta el controller (se conserva para tests/imports legacy).                                                                                                                                                                           |
| `src/routes/catalog.routes.ts`                           | Importa directamente el controller del módulo.                                                                                                                                                                                                                           |

- Tests `catalog.test.ts` (19) verdes; se actualizaron 2 fixtures de query GSI para incluir `valName` (forma real del índice) y así el `existsByName` basado en repositorio funcione igual que el `FilterExpression` anterior.

## 2. Storage / Uploads — migración completa

| Archivo nuevo                                            | Rol                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/modules/storage/application/upload-policy.ts`       | Política pura: allowlist de carpetas/contentTypes/extensiones peligrosas/doble extensión, límite 5MB, `buildUploadObjectKey`, `extractUploadKeyFromUrl`, `validateStoredUploadKey`, `canReadStoredUpload` (ownership por carpeta).                                                        |
| `src/modules/storage/presentation/uploads.controller.ts` | `getUploadPresignedUrl`, `sendNotificationEmail`, `getViewPresignedUrl` usando `getEnv()`, `getS3Client()`, `getSesClient()`, `zod`, helpers de `shared/http` y `sendStyledJobNetEmail`. Auth obligatoria; `userId` siempre del token; ownership en descargas; admin-only para `/notify`. |
| `src/handlers/jobs/uploads.ts`                           | **Fachada** de 10 líneas que re-exporta el controller.                                                                                                                                                                                                                                    |
| `src/routes/misc.routes.ts`                              | Importa directamente el controller de storage.                                                                                                                                                                                                                                            |

- Tests `uploads.test.ts` (22) verdes, incluidos los de F0/F3 (auth, traversal, ownership por carpeta, errores SES/S3).

## 3. Jobs / Vacantes — migración a módulos

Nuevos archivos en `src/modules/jobs/` (todos strict-lint compliant: sin `any`, sin `console`, sin `process.env` directo, sin imports dinámicos, sin `new RegExp`, sin `Scan`, claves vía `Keys.*`/`Prefix`):

| Archivo                                         | Contenido                                                                                                                                                                                                                                          |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `application/vacancy.schemas.ts`                | `createVacancySchema` / `CreateVacancyInput` (Zod con alias legacy).                                                                                                                                                                               |
| `application/vacancy-moderation.service.ts`     | Pipeline de moderación tipado: `moderateVacancyTextField` (pre-AI título/descripción), `moderateVacancyTextAi` (IA semántica), `moderateVacancyPdf` (S3 multimodal), `toModerationResponse`. Reemplaza 4 bloques duplicados y 7 imports dinámicos. |
| `application/vacancy.presenter.ts`              | `toVacancyInputItem(item, extra)`: mapeo único item Dynamo→DTO legacy (titulo/title, defaults, preguntasFiltro/screeningQuestions, flags, contadores, overrides de interacciones).                                                                 |
| `application/vacancy-expiration.service.ts`     | `evaluateAndTriggerVacancyExpirations` + `runVacancyExpirationCheck`: recordatorios (3 días), Query GSI1 paginada, `getDocumentClient()`, `getEnv()`, `Keys.vacancy()`, `Prefix.VACANCIES_INDEX` y logger estructurado.                            |
| `presentation/vacancy-query.controller.ts`      | `getJobs` y `getJobById`: auth de vista privada, cache de empresas suspendidas, filtro de búsqueda **sin `RegExp` dinámico** (substring case-insensitive), paginación con metadata legacy, enriquecimiento de interacciones, `jsonResponse`.       |
| `presentation/vacancy-command.controller.ts`    | `createJob`, `updateJob`, `deleteJob`: validación Zod, moderación, normalización de alias legacy, ownership por `auth`, keys con `Keys.vacancy()`, respuestas con `shared/http`, `randomUUID` de `node:crypto`.                                    |
| `presentation/vacancy-expiration.controller.ts` | `checkVacancyExpirations`: guard admin + `runVacancyExpirationCheck`.                                                                                                                                                                              |
| `src/handlers/jobs/vacancies.ts`                | **Fachada de 9 líneas** que re-exporta todo desde los módulos (se conserva para tests/imports legacy).                                                                                                                                             |

- `src/routes/jobs.routes.ts` importa directamente los controllers de `modules/jobs/presentation/`.
- `getJobs` mantiene el contrato de respuesta exacto (`{ data, total, page, totalPages, source }` con parámetros de búsqueda; array plano sin ellos), pero la búsqueda `q` ya no construye `RegExp` con input del usuario.
- Tests `vacancies.test.ts` (31) verdes sin modificar expectativas.
- `handlers/jobs/vacancies.ts` pasó de **1,333 líneas → 9 líneas**; `any`/imports dinámicos/`Scan` = 0 en los módulos nuevos.

### Deuda residual documentada (para F5/F9)

1. **Repositorios F2 aún no cableados**: los controllers de vacantes conservan los comandos DynamoDB equivalentes al comportamiento legacy (para no romper los 31 tests de caracterización); migrar a `VacancyRepository`/`UserRepository`/`InteractionRepository` y forma canónica se hará junto al cambio de modelo de datos (F5) o en una iteración dedicada.
2. **Paginación de `getJobs` en memoria**: sigue consultando toda la página GSI1 y filtrando/paginando en memoria (comportamiento legacy). Pasar a `queryPage` real requiere rediseñar filtros (`q`, `modalidad`, empresas suspendidas) sobre índices y actualizar tests.
3. **Cache de módulo** `cachedSuspendedCompanies` en `vacancy-query.controller.ts`: mover a un servicio de caché inyectable/testeable.
4. **Shim `isLegacyHeaderlessTestEvent`**: sigue en controllers para tests legacy sin cabeceras; retirar cuando los tests migren a fixtures con authorizer.
5. **Fachada `handlers/jobs/vacancies.ts`**: eliminar cuando ningún test/import legacy apunte a ella.

## 4. Verificación

- `npm test`: 61 archivos / 709 tests passed.
- `npm run typecheck`, `npm run lint`, `npm run build`: OK.
- Archivos nuevos/modificados formateados con Prettier; `format:check` global sigue fallando por archivos legacy preexistentes (fuera de F4).

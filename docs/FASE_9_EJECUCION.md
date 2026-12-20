# Fase 9 — Limpieza, rendimiento y deuda residual (ejecución)

> Fecha: 2026-12-20 · Estado: **Adapter Express→Lambda movido a infraestructura, health/root a controller, entrypoint HTTP separado del job de términos, scripts operativos fuera del bundle, documentación de arquitectura/reglas, `check` alineado**. `typecheck`, `lint`, `build` y suite completa verdes; **65 archivos / 734 tests**.

## Cambios realizados

| Área                   | Cambio                                                                                                                                                                                                                                                                      |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Adapter Express→Lambda | Nuevo `src/infrastructure/express/lambda-adapter.ts` tipado (sin `any`, `newId()` para requestId, `getFreshEnv()` para stage, headers boolean normalizados). `middlewares/adapter.ts` queda como fachada deprecada; todas las rutas importan el adapter de infraestructura. |
| `app.ts`               | Health/root movidos a `src/modules/health/presentation/health.controller.ts`; CORS/orígenes leídos con `getFreshEnv()`; error handler tipado (`unknown`) con logger estructurado.                                                                                           |
| `lambda.ts`            | Entrypoint HTTP tipado (`APIGatewayProxyEvent`, `Context`, `Callback`); se retiró la acción interna `SYNC_TERMS`. Nuevo entrypoint dedicado `src/infrastructure/lambda/terms-sync.ts`.                                                                                      |
| Scripts operativos     | `src/scripts/{sendShowcaseEmails.ts,sendLogoEmail.ts,convertSvgToPng.py}` movidos a `scripts/` (fuera de `tsconfig`/`dist`); correos personales reemplazados por `SHOWCASE_TARGET_EMAIL` con default de demo; se eliminó `src/scripts/`.                                    |
| Vitest                 | `vitest.config.ts` con thresholds realistas (lines/functions/statements 70, branches 60), exclusiones de tests/tipos/entrypoints y `dist/coverage/node_modules`.                                                                                                            |
| Prettier               | Nuevo `.prettierignore` (`dist`, `coverage`, `node_modules`, `.esbuild`, `package-lock.json`).                                                                                                                                                                              |
| package.json           | `check` = lint + typecheck + test + build (sin `format:check` bloqueante por legacy); `check:full` añade `format:check` + coverage.                                                                                                                                         |
| Documentación          | Nuevo `docs/ARCHITECTURE.md`; `rules.md` ampliado con convenciones post-refactor (config, keys, módulos, lint estricto, realtime, notificaciones, scripts, check).                                                                                                          |

## Deuda residual (documentada en docs/FASE_8_EJECUCION.md)

- `handlers/moderator/common.ts` pendiente de extracción final a servicios (`AuditService`, `BlockedDomainService`, `IncidentSyncService`, `SuspensionService`, `EmailService`).
- Scans heredados en `incidents` (caracterización), `analytics` (aplicaciones/incidentes/fallback local), `disputes` (baseline fallback).
- Backfill histórico de `GSI1PK` (`AUDIT_LOGS`, `BLOCKED_DOMAINS`, `SUGGESTIONS`).
- `preAiFilter.ts`/`s3ModerationHelper.ts` y `moderatorNotifier.ts` pendientes de módulo estricto; `ModerationService` pendiente de cableado en controllers.
- Fachadas legacy en `handlers/**` y `utils/{validator,dtoEnricher,...}.ts` mantenidas temporalmente por compatibilidad.
- `npm run format:check` global seguirá reportando archivos legacy preexistentes sin formatear; los archivos nuevos/modificados sí se formatean con Prettier.

## Verificación

- `npm run check` (lint + typecheck + test + build): OK.
- `npm test`: 65 archivos / 734 tests passed.
- Archivos nuevos/modificados formateados con Prettier.

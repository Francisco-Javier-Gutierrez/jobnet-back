# Fase 5 — Aplicaciones + ATS IA (ejecución)

> Fecha: 2026-12-20 · Estado: **Aplicaciones y ATS IA migrados a módulos** (controllers, plantillas de correo, constantes de dominio y cooldown vía repositorio). `typecheck`, `lint` y `build` verdes; suite completa en verde (62 archivos / 721 tests). Se mantiene el contrato HTTP y los tests de caracterización existentes.

## Archivos nuevos

| Archivo                                                                   | Rol                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/modules/applications/presentation/application-apply.controller.ts`   | `applyToJob`: auth de candidato, validación de vacante (cerrada/pausada, `maxPostulantes`, preguntas filtro), creación employer-view + candidate-view + mensaje de chat inicial, notificaciones y correos de hitos. Usa `Keys.*`, `shared/http`, `shared/validation`, `newId`/`nowIso` y `logger`. |
| `src/modules/applications/presentation/application-query.controller.ts`   | `getJobApplicants`, `getMyApplications`, `getJobAiRanking`, `getUserAiCooldown`. Autorización dueño/privilegiado vía `assertVacancyManager`, vista de candidato con `AuthContext`, cooldown vía `CooldownRepository`.                                                                              |
| `src/modules/applications/presentation/application-command.controller.ts` | `updateApplicationStatus` (ownership, transiciones, doble actualización, chat `EN_CONTACTO`, email/push/notificación) y `rankJobApplicantsWithAi` (ownership, cooldown con `CooldownRepository`, ranking IA y persistencia).                                                                       |
| `src/modules/applications/application/vacancy-authz.ts`                   | Guard reutilizable `assertVacancyManager` (organización titular o Admin/Moderator; soporta `VACANCY#` y `JOB#`).                                                                                                                                                                                   |
| `src/modules/applications/application/application-screening.ts`           | Validación pura `hasCompleteScreeningAnswers` para respuestas filtro en sus 3 formas legacy.                                                                                                                                                                                                       |
| `src/modules/applications/domain/application-milestones.ts`               | Constantes `APPLICATION_MILESTONES` (1 / cada 5 / 50) y `resolveEmployerApplicationMilestone` puro.                                                                                                                                                                                                |
| `src/modules/communication/templates/application-status.templates.ts`     | 4 plantillas de cambio de estado (rechazo, contacto, seleccionado, contratado) + 3 de hitos de empresa (1ª postulación, lote, alta demanda) como funciones puras tipadas sobre `JobNetEmailOptions`.                                                                                               |

## Cambios en existentes

- **Eliminados** `src/handlers/applications/apply.ts` y `src/handlers/applications/management.ts` (DoD F5). `src/handlers/applications/index.ts` re-exporta `common` + los controllers del módulo para compatibilidad.
- `src/routes/{jobs,applications,ai,misc}.routes.ts` importan directamente los controllers de `src/modules/applications/presentation/`.
- Tests `apply.test.ts`, `management.test.ts` y `tests/characterization/applications.flow.test.ts` actualizados solo en la ruta de import (mismas expectativas).
- `CooldownRepository` cableado en query/command controllers (`checkJobCooldown`, `setJobCooldown`, `checkUserCooldown`).
- Sin `any`, sin `console.*`, sin `process.env`, sin `ScanCommand`, sin `new RegExp`, sin `JSON.parse` directo en `src/modules/applications/**`.

## Tests añadidos

- `tests/unit/application-domain.test.ts` (12): umbrales de hitos, supresión de alerta 50 con flag, validación de respuestas filtro en formas objeto/array/primitiva, y plantillas de correo de estado e hitos.

## Deuda residual documentada

1. **Postulaciones siguen usando claves legacy `JOB#<id>/APP#<candidateId>` + espejo `USER#`** con escrituras secuenciales (no `TransactWrite`) para no romper los tests de caracterización ni el backfill; `ApplicationRepository` (modelo canónico `VACANCY#`) se cableará junto con la migración/backfill atómica (F5-bis / F6).
2. **Los controllers actúan como orquestadores**; la extracción fina a clases `ApplyToJobUseCase`, `UpdateApplicationStatusUseCase`, etc. queda pendiente si se requiere inyección de dependencias por caso de uso (hoy usan singletons compartidos `getDocumentClient()`/`getSesClient()`).
3. **Rutas duplicadas de compatibilidad**: `/applications` y `/applications/my-applications`; `/ai/cooldown` y `/ai/cooldown` en misc; se mantienen como alias documentados para el frontend.
4. **`utils/aiCooldownHelper.ts`** se conserva con sus tests unitarios y sólo se usa fuera de este flujo (retirar cuando no queden consumidores).

## Verificación

- `npm run typecheck`, `npm run lint`, `npm run build`: OK.
- `npm test`: 62 archivos / 721 tests passed.
- Archivos nuevos/modificados formateados con Prettier.

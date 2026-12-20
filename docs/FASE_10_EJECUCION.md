# Fase 10 — Terraform / CI-CD, despliegue y validación final

> Fecha: 2026-12-20 · Estado: **Infraestructura y pipelines actualizados a la nueva configuración; plan de despliegue, migraciones/backfills, validación E2E y rollback documentado**. Cambios de código verificados con `npm run check` (65 archivos / 734 tests). No se ejecutó `terraform apply` ni despliegue real (requiere credenciales AWS/Terraform del entorno).

## 1. Terraform

- `terraform/modules/compute/variables.tf`:
  - Eliminados defaults hardcodeados de `vapid_public_key`/`vapid_private_key` (sensibles, deben inyectarse por `TF_VAR_*`/Secrets Manager).
  - Nuevas variables: `app_base_url`, `ses_from_email`, `cors_origins` (`list(string)`), `stage` se deriva de `environment`.
- `terraform/modules/compute/main.tf`:
  - Todas las Lambdas reciben el set completo de configuración requerido por `src/config/env.ts`: `NODE_ENV`, `STAGE`, `DYNAMODB_TABLE`, `S3_UPLOAD_BUCKET`, `APP_BASE_URL`, `SES_FROM_EMAIL`, `CORS_ORIGINS`, además de Cognito/VAPID/IA según corresponda (evita fallos de validación Zod en Lambdas aisladas como CustomMessage/WS/trigger).
  - Nueva Lambda dedicada `jobnet-terms-sync-${environment}` (`termsSync.zip`, handler `index.handler`) para el job de términos; `deploy-back.ps1` la empaqueta/despliega y la invoca en el paso de sincronización.
  - CORS del HTTP API Gateway usa `concat(var.cors_origins, localhost)` en vez de lista fija.
  - Permisos IAM existentes cubren DynamoDB (tabla + `index/*` + stream), S3 uploads, SES, `execute-api:ManageConnections`, Cognito admin.
- `terraform/modules/compute/outputs.tf` + `terraform/environments/prod/main.tf`:
  - `google_client_secret` sin default (inyectar por `TF_VAR_google_client_secret`); variables VAPID/APP_BASE_URL/SES/CORS expuestas al módulo compute; output `lambda_terms_sync_name`.
- **Backfill de índices**: no se añadieron nuevos GSI (se reutiliza GSI1 con prefijos `AUDIT_LOGS`, `BLOCKED_DOMAINS`, `SUGGESTIONS`, `PUSH_SUBSCRIBERS`, `SUPPORT_TICKETS`, `PROFILE`, `VACANCIES`, `INCIDENTS`, `VERIFICATIONS`, `CATALOG`, `POSTS#`, `BOOKMARK#`). Ejecutar el backfill de campos canónicos:

```bash
node scripts/migrations/backfill-canonical-fields.mjs --table jobnet-jobs-prod
node scripts/migrations/backfill-canonical-fields.mjs --table jobnet-jobs-prod --apply
```

Revisar/ampliar el script para `AUDIT_LOGS`/`BLOCKED_DOMAINS`/`SUGGESTIONS`/`PUSH_SUBSCRIBERS` antes de retirar fallbacks legacy.

## 2. `deploy-back.ps1`

- No copia `.env` dentro de los ZIP de Lambda (configuración inyectada por Terraform/entorno en AWS).
- Bundles esbuild con `handler = "index.handler"`: `api`, `ws`, `wsAuthorizer`, `postConfirmation`, `customMessage`, `suspensionExpiry` y nuevo `termsSync`.
- `-FullTerraform`: exporta `TF_VAR_*` desde `.env` (IA, VAPID, Google secret, APP_BASE_URL, SES_FROM_EMAIL, CORS_ORIGINS) y aplica Terraform.
- Fast update: actualiza código y sincroniza sólo allowlist de variables (IA/VAPID/APP/SES/CORS) a `jobnet-api-prod`.
- Paso 3.5 invoca `jobnet-terms-sync-prod` con payload `{}` (ya no usa `jobnetInternalAction=SYNC_TERMS` en la API HTTP).
- Verificación final: health check `/health` y salida de URLs HTTP/WS.

## 3. CI/CD

- `Jenkinsfile`: etapas Checkout → Install → `npm run check` (lint + typecheck + test + build) → Coverage; ya no ejecuta `format:check` global bloqueante por archivos legacy.
- Nuevo `.github/workflows/ci.yml`: Node 20, `npm ci`, lint, typecheck, tests y build en push/PR a `develop`/`main` con env de test.
- `package.json`: `npm run check` = lint + typecheck + test + build; `check:full` = format:check + check + test:coverage.

## 4. Plan de migración y despliegue (staging → prod)

1. **Pre-deploy**:
   - `npm run check` y `npm run check:full` (format:check legacy puede reportar archivos antiguos; no bloquea `check`).
   - Configurar `TF_VAR_*` en el entorno: `VAPID_*`, `GOOGLE_CLIENT_SECRET`, `APP_BASE_URL`, `SES_FROM_EMAIL`, `CORS_ORIGINS`, claves IA.
   - Ejecutar `scripts/migrations/backfill-canonical-fields.mjs --dry-run` y revisar conteos.
2. **Staging**:
   - `./deploy-back.ps1 -FullTerraform` con backend Terraform de staging/workspace correspondiente.
   - Aplicar backfill con `--apply` (idempotente, por lotes con `LastEvaluatedKey`).
   - Verificar triggers Cognito (`PostConfirmation`, `CustomMessage`) y stream de suspensión.
3. **Producción (canary/ventana)**:
   - Desplegar primero código con `deploy-back.ps1` (Terraform plan revisado; cambios de Lambda/env aditivos).
   - Ejecutar `jobnet-terms-sync-prod` (incluido en deploy) y verificar logs CloudWatch.
   - Aplicar backfill en producción tras validar staging (idempotente; no borra campos legacy).
   - Configurar alarmas CloudWatch (errores 5xx, throttles DynamoDB, errores WS, SES bounces).
4. **Validación E2E con `jobnet-front`** (checklist mínimo):
   - Login Cognito (nativo, Google, linked), registro con auto-verificación corporativa y bloqueo RF-74.
   - CRUD vacantes (crear/editar/pausar/eliminar), búsqueda, expiraciones, postulación (límite, preguntas filtro, duplicado 409), cambio de estado y correos/plantillas.
   - ATS IA (ranking + cooldown 24h), moderación IA/pre-AI/S3.
   - Chat WS y HTTP 1:1 (envío, idempotencia, notificación offline/push, conexión WS autenticada), apelaciones, tickets de soporte (claim/block/resolve).
   - Posts/feed, likes/bookmarks/comentarios, notificaciones in-app/push, bookmarks privados.
   - Perfil (edición, verificación, eliminación de cuenta con contraseña/Cognito/S3/farewell email).
   - Panel moderación (incidencias, auditoría de disputas, governance, verificaciones, skills, suspenden/restauración + stream TTL).
   - Panel admin (analytics, términos/histórico/notificación, push subscribers/broadcast), catálogo, uploads presigned.
5. **Monitoreo post-deploy**: revisar logs estructurados (`module`, `requestId`), errores 401/403 anómalos, latencia API/WS, DLQ/stream failures.

## 5. Rollback y feature flags

- **Lambda**: los despliegues conservan versión/alias anterior; rollback = `aws lambda update-alias` o redeploy del ZIP previo (`api.zip`, `ws.zip`, `termsSync.zip`, etc.). Terraform state permite revertir variables/env.
- **Datos**: los mappers leen alias legacy y escriben shape canónico; el backfill es aditivo y no borra campos legacy, por lo que un rollback de código no corrompe datos. No ejecutar borrado de `JOB#`/campos legacy hasta al menos un release estable posterior.
- **Feature flags**: `USE_NEW_APPLICATION_MODEL`/`CORS_ORIGINS`/`VAPID_*` vía variables de entorno; `STAGE` controla comportamiento local (`STAGE=local` desactiva S3/ Cognito en flujos legacy). Mantener flags desactivados por defecto hasta validación staging.
- **Triggers/streams**: si un trigger falla, desvincular desde Terraform/CLI (`lambda_config`) sin afectar HTTP API; el stream de suspensión se puede deshabilitar pausando el event source mapping.
- **Base de datos**: snapshot/on-demand backup de DynamoDB antes de backfills; los scripts soportan `--dry-run`.

## Verificación ejecutada

- `npm run check` (lint + typecheck + test + build): OK.
- `npm test`: 65 archivos / 734 tests passed.
- No se ejecutó `terraform plan/apply`, `deploy-back.ps1` ni pruebas E2E reales (requieren credenciales/entorno AWS y frontend).

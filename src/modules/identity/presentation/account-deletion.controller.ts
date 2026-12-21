import type { APIGatewayProxyHandler } from "aws-lambda";
import { DeleteCommand, GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import type { QueryCommandInput } from "@aws-sdk/lib-dynamodb";
import {
  AdminDeleteUserCommand,
  CognitoIdentityProviderClient,
  InitiateAuthCommand,
  ListUsersCommand,
  RespondToAuthChallengeCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import { DeleteObjectsCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { getFreshEnv } from "../../../config/env";
import { getDocumentClient } from "../../../infrastructure/aws/dynamo.client";
import { getS3Client } from "../../../infrastructure/aws/s3.client";
import { extractIdFromPk, Keys, Prefix, WS_CONNECTION_SK_PREFIX } from "../../../shared/db/keys";
import { validateStoredUploadKey } from "../../storage/application/upload-policy";
import { jsonResponse, parseJsonBody } from "../../../shared/http";
import { logger } from "../../../shared/logging";
import { safeIdSchema } from "../../../shared/validation";
import type { AuthContext } from "../../../utils/authHelper";
import { extractAuthContext, getVerifier } from "../../../utils/authHelper";
import { sendStyledJobNetEmail } from "../../../utils/emailTemplate";
import { isProfileOwner } from "./profile.controller";

type DynamoRecord = Record<string, unknown>;
type DynamoKey = { PK?: unknown; SK?: unknown };
type QueryParams = Omit<QueryCommandInput, "ExclusiveStartKey" | "TableName">;

const log = logger.child({ module: "identity.account-deletion" });
const docClient = getDocumentClient();
const str = (value: unknown): string => (typeof value === "string" ? value : "");

const errorName = (error: unknown): string => {
  if (typeof error === "object" && error !== null) {
    const record = error as { name?: unknown; __type?: unknown; message?: unknown };
    return str(record.name) || str(record.__type);
  }
  return "";
};
const errorMessageOf = (error: unknown, fallback: string): string => {
  if (typeof error === "object" && error !== null) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message) return message;
  }
  return fallback;
};

const escapeCognitoFilterValue = (value: string): string =>
  value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

const queryAllItems = async (params: QueryParams): Promise<DynamoRecord[]> => {
  const items: DynamoRecord[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const res = await docClient.send(
      new QueryCommand({
        TableName: getFreshEnv().dynamodbTable,
        ...params,
        ExclusiveStartKey: exclusiveStartKey,
      }),
    );
    if (res.Items?.length) {
      items.push(...(res.Items as DynamoRecord[]));
    }
    exclusiveStartKey = res.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (exclusiveStartKey);
  return items;
};

const deleteKeyBatch = async (keys: DynamoKey[]): Promise<void> => {
  const validKeys = keys.filter(
    (key): key is { PK: string; SK: string } =>
      typeof key.PK === "string" &&
      Boolean(key.PK) &&
      typeof key.SK === "string" &&
      Boolean(key.SK),
  );
  const chunkSize = 10;
  for (let i = 0; i < validKeys.length; i += chunkSize) {
    const chunk = validKeys.slice(i, i + chunkSize);
    await Promise.all(
      chunk.map((key) =>
        docClient.send(
          new DeleteCommand({
            TableName: getFreshEnv().dynamodbTable,
            Key: { PK: key.PK, SK: key.SK },
          }),
        ),
      ),
    );
  }
};

const USER_UPLOAD_FOLDERS = [
  "avatars",
  "resumes",
  "documents",
  "logos",
  "corporate_docs",
  "verifications",
  "posts",
  "jobs",
  "chat",
  "appeal",
  "support",
  "general",
];

const collectS3KeysFromValue = (val: unknown, target: Set<string>, depth = 0): void => {
  if (!val || depth > 5) return;
  if (typeof val === "string") {
    const matches = val.match(/uploads\/[^?\s"'#<>]+/g);
    if (matches) {
      for (const match of matches) target.add(match);
    }
    return;
  }
  if (Array.isArray(val)) {
    for (const entry of val) collectS3KeysFromValue(entry, target, depth + 1);
    return;
  }
  if (typeof val === "object") {
    for (const entry of Object.values(val as Record<string, unknown>)) {
      collectS3KeysFromValue(entry, target, depth + 1);
    }
  }
};

const listUserPrefixS3Keys = async (ownerIds: string[]): Promise<string[]> => {
  const env = getFreshEnv();
  const bucket = env.s3UploadBucket;
  if (!bucket || env.stage === "local") return [];
  const s3Client = getS3Client();
  const discovered = new Set<string>();

  await Promise.all(
    ownerIds.flatMap((ownerId) =>
      USER_UPLOAD_FOLDERS.map(async (folder) => {
        const prefix = `uploads/${folder}/${ownerId}/`;
        let continuationToken: string | undefined;
        try {
          do {
            const res = await s3Client.send(
              new ListObjectsV2Command({
                Bucket: bucket,
                Prefix: prefix,
                ContinuationToken: continuationToken,
              }),
            );
            for (const obj of res?.Contents || []) {
              if (obj.Key) discovered.add(obj.Key);
            }
            continuationToken = res?.IsTruncated ? res?.NextContinuationToken : undefined;
          } while (continuationToken);
        } catch (err: unknown) {
          log.warn("S3 list warning for prefix", {
            prefix,
            error: errorMessageOf(err, String(err)),
          });
        }
      }),
    ),
  );

  return Array.from(discovered);
};

const deleteS3Keys = async (keys: string[]): Promise<number> => {
  const env = getFreshEnv();
  const bucket = env.s3UploadBucket;
  if (!bucket || env.stage === "local" || !keys.length) return 0;
  const s3Client = getS3Client();
  let deletedCount = 0;
  for (let i = 0; i < keys.length; i += 1000) {
    const batch = keys.slice(i, i + 1000);
    try {
      const res = await s3Client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
        }),
      );
      const failed = Array.isArray(res?.Errors) ? res.Errors.length : 0;
      if (failed > 0) {
        log.warn("S3 batch delete partial failures", { failed, total: batch.length });
      }
      deletedCount += Math.max(0, batch.length - failed);
    } catch (err: unknown) {
      log.error("S3 batch delete error", { error: errorMessageOf(err, String(err)) });
    }
  }
  return deletedCount;
};

const deletePartitionByPk = async (pk: string, s3Keys?: Set<string>): Promise<DynamoRecord[]> => {
  const items = await queryAllItems({
    KeyConditionExpression: "PK = :pk",
    ExpressionAttributeValues: { ":pk": pk },
  });
  if (s3Keys) {
    for (const item of items) collectS3KeysFromValue(item, s3Keys);
  }
  await deleteKeyBatch(items);
  return items;
};

interface CognitoUserSummary {
  Username?: string;
  UserStatus?: string;
}

const getCognitoClient = (): CognitoIdentityProviderClient =>
  new CognitoIdentityProviderClient({
    region: getFreshEnv().awsRegion,
  });

const findCognitoAccounts = async (
  subCandidates: string[],
  emailCandidates: string[],
): Promise<{ users: CognitoUserSummary[]; usernames: string[] }> => {
  const env = getFreshEnv();
  const userPoolId = env.cognitoUserPoolId;
  if (!userPoolId || env.stage === "local") {
    return { users: [], usernames: [] };
  }

  const cognito = getCognitoClient();
  const userMap = new Map<string, CognitoUserSummary>();

  const collectUsers = async (attr: "sub" | "email", value: string) => {
    const res = await cognito.send(
      new ListUsersCommand({
        UserPoolId: userPoolId,
        Filter: `${attr} = "${escapeCognitoFilterValue(value)}"`,
      }),
    );
    for (const user of res.Users || []) {
      if (user.Username && !userMap.has(user.Username)) {
        userMap.set(user.Username, {
          Username: user.Username,
          UserStatus: user.UserStatus,
        });
      }
    }
  };

  for (const sub of new Set(subCandidates.filter(Boolean))) {
    await collectUsers("sub", sub);
  }
  for (const email of new Set(emailCandidates.filter(Boolean))) {
    await collectUsers("email", email.toLowerCase());
  }

  return {
    users: Array.from(userMap.values()),
    usernames: Array.from(userMap.keys()),
  };
};

const isNativeCognitoAccount = (user: CognitoUserSummary): boolean =>
  Boolean(user.Username) &&
  !str(user.Username).toLowerCase().startsWith("google_") &&
  user.UserStatus !== "EXTERNAL_PROVIDER";

const resolveAccountSecurityStatus = (
  profile: DynamoRecord | null | undefined,
  auth: AuthContext,
  id: string,
  cognitoUsers: CognitoUserSummary[],
): { requiresPassword: boolean; isFederated: boolean; isLinkedAccount: boolean } => {
  const hasNativeCognito = cognitoUsers.some(isNativeCognitoAccount);
  const hasGoogleCognito = cognitoUsers.some((u) => !isNativeCognitoAccount(u));
  const isLinkedProfile =
    profile?.origenRegistro === "LINKED_GOOGLE" || Boolean(profile?.linkedGoogleSub);
  const role = String(profile?.tipoUsuario || auth.role || "").toUpperCase();
  const isPrivilegedOrOrg = role === "ORGANIZACION" || role === "ADMIN" || role === "MODERATOR";

  const looksFederated =
    hasGoogleCognito ||
    Boolean(profile?.isFederated) ||
    profile?.origenRegistro === "GOOGLE_OAUTH" ||
    id.toLowerCase().startsWith("google_") ||
    String(auth.userId || "")
      .toLowerCase()
      .startsWith("google_");

  const isStrictlyGoogle = Boolean(
    looksFederated &&
    !hasNativeCognito &&
    !isLinkedProfile &&
    !isPrivilegedOrOrg &&
    profile?.origenRegistro !== "DIRECTO",
  );

  const isLinkedAccount = Boolean(isLinkedProfile || (hasNativeCognito && hasGoogleCognito));

  return {
    requiresPassword: hasNativeCognito || isLinkedProfile || isPrivilegedOrOrg || !isStrictlyGoogle,
    isFederated: looksFederated,
    isLinkedAccount,
  };
};

const verifyNativeAccountPassword = async (
  cognitoUsers: CognitoUserSummary[],
  emailCandidates: string[],
  password: string,
  mfaCode?: string,
): Promise<{
  valid: boolean;
  statusCode?: number;
  error?: string;
  code?: string;
  challengeName?: string;
}> => {
  const env = getFreshEnv();
  const userPoolId = env.cognitoUserPoolId;
  const clientId = env.cognitoClientId;
  if (!userPoolId || env.stage === "local") {
    return { valid: true };
  }
  if (!clientId) {
    return {
      valid: false,
      statusCode: 503,
      error:
        "No se puede validar la contraseña en este momento (configuración de autenticación incompleta).",
    };
  }

  const nativeUsername = cognitoUsers.find(isNativeCognitoAccount)?.Username;
  const loginIdentifier = nativeUsername || emailCandidates.find(Boolean) || "";
  if (!loginIdentifier) {
    return {
      valid: false,
      statusCode: 400,
      error: "No se pudo identificar el usuario para validar la contraseña.",
    };
  }

  try {
    const res = await getCognitoClient().send(
      new InitiateAuthCommand({
        AuthFlow: "USER_PASSWORD_AUTH",
        ClientId: clientId,
        AuthParameters: { USERNAME: loginIdentifier, PASSWORD: password },
      }),
    );
    if (res.AuthenticationResult) {
      return { valid: true };
    }
    if (res.ChallengeName) {
      const challengeName = res.ChallengeName;
      if (!mfaCode?.trim()) {
        return {
          valid: false,
          statusCode: 401,
          code: "MFA_REQUIRED",
          challengeName,
          error:
            "Tu cuenta requiere un código MFA para eliminar tu cuenta. Ingresa el código de tu aplicación de autenticación o SMS.",
        };
      }
      const codeParameter =
        challengeName === "SMS_MFA" ? "SMS_MFA_CODE" : "SOFTWARE_TOKEN_MFA_CODE";
      try {
        const challengeRes = await getCognitoClient().send(
          new RespondToAuthChallengeCommand({
            ClientId: clientId,
            ChallengeName: challengeName,
            Session: res.Session,
            ChallengeResponses: {
              USERNAME: loginIdentifier,
              [codeParameter]: mfaCode.trim(),
            },
          }),
        );
        if (challengeRes.AuthenticationResult) {
          return { valid: true };
        }
        return {
          valid: false,
          statusCode: 401,
          error: "Código MFA inválido o expirado. Inténtalo de nuevo.",
        };
      } catch (challengeErr: unknown) {
        const challengeErrorName = errorName(challengeErr);
        if (
          challengeErrorName === "CodeMismatchException" ||
          challengeErrorName === "ExpiredCodeException" ||
          challengeErrorName === "NotAuthorizedException"
        ) {
          return {
            valid: false,
            statusCode: 401,
            error: "Código MFA inválido o expirado. Inténtalo de nuevo.",
          };
        }
        throw challengeErr;
      }
    }
    return { valid: false, statusCode: 401, error: "No se pudo validar tu contraseña actual." };
  } catch (err: unknown) {
    const name = errorName(err);
    if (
      name === "NotAuthorizedException" ||
      name === "UserNotFoundException" ||
      name === "PasswordResetRequiredException" ||
      name === "InvalidPasswordException"
    ) {
      return {
        valid: false,
        statusCode: 401,
        error:
          "La contraseña ingresada es incorrecta. Verifica tus credenciales para eliminar tu cuenta.",
      };
    }
    throw err;
  }
};

const deleteCognitoUsernames = async (usernames: string[]): Promise<void> => {
  const env = getFreshEnv();
  const userPoolId = env.cognitoUserPoolId;
  if (!userPoolId || env.stage === "local") return;
  const cognito = getCognitoClient();
  for (const username of usernames) {
    try {
      await cognito.send(
        new AdminDeleteUserCommand({
          UserPoolId: userPoolId,
          Username: username,
        }),
      );
    } catch (err: unknown) {
      if (errorName(err) !== "UserNotFoundException") throw err;
    }
  }
};

const sendAccountFarewellEmail = async (
  email: string | undefined,
  recipientName: string | undefined,
): Promise<{ sent: boolean; error?: string }> => {
  if (!email) {
    return { sent: false, error: "Cuenta sin correo registrado para despedida." };
  }
  const env = getFreshEnv();
  if (env.stage === "local") {
    return { sent: false };
  }

  const formattedDate = new Intl.DateTimeFormat("es-MX", {
    dateStyle: "long",
    timeStyle: "short",
  }).format(new Date());

  try {
    await sendStyledJobNetEmail({
      to: email,
      source: env.sesFromEmail,
      subject: "Hasta pronto: Confirmación de eliminación de tu cuenta - JobNet",
      templateOptions: {
        title: "Tu cuenta de JobNet ha sido eliminada",
        preheader:
          "Confirmamos la baja definitiva de tu cuenta y te damos las gracias por ser parte de JobNet.",
        badgeText: "Despedida de JobNet",
        badgeType: "info",
        recipientName,
        paragraphs: [
          "Lamentamos verte partir. Confirmamos que tu cuenta de JobNet y todos los datos asociados (perfil, documentos en S3, publicaciones, chats, postulaciones, vacantes y accesos) han sido eliminados de forma permanente conforme a tu solicitud.",
          "Agradecemos sinceramente el tiempo que formaste parte de nuestra comunidad profesional. Si en el futuro decides regresar o iniciar una nueva etapa con nosotros, siempre serás bienvenido creando una cuenta nueva en JobNet.",
        ],
        details: [
          { label: "Cuenta eliminada", value: email },
          { label: "Fecha de baja", value: formattedDate },
          { label: "Estado", value: "Eliminación definitiva completada" },
        ],
        highlightBox: {
          title: "Aviso importante de seguridad",
          text: "Si no solicitaste esta eliminación o detectas actividad no autorizada en tu sesión de correo o Google, revisa de inmediato la seguridad y dispositivos conectados de tu cuenta.",
          type: "warning",
        },
        cta: {
          text: "Visitar JobNet",
          url: env.appBaseUrl,
        },
      },
    });
    return { sent: true };
  } catch (err: unknown) {
    log.error("Error sending farewell email after account deletion", {
      error: errorMessageOf(err, String(err)),
    });
    return {
      sent: false,
      error: errorMessageOf(err, "No se pudo entregar el correo de despedida."),
    };
  }
};

type AuthorizedResult =
  | { ok: false; response: ReturnType<typeof jsonResponse> }
  | {
      ok: true;
      id: string;
      auth: AuthContext;
      profile: DynamoRecord | null | undefined;
      isOwner: boolean;
      ownerIds: string[];
      ownerEmails: string[];
    };

const authorizeProfileSelfAction = async (
  event: Parameters<APIGatewayProxyHandler>[0],
): Promise<AuthorizedResult> => {
  const id = event.pathParameters?.id;
  if (!id || !safeIdSchema.safeParse(id).success) {
    return { ok: false, response: jsonResponse(400, { error: "ID de perfil inválido" }) };
  }

  const auth = await extractAuthContext(event);
  if (getVerifier() && auth.authSource !== "jwt" && auth.authSource !== "authorizer") {
    return {
      ok: false,
      response: jsonResponse(401, {
        error: "Se requiere autenticación válida para continuar.",
      }),
    };
  }

  if (!auth.userId) {
    return { ok: false, response: jsonResponse(401, { error: "No autenticado" }) };
  }

  const existing = await docClient.send(
    new GetCommand({
      TableName: getFreshEnv().dynamodbTable,
      Key: Keys.profile(id),
    }),
  );
  const profile = (existing.Item ?? null) as DynamoRecord | null;

  const isOwner = isProfileOwner(auth, id, profile);
  if (!isOwner && !auth.isAdmin) {
    return {
      ok: false,
      response: jsonResponse(403, {
        error: "No tienes permiso para realizar esta acción sobre esta cuenta",
      }),
    };
  }

  const ownerIds = Array.from(
    new Set(
      [
        id,
        str(profile?.usuarioUuid),
        str(profile?.id),
        str(profile?.linkedGoogleSub),
        isOwner ? auth.userId : "",
      ].filter(Boolean),
    ),
  );
  const ownerEmails = Array.from(
    new Set(
      [
        str(profile?.email),
        str(profile?.correo),
        isOwner && auth.email ? String(auth.email) : "",
      ].filter(Boolean),
    ),
  );

  return { ok: true, id, auth, profile, isOwner, ownerIds, ownerEmails };
};

export const getDeleteRequirements: APIGatewayProxyHandler = async (event) => {
  try {
    const authorized = await authorizeProfileSelfAction(event);
    if (!authorized.ok) return authorized.response;

    const { id, auth, profile, ownerIds, ownerEmails } = authorized;
    const { users: cognitoUsers } = await findCognitoAccounts(ownerIds, ownerEmails);
    const status = resolveAccountSecurityStatus(profile, auth, id, cognitoUsers);
    return jsonResponse(200, status);
  } catch (error: unknown) {
    log.error("getDeleteRequirements error", { error: errorMessageOf(error, String(error)) });
    return jsonResponse(500, { error: "Error al verificar requisitos de eliminación" });
  }
};

export const deleteAccount: APIGatewayProxyHandler = async (event) => {
  try {
    const authorized = await authorizeProfileSelfAction(event);
    if (!authorized.ok) return authorized.response;

    const { id, auth, profile, isOwner, ownerIds, ownerEmails } = authorized;
    const parseResult = parseJsonBody<{ password?: unknown; mfaCode?: unknown }>(event.body);
    if (!parseResult.success) return parseResult.response;
    const suppliedPassword = parseResult.data?.password ? String(parseResult.data.password) : "";
    const suppliedMfaCode = parseResult.data?.mfaCode ? String(parseResult.data.mfaCode) : "";

    const { users: cognitoUsers, usernames } = await findCognitoAccounts(ownerIds, ownerEmails);
    const { requiresPassword } = resolveAccountSecurityStatus(profile, auth, id, cognitoUsers);
    const env = getFreshEnv();

    if (
      requiresPassword &&
      isOwner &&
      env.cognitoUserPoolId &&
      env.stage !== "local"
    ) {
      if (!suppliedPassword.trim()) {
        return jsonResponse(400, {
          error:
            "Por seguridad, debes ingresar tu contraseña actual de JobNet para eliminar tu cuenta.",
        });
      }
      const pwdCheck = await verifyNativeAccountPassword(
        cognitoUsers,
        ownerEmails,
        suppliedPassword,
        suppliedMfaCode,
      );
      if (!pwdCheck.valid) {
        return jsonResponse(pwdCheck.statusCode || 401, {
          error: pwdCheck.error,
          ...(pwdCheck.code ? { code: pwdCheck.code } : {}),
          ...(pwdCheck.challengeName ? { challengeName: pwdCheck.challengeName } : {}),
        });
      }
    }

    const s3KeysToDelete = new Set<string>();
    if (profile) collectS3KeysFromValue(profile, s3KeysToDelete);

    const extraKeysToDelete: Array<{ PK: string; SK: string }> = [];
    const userPks = Array.from(
      new Set(
        [
          Keys.user(id).PK,
          profile?.usuarioUuid ? Keys.user(str(profile.usuarioUuid)).PK : "",
          profile?.linkedGoogleSub ? Keys.user(str(profile.linkedGoogleSub)).PK : "",
        ].filter(Boolean),
      ),
    );

    for (const pk of userPks) {
      const pkUserId = extractIdFromPk(pk, Prefix.USER);
      const userItems = await deletePartitionByPk(pk, s3KeysToDelete);
      for (const item of userItems) {
        const sk = str(item.SK);
        if (sk.startsWith("APP#")) {
          const appliedJobId = sk.replace(/^APP#/, "");
          if (appliedJobId) {
            extraKeysToDelete.push(Keys.legacyApplicationByJob(appliedJobId, pkUserId));
            await deletePartitionByPk(Keys.chatRoomPk(appliedJobId, pkUserId), s3KeysToDelete);
          }
        } else if (sk.startsWith(WS_CONNECTION_SK_PREFIX)) {
          const connId = sk.slice(WS_CONNECTION_SK_PREFIX.length);
          if (connId) {
            extraKeysToDelete.push(Keys.wsConnection(connId));
            extraKeysToDelete.push(Keys.moderatorWsConnection(connId));
          }
        }
      }
    }

    for (const ownerId of ownerIds) {
      const bookmarks = await queryAllItems({
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk",
        ExpressionAttributeValues: { ":pk": `${Prefix.BOOKMARK}#${ownerId}` },
        ProjectionExpression: "PK, SK",
      });
      await deleteKeyBatch(bookmarks);

      const posts = await queryAllItems({
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk",
        ExpressionAttributeValues: { ":pk": `${Prefix.POSTS_INDEX}#${ownerId}` },
        ProjectionExpression: "PK, SK",
      });
      for (const post of posts) {
        if (post.PK) {
          await deletePartitionByPk(String(post.PK), s3KeysToDelete);
        }
      }

      await deletePartitionByPk(Keys.suspension(ownerId).PK, s3KeysToDelete);
      await deletePartitionByPk(Keys.appealThreadPk(ownerId), s3KeysToDelete);
    }

    const ownerIdSet = new Set(ownerIds.map((value) => value.toLowerCase()));
    const vacancies = await queryAllItems({
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": Prefix.VACANCIES_INDEX },
    });
    for (const vacancy of vacancies) {
      const empresaUuid = vacancy.empresaUuid ? String(vacancy.empresaUuid).toLowerCase() : "";
      const usuarioUuid = vacancy.usuarioUuid ? String(vacancy.usuarioUuid).toLowerCase() : "";
      if (!ownerIdSet.has(empresaUuid) && !ownerIdSet.has(usuarioUuid)) continue;

      collectS3KeysFromValue(vacancy, s3KeysToDelete);
      if (vacancy.PK) {
        await deletePartitionByPk(String(vacancy.PK), s3KeysToDelete);
      }
      const vacancyId = str(vacancy.uuid) || extractIdFromPk(str(vacancy.PK), Prefix.VACANCY);
      if (vacancyId) {
        const jobItems = await deletePartitionByPk(
          Keys.legacyJobMetadata(vacancyId).PK,
          s3KeysToDelete,
        );
        for (const jobItem of jobItems) {
          const sk = str(jobItem.SK);
          if (sk.startsWith("APP#")) {
            const candidateId = sk.replace(/^APP#/, "");
            if (candidateId) {
              extraKeysToDelete.push(Keys.applicationByCandidate(candidateId, vacancyId));
              await deletePartitionByPk(Keys.chatRoomPk(vacancyId, candidateId), s3KeysToDelete);
            }
          }
        }
        await deletePartitionByPk(Keys.vacancySuspension(vacancyId).PK, s3KeysToDelete);
      }
    }

    const supportTickets = await queryAllItems({
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": Prefix.SUPPORT_TICKETS_INDEX },
    });
    for (const ticket of supportTickets) {
      const ticketUserId = ticket.userId ? String(ticket.userId).toLowerCase() : "";
      if (ticketUserId && ownerIdSet.has(ticketUserId) && ticket.PK) {
        await deletePartitionByPk(String(ticket.PK), s3KeysToDelete);
      }
    }

    if (extraKeysToDelete.length > 0) {
      await deleteKeyBatch(extraKeysToDelete);
    }

    const prefixS3Keys = await listUserPrefixS3Keys(ownerIds);
    for (const key of prefixS3Keys) s3KeysToDelete.add(key);
    // Only delete objects owned by this account: never trust arbitrary
    // uploads/<folder>/<otherUser>/... URLs that may appear in profile data,
    // posts, applications, or chat attachments.
    const ownedS3Keys = Array.from(s3KeysToDelete).filter((key) => {
      const validation = validateStoredUploadKey(key);
      return validation.ok && ownerIdSet.has(validation.ownerId.toLowerCase());
    });
    const deletedS3ObjectsCount = await deleteS3Keys(ownedS3Keys);

    // Delete the Cognito identity last so a transient failure before this point
    // leaves the account able to retry the deletion.
    await deleteCognitoUsernames(usernames);

    const recipientEmail =
      str(profile?.email) ||
      str(profile?.correo) ||
      (isOwner && auth.email ? String(auth.email) : "") ||
      ownerEmails[0] ||
      "";
    const recipientName =
      str(profile?.nombre) ||
      str(profile?.nombreComercial) ||
      str(profile?.razonSocial) ||
      undefined;
    const farewellResult = await sendAccountFarewellEmail(recipientEmail, recipientName);

    return jsonResponse(200, {
      message: "Cuenta eliminada permanentemente",
      deletedS3ObjectsCount,
      farewellEmailSent: farewellResult.sent,
      ...(farewellResult.error ? { farewellEmailWarning: farewellResult.error } : {}),
    });
  } catch (error: unknown) {
    log.error("deleteAccount error", { error: errorMessageOf(error, String(error)) });
    return jsonResponse(500, { error: "Error al eliminar la cuenta" });
  }
};

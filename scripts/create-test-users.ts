import {
  CognitoIdentityProviderClient,
  AdminCreateUserCommand,
  AdminSetUserPasswordCommand,
  AdminGetUserCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand } from "@aws-sdk/lib-dynamodb";

interface TestUserConfig {
  role_name: string;
  tipo: string;
  email: string;
  password: string;
  nombre: string;
}

const region = process.env.AWS_REGION || "us-east-1";
const USER_POOL_ID = process.env.COGNITO_USER_POOL_ID || "";
const TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "";

if (!USER_POOL_ID || !TABLE_NAME) {
  console.error(
    "Faltan variables de entorno: define COGNITO_USER_POOL_ID y DYNAMODB_TABLE_NAME.",
  );
  process.exit(1);
}

if (process.env.NODE_ENV === "production" && process.env.CONFIRM_CREATE_TEST_USERS !== "YES") {
  console.error(
    "Script de usuarios de prueba bloqueado en producción. Define CONFIRM_CREATE_TEST_USERS=YES explícitamente si realmente deseas continuar.",
  );
  process.exit(1);
}

function loadUsers(): TestUserConfig[] {
  const raw = process.env.TEST_USERS_JSON || "";
  if (!raw.trim()) {
    console.error(
      "Define TEST_USERS_JSON con un arreglo JSON de usuarios de prueba ({role_name,tipo,email,password,nombre}).",
    );
    process.exit(1);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.error("TEST_USERS_JSON no es un JSON válido.");
    process.exit(1);
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    console.error("TEST_USERS_JSON debe ser un arreglo con al menos un usuario.");
    process.exit(1);
  }
  for (const [index, value] of parsed.entries()) {
    const user = value as Partial<TestUserConfig>;
    if (
      typeof user.email !== "string" ||
      !user.email.trim() ||
      typeof user.password !== "string" ||
      user.password.length < 8 ||
      typeof user.tipo !== "string" ||
      !user.tipo.trim() ||
      typeof user.nombre !== "string" ||
      !user.nombre.trim()
    ) {
      console.error(
        `Usuario en posición ${index} inválido: requiere email, tipo, nombre y password (mínimo 8 caracteres).`,
      );
      process.exit(1);
    }
  }
  return parsed as TestUserConfig[];
}

const cognitoClient = new CognitoIdentityProviderClient({ region });
const dynamoClient = new DynamoDBClient({ region });
const docClient = DynamoDBDocumentClient.from(dynamoClient);

async function run() {
  const users = loadUsers();
  for (const u of users) {
    console.log(`\nCreando/Actualizando usuario ${u.email} (${u.tipo})...`);

    let sub = "";

    try {
      // 1. Crear usuario en Cognito
      const res = await cognitoClient.send(
        new AdminCreateUserCommand({
          UserPoolId: USER_POOL_ID,
          Username: u.email,
          UserAttributes: [
            { Name: "email", Value: u.email },
            { Name: "email_verified", Value: "true" },
            { Name: "name", Value: u.nombre },
          ],
          MessageAction: "SUPPRESS", // No enviar email
        }),
      );
      sub = res.User?.Attributes?.find((a) => a.Name === "sub")?.Value || "";
      console.log(" - Usuario Cognito creado con sub:", sub);
    } catch (e: any) {
      if (e.name === "UsernameExistsException") {
        console.log(" - El usuario Cognito ya existe. Obteniendo sub...");
        const existingUser = await cognitoClient.send(
          new AdminGetUserCommand({
            UserPoolId: USER_POOL_ID,
            Username: u.email,
          }),
        );
        sub = existingUser.UserAttributes?.find((a) => a.Name === "sub")?.Value || "";
        console.log(" - Sub recuperado:", sub);
      } else {
        console.error(" - Error Cognito:", e);
        continue;
      }
    }

    try {
      // 2. Establecer contraseña
      await cognitoClient.send(
        new AdminSetUserPasswordCommand({
          UserPoolId: USER_POOL_ID,
          Username: u.email,
          Password: u.password,
          Permanent: true,
        }),
      );
      console.log(" - Contraseña actualizada.");
    } catch (e: any) {
      console.error(" - Error actualizando contraseña:", e);
    }

    // 4. Crear en DynamoDB
    try {
      const baseUser = {
        PK: `USER#${sub}`,
        SK: "PROFILE",
        tipoUsuario: u.tipo,
        email: u.email,
        nombre: u.nombre,
        estadoCuenta: "ACTIVA",
        bloqueada: false,
        fotoPerfil:
          "https://ui-avatars.com/api/?name=" + encodeURIComponent(u.nombre) + "&background=random",
        fechaCreacion: new Date().toISOString(),
      };

      await docClient.send(
        new PutCommand({
          TableName: TABLE_NAME,
          Item: baseUser,
        }),
      );
      console.log(" - Perfil creado en DynamoDB.");
    } catch (e) {
      console.error(" - Error DynamoDB:", e);
    }
  }
  console.log("\nProceso terminado.");
}

run().catch((error) => {
  console.error("Error inesperado creando usuarios de prueba:", error);
  process.exitCode = 1;
});

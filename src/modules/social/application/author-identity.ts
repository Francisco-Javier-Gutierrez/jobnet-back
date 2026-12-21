import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { getRepositoryDeps } from "../../../infrastructure/aws/dynamo.client";
import { Keys } from "../../../shared/db/keys";

type DynamoRecord = Record<string, unknown>;

const str = (value: unknown): string => (typeof value === "string" ? value : "");

export interface PublicAuthorIdentity {
  name: string;
  role: string;
  avatar: string;
}

const roleLabel = (rawRole: string): string => {
  const normalized = rawRole.toUpperCase();
  if (normalized === "ORGANIZACION" || normalized === "EMPRESA") return "Organizacion";
  if (normalized === "ADMIN") return "Administrador";
  if (normalized === "MODERATOR" || normalized === "MODERADOR") return "Moderador";
  return "Candidato";
};

/**
 * Resolves the public author identity (display name, role label, avatar) from the
 * authenticated user's profile. Client-supplied author/role/avatar fields must
 * never be trusted for authenticated requests.
 */
export async function resolvePublicAuthorIdentity(
  userId: string,
  fallbackRole?: string,
): Promise<PublicAuthorIdentity> {
  try {
    const { client, tableName } = getRepositoryDeps();
    const res = await client.send(
      new GetCommand({ TableName: tableName, Key: Keys.profile(userId) }),
    );
    const profile = (res.Item ?? {}) as DynamoRecord;
    const name =
      str(profile.nombre) ||
      str(profile.nombreComercial) ||
      str(profile.razonSocial) ||
      str(profile.name) ||
      "Usuario";
    const role = roleLabel(str(profile.tipoUsuario) || fallbackRole || "CANDIDATO");
    const avatar = str(profile.fotoPerfil) || str(profile.avatarUrl);
    return { name, role, avatar };
  } catch {
    return {
      name: "Usuario",
      role: roleLabel(fallbackRole || "CANDIDATO"),
      avatar: "",
    };
  }
}

export async function resolvePublicAuthorName(
  userId: string,
  fallbackRole?: string,
): Promise<string> {
  return (await resolvePublicAuthorIdentity(userId, fallbackRole)).name;
}

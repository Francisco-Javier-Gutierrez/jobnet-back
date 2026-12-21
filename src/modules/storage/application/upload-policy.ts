/** Storage/upload domain policy: folder allowlists, filename safety, size limits and key ownership rules. */

export const ALLOWED_UPLOAD_FOLDERS = new Set([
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
]);

export const ALLOWED_CONTENT_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/plain",
  "application/zip",
  "application/x-zip-compressed",
  "application/octet-stream",
]);

const DANGEROUS_EXTENSIONS = new Set([
  "exe",
  "bat",
  "cmd",
  "sh",
  "js",
  "vbs",
  "scr",
  "msi",
  "jar",
  "com",
  "pif",
  "wsf",
  "dll",
  "sys",
  "svg",
  "html",
  "htm",
  "xhtml",
  "php",
  "phtml",
  "py",
  "rb",
]);

const KNOWN_EXTENSIONS = new Set([
  "pdf",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "txt",
  "zip",
  "rar",
  "exe",
  "bat",
  "cmd",
  "sh",
  "js",
  "vbs",
  "svg",
  "html",
]);

const CHAT_ALLOWED_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "gif", "pdf"]);
const PUBLIC_FOLDERS = new Set(["avatars", "logos", "posts", "jobs", "general"]);
const PARTICIPANT_FOLDERS = new Set(["chat", "appeal", "support"]);

export const isParticipantUploadFolder = (folder: string): boolean =>
  PARTICIPANT_FOLDERS.has(folder);

export const MAX_UPLOAD_SIZE_BYTES = 5 * 1024 * 1024;

export interface UploadRequestInput {
  folder: string;
  filename: string;
  contentType?: string;
  sizeParam?: string;
}

export type UploadValidationResult =
  | { ok: true; folder: string; filename: string; contentType?: string; size: number }
  | { ok: false; error: string };

export function validateUploadRequest(input: UploadRequestInput): UploadValidationResult {
  const { folder, filename: rawFilename } = input;
  if (!ALLOWED_UPLOAD_FOLDERS.has(folder)) {
    return { ok: false, error: "Carpeta de destino no permitida." };
  }
  if (/[\\/]|\.\.|\0/.test(rawFilename)) {
    return { ok: false, error: "Nombre de archivo inválido." };
  }
  if (!rawFilename || rawFilename.length > 255) {
    return { ok: false, error: "El nombre de archivo es inválido o excede 255 caracteres." };
  }

  const filename = rawFilename.replace(/[^a-zA-Z0-9._()\- ]/g, "_");
  const contentType = input.contentType?.trim().toLowerCase() || undefined;

  const parts = filename.toLowerCase().split(".");
  const finalExt = parts[parts.length - 1] ?? "";
  if (parts.length > 1) {
    if (DANGEROUS_EXTENSIONS.has(finalExt)) {
      return { ok: false, error: "Extensión de archivo peligrosa no permitida." };
    }
    if (contentType === "image/svg+xml" || finalExt === "svg") {
      return {
        ok: false,
        error: "Tipo de contenido no permitido: los archivos SVG no están permitidos por motivos de seguridad.",
      };
    }
    if (parts.length > 2) {
      for (let i = 1; i < parts.length - 1; i++) {
        if (KNOWN_EXTENSIONS.has(parts[i] ?? "")) {
          return {
            ok: false,
            error:
              "Validación de doble extensión fallida. Nombre de archivo sospechoso (ej. cv.pdf.exe).",
          };
        }
      }
    }
  }

  if (parts.length < 2 || !/^[a-z0-9]{1,10}$/.test(finalExt)) {
    return {
      ok: false,
      error: "El nombre de archivo debe incluir una extensión válida (ej. cv.pdf, foto.png).",
    };
  }

  if (!contentType) {
    return {
      ok: false,
      error: "El tipo de contenido (contentType) es requerido.",
    };
  }
  if (!ALLOWED_CONTENT_TYPES.has(contentType)) {
    return { ok: false, error: "Tipo de contenido (contentType) no permitido." };
  }

  if ((folder === "chat" || folder === "appeal") && !CHAT_ALLOWED_EXTENSIONS.has(finalExt)) {
    return {
      ok: false,
      error:
        "Formato de archivo no permitido en chat. Solo se admiten PDF o imágenes (JPG, PNG, WebP, GIF).",
    };
  }

  const sizeParam = input.sizeParam;
  if (!sizeParam) {
    return { ok: false, error: "El tamaño del archivo (size) es requerido." };
  }
  if (!/^\d+$/.test(sizeParam)) {
    return { ok: false, error: "El tamaño del archivo debe ser un número válido mayor a 0." };
  }
  const size = Number.parseInt(sizeParam, 10);
  if (!Number.isFinite(size) || size <= 0) {
    return { ok: false, error: "El tamaño del archivo debe ser un número válido mayor a 0." };
  }
  if (size > MAX_UPLOAD_SIZE_BYTES) {
    return { ok: false, error: "El archivo supera el límite de 5MB." };
  }

  return { ok: true, folder, filename, contentType, size };
}

export function buildUploadObjectKey(
  folder: string,
  userId: string,
  filename: string,
  timestamp: number = Date.now(),
): string {
  const cleanFilename = filename.replace(/\s+/g, "_");
  return `uploads/${folder}/${userId}/${timestamp}-${cleanFilename}`;
}

export function extractUploadKeyFromUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const match = url.match(/(uploads\/[^?]+)/);
  return match ? match[1] : undefined;
}

export type StoredKeyValidation = { ok: true; folder: string; ownerId: string } | { ok: false };

export function validateStoredUploadKey(key: string): StoredKeyValidation {
  const keyParts = key.split("/");
  const folder = keyParts[1];
  const ownerId = keyParts[2];
  if (
    !key.startsWith("uploads/") ||
    keyParts.length < 4 ||
    key.includes("..") ||
    !folder ||
    !ownerId ||
    !ALLOWED_UPLOAD_FOLDERS.has(folder)
  ) {
    return { ok: false };
  }
  return { ok: true, folder, ownerId };
}

export interface StorageActor {
  userId: string;
  role: string;
  isAdmin: boolean;
  isModerator: boolean;
}

/**
 * Folder-level ownership policy:
 * - public folders (avatars/logos/posts/jobs/general): any authenticated user
 * - resumes: owner or privileged (ORGANIZACION access additionally requires an
 *   application relationship, enforced by the uploads controller)
 * - personal/corporate documents: owner or privileged only
 * - chat/appeal/support: owner or privileged; other participants need an
 *   explicit access grant or a verified reference in the conversation
 */
export function canReadStoredUpload(folder: string, ownerId: string, actor: StorageActor): boolean {
  if (PUBLIC_FOLDERS.has(folder)) return true;
  if (actor.isAdmin || actor.isModerator) return true;
  if (actor.userId === ownerId) return true;
  return false;
}

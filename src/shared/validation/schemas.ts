import { z } from "zod";

/** Identifier safe from Single-Table Design delimiter injection (disallows '#'). */
export const safeIdSchema = z
  .string()
  .trim()
  .min(1, "El identificador no puede estar vacío.")
  .max(128, "El identificador excede la longitud máxima permitida.")
  .regex(/^[^#]+$/, "El identificador no puede contener caracteres delimitadores '#'.");

/** Sanitized string with min/max length guards against DynamoDB 400KB limit. */
export const safeText = (min = 0, max = 5000) =>
  z
    .string()
    .trim()
    .min(min, `Debe contener al menos ${min} caracteres.`)
    .max(max, `No debe exceder ${max} caracteres.`);

/** Non-negative currency or price value (accepts numeric strings). */
export const nonNegativeNumber = (max = 1_000_000_000) =>
  z
    .union([z.number(), z.string()])
    .transform((val) => (typeof val === "string" ? Number(val) : val))
    .pipe(
      z
        .number({ message: "Debe ser un número válido." })
        .nonnegative("El valor no puede ser negativo.")
        .max(max, `El valor no debe exceder ${max}.`)
        .refine((val) => !Number.isNaN(val), { message: "Debe ser un número válido." }),
    );

/** Positive integer (e.g. page limits, available positions). */
export const positiveInteger = (min = 1, max = 10_000) =>
  z
    .union([z.number(), z.string()])
    .transform((val) => (typeof val === "string" ? Number(val) : val))
    .pipe(
      z
        .number({ message: "Debe ser un número válido." })
        .int("Debe ser un número entero.")
        .min(min, `El valor mínimo es ${min}.`)
        .max(max, `El valor máximo es ${max}.`)
        .refine((val) => !Number.isNaN(val), { message: "Debe ser un número válido." }),
    );

/** Safe enums used across JobNet (legacy wire values preserved). */
export const modalidadEnum = z.enum(
  ["Presencial", "Híbrido", "Hibrido", "Remoto", "PRESENCIAL", "HIBRIDO", "REMOTO"],
  { message: "Modalidad inválida. Debe ser Presencial, Híbrido o Remoto." },
);

export const estadoVacanteEnum = z.enum(
  ["Activa", "Pausada", "Cerrada", "ACTIVA", "PAUSADA", "CERRADA"],
  { message: "Estado de vacante inválido. Debe ser Activa, Pausada o Cerrada." },
);

export const userRoleEnum = z.enum(
  ["CANDIDATO", "ORGANIZACION", "ADMIN", "MODERATOR", "MODERADOR"],
  {
    message: "Rol de usuario inválido.",
  },
);

/** Standard pagination query params (page >= 1, 1 <= limit <= 100). */
export const paginationQuerySchema = z.object({
  page: positiveInteger(1, 10_000).optional(),
  limit: positiveInteger(1, 100).optional(),
});

export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

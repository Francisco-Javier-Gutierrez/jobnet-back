import { z } from "zod";
import { userRoleEnum } from "../../../shared/validation";

/**
 * Validación de entrada para `POST /profile/:id`.
 *
 * - Valida tipos de los campos conocidos (perfil, empresa, verificación y CV)
 *   sin rechazar campos legacy/extra que otros clientes sigan enviando
 *   (`.passthrough()` mantiene compatibilidad durante la migración).
 * - Los campos privilegiados (`tipoUsuario`, `estadoCuenta`,
 *   `organizacionVerificada`, `bloqueada`, `fechaFinSuspension`) se validan aquí
 *   y el controller los elimina para usuarios no privilegiados.
 */

const shortText = (max = 200) => z.string().max(max).optional();
const longText = (max = 5000) => z.string().max(max).optional();
const textList = z.array(z.string().max(300)).optional();
const documentBag = z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).optional();

const locationSchema = z
  .union([
    z.string().max(300),
    z
      .object({
        city: z.string().max(120).optional(),
        estado: z.string().max(120).optional(),
        pais: z.string().max(120).optional(),
        name: z.string().max(200).optional(),
        lat: z.number().optional(),
        lng: z.number().optional(),
      })
      .passthrough(),
  ])
  .optional();

const recordList = z.array(z.union([z.string(), z.record(z.string(), z.unknown())])).optional();

export const updateProfileSchema = z
  .object({
    // Identidad
    nombre: shortText(200),
    name: shortText(200),
    nombreComercial: shortText(200),
    razonSocial: shortText(200),
    email: shortText(254),
    telefono: shortText(40),
    phone: shortText(40),
    titularProfesional: shortText(200),
    titular: shortText(200),
    bio: longText(5000),
    biografia: longText(5000),
    descripcion: longText(5000),
    resumen: longText(5000),
    ubicacion: locationSchema,
    fotoPerfil: shortText(2048),
    avatarUrl: shortText(2048),
    sector: shortText(150),
    tamanoEmpresa: shortText(100),
    sitioWeb: shortText(300),
    mision: longText(5000),
    vision: longText(5000),
    beneficios: longText(5000),
    culturaLaboral: longText(5000),

    // Catálogos y trayectoria
    habilidades: textList,
    habilidadesCertificadas: textList,
    sectores: textList,
    idiomas: recordList,
    links: z
      .array(
        z.union([
          z.string().max(2048),
          z
            .object({
              label: z.string().max(120).optional(),
              nombre: z.string().max(120).optional(),
              name: z.string().max(120).optional(),
              url: z.string().max(2048),
            })
            .passthrough(),
        ]),
      )
      .optional(),
    enlacesWeb: z.record(z.string(), z.unknown()).optional(),
    experiencia: recordList,
    educacion: recordList,
    certificados: z.array(z.unknown()).optional(),
    portafolio: z.array(z.unknown()).optional(),

    // Documentos y CV
    documentosAdicionales: documentBag,
    documentosProfesionales: documentBag,
    documentosCorporativos: documentBag,
    cvUrl: shortText(2048),
    cvPdfUrl: shortText(2048),
    cvName: shortText(255),
    cvFileName: shortText(255),
    pdfUrl: shortText(2048),

    // Verificación corporativa / federación
    taxId: shortText(40),
    rfc: shortText(40),
    documentoVerificacion: shortText(2048),
    estatusVerificacion: shortText(60),
    metodoVerificacion: shortText(80),
    dominioCorporativo: shortText(200),
    isFederated: z.boolean().optional(),
    linkedGoogleSub: shortText(200),
    origenRegistro: shortText(60),
    fechaVinculacion: shortText(60),
    solicitudRol: shortText(60),
    linkedin: shortText(2048),
    website: shortText(2048),

    // Seguridad de la cuenta (solo metadatos; Cognito sigue siendo la fuente de verdad)
    mfaConfigured: z.boolean().optional(),
    mfaEnabled: z.boolean().optional(),

    // Campos privilegiados (el controller los elimina si el caller no es Admin/Mod)
    tipoUsuario: z.union([userRoleEnum, z.literal("PENDIENTE")]).optional(),
    estadoCuenta: shortText(60),
    organizacionVerificada: z.boolean().optional(),
    bloqueada: z.boolean().optional(),
    fechaFinSuspension: z.string().max(60).nullable().optional(),
    suspensionStatus: shortText(60),
    suspensionReason: longText(1000),
    suspensionGracePeriodEnd: z.string().max(60).nullable().optional(),
    apelacionIniciada: z.boolean().optional(),
  })
  .passthrough();

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

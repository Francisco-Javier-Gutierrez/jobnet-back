import { describe, expect, it } from "vitest";
import { updateProfileSchema } from "../../src/modules/identity/application/profile.schemas";

describe("updateProfileSchema", () => {
  it("acepta payloads legacy/canónicos conocidos y preserva campos extra", () => {
    const parsed = updateProfileSchema.safeParse({
      nombre: "Mariana Ríos",
      name: "Mariana Ríos",
      titularProfesional: "Analista de Datos",
      ubicacion: { lat: 19.2826, lng: -99.6557, name: "Toluca" },
      habilidades: ["SQL", "Power BI"],
      experiencia: [{ empresa: "TechMéxico", puesto: "Analista" }],
      enlacesWeb: { linkedin: "https://linkedin.com/in/mariana" },
      documentosAdicionales: [{ name: "CV.pdf", url: "https://cdn/cv.pdf" }],
      campoLegacyExtra: "se conserva",
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.nombre).toBe("Mariana Ríos");
      expect(parsed.data.campoLegacyExtra).toBe("se conserva");
    }
  });

  it("rechaza tipos inválidos en campos conocidos", () => {
    expect(updateProfileSchema.safeParse({ nombre: 123 }).success).toBe(false);
    expect(updateProfileSchema.safeParse({ habilidades: "SQL" }).success).toBe(false);
    expect(updateProfileSchema.safeParse({ organizacionVerificada: "sí" }).success).toBe(false);
    expect(updateProfileSchema.safeParse({ ubicacion: 42 }).success).toBe(false);
    expect(updateProfileSchema.safeParse({ enlacesWeb: ["no-es-objeto"] }).success).toBe(false);
  });

  it("acepta campos privilegiados con tipos válidos y roles conocidos", () => {
    const parsed = updateProfileSchema.safeParse({
      tipoUsuario: "ORGANIZACION",
      estadoCuenta: "SUSPENDIDA_TEMPORAL",
      organizacionVerificada: true,
      bloqueada: false,
      fechaFinSuspension: "2027-01-15T00:00:00.000Z",
    });

    expect(parsed.success).toBe(true);
    expect(updateProfileSchema.safeParse({ tipoUsuario: "SUPERADMIN" }).success).toBe(false);
  });
});

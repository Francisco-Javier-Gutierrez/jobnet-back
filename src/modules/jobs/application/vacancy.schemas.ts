import { z } from "zod";
import { modalidadEnum, nonNegativeNumber, positiveInteger } from "../../../shared/validation";

/** Zod schema for vacancy creation/update payloads (legacy aliases preserved). */
export const createVacancySchema = z.object({
  title: z.string().trim().max(200).optional(),
  titulo: z.string().trim().max(200).optional(),
  company: z.string().trim().max(150).optional(),
  descripcion: z.string().trim().max(10000).optional(),
  description: z.string().trim().max(10000).optional(),
  modalidad: modalidadEnum.optional(),
  modality: modalidadEnum.optional(),
  salario: nonNegativeNumber().optional(),
  salarioMinimo: nonNegativeNumber().optional(),
  salarioMaximo: nonNegativeNumber().optional(),
  salarioConfidencial: z.boolean().optional(),
  isSalaryConfidential: z.boolean().optional(),
  municipio: z.string().trim().max(100).optional(),
  location: z.string().trim().max(200).optional(),
  sector: z.string().trim().max(100).optional(),
  sectores: z.array(z.string().trim().max(100)).optional(),
  habilidadesRequeridas: z.array(z.string().trim().max(100)).optional(),
  skills: z.array(z.string().trim().max(100)).optional(),
  preguntasFiltro: z.array(z.string().trim().max(300)).optional(),
  screeningQuestions: z.array(z.string().trim().max(300)).optional(),
  vacantesDisponibles: positiveInteger(1, 1000).optional(),
  maxPostulantes: positiveInteger(1, 100000).optional().nullable(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  pdfUrl: z.string().max(1000).optional(),
  pdfName: z.string().max(255).optional(),
  empresaUuid: z.string().trim().max(128).optional(),
  fechaCierre: z.string().optional(),
  fechaVigencia: z.string().optional(),
  expirationDate: z.string().optional(),
});

export type CreateVacancyInput = z.infer<typeof createVacancySchema>;

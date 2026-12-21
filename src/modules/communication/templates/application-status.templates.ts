import { escapeHtml, type JobNetEmailOptions } from "../../../utils/emailTemplate";

const DEFAULT_APP_BASE_URL = "https://dsty3j5u0b31g.cloudfront.net";

export interface ApplicationStatusTemplateInput {
  jobTitle: string;
  companyName: string;
  recipientName: string;
  reasonStr?: string;
  detailsStr?: string;
  appBaseUrl?: string;
}

const baseUrl = (value?: string): string => value || DEFAULT_APP_BASE_URL;

export function buildApplicationRejectedEmail(
  input: ApplicationStatusTemplateInput,
): JobNetEmailOptions {
  const { jobTitle, companyName, recipientName } = input;
  const reasonStr = input.reasonStr || "No se especificó un motivo particular.";
  return {
    title: "Actualización sobre tu Postulación",
    badgeText: "Postulación Descartada",
    badgeType: "danger",
    recipientName,
    paragraphs: [
      `Te informamos que el equipo de selección de <strong>${escapeHtml(companyName)}</strong> ha concluido la revisión de las candidaturas para la vacante <strong>${escapeHtml(jobTitle)}</strong> y en esta ocasión han decidido no continuar con tu proceso.`,
      `Agradecemos enormemente el tiempo, dedicación e interés que mostraste en participar en la convocatoria.`,
    ],
    highlightBox: {
      title: "Motivo informado por el reclutador",
      text: reasonStr,
      type: "danger",
    },
    details: [
      { label: "Posición", value: jobTitle },
      { label: "Empresa", value: companyName },
      { label: "Estado", value: "Proceso Concluido" },
    ],
    cta: {
      text: "Explorar Nuevas Vacantes",
      url: `${baseUrl(input.appBaseUrl)}/vacancies`,
    },
    secondaryNotice:
      "Te recomendamos mantener actualizado tu perfil y continuar postulándote a las oportunidades que se ajusten a tus competencias.",
  };
}

export function buildApplicationInContactEmail(
  input: ApplicationStatusTemplateInput,
): JobNetEmailOptions {
  const { jobTitle, companyName, recipientName } = input;
  const detailsStr = input.detailsStr || "El equipo de reclutamiento se pondrá en contacto pronto.";
  return {
    title: "¡Tu postulación ha avanzado a la etapa de contacto!",
    badgeText: "Avance en Proceso",
    badgeType: "info",
    recipientName,
    paragraphs: [
      `¡Excelentes noticias! El equipo de selección de <strong>${escapeHtml(companyName)}</strong> está interesado en tu perfil para la vacante <strong>${escapeHtml(jobTitle)}</strong> y te ha avanzado a la etapa de contacto directo.`,
      `Ya puedes intercambiar mensajes de manera directa con los reclutadores a través del chat integrado en la plataforma.`,
    ],
    highlightBox: {
      title: "Mensaje del equipo de reclutamiento",
      text: detailsStr,
      type: "info",
    },
    details: [
      { label: "Posición", value: jobTitle },
      { label: "Empresa", value: companyName },
      { label: "Fase Actual", value: "En Contacto / Entrevista" },
    ],
    cta: {
      text: "Ver Mis Postulaciones y Mensajes",
      url: `${baseUrl(input.appBaseUrl)}/candidate/my-applications`,
    },
    secondaryNotice:
      "Mantén activas tus notificaciones para no perderte ninguna actualización importante del proceso.",
  };
}

export function buildApplicationSelectedEmail(
  input: ApplicationStatusTemplateInput,
): JobNetEmailOptions {
  const { jobTitle, companyName, recipientName } = input;
  return {
    title: "¡Felicidades! Has sido seleccionado",
    badgeText: "Candidato Seleccionado",
    badgeType: "purple",
    recipientName,
    paragraphs: [
      `¡Enhorabuena! Nos complace informarte que has sido seleccionado por <strong>${escapeHtml(companyName)}</strong> para la vacante <strong>${escapeHtml(jobTitle)}</strong>.`,
      `Tu perfil y trayectoria destacaron entre las postulaciones recibidas. El equipo de reclutamiento se pondrá en contacto contigo en breve para formalizar los siguientes pasos y detalles de la propuesta.`,
    ],
    details: [
      { label: "Posición", value: jobTitle },
      { label: "Empresa", value: companyName },
      { label: "Resolución", value: "Seleccionado para propuesta" },
    ],
    cta: {
      text: "Revisar Estado en JobNet",
      url: `${baseUrl(input.appBaseUrl)}/candidate/my-applications`,
    },
    secondaryNotice:
      "Te recomendamos estar atento a tu correo electrónico y a tus mensajes directos en JobNet.",
  };
}

export function buildApplicationHiredEmail(
  input: ApplicationStatusTemplateInput,
): JobNetEmailOptions {
  const { jobTitle, companyName, recipientName } = input;
  return {
    title: "¡Contratación Confirmada! Bienvenido al equipo",
    badgeText: "¡Contratado! 🎉",
    badgeType: "success",
    recipientName,
    paragraphs: [
      `¡Es oficial! Has completado con total éxito el proceso de selección y has sido formalmente contratado para la posición <strong>${escapeHtml(jobTitle)}</strong> en <strong>${escapeHtml(companyName)}</strong>.`,
      `¡Todo el equipo de JobNet y ${escapeHtml(companyName)} te deseamos el mayor de los éxitos en esta nueva etapa profesional!`,
    ],
    details: [
      { label: "Puesto", value: jobTitle },
      { label: "Empresa", value: companyName },
      { label: "Estatus Final", value: "Contratación Exitosa" },
    ],
    cta: {
      text: "Ir a mi Panel de JobNet",
      url: `${baseUrl(input.appBaseUrl)}/candidate/my-applications`,
    },
    secondaryNotice:
      "¡Gracias por confiar en JobNet para impulsar tu desarrollo y crecimiento laboral!",
  };
}

export interface CompanyApplicationEmail {
  subject: string;
  options: JobNetEmailOptions;
}

export interface NewApplicantEmailInput {
  jobTitle: string;
  employerName: string;
  modality: string;
  location: string;
  jobId: string;
  appBaseUrl?: string;
}

export function buildNewApplicantEmail(input: NewApplicantEmailInput): CompanyApplicationEmail {
  const { jobTitle, employerName, modality, location, jobId } = input;
  return {
    subject: `Nueva postulación recibida en "${jobTitle}"`,
    options: {
      title: "¡Has recibido tu primera postulación!",
      badgeText: "Nueva Postulación",
      badgeType: "success",
      recipientName: employerName,
      paragraphs: [
        `¡Excelentes noticias! Un candidato se acaba de postular a tu vacante <strong>"${escapeHtml(jobTitle)}"</strong> en JobNet.`,
        "Te recomendamos revisar su perfil profesional y currículum vitae directamente en tu panel de control para dar seguimiento al proceso de evaluación.",
      ],
      details: [
        { label: "Vacante", value: jobTitle },
        { label: "Modalidad", value: modality || "No especificada" },
        { label: "Ubicación", value: location || "México" },
      ],
      cta: {
        text: "Ver Candidato en JobNet",
        url: `${baseUrl(input.appBaseUrl)}/applicants?jobId=${jobId}`,
      },
    },
  };
}

export interface BatchedApplicantsEmailInput {
  jobTitle: string;
  employerName: string;
  totalApplicants: number;
  jobId: string;
  appBaseUrl?: string;
}

export function buildBatchedApplicantsEmail(
  input: BatchedApplicantsEmailInput,
): CompanyApplicationEmail {
  const { jobTitle, employerName, totalApplicants, jobId } = input;
  return {
    subject: `Nuevas postulaciones recibidas: ${totalApplicants} candidatos en "${jobTitle}"`,
    options: {
      title: `Tu vacante ha acumulado ${totalApplicants} postulaciones`,
      badgeText: "Hito de Postulaciones",
      badgeType: "info",
      recipientName: employerName,
      paragraphs: [
        `Tu oferta de empleo <strong>"${escapeHtml(jobTitle)}"</strong> continúa atrayendo el interés de los profesionales de la plataforma.`,
        `Actualmente cuentas con un lote de <strong>${totalApplicants} postulaciones acumuladas</strong> listas para ser revisadas y filtradas.`,
      ],
      details: [
        { label: "Vacante", value: jobTitle },
        { label: "Candidatos Registrados", value: `${totalApplicants} postulaciones` },
        { label: "Estatus de Oferta", value: "Activa y Publicada" },
      ],
      cta: {
        text: "Revisar Lote de Candidatos",
        url: `${baseUrl(input.appBaseUrl)}/applicants?jobId=${jobId}`,
      },
    },
  };
}

export interface HighDemandEmailInput {
  jobTitle: string;
  employerName: string;
  jobId: string;
  appBaseUrl?: string;
}

export function buildHighDemandEmail(input: HighDemandEmailInput): CompanyApplicationEmail {
  const { jobTitle, employerName, jobId } = input;
  return {
    subject: `Aviso de alta demanda: 50 candidatos en "${jobTitle}"`,
    options: {
      title: "¡Alerta de Alta Demanda! 50 candidatos registrados",
      badgeText: "Alta Demanda 🔥",
      badgeType: "gold",
      recipientName: employerName,
      paragraphs: [
        `Tu oferta de empleo <strong>"${escapeHtml(jobTitle)}"</strong> ha alcanzado un volumen de interés sobresaliente en la plataforma con <strong>50 candidatos registrados</strong>.`,
        "Te sugerimos evaluar a los aspirantes a la brevedad para avanzar a las fases de entrevista o pausar la vacante si ya dispones de los candidatos idóneos.",
      ],
      details: [
        { label: "Vacante", value: jobTitle },
        { label: "Total Postulaciones", value: "50 candidatos" },
        { label: "Nivel de Concurrencia", value: "Máximo (Tendencia Alta)" },
      ],
      cta: {
        text: "Gestionar Candidatos Ahora",
        url: `${baseUrl(input.appBaseUrl)}/applicants?jobId=${jobId}`,
      },
    },
  };
}

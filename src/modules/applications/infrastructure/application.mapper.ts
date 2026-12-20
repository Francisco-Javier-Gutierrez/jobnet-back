import { Keys } from "../../../shared/db/keys";
import type { Application } from "../domain/application";

type DynamoItem = Record<string, unknown>;

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** Tolerant reader for both employer-view (JOB#/VACANCY#) and candidate-view (USER#) application copies. */
export function fromApplicationItem(item: DynamoItem): Application {
  const jobId = str(item.jobId);
  const candidateId = str(item.candidateId);
  return {
    jobId,
    candidateId,
    status: str(item.status) || str(item.estado) || "PENDIENTE",
    ...(str(item.coverLetter) ? { coverLetter: str(item.coverLetter) } : {}),
    ...(str(item.cvUrl) ? { cvUrl: str(item.cvUrl) } : {}),
    ...(str(item.cvFileName) ? { cvFileName: str(item.cvFileName) } : {}),
    ...(item.screeningAnswers !== undefined
      ? { screeningAnswers: item.screeningAnswers }
      : item.respuestasFiltro !== undefined
        ? { screeningAnswers: item.respuestasFiltro }
        : {}),
    ...(str(item.rejectionReason) || str(item.motivoRechazo)
      ? { rejectionReason: str(item.rejectionReason) || str(item.motivoRechazo) }
      : {}),
    ...(str(item.interviewDetails) || str(item.detallesEntrevista)
      ? { interviewDetails: str(item.interviewDetails) || str(item.detallesEntrevista) }
      : {}),
    appliedAt: str(item.appliedAt) || str(item.fechaPostulacion),
    ...(str(item.updatedAt) || str(item.fechaActualizacion)
      ? { updatedAt: str(item.updatedAt) || str(item.fechaActualizacion) }
      : {}),
  };
}

/** Canonical application fields (without PK/SK). */
export function toApplicationFields(application: Application): DynamoItem {
  return {
    jobId: application.jobId,
    candidateId: application.candidateId,
    status: application.status,
    ...(application.coverLetter ? { coverLetter: application.coverLetter } : {}),
    ...(application.cvUrl ? { cvUrl: application.cvUrl } : {}),
    ...(application.cvFileName ? { cvFileName: application.cvFileName } : {}),
    ...(application.screeningAnswers !== undefined
      ? { screeningAnswers: application.screeningAnswers }
      : {}),
    ...(application.rejectionReason ? { rejectionReason: application.rejectionReason } : {}),
    ...(application.interviewDetails ? { interviewDetails: application.interviewDetails } : {}),
    appliedAt: application.appliedAt,
    ...(application.updatedAt ? { updatedAt: application.updatedAt } : {}),
  };
}

export function toPrimaryApplicationItem(application: Application): DynamoItem {
  return {
    ...Keys.applicationByJob(application.jobId, application.candidateId),
    ...toApplicationFields(application),
  };
}

export function toLegacyApplicationItem(application: Application): DynamoItem {
  return {
    ...Keys.legacyApplicationByJob(application.jobId, application.candidateId),
    ...toApplicationFields(application),
  };
}

export function toCandidateApplicationItem(application: Application): DynamoItem {
  return {
    ...Keys.applicationByCandidate(application.candidateId, application.jobId),
    ...toApplicationFields(application),
  };
}

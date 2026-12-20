import { describe, it, expect } from "vitest";
import {
  APPLICATION_MILESTONES,
  resolveEmployerApplicationMilestone,
} from "../../src/modules/applications/domain/application-milestones";
import { hasCompleteScreeningAnswers } from "../../src/modules/applications/application/application-screening";
import {
  buildApplicationHiredEmail,
  buildApplicationInContactEmail,
  buildApplicationRejectedEmail,
  buildApplicationSelectedEmail,
  buildBatchedApplicantsEmail,
  buildHighDemandEmail,
  buildNewApplicantEmail,
} from "../../src/modules/communication/templates/application-status.templates";

describe("application milestones", () => {
  it("exposes documented thresholds", () => {
    expect(APPLICATION_MILESTONES).toEqual({
      FIRST_APPLICATION: 1,
      BATCH_INTERVAL: 5,
      HIGH_DEMAND: 50,
    });
  });

  it("resolves FIRST only for the first applicant", () => {
    expect(resolveEmployerApplicationMilestone({ totalApplicants: 1 })).toBe("FIRST");
    expect(resolveEmployerApplicationMilestone({ totalApplicants: 2 })).toBe("NONE");
    expect(resolveEmployerApplicationMilestone({ totalApplicants: 4 })).toBe("NONE");
  });

  it("resolves BATCH on multiples of 5 except 50", () => {
    expect(resolveEmployerApplicationMilestone({ totalApplicants: 5 })).toBe("BATCH");
    expect(resolveEmployerApplicationMilestone({ totalApplicants: 10 })).toBe("BATCH");
    expect(resolveEmployerApplicationMilestone({ totalApplicants: 45 })).toBe("BATCH");
    expect(resolveEmployerApplicationMilestone({ totalApplicants: 55 })).toBe("BATCH");
  });

  it("resolves HIGH_DEMAND at 50 once and suppresses it when the flag is already set", () => {
    expect(resolveEmployerApplicationMilestone({ totalApplicants: 50 })).toBe("HIGH_DEMAND");
    expect(
      resolveEmployerApplicationMilestone({ totalApplicants: 50, highDemandAlertSent: true }),
    ).toBe("NONE");
  });

  it("returns NONE for zero or non-milestone counts", () => {
    expect(resolveEmployerApplicationMilestone({ totalApplicants: 0 })).toBe("NONE");
    expect(resolveEmployerApplicationMilestone({ totalApplicants: 7 })).toBe("NONE");
    expect(resolveEmployerApplicationMilestone({ totalApplicants: 51 })).toBe("NONE");
  });
});

describe("hasCompleteScreeningAnswers", () => {
  it("accepts absence of screening questions", () => {
    expect(hasCompleteScreeningAnswers([], undefined)).toBe(true);
    expect(hasCompleteScreeningAnswers([], null)).toBe(true);
  });

  it("validates object-shaped answers", () => {
    const questions = ["¿Tienes experiencia?", "¿Puedes viajar?"];
    expect(hasCompleteScreeningAnswers(questions, { "¿Tienes experiencia?": "Sí" })).toBe(false);
    expect(
      hasCompleteScreeningAnswers(questions, {
        "¿Tienes experiencia?": "Sí",
        "¿Puedes viajar?": "No",
      }),
    ).toBe(true);
    expect(
      hasCompleteScreeningAnswers(questions, {
        "¿Tienes experiencia?": "   ",
        "¿Puedes viajar?": "No",
      }),
    ).toBe(false);
    expect(
      hasCompleteScreeningAnswers(questions, {
        "¿Tienes experiencia?": 123,
        "¿Puedes viajar?": "No",
      }),
    ).toBe(false);
  });

  it("validates array-shaped answers (strings and {pregunta, respuesta} objects)", () => {
    const questions = ["Q1", "Q2"];
    expect(hasCompleteScreeningAnswers(questions, ["Sí", "No"])).toBe(true);
    // Legacy compatibility: any non-empty string in the legacy string[] shape satisfies the check.
    expect(hasCompleteScreeningAnswers(questions, ["Sí", "  "])).toBe(true);
    expect(hasCompleteScreeningAnswers(questions, ["  ", "  "])).toBe(false);
    expect(
      hasCompleteScreeningAnswers(questions, [
        { pregunta: "Q1", respuesta: "Sí" },
        { pregunta: "Q2", respuesta: "No" },
      ]),
    ).toBe(true);
    expect(hasCompleteScreeningAnswers(questions, [{ pregunta: "Q1", respuesta: "Sí" }])).toBe(
      false,
    );
    expect(
      hasCompleteScreeningAnswers(questions, [
        { pregunta: "Q1", respuesta: "Sí" },
        { pregunta: "Q2", respuesta: "   " },
      ]),
    ).toBe(false);
  });

  it("rejects missing or primitive answer payloads", () => {
    expect(hasCompleteScreeningAnswers(["Q1"], undefined)).toBe(false);
    expect(hasCompleteScreeningAnswers(["Q1"], null)).toBe(false);
    expect(hasCompleteScreeningAnswers(["Q1"], "Sí")).toBe(false);
  });
});

describe("application status email templates", () => {
  const base = {
    jobTitle: "Backend Engineer",
    companyName: "Acme",
    recipientName: "Jane",
    appBaseUrl: "https://app.example.test",
  };

  it("builds rejection email with reason highlight and vacancy CTA", () => {
    const options = buildApplicationRejectedEmail({ ...base, reasonStr: "Sin afinidad" });
    expect(options.title).toContain("Postulación");
    expect(options.badgeType).toBe("danger");
    expect(options.highlightBox?.text).toBe("Sin afinidad");
    expect(options.cta?.url).toBe("https://app.example.test/vacancies");
  });

  it("builds in-contact, selected and hired emails with candidate application CTA", () => {
    const inContact = buildApplicationInContactEmail({ ...base, detailsStr: "Entrevista mañana" });
    expect(inContact.badgeType).toBe("info");
    expect(inContact.highlightBox?.text).toBe("Entrevista mañana");
    expect(inContact.cta?.url).toBe("https://app.example.test/candidate/my-applications");

    const selected = buildApplicationSelectedEmail(base);
    expect(selected.badgeType).toBe("purple");
    expect(selected.cta?.url).toBe("https://app.example.test/candidate/my-applications");

    const hired = buildApplicationHiredEmail(base);
    expect(hired.badgeType).toBe("success");
    expect(hired.cta?.url).toBe("https://app.example.test/candidate/my-applications");
  });

  it("builds company milestone emails with subjects and applicants links", () => {
    const first = buildNewApplicantEmail({
      jobTitle: "Backend Engineer",
      employerName: "Acme",
      modality: "Remoto",
      location: "CDMX",
      jobId: "job-1",
      appBaseUrl: "https://app.example.test",
    });
    expect(first.subject).toContain("Nueva postulación");
    expect(first.options.cta?.url).toBe("https://app.example.test/applicants?jobId=job-1");

    const batch = buildBatchedApplicantsEmail({
      jobTitle: "Backend Engineer",
      employerName: "Acme",
      totalApplicants: 10,
      jobId: "job-1",
      appBaseUrl: "https://app.example.test",
    });
    expect(batch.subject).toContain("10 candidatos");
    expect(batch.options.badgeType).toBe("info");

    const highDemand = buildHighDemandEmail({
      jobTitle: "Backend Engineer",
      employerName: "Acme",
      jobId: "job-1",
      appBaseUrl: "https://app.example.test",
    });
    expect(highDemand.subject).toContain("50 candidatos");
    expect(highDemand.options.badgeType).toBe("gold");
  });
});

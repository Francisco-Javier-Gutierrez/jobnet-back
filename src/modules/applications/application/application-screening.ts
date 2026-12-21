/** Pure validation of screening questions/answers for job applications. */

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/**
 * Returns true when every required screening question has a non-empty answer.
 * Accepted answer shapes (legacy-compatible):
 *  - Record<question, string answer>
 *  - Array of non-empty strings (covers every question)
 *  - Array of { pregunta, respuesta } objects matched by question text
 */
export function hasCompleteScreeningAnswers(
  questions: string[],
  respuestasFiltro: unknown,
): boolean {
  if (questions.length === 0) return true;
  if (!respuestasFiltro) return false;

  if (Array.isArray(respuestasFiltro)) {
    const allStrings = respuestasFiltro.every((raw: unknown) => typeof raw === "string");
    if (allStrings) {
      return (
        respuestasFiltro.length >= questions.length &&
        respuestasFiltro
          .slice(0, questions.length)
          .every((raw) => String(raw).trim().length > 0)
      );
    }
    return questions.every((question) =>
      respuestasFiltro.some((raw: unknown) => {
        if (typeof raw === "object" && raw !== null) {
          const entry = raw as Record<string, unknown>;
          return entry.pregunta === question && str(entry.respuesta).trim().length > 0;
        }
        return false;
      }),
    );
  }

  if (typeof respuestasFiltro === "object") {
    const answers = respuestasFiltro as Record<string, unknown>;
    return questions.every((question) => {
      const value = answers[question];
      return typeof value === "string" && value.trim().length > 0;
    });
  }

  return false;
}

const hasName = (error: unknown, name: string): boolean =>
  typeof error === "object" &&
  error !== null &&
  "name" in error &&
  (error as { name?: unknown }).name === name;

/** DynamoDB conditional write failed (attribute_not_exists / comparison). */
export function isConditionalCheckFailedError(error: unknown): boolean {
  return hasName(error, "ConditionalCheckFailedException");
}

/** API Gateway WebSocket connection no longer exists (410 Gone). */
export function isGoneError(error: unknown): boolean {
  if (hasName(error, "GoneException")) return true;
  return (
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    (error as { statusCode?: unknown }).statusCode === 410
  );
}

/** Extract a safe error name/message from an unknown thrown value. */
export function errorInfo(error: unknown): { name: string; message: string } {
  if (error instanceof Error) {
    return { name: error.name || "Error", message: error.message };
  }
  return { name: "UnknownError", message: "Non-Error value thrown" };
}

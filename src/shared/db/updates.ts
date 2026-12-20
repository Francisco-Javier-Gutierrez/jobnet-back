export interface UpdateExpressionParts {
  UpdateExpression: string;
  ExpressionAttributeNames: Record<string, string>;
  ExpressionAttributeValues: Record<string, unknown>;
}

/**
 * Builds a safe DynamoDB UpdateExpression from a partial object:
 * - skips undefined values
 * - uses #placeholders/:values to avoid reserved-word issues
 * - throws if there is nothing to update
 */
export function buildUpdateExpression(fields: Record<string, unknown>): UpdateExpressionParts {
  const expressionAttributeNames: Record<string, string> = {};
  const expressionAttributeValues: Record<string, unknown> = {};
  const assignments: string[] = [];

  let index = 0;
  for (const [attribute, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    const nameKey = `#f${index}`;
    const valueKey = `:v${index}`;
    expressionAttributeNames[nameKey] = attribute;
    expressionAttributeValues[valueKey] = value;
    assignments.push(`${nameKey} = ${valueKey}`);
    index += 1;
  }

  if (assignments.length === 0) {
    throw new Error("No fields to update");
  }

  return {
    UpdateExpression: `SET ${assignments.join(", ")}`,
    ExpressionAttributeNames: expressionAttributeNames,
    ExpressionAttributeValues: expressionAttributeValues,
  };
}

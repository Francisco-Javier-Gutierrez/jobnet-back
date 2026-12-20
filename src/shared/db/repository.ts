import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import type { DynamoDBDocumentClient, QueryCommandInput } from "@aws-sdk/lib-dynamodb";
import { buildUpdateExpression } from "./updates";
import { queryAllPages } from "./pagination";

export interface DynamoKey {
  PK: string;
  SK?: string;
}

export interface RepositoryDeps {
  client: DynamoDBDocumentClient;
  tableName: string;
}

export interface ConditionOptions {
  conditionExpression?: string;
  conditionNames?: Record<string, string>;
  conditionValues?: Record<string, unknown>;
}

export interface QueryPageResult<T> {
  items: T[];
  lastEvaluatedKey?: Record<string, unknown>;
}

/**
 * Base DynamoDB repository for Single Table Design aggregates.
 * All concrete repositories extend this class and inject deps for testability.
 */
export class DynamoRepository {
  constructor(protected readonly deps: RepositoryDeps) {}

  protected get client(): DynamoDBDocumentClient {
    return this.deps.client;
  }

  protected get tableName(): string {
    return this.deps.tableName;
  }

  async get<T>(key: DynamoKey): Promise<T | null> {
    const result = await this.deps.client.send(
      new GetCommand({ TableName: this.deps.tableName, Key: key }),
    );
    return (result.Item as T | undefined) ?? null;
  }

  async put<T extends Record<string, unknown>>(
    item: T,
    condition?: ConditionOptions,
  ): Promise<void> {
    await this.deps.client.send(
      new PutCommand({
        TableName: this.deps.tableName,
        Item: item,
        ...(condition?.conditionExpression
          ? { ConditionExpression: condition.conditionExpression }
          : {}),
        ...(condition?.conditionNames
          ? { ExpressionAttributeNames: condition.conditionNames }
          : {}),
        ...(condition?.conditionValues
          ? { ExpressionAttributeValues: condition.conditionValues }
          : {}),
      }),
    );
  }

  async putIfAbsent<T extends Record<string, unknown>>(item: T): Promise<void> {
    await this.put(item, { conditionExpression: "attribute_not_exists(PK)" });
  }

  async update<T>(
    key: DynamoKey,
    fields: Record<string, unknown>,
    condition?: ConditionOptions,
  ): Promise<T> {
    const parts = buildUpdateExpression(fields);
    const result = await this.deps.client.send(
      new UpdateCommand({
        TableName: this.deps.tableName,
        Key: key,
        UpdateExpression: parts.UpdateExpression,
        ExpressionAttributeNames: {
          ...parts.ExpressionAttributeNames,
          ...(condition?.conditionNames ?? {}),
        },
        ExpressionAttributeValues: {
          ...parts.ExpressionAttributeValues,
          ...(condition?.conditionValues ?? {}),
        },
        ReturnValues: "ALL_NEW",
        ...(condition?.conditionExpression
          ? { ConditionExpression: condition.conditionExpression }
          : {}),
      }),
    );
    return result.Attributes as T;
  }

  async delete(key: DynamoKey, condition?: ConditionOptions): Promise<void> {
    await this.deps.client.send(
      new DeleteCommand({
        TableName: this.deps.tableName,
        Key: key,
        ...(condition?.conditionExpression
          ? { ConditionExpression: condition.conditionExpression }
          : {}),
        ...(condition?.conditionNames
          ? { ExpressionAttributeNames: condition.conditionNames }
          : {}),
        ...(condition?.conditionValues
          ? { ExpressionAttributeValues: condition.conditionValues }
          : {}),
      }),
    );
  }

  async queryPage<T>(input: Omit<QueryCommandInput, "TableName">): Promise<QueryPageResult<T>> {
    const result = await this.deps.client.send(
      new QueryCommand({ TableName: this.deps.tableName, ...input }),
    );
    return {
      items: (result.Items ?? []) as T[],
      lastEvaluatedKey: result.LastEvaluatedKey as Record<string, unknown> | undefined,
    };
  }

  async queryAll<T>(
    input: Omit<QueryCommandInput, "TableName">,
    options: { maxPages?: number } = {},
  ): Promise<T[]> {
    const result = await queryAllPages(
      this.deps.client as unknown as Parameters<typeof queryAllPages>[0],
      { TableName: this.deps.tableName, ...input },
      options,
    );
    return result.items as T[];
  }
}

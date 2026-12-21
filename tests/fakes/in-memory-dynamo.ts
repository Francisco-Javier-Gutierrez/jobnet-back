/**
 * In-memory DynamoDBDocumentClient fake for characterization tests.
 * Supports the core command subset used by handlers:
 * Get, Put (attribute_not_exists(PK)), Delete, Query (PK/GSI eq & begins_with),
 * Update (simple SET / ADD / REMOVE) and Scan (explicit queued results).
 */

export type DynamoItem = Record<string, unknown>;

interface StoredCall {
  name: string;
  params: Record<string, unknown>;
}

interface FakeCommand {
  params?: Record<string, unknown>;
  input?: Record<string, unknown>;
}

const clone = <T>(value: T): T => structuredClone(value);

export interface InMemoryDynamo {
  store: Map<string, DynamoItem>;
  calls: StoredCall[];
  seed: (items: DynamoItem[]) => void;
  queueScan: (...results: DynamoItem[][]) => void;
  get: (pk: string, sk: string) => DynamoItem | undefined;
  all: () => DynamoItem[];
  send: (command: FakeCommand) => Promise<Record<string, unknown>>;
}

export const itemKey = (key: { PK?: unknown; SK?: unknown }): string =>
  `${String(key.PK ?? "")}\u0000${String(key.SK ?? "")}`;

export function createInMemoryDynamo(initialItems: DynamoItem[] = []): InMemoryDynamo {
  const store = new Map<string, DynamoItem>();
  const calls: StoredCall[] = [];
  const scanQueue: DynamoItem[][] = [];

  const seed = (items: DynamoItem[]) => {
    for (const item of items) {
      store.set(itemKey(item as { PK?: unknown; SK?: unknown }), clone(item));
    }
  };

  seed(initialItems);

  const parseConditions = (
    expression: string,
    values: Record<string, unknown>,
  ): Array<{ attr: string; op: "eq" | "begins"; value: unknown }> => {
    const conditions: Array<{ attr: string; op: "eq" | "begins"; value: unknown }> = [];
    for (const match of expression.matchAll(/begins_with\(\s*(\w+)\s*,\s*(:\w+)\s*\)/g)) {
      conditions.push({ attr: match[1], op: "begins", value: values[match[2]] });
    }
    for (const match of expression.matchAll(/(\w+)\s*=\s*(:\w+)/g)) {
      conditions.push({ attr: match[1], op: "eq", value: values[match[2]] });
    }
    return conditions;
  };

  const query = (params: Record<string, unknown>) => {
    const expression = String(params.KeyConditionExpression ?? "");
    const values = (params.ExpressionAttributeValues ?? {}) as Record<string, unknown>;
    const conditions = parseConditions(expression, values);
    let items = [...store.values()].filter((item) =>
      conditions.every((cond) => {
        const actual = String(item[cond.attr] ?? "");
        return cond.op === "eq"
          ? actual === String(cond.value)
          : actual.startsWith(String(cond.value));
      }),
    );
    items.sort((a, b) => String(a.SK ?? "").localeCompare(String(b.SK ?? "")));
    if (params.ScanIndexForward === false) items = items.reverse();
    const limit = typeof params.Limit === "number" ? params.Limit : undefined;
    if (limit !== undefined) items = items.slice(0, limit);
    return { Items: clone(items), Count: items.length };
  };

  const update = (params: Record<string, unknown>) => {
    const key = params.Key as { PK?: unknown; SK?: unknown };
    const existing = store.get(itemKey(key));
    if (!existing) {
      const err = new Error("The provided key element does not match the schema");
      err.name = "ResourceNotFoundException";
      throw err;
    }
    const names = (params.ExpressionAttributeNames ?? {}) as Record<string, string>;
    const values = (params.ExpressionAttributeValues ?? {}) as Record<string, unknown>;
    const resolveAttr = (token: string) => names[token] ?? token;
    const expression = String(params.UpdateExpression ?? "");
    const updated = clone(existing);

    const removeMatch = /REMOVE\s+(.+?)(?=\s+(?:SET|ADD)\s+|$)/i.exec(expression);
    if (removeMatch) {
      for (const attr of removeMatch[1].split(",")) {
        delete updated[resolveAttr(attr.trim())];
      }
    }

    const setMatch = /SET\s+(.+?)(?=\s+(?:ADD|REMOVE)\s+|$)/i.exec(expression);
    if (setMatch) {
      for (const part of setMatch[1].split(/,(?![^(]*\))/)) {
        const assignment = /^\s*([#\w]+)\s*=\s*(:\w+)\s*$/.exec(part);
        if (assignment) {
          updated[resolveAttr(assignment[1])] = clone(values[assignment[2]]);
        }
      }
    }

    const addMatch = /ADD\s+(.+?)(?=\s+(?:SET|REMOVE)\s+|$)/i.exec(expression);
    if (addMatch) {
      for (const part of addMatch[1].split(",")) {
        const addition = /^\s*([#\w]+)\s+(:\w+)\s*$/.exec(part);
        if (addition) {
          const attr = resolveAttr(addition[1]);
          updated[attr] = Number(updated[attr] ?? 0) + Number(values[addition[2]] ?? 0);
        }
      }
    }

    store.set(itemKey(key), updated);
    return params.ReturnValues ? { Attributes: clone(updated) } : {};
  };

  const send = async (command: FakeCommand): Promise<Record<string, unknown>> => {
    const name = command?.constructor?.name ?? "";
    const params = (command?.params ?? command?.input ?? {}) as Record<string, unknown>;
    calls.push({ name, params: clone(params) });

    switch (name) {
      case "GetCommand": {
        const item = store.get(itemKey(params.Key as { PK?: unknown; SK?: unknown }));
        return item ? { Item: clone(item) } : {};
      }
      case "PutCommand": {
        const item = params.Item as DynamoItem;
        const exists = store.has(itemKey(item as { PK?: unknown; SK?: unknown }));
        if (
          typeof params.ConditionExpression === "string" &&
          params.ConditionExpression.includes("attribute_not_exists") &&
          exists
        ) {
          const err = new Error("The conditional request failed");
          err.name = "ConditionalCheckFailedException";
          throw err;
        }
        store.set(itemKey(item as { PK?: unknown; SK?: unknown }), clone(item));
        return {};
      }
      case "DeleteCommand": {
        store.delete(itemKey(params.Key as { PK?: unknown; SK?: unknown }));
        return {};
      }
      case "QueryCommand":
        return query(params);
      case "UpdateCommand":
        return update(params);
      case "TransactWriteCommand": {
        const items = (params.TransactItems ?? []) as Array<Record<string, unknown>>;
        // Pre-validate conditions before mutating (best-effort transaction semantics).
        for (let index = 0; index < items.length; index += 1) {
          const entry = items[index];
          const put = entry.Put as Record<string, unknown> | undefined;
          if (put) {
            const item = put.Item as DynamoItem;
            const exists = store.has(itemKey(item as { PK?: unknown; SK?: unknown }));
            const condition = String(put.ConditionExpression ?? "");
            if (condition.includes("attribute_not_exists") && exists) {
              const err = Object.assign(new Error("Transaction cancelled"), {
                name: "TransactionCanceledException",
                CancellationReasons: items.map((_, reasonIndex) => ({
                  Code: reasonIndex === index ? "ConditionalCheckFailed" : "None",
                })),
              });
              throw err;
            }
          }
        }
        for (const entry of items) {
          const put = entry.Put as Record<string, unknown> | undefined;
          if (put) {
            const item = put.Item as DynamoItem;
            store.set(itemKey(item as { PK?: unknown; SK?: unknown }), clone(item));
          }
          const upd = entry.Update as Record<string, unknown> | undefined;
          if (upd) update(upd);
        }
        return {};
      }
      case "ScanCommand": {
        const queued = scanQueue.shift();
        if (queued) return { Items: clone(queued), Count: queued.length };
        return { Items: [], Count: 0 };
      }
      default:
        throw new Error(`Unsupported DynamoDB command in in-memory fake: ${name}`);
    }
  };

  return {
    store,
    calls,
    seed,
    queueScan: (...results: DynamoItem[][]) => {
      scanQueue.push(...results);
    },
    get: (pk: string, sk: string) => store.get(itemKey({ PK: pk, SK: sk })),
    all: () => [...store.values()].map(clone),
    send,
  };
}

/**
 * Returns a mock module for `@aws-sdk/lib-dynamodb` backed by a fresh in-memory Dynamo fake.
 * Usage inside a test file:
 *   vi.mock("@aws-sdk/lib-dynamodb", async () => {
 *     const { createInMemoryLibDynamoMock } = await import("../../tests/fakes/in-memory-dynamo");
 *     const mod = createInMemoryLibDynamoMock();
 *     holder.fake = mod.__fake;
 *     return mod;
 *   });
 */
export function createInMemoryLibDynamoMock(seed: DynamoItem[] = []) {
  const fake = createInMemoryDynamo(seed);

  class GetCommand {
    constructor(public params: Record<string, unknown>) {}
  }
  class PutCommand {
    constructor(public params: Record<string, unknown>) {}
  }
  class DeleteCommand {
    constructor(public params: Record<string, unknown>) {}
  }
  class QueryCommand {
    constructor(public params: Record<string, unknown>) {}
  }
  class UpdateCommand {
    constructor(public params: Record<string, unknown>) {}
  }
  class ScanCommand {
    constructor(public params: Record<string, unknown>) {}
  }
  class BatchGetCommand {
    constructor(public params: Record<string, unknown>) {}
  }
  class BatchWriteCommand {
    constructor(public params: Record<string, unknown>) {}
  }
  class TransactWriteCommand {
    constructor(public params: Record<string, unknown>) {}
  }

  return {
    __fake: fake,
    DynamoDBDocumentClient: {
      from: () => ({ send: (command: FakeCommand) => fake.send(command) }),
    },
    GetCommand,
    PutCommand,
    DeleteCommand,
    QueryCommand,
    UpdateCommand,
    ScanCommand,
    BatchGetCommand,
    BatchWriteCommand,
    TransactWriteCommand,
  };
}

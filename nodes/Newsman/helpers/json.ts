import { INode, NodeOperationError } from 'n8n-workflow';

export function parseJson(
  value: unknown,
  fieldName: string,
  node: INode,
): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') return value;

  const trimmed = String(value)?.trim();
  if (!trimmed) return null;

  try {
    return JSON.parse(trimmed);
  } catch (error) {
    throw new NodeOperationError(
      node,
      `Invalid JSON for '${fieldName}'. ${(error as Error).message}`,
    );
  }
}

/** Accepts "a@x.com, b@y.com", JSON array string, or string[]. */
export function parseEmailList(
  value: unknown,
  fieldName: string,
  node: INode,
): string[] {
  if (Array.isArray(value)) {
    return value.map((v) => String(v).trim()).filter(Boolean);
  }

  const trimmed = String(value ?? '').trim();
  if (!trimmed) {
    throw new NodeOperationError(
      node,
      `${fieldName} is required (one or more email addresses)`,
    );
  }

  if (trimmed.startsWith('[')) {
    const parsed = parseJson(trimmed, fieldName, node);
    if (!Array.isArray(parsed) || parsed.length < 1) {
      throw new NodeOperationError(
        node,
        `${fieldName} must be a non-empty email array`,
      );
    }
    return parsed.map((v) => String(v).trim()).filter(Boolean);
  }

  return trimmed
    .split(/[,;\s]+/)
    .map((v) => v.trim())
    .filter(Boolean);
}

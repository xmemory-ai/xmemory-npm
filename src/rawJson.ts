/**
 * JSON text sent as it is inside a request body, so each of its numbers keeps the token the text gives it: `1.0`
 * stays a float and an integer past 2^53 stays exact, which a parsed value written out again would not keep.
 * `toJSON` gives the parsed value, for a serializer that does not know this class.
 */
export class RawJson {
  constructor(
    readonly text: string,
    readonly parsed: unknown,
  ) {}

  toJSON(): unknown {
    return this.parsed;
  }
}

/**
 * A lone UTF-16 surrogate. In Unicode mode a surrogate pair is one code point outside the class, so only a lone
 * surrogate matches, with no lookbehind, which Safari before 16.4 cannot parse.
 */
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;

/**
 * `text` with each lone UTF-16 code unit written as its JSON escape. The decoded values hold none (`holdsLoneSurrogate`
 * refused them), so a lone unit here is the literal half of a pair whose other half the text escapes; a request's UTF-8
 * would turn that half into U+FFFD, and its escape keeps the pair. Valid JSON holds one only inside a string, so no
 * number token changes.
 */
function escapeLoneUnits(text: string): string {
  return text.replace(/[\uD800-\uDFFF]/gu, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/**
 * Whether a parsed JSON value holds a lone surrogate in a name or a string, an escaped one in the text included, since
 * parsing decodes it. Walked with a stack of its own, so a deeply nested schema cannot exhaust the call stack.
 */
export function holdsLoneSurrogate(value: unknown): boolean {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (typeof next === "string") {
      if (LONE_SURROGATE.test(next)) {
        return true;
      }
    } else if (Array.isArray(next)) {
      for (const item of next) {
        pending.push(item);
      }
    } else if (isRecord(next)) {
      for (const [name, member] of Object.entries(next)) {
        if (LONE_SURROGATE.test(name)) {
          return true;
        }
        pending.push(member);
      }
    }
  }
  return false;
}

/** A plain object, never an array or null: the one check of a JSON value's shape this SDK makes. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `body` as JSON. A body whose `instance_schema` carries XMD written as JSON (`{ yml: { value: RawJson } }`) is
 * written with that schema's own text at `instance_schema`'s place, after the body's other fields; every other body
 * is `JSON.stringify`'s, each of its fields read once, as it always was.
 */
export function serializeBody(body: unknown): string {
  const schema = isRecord(body) && Object.hasOwn(body, "instance_schema") ? body["instance_schema"] : undefined;
  const yml = isRecord(schema) && Object.hasOwn(schema, "yml") ? schema["yml"] : undefined;
  const value = isRecord(yml) && Object.hasOwn(yml, "value") ? yml["value"] : undefined;
  if (!isRecord(body) || !(value instanceof RawJson)) {
    return JSON.stringify(body);
  }
  const rest: Record<string, unknown> = { ...body };
  delete rest["instance_schema"];
  const written = `{"yml":{"value":${escapeLoneUnits(value.text.trim())}}}`;
  const head = JSON.stringify(rest);
  return head === "{}" ? `{"instance_schema":${written}}` : `${head.slice(0, -1)},"instance_schema":${written}}`;
}

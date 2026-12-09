import type {ReadonlyJsonObject, Token} from "@velocitron/engine";

/** A tape token, whether it is already a token or a JSON object. */
export function tokensFromRecord(value: unknown): Token[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    if (item === null || typeof item !== "object") {
      throw new TypeError("tape token must be an object");
    }
    const type = (item as {type?: unknown}).type;
    if (typeof type !== "string") throw new TypeError("tape token type must be a string");
    const data = (item as {data?: unknown}).data;
    return {type, data: jsonObject(data)};
  });
}

export function jsonObject(value: unknown): ReadonlyJsonObject {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return {...(value as ReadonlyJsonObject)};
  }
  return {};
}

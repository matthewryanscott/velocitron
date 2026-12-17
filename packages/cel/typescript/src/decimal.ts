import {ParseError, type Environment} from "../vendor/cel-js/lib/index.js";
import {visitNodes} from "./ast.js";

export function normalizeDecimals(source: string, environment: Environment): string {
  // A space keeps the number separate from an adjacent token such as `in`.
  const dots = /(?<!\d)\.(?=\d)/g;
  const candidate = source.replace(dots, " 0.");
  if (candidate === source) return source;

  let root;
  try {
    root = environment.parse(candidate).ast;
  } catch (error) {
    if (error instanceof ParseError) return source;
    throw error;
  }

  // Keep only zeros that start double literals, not text in strings or comments.
  const starts = new Set<number>();
  visitNodes(root, (node) => {
    if (node.op === "value" && typeof node.args === "number") starts.add(node.start);
  });
  let inserted = 0;
  return source.replace(dots, (dot, offset: number) => {
    const zero = offset + inserted + 1;
    inserted += 2;
    return starts.has(zero) ? " 0." : dot;
  });
}

import {ParseError, type ASTNode, type Environment, type ParseResult} from "../vendor/cel-js/lib/index.js";
import {visitNodes} from "./ast.js";
import {normalizeDecimals} from "./decimal.js";
import {normalizeLists, numericValue} from "./lists.js";

/** Convert only the integer token. A unary minus and its parentheses stay in the source. */
function normalizeOrder(node: ASTNode, replace: (node: ASTNode, source: string) => void): void {
  if (node.op !== "<" && node.op !== "<=" && node.op !== ">" && node.op !== ">=") return;
  const [left, right] = node.args;
  const a = numericValue(left);
  const b = numericValue(right);
  if (typeof a === "number" && typeof b === "bigint") roundLiteral(right, b, replace);
  if (typeof b === "number" && typeof a === "bigint") roundLiteral(left, a, replace);
}

function roundLiteral(node: ASTNode, value: bigint, replace: (node: ASTNode, source: string) => void): void {
  const rounded = Number(value);
  if (Number.isFinite(rounded) && BigInt(rounded) !== value) {
    replace(node.op === "-_" ? node.args : node, Math.abs(rounded).toExponential());
  }
}

export function parseNumericExpression(environment: Environment, source: string): ParseResult {
  let run;
  try {
    run = environment.parse(source);
  } catch (error) {
    if (!(error instanceof ParseError)) throw error;
    const normalized = normalizeDecimals(source, environment);
    if (normalized === source) throw error;
    source = normalized;
    run = environment.parse(source);
  }

  if (!/[<>\[]/.test(source)) return run;
  const edits: {start: number; end: number; text: string}[] = [];
  const replace = ({start, end}: ASTNode, text: string) => edits.push({start, end, text});
  visitNodes(run.ast, (node) => {
    normalizeOrder(node, replace);
    normalizeLists(node, replace);
  });
  if (!edits.length) return run;

  let result = "";
  let offset = 0;
  for (const {start, end, text} of edits.sort((a, b) => a.start - b.start)) {
    result += source.slice(offset, start) + text;
    offset = end;
  }
  return environment.parse(result + source.slice(offset));
}

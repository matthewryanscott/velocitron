import type {ASTNode} from "../vendor/cel-js/lib/index.js";
import {UnsignedInt} from "../vendor/cel-js/lib/evaluator.js";

const INT64_MAX = 9223372036854775807n;

export function numericValue(node: ASTNode): number | bigint | undefined {
  const literal = node.op === "-_" ? node.args : node;
  if (literal.op !== "value") return undefined;
  const value = literal.args;
  if (value instanceof UnsignedInt && node.op !== "-_") return value.valueOf();
  if (typeof value !== "number" && typeof value !== "bigint") return undefined;
  if (typeof value === "bigint" && value > INT64_MAX + (node.op === "-_" ? 1n : 0n)) return undefined;
  return node.op === "-_" ? -value : value;
}

function isNumericTree(node: ASTNode): boolean {
  return node.op === "list" ? node.args.every(isNumericTree) : numericValue(node) !== undefined;
}

type Replace = (node: ASTNode, source: string) => void;

function alignNumbers(left: ASTNode, candidates: ASTNode[], replace: Replace): void {
  if (left.op === "list") {
    for (const [i, item] of left.args.entries()) {
      const peers: ASTNode[] = [];
      for (const candidate of candidates) {
        if (candidate.op === "list" && i < candidate.args.length) peers.push(candidate.args[i]!);
      }
      if (peers.length) alignNumbers(item, peers, replace);
    }
    return;
  }

  const value = numericValue(left);
  if (value === undefined) return;
  const rounded = Number(value);
  let mixed = false;
  let collision = false;
  let fitsInt = typeof value !== "bigint" || value <= INT64_MAX;
  const unsigned = left.op === "value" && left.args instanceof UnsignedInt;
  for (const candidate of candidates) {
    const other = numericValue(candidate);
    if (other === undefined) continue;
    if (typeof other === "bigint" && other > INT64_MAX) fitsInt = false;
    const otherUnsigned = candidate.op === "value" && candidate.args instanceof UnsignedInt;
    if (typeof value !== typeof other || unsigned !== otherUnsigned) mixed = true;
    if (typeof value === "bigint" && typeof other === "bigint" &&
        value !== other && rounded === Number(other)) collision = true;
  }
  if (!mixed || (collision && !fitsInt)) return;

  // Use one type for the whole column. If rounding would merge distinct integers,
  // retain their exact values and convert only uints that fit in an int.
  function align(node: ASTNode): void {
    const token = node.op === "-_" ? node.args : node;
    if (token.op !== "value") return;
    const bits = token.args instanceof UnsignedInt ? token.args.valueOf() : token.args;
    if (typeof bits !== "bigint") return;
    if (!collision) replace(token, Number(bits).toExponential());
    else if (token.args instanceof UnsignedInt) replace(token, String(bits));
  }
  align(left);
  candidates.forEach(align);
}

export function normalizeLists(node: ASTNode, replace: Replace): void {
  if (node.op !== "==" && node.op !== "!=" && node.op !== "in") return;
  const [left, right] = node.args;
  if (right.op !== "list" || (node.op !== "in" && left.op !== "list")) return;
  if (!isNumericTree(left) || !isNumericTree(right)) return;
  alignNumbers(left, node.op === "in" ? right.args : [right], replace);
}

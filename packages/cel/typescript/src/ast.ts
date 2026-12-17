import type {ASTNode} from "../vendor/cel-js/lib/index.js";

/** Infix chains can be deeper than the parser's nesting limit. */
export function visitNodes(root: ASTNode, visit: (node: ASTNode) => void): void {
  const pending: unknown[] = [root];
  while (pending.length) {
    const item = pending.pop();
    if (item === null || typeof item !== "object") continue;
    if (Array.isArray(item)) {
      for (const child of item) pending.push(child);
    } else if ("op" in item && "args" in item) {
      const node = item as ASTNode;
      visit(node);
      if (node.op !== "value" && node.op !== "id") pending.push(node.args);
    } else {
      // Expanded comprehensions store their operands in a record.
      for (const child of Object.values(item)) pending.push(child);
    }
  }
}

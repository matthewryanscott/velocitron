/**
 * The symbolic-output rule shared by a handlerless `advance({outputs})`.
 *
 * A produce template the net fills itself (`data` / `cel`) is left for the
 * engine's deposit. Every other template is filled by carrying the one
 * consumed token of that color. `null` means the firing is not determined:
 * the caller skips the transition.
 */

import type {FiringReservation} from "./types.js";
import type {OutputTokens, TransitionHandlerOutput} from "../registry/types.js";
import type {Net, ProduceTemplate, ReadonlyJsonObject, Token} from "../schema/types.js";

export function produceTemplates(net: Net, transition: string): ProduceTemplate[] {
  const templates: ProduceTemplate[] = [];
  for (const arc of net.arcs) {
    if (arc.produce !== undefined && arc.from.transition === transition) {
      templates.push(arc.produce);
    }
  }
  return templates;
}

/** Whether the net fills `template` itself, with literal `data` or a `cel`. */
export function netFills(template: ProduceTemplate): boolean {
  return template.data !== undefined || template.cel !== undefined;
}

/**
 * Carry the one consumed token of each template's color.
 *
 * `null` when some template the net does not fill has zero candidates or
 * several. Read tokens never carry; pass consume-mode tokens only.
 */
export function carryRule(
  templates: readonly ProduceTemplate[],
  consumedTokens: Readonly<Record<string, readonly Token[]>>,
): OutputTokens | null {
  const carriedByColor = new Map<string, Token[]>();
  for (const tokens of Object.values(consumedTokens)) {
    for (const token of tokens) {
      const list = carriedByColor.get(token.type);
      if (list === undefined) carriedByColor.set(token.type, [token]);
      else list.push(token);
    }
  }
  const carried = Object.create(null) as Record<string, Token[]>;
  for (const template of templates) {
    if (netFills(template)) continue;
    const candidates = carriedByColor.get(template.type) ?? [];
    const source = candidates.length === 1 ? candidates[0] : undefined;
    if (source === undefined) return null;
    (carried[template.destination] ??= []).push({
      type: template.type,
      data: structuredClone(source.data) as ReadonlyJsonObject,
    });
  }
  return carried;
}

/**
 * The default output provider: net-filled templates stay with deposit, and
 * the rest come from the carry rule over the reservation's consumed tokens.
 *
 * A transition with a handler is determined only when the net fills every
 * template. Carrying past a handler would be a guess, so this returns `null`.
 */
export function symbolicOutputs(
  net: Net,
  reservation: FiringReservation,
): TransitionHandlerOutput | null {
  void net;
  const open = produceTemplates(reservation.net, reservation.transition)
    .filter((template) => !netFills(template));
  if (open.length === 0) {
    return {status: "completed", outputTokens: {}, error: null, metadata: {}};
  }
  const handled = reservation.net.transitions.some(
    (transition) => transition.name === reservation.transition && transition.handler !== undefined,
  );
  if (handled) return null;
  const carried = carryRule(open, reservation.consumedTokens);
  if (carried === null) return null;
  return {status: "completed", outputTokens: carried, error: null, metadata: {}};
}

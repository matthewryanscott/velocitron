// Velocitron net contract.
import type {ReadonlyJsonObject} from "@velocitron/engine";
import type {Contract, ExactHandlers} from "@velocitron/netbase";

export const NET_NAME = "small_guarded";
export const SOURCE = "implementations/python/tests/fixtures/codegen/small_guarded.petrinet";
export const SOURCE_SHA256 = "82349de2f94488da8c4f64eb3599bf994fdcd45d0cb8aada0e4817431ac5cb56";

export type PlaceName = "gate_in" | "out";
export type TransitionName = "go";
export type TokenColor = "task";
export type Token<Color extends TokenColor = TokenColor> = {
  readonly type: Color;
  readonly data: ReadonlyJsonObject;
};

export type GoIn = {
  readonly "gate_in": readonly Token<"task">[];
};
export type GoOut = {
  readonly "out": readonly Token<"task">[];
};

export interface Handlers {
  readonly fire: {
    readonly "go": (input: GoIn) => GoOut;
  };
  readonly guard: {
    readonly "go": (input: GoIn) => boolean;
  };
  readonly predicate: {
    readonly "skip_done": (token: Token<"task">) => boolean;
  };
}

export const contract: Contract<Handlers> = {
  sourceSha256: SOURCE_SHA256,
  fireRefs: {
    "go": "go@small",
  },
  guardRefs: {
    "go": "g",
  },
  predicateRefs: {
    "skip_done": "skip_done",
  },
  handlerlessTransitions: [],
};

export function defineHandlers<const H extends Handlers>(handlers: H & ExactHandlers<Handlers, H>): H {
  return handlers;
}

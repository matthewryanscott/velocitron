// Velocitron net contract.
import type {ReadonlyJsonObject} from "@velocitron/engine";
import type {Contract, ExactHandlers} from "@velocitron/netbase";

export const NET_NAME = "leaf_routes";
export const SOURCE = "implementations/typescript/tests/codegen/fixtures/leaf_routes.petrinet";
export const SOURCE_SHA256 = "119cba527dafece0263dcb60d3622e00fa274de01356e814f5aa7addd7e812f9";

export type PlaceName = "flag" | "wanted" | "carried" | "paused" | "stamped" | "audit" | "fast" | "slow";
export type TransitionName = "carry" | "stamp" | "route";
export type TokenColor = "task" | "note";
export type Token<Color extends TokenColor = TokenColor> = {
  readonly type: Color;
  readonly data: ReadonlyJsonObject;
};

export type CarryIn = {
  readonly "flag": readonly Token<"task">[];
  readonly "wanted": readonly Token<"task">[];
};
export type CarryOut = {
  readonly "carried": readonly Token<"task">[];
};

export type StampIn = {
  readonly "carried": readonly Token<"task">[];
  readonly "flag": readonly Token<"task">[];
};
export type StampOut = {
  readonly "stamped"?: readonly Token<"task">[];
  readonly "audit"?: readonly Token<"note">[];
};

export type RouteIn = {
  readonly "stamped": readonly Token<"task">[];
};
export type RouteOut = {
  readonly "fast": readonly Token<"task">[];
  readonly "slow": readonly Token<"task">[];
};

export interface Handlers {
  readonly fire: {
    readonly "route": (input: RouteIn) => RouteOut;
  };
  readonly guard: {
    readonly "stamp": (input: StampIn) => boolean;
  };
  readonly predicate?: Readonly<Record<never, never>>;
}

export const contract: Contract<Handlers> = {
  sourceSha256: SOURCE_SHA256,
  fireRefs: {
    "route": "pick-route@desk",
  },
  guardRefs: {
    "stamp": "can-stamp@desk",
  },
  predicateRefs: {
  },
  handlerlessTransitions: ["carry","stamp"],
};

export function defineHandlers<const H extends Handlers>(handlers: H & ExactHandlers<Handlers, H>): H {
  return handlers;
}

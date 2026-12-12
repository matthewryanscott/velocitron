// Velocitron net contract.
import type {ReadonlyJsonObject} from "@velocitron/engine";
import type {Contract, ExactHandlers} from "@velocitron/netbase";

export const NET_NAME = "loan_checkout";
export const SOURCE = "implementations/python/tests/fixtures/codegen/library_holds/desk/checkout.petrinet";
export const SOURCE_SHA256 = "8c96ba3f61e33baa518f8008736ce40f87f5f255e8a382e1692725a5a2f79dfa";

export type PlaceName = "lending" | "loan_ended" | "loaned" | "stamped" | "shelf_slot" | "due" | "editions" | "withdrawn" | "notices";
export type TransitionName = "borrow" | "stamp_due" | "notify" | "refuse_damage" | "cancel_edition" | "record_other";
export type TokenColor = "hold" | "result" | "stamp" | "slot" | "edition" | "note";
export type Token<Color extends TokenColor = TokenColor> = {
  readonly type: Color;
  readonly data: ReadonlyJsonObject;
};

export type ResultOutcome = "loaned" | "due_soon" | "damaged" | "form_rejected" | "no_crate" | "refused";

export type BorrowIn = {
  readonly "lending": readonly Token<"hold">[];
};
export type BorrowOut = {
  readonly "loan_ended": readonly Token<"result">[];
};

export type StampDueIn = {
  readonly "loan_ended": readonly Token<"result">[];
};
export type StampDueOut = {
  readonly "loaned"?: readonly Token<"hold">[];
  readonly "stamped"?: readonly Token<"stamp">[];
  readonly "shelf_slot"?: readonly Token<"slot">[];
};

export type NotifyIn = {
  readonly "loan_ended": readonly Token<"result">[];
};
export type NotifyOut = {
  readonly "due": readonly Token<"hold">[];
  readonly "shelf_slot"?: readonly Token<"slot">[];
};

export type RefuseDamageIn = {
  readonly "loan_ended": readonly Token<"result">[];
};
export type RefuseDamageOut = {
  readonly "withdrawn"?: readonly Token<"hold">[];
  readonly "notices"?: readonly Token<"note">[];
  readonly "shelf_slot"?: readonly Token<"slot">[];
};

export type CancelEditionIn = {
  readonly "loan_ended": readonly Token<"result">[];
  readonly "editions": readonly Token<"edition">[];
};
export type CancelEditionOut = {
  readonly "withdrawn"?: readonly Token<"hold">[];
  readonly "shelf_slot"?: readonly Token<"slot">[];
};

export type RecordOtherIn = {
  readonly "loan_ended": readonly Token<"result">[];
};
export type RecordOtherOut = {
  readonly "withdrawn"?: readonly Token<"hold">[];
  readonly "shelf_slot"?: readonly Token<"slot">[];
};

export interface Handlers {
  readonly fire: {
    readonly "borrow": (input: BorrowIn) => BorrowOut;
    readonly "stamp_due": (input: StampDueIn) => StampDueOut;
    readonly "notify": (input: NotifyIn) => NotifyOut;
  };
  readonly guard?: Readonly<Record<never, never>>;
  readonly predicate?: Readonly<Record<never, never>>;
}

export const contract: Contract<Handlers> = {
  sourceSha256: SOURCE_SHA256,
  fireRefs: {
    "borrow": "borrow@checkout",
    "stamp_due": "stamp_due@checkout",
    "notify": "notify@checkout",
  },
  guardRefs: {
  },
  predicateRefs: {
  },
  handlerlessTransitions: ["refuse_damage","cancel_edition","record_other"],
};

export function defineHandlers<const H extends Handlers>(handlers: H & ExactHandlers<Handlers, H>): H {
  return handlers;
}

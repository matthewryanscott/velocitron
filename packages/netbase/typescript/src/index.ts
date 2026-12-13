/** Bind generated TypeScript contracts to the Engine or Runtime. */

export {
  SYNTH_HANDLER,
  canonicalNetJson,
  netDocument,
  netSha256,
} from "@velocitron/codegen";

export {
  adaptCompositionGuard,
  bindCompositionEngine,
  bindCompositionRuntime,
  bindEngine,
  bindRuntime,
  compositionPredicateRef,
  HashMismatch,
  prepareContractNet,
} from "./binding.js";
export type {
  CompositionContract,
  CompositionMember,
  Contract,
  ExactCompositionHandlers,
  ExactHandlers,
  RuntimeCompositionHandlers,
  RuntimeHandlers,
} from "./binding.js";

export class NetbaseUnavailableError extends Error {
  constructor() {
    super(
      "Use bindEngine or bindRuntime to bind a generated TypeScript contract. The class API is Python only.",
    );
    this.name = "NetbaseUnavailableError";
  }
}

/** Python `VelocitronNet`. Constructing it raises. */
export class VelocitronNet {
  constructor() {
    throw new NetbaseUnavailableError();
  }
}

/** Python `Registration`. Constructing it raises. */
export class Registration {
  constructor() {
    throw new NetbaseUnavailableError();
  }
}

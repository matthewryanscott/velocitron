/** Bind generated TypeScript contracts to synchronous leaf nets. */

export {
  SYNTH_HANDLER,
  canonicalNetJson,
  netDocument,
  netSha256,
} from "@velocitron/codegen";

export {bindEngine, HashMismatch} from "./binding.js";
export type {Contract, ExactHandlers} from "./binding.js";

export class NetbaseUnavailableError extends Error {
  constructor() {
    super(
      "Use bindEngine to register a generated TypeScript contract. The class API is Python only.",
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

/** Python `handler_spec`. This package does not build a handler spec. */
export function handlerSpec(): never {
  throw new NetbaseUnavailableError();
}

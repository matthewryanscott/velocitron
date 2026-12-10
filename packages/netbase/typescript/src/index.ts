/**
 * The TypeScript name of the Python registration base.
 *
 * `VelocitronNet` matches `velocitron_netbase.VelocitronNet`. Constructing
 * it, `Registration`, or calling `handlerSpec` raises
 * `NetbaseUnavailableError`. The class registers generated Python nets.
 * TypeScript is supported for the digest and `HashMismatch`. The Python
 * package is `velocitron_netbase`.
 *
 * `SYNTH_HANDLER`, `netDocument`, `canonicalNetJson`, and `netSha256` are
 * re-exported from `@velocitron/codegen`, which defines them.
 * `HashMismatch` is the digest gate. This module does not import
 * `@velocitron/core`.
 */

export {
  SYNTH_HANDLER,
  canonicalNetJson,
  netDocument,
  netSha256,
} from "@velocitron/codegen";

/** The net's canonical hash differs from `SOURCE_SHA256`. */
export class HashMismatch extends Error {
  constructor(message?: string) {
    super(message);
    this.name = "HashMismatch";
  }
}

export class NetbaseUnavailableError extends Error {
  constructor() {
    super(
      "TypeScript has no VelocitronNet. Register a generated net with velocitron_netbase (Python).",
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

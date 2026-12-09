/**
 * The TypeScript name of the Python codegen seam.
 *
 * `netDocument`, `canonicalNetJson`, and `netSha256` match
 * `net_document`, `canonical_net_json`, and `net_sha256`. They hash a
 * parsed net. `@velocitron/netbase` re-exports them.
 *
 * `generateModule` and `generateComposition` match `generate_module` and
 * `generate_composition`. Calling either one raises
 * `CodegenUnavailableError`. The Python emitter writes a class that
 * subclasses `velocitron.netbase.VelocitronNet`. TypeScript codegen is
 * planned in #51
 * (https://github.com/matthewryanscott/velocitron/issues/51).
 * The Python package is `velocitron_codegen`.
 *
 * `SYNTH_HANDLER` is the synthesized-handler prefix. `REFINED_AWAY` is the
 * exception name a composition mixin raises. This package does not import
 * `@velocitron/core`.
 */

export {canonicalNetJson, netDocument, netSha256} from "./hash.js";

export const SYNTH_HANDLER = "velocitron:synth:";

/** The exception a generated `Refined<T>` mixin raises. */
export const REFINED_AWAY = "RefinedAway";

export class CodegenUnavailableError extends Error {
  constructor() {
    super(
      "TypeScript codegen is not implemented. Generate Python modules with velocitron_codegen (the velocitron codegen command).",
    );
    this.name = "CodegenUnavailableError";
  }
}

/** Python `generate_module`. This package does not emit a module. */
export function generateModule(): never {
  throw new CodegenUnavailableError();
}

/** Python `generate_composition`. This package does not emit a module. */
export function generateComposition(): never {
  throw new CodegenUnavailableError();
}

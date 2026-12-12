export {CodegenError, generateModule, type GeneratedModule} from "./generator.js";
export {canonicalNetJson, netDocument, netSha256, SYNTH_HANDLER} from "./hash.js";

/** The exception a generated `Refined<T>` mixin raises. */
export const REFINED_AWAY = "RefinedAway";

export class CodegenUnavailableError extends Error {
  constructor() {
    super(
      "TypeScript does not generate composition modules. Use the Python velocitron codegen command.",
    );
    this.name = "CodegenUnavailableError";
  }
}

/** Composition generation stays in the Python package. */
export function generateComposition(): never {
  throw new CodegenUnavailableError();
}

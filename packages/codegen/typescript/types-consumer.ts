import {
  REFINED_AWAY,
  SYNTH_HANDLER,
  canonicalNetJson,
  generateComposition,
  generateModule,
  netDocument,
  netSha256,
  type CodegenUnavailableError,
} from "./dist/index.js";

export function prefix(): string {
  return SYNTH_HANDLER;
}

export function refined(): string {
  return REFINED_AWAY;
}

export function unavailable(): CodegenUnavailableError {
  try {
    generateModule();
  } catch (error) {
    return error as CodegenUnavailableError;
  }
}

export function digest(net: Parameters<typeof netSha256>[0]): string {
  netDocument(net);
  return `${canonicalNetJson(net)}\n${netSha256(net)}`;
}

export function compositionUnavailable(): CodegenUnavailableError {
  try {
    generateComposition();
  } catch (error) {
    return error as CodegenUnavailableError;
  }
}

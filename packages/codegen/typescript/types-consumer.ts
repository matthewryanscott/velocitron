import {
  REFINED_AWAY,
  SYNTH_HANDLER,
  canonicalNetJson,
  generateComposition,
  generateModule,
  netDocument,
  netSha256,
  type CodegenUnavailableError,
  type GeneratedModule,
} from "./dist/index.js";

export function prefix(): string {
  return SYNTH_HANDLER;
}

export function refined(): string {
  return REFINED_AWAY;
}

export function emit(net: Parameters<typeof netSha256>[0], source: string): GeneratedModule {
  return generateModule(net, {source});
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

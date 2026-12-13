import {
  REFINED_AWAY,
  SYNTH_HANDLER,
  canonicalNetJson,
  generateComposition,
  generateModule,
  netDocument,
  netSha256,
  type GeneratedComposition,
  type LoadedComposition,
  type GeneratedModule,
} from "./dist/index.js";

export function prefix(): string {
  return SYNTH_HANDLER;
}

export function refined(): string {
  return REFINED_AWAY;
}

export function emit(net: Parameters<typeof netSha256>[0], source: string, actor?: string): GeneratedModule {
  return generateModule(net, {source, ...(actor === undefined ? {} : {actor})});
}

export function digest(net: Parameters<typeof netSha256>[0]): string {
  netDocument(net);
  return `${canonicalNetJson(net)}\n${netSha256(net)}`;
}

export function emitComposition(input: LoadedComposition): GeneratedComposition {
  return generateComposition(input, {
    actor: "desk",
    moduleSpecifier: (_from, to) => `./${to.fileName}`,
  });
}

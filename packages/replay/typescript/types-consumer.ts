import type {HandlerRegistry, Marking, Net} from "@velocitron/engine";

import {
  Divergence,
  ReplayBase,
  ReplayCursor,
  ReplayNetMismatch,
  ReplayOrderError,
  ReplayResult,
  replayRun,
  type ReplayRunOptions,
} from "./dist/index.js";

export function cursor(records: readonly Readonly<Record<string, unknown>>[]): ReplayCursor {
  return new ReplayCursor(records);
}

export function base(source: ReplayCursor): ReplayBase {
  return new ReplayBase(source, {mode: "compare"});
}

export function order(error: ReplayOrderError): string {
  return error.expected;
}

export function mismatch(error: ReplayNetMismatch): string {
  return error.message;
}

export function divergence(value: Divergence): string {
  return value.kind;
}

export function steps(value: ReplayResult): number {
  return value.steps;
}

export function run(
  net: Net,
  replay: ReplayBase,
  registry: HandlerRegistry,
  source: ReplayCursor,
  options: ReplayRunOptions,
): Marking {
  return replayRun(net, replay, registry, source, options).finalMarking;
}

import type {Marking, Net} from "@velocitron/engine";

import {
  AtMostN,
  EventuallyReaches,
  FiringBinding,
  KeyCorrelation,
  MarkingInvariant,
  PlaceEmpty,
  PropertyError,
  PropertyReport,
  capacityProperties,
  checkMarking,
  checkReplay,
  type Property,
  type PropertyCheckOptions,
  type PropertyKey,
  type Scope,
  type ViolationKind,
} from "./dist/index.js";

const key: PropertyKey = "id";
const scope: Scope = "always";

export function declared(place: string): Property[] {
  return [
    new AtMostN({place, max: 1, key}),
    new PlaceEmpty({place, cel: "true", scope: "quiescence"}),
    new MarkingInvariant({cel: "count.shelf == 0", scope}),
    new KeyCorrelation({place, witnessPlace: "other", key: ["id", "copy"]}),
    new FiringBinding({transition: "move", key}),
    new EventuallyReaches({source: place, targets: ["other"], key}),
  ];
}

export function capacities(net: Net): AtMostN[] {
  return capacityProperties(net);
}

export function run(
  net: Net,
  marking: Marking,
  records: readonly object[],
  options: PropertyCheckOptions,
): boolean {
  const marked = checkMarking(net, marking, declared("shelf"), options);
  const replayed = checkReplay(net, marking, records, declared("shelf"), options);
  return marked.ok && replayed.ok;
}

export function kind(report: PropertyReport): ViolationKind | undefined {
  return report.violations[0]?.kind;
}

export function passed(report: PropertyReport): boolean {
  return report.ok;
}

export function programmerError(error: PropertyError): string {
  return error.message;
}

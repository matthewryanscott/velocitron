/**
 * Check markings a system produced.
 *
 * `checkMarking`, `checkReplay`, and `capacityProperties` match
 * `velocitron_properties.check_marking`, `check_replay`, and
 * `capacity_properties`. The pass reads a net, markings, and journal
 * records. It fires nothing and needs no handler registry. A violation is
 * a finding on `PropertyReport`. `ok` is true when there are none.
 * A programmer error throws `PropertyError`.
 *
 * `checkReplay` rebuilds each marking from the records. It does not call
 * journal `replayEvents` or `replayRecords`: those return only the final
 * marking, remove every recorded input token from a place that has a
 * consume arc, and skip a token they cannot find.
 *
 * Pass `celAdapter`, or leave it unset to use `createDefaultCelAdapter()`.
 * This package does not import a retired umbrella.
 */

export {capacityProperties, checkMarking, checkReplay} from "./check.js";
export type {PropertyCheckOptions} from "./check.js";
export {
  AtMostN,
  EventuallyReaches,
  FiringBinding,
  KeyCorrelation,
  MarkingInvariant,
  PlaceEmpty,
  PropertyError,
  PropertyReport,
  PropertyViolation,
} from "./kinds.js";
export type {Property, PropertyKey, Scope, ViolationKind} from "./kinds.js";

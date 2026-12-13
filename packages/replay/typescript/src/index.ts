/**
 * Replay a recorded engine run from a journal tape.
 *
 * `ReplayCursor` snapshots the records and tells trace, injection, firing,
 * and net revision apart by their keys. `ReplayBase` answers handlers,
 * guards, and predicates from that tape. `replayRun` re-injects recorded
 * injections, aligns each attempt to the tape, and fires through the
 * TypeScript `Engine`. Strict mode is the default.
 *
 * Python `ReplayBase` subclasses `VelocitronNet`. This package does not.
 * Callers pass the `HandlerRegistry` the engine should use. `replayRun`
 * registers the tape handlers on it. The TypeScript `VelocitronNet` and
 * `Registration` stubs in `@velocitron/netbase` still throw.
 *
 * This package does not import a retired umbrella.
 */

export {ReplayBase, type ReplayLive} from "./base.js";
export {
  bindCompositionReplay,
  bindReplay,
  type BindCompositionReplayOptions,
  type BindReplayOptions,
  type CompositionReplayLiveOverrides,
  type ReplayLiveOverrides,
} from "./binding.js";
export {ReplayCursor, type JournalSnapshot, type TapeAnswer} from "./cursor.js";
export {
  Divergence,
  ReplayNetMismatch,
  ReplayOrderError,
  ReplayResult,
  type DivergenceKind,
  type ReplayMode,
} from "./result.js";
export {replayRun, type ReplayRunOptions} from "./run.js";

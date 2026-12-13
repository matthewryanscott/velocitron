import {HandlerRegistry, type Net} from "@velocitron/engine";
import {
  adaptCompositionGuard,
  compositionPredicateRef,
  netSha256,
  prepareContractNet,
  type CompositionContract,
  type Contract,
  type ExactCompositionHandlers,
  type ExactHandlers,
} from "@velocitron/netbase";

import type {ReplayCursor} from "./cursor.js";
import type {ReplayResult} from "./result.js";
import {runReplay, type ReplayRunOptions} from "./run.js";
import {TypedReplayBase, type LiveGuard, type LivePredicate} from "./typed-base.js";

type LiveSection<H, Section extends "guard" | "predicate"> = Section extends keyof H ? Partial<H[Section]> : never;

export type ReplayLiveOverrides<H> = {
  readonly fire?: never;
  readonly guard?: LiveSection<H, "guard">;
  readonly predicate?: LiveSection<H, "predicate">;
};

export type CompositionReplayLiveOverrides<H> = {[Alias in keyof H]?: ReplayLiveOverrides<H[Alias]>};

export type BindReplayOptions<H, Actual = ReplayLiveOverrides<H>> = ReplayRunOptions & {
  readonly live?: ReplayLiveOverrides<H> & Actual & ExactHandlers<ReplayLiveOverrides<H>, NoInfer<Actual>>;
};

export type BindCompositionReplayOptions<H, Actual = CompositionReplayLiveOverrides<H>> = ReplayRunOptions & {
  readonly live?: CompositionReplayLiveOverrides<H> & Actual &
    ExactCompositionHandlers<CompositionReplayLiveOverrides<H>, NoInfer<Actual>>;
};

/** Replay a generated net contract using one tape. */
export function bindReplay<H extends object, const Actual extends ReplayLiveOverrides<H>>(
  contract: Contract<H>,
  net: Net,
  cursor: ReplayCursor,
  options?: BindReplayOptions<NoInfer<H>, Actual>,
): ReplayResult {
  return bindContractReplay(contract, net, cursor, options, options?.live);
}

/** Replay a generated composition contract using one tape for all members. */
export function bindCompositionReplay<
  H extends object,
  const Actual extends CompositionReplayLiveOverrides<H>,
>(
  contract: CompositionContract<H>,
  net: Net,
  cursor: ReplayCursor,
  options?: BindCompositionReplayOptions<NoInfer<H>, Actual>,
): ReplayResult {
  return bindContractReplay(contract, net, cursor, options, options?.live);
}

type AnyContract = Contract<object> | CompositionContract<object>;
type MemberLive = {
  readonly guard?: Readonly<Record<string, LiveGuard>>;
  readonly predicate?: Readonly<Record<string, LivePredicate>>;
};

function bindContractReplay(
  contract: AnyContract,
  net: Net,
  cursor: ReplayCursor,
  options: ReplayRunOptions | undefined,
  live: unknown,
): ReplayResult {
  const played = prepareContractNet(contract, net);
  const guards = new Map<string, LiveGuard>();
  const predicates = new Map<string, LivePredicate>();
  const rawPredicates = new Map<string, string>();
  if ("members" in contract) {
    const members = live as Readonly<Record<string, MemberLive>> | undefined;
    const transitions = members === undefined ? undefined : new Map(played.transitions.map((item) => [item.name, item]));
    for (const [alias, member] of Object.entries(contract.members)) {
      const overrides = ownValue(members, alias);
      if (overrides?.guard !== undefined) {
        for (const local of Object.keys(member.guardRefs)) {
          const handler = ownValue(overrides.guard, local);
          if (handler === undefined) continue;
          const name = `${alias}.${local}`;
          guards.set(name, adaptCompositionGuard(member, local, transitions!.get(name)!, handler));
        }
      }
      for (const [key, ref] of Object.entries(member.predicateRefs)) {
        const scoped = compositionPredicateRef(alias, ref);
        rawPredicates.set(scoped, ref);
        const handler = ownValue(overrides?.predicate, key);
        if (handler !== undefined) predicates.set(scoped, handler);
      }
    }
  } else {
    const overrides = live as MemberLive | undefined;
    if (overrides?.guard !== undefined) {
      for (const local of Object.keys(contract.guardRefs)) {
        const handler = ownValue(overrides.guard, local);
        if (handler !== undefined) guards.set(local, handler);
      }
    }
    if (overrides?.predicate !== undefined) {
      for (const [key, ref] of Object.entries(contract.predicateRefs as Readonly<Record<string, string>>)) {
        const handler = ownValue(overrides.predicate, key);
        if (handler !== undefined) predicates.set(ref, handler);
      }
    }
  }

  const replay = new TypedReplayBase(cursor, options?.mode, guards, predicates, rawPredicates);
  const legacyDigest = rawPredicates.size === 0 ? undefined : () => compositionRawPredicateDigest(played, net, rawPredicates);
  return runReplay(played, replay, new HandlerRegistry(), cursor, options, legacyDigest);
}

function compositionRawPredicateDigest(
  played: Net,
  source: Net,
  rawPredicates: ReadonlyMap<string, string>,
): string {
  let arcs: Net["arcs"][number][] | undefined;
  for (const [index, arc] of played.arcs.entries()) {
    const scoped = arc.consume?.predicate?.handler;
    if (arc.consume === undefined || scoped === undefined) continue;
    const raw = rawPredicates.get(scoped);
    // Only undo refs that preparation changed.
    if (raw === undefined || raw !== source.arcs[index]?.consume?.predicate?.handler) continue;
    (arcs ??= played.arcs.slice())[index] = {...arc, consume: {...arc.consume, predicate: {handler: raw}}};
  }
  return netSha256(arcs === undefined ? played : {...played, arcs});
}

function ownValue<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
}

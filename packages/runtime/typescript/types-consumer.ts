import {
  Runtime,
  TokenArrival,
  intendedWaits,
  type RuntimeContext,
  type RuntimeOptions,
} from "./dist/index.js";

export function declared(transition: Parameters<typeof intendedWaits>[0]): string[] {
  return intendedWaits(transition).map((wait) => wait.reason);
}

export function open(net: RuntimeOptions["net"], handlers: RuntimeOptions["handlers"]): Runtime {
  return new Runtime({
    net,
    handlers,
    lanes: {main: 1},
    celAdapter: {
      compile: (source) => source,
      evaluate: () => false,
    },
  });
}

export function arrival(place: string): TokenArrival {
  return new TokenArrival(place, {type: "job", data: {}});
}

export function cancellationSignal(ctx: RuntimeContext): AbortSignal {
  return ctx.signal;
}

declare const context: RuntimeContext;
// @ts-expect-error the handler cannot replace its firing's signal
context.signal = new AbortController().signal;

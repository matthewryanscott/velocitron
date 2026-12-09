import {
  HashMismatch,
  SYNTH_HANDLER,
  VelocitronNet,
  canonicalNetJson,
  handlerSpec,
  netDocument,
  netSha256,
  type NetbaseUnavailableError,
  type Registration,
} from "./dist/index.js";

export function prefix(): string {
  return SYNTH_HANDLER;
}

export function digest(net: Parameters<typeof netSha256>[0]): string {
  netDocument(net);
  return `${canonicalNetJson(net)}\n${netSha256(net)}`;
}

export function mismatch(message: string): HashMismatch {
  return new HashMismatch(message);
}

export function unavailable(): NetbaseUnavailableError {
  try {
    return new VelocitronNet() as never;
  } catch (error) {
    return error as NetbaseUnavailableError;
  }
}

export function specUnavailable(): NetbaseUnavailableError {
  try {
    handlerSpec();
  } catch (error) {
    return error as NetbaseUnavailableError;
  }
}

export type Registered = Registration;

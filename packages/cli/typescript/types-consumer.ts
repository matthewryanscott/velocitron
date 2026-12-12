import {
  COMMANDS,
  VIZ_PROGRAM,
  vizMain,
  type CliUnavailableError,
  type Command,
} from "./dist/index.js";
import {main} from "./dist/node.js";

export function run(args: string[]): number {
  return main(args);
}

export function commands(): readonly Command[] {
  return COMMANDS;
}

export function vizProgram(): string {
  return VIZ_PROGRAM;
}

export function vizUnavailable(): CliUnavailableError {
  try {
    vizMain();
  } catch (error) {
    return error as CliUnavailableError;
  }
}

/** Browser-safe names for the Python commands. The TypeScript CLI lives in `@velocitron/cli/node`. */

/** Subcommands of the `velocitron` console script, in dispatcher order. */
export const COMMANDS = [
  "validate",
  "to-json",
  "to-petrinet",
  "explain",
  "skill",
  "check",
  "prove",
  "codegen",
  "equiv",
  "play",
] as const;

export type Command = (typeof COMMANDS)[number];

/** The drawing console script. */
export const VIZ_PROGRAM = "velocitron-viz";

export class CliUnavailableError extends Error {
  constructor() {
    super(
      "Use the Python package velocitron_cli to run velocitron-viz.",
    );
    this.name = "CliUnavailableError";
  }
}

/** Python `viz_main`. This package does not draw. */
export function vizMain(): never {
  throw new CliUnavailableError();
}

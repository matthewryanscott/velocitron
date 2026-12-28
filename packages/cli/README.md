# `packages/cli`

The console commands, in two language packages:

- [`python/`](python/) — distribution `velocitron-cli`, import `velocitron_cli`
- [`typescript/`](typescript/) — package `@velocitron/cli` (`"private": true`)

`main` is the `velocitron` dispatcher: validate, to-json, to-petrinet,
explain, skill, check, prove, codegen, equiv, and play. `viz_main` is
`velocitron-viz`. The TypeScript `velocitron-ts codegen` command emits
typed handler contracts for leaf nets and compositions under Node and Deno.

Nothing here is published to npm or PyPI. Consumers install a git
subdirectory of `matthewryanscott/velocitron`. Each language
README has the install snippet.

Console scripts are `velocitron = velocitron_cli:main` and
`velocitron-viz = velocitron_cli:viz_main`. `main` installs canonical
emission from `velocitron_dsl`, explain from `velocitron_explain`, equiv
from `velocitron_equiv`, and the CEL backend hint from `velocitron_cel`
when those hooks are unset. `skill` reads `velocitron_skill.skill_root`
unless `configure(skill_source=...)` overrides it.
`python3 tools/cli_package.py check` fails if the retired facade trees return.

## What this package runs

- `velocitron validate`, `to-json`, `check`, `play`, `prove`, and `codegen`
- `velocitron-viz`, including document loading
- `velocitron-ts viz` for standalone nets. Both drawing commands support
  `--format dot` (default), `--format svg`, and `--format scene` (JSON).
  For SVG and scene JSON, `--legend` adds a key below the net.
  `--font "Georgia, serif"` sets the font family for all text.
  Both formats default to `--routing auto`. It selects `bezier` if the final
  causal ranks span at most two steps and every drawn arc advances exactly
  one rank. Otherwise it selects `rounded-ortho`. Use `--routing bezier`
  or `--routing rounded-ortho` to force either style.
- `velocitron-ts codegen` for TypeScript leaf nets and compositions
- `to-petrinet`, `explain`, and `equiv`, with the default hooks `main`
  installs
- `skill`, from `velocitron_skill.skill_root`, or from a `skill_source`
  override

## What stays outside

`emit_petrinet` lives in `velocitron_dsl`. `explain_net` lives in
`velocitron_explain`. `velocitron equiv` lives in `velocitron_equiv`.
`slow_backend_hint` lives in `velocitron_cel`. `main` installs each of
those. The skill files stay at
`skills/velocitron/` and ship in `velocitron-skill`. Replay lives in
`velocitron-replay`. Properties live in `velocitron-properties`.
`VelocitronNet` lives in `velocitron_netbase`.

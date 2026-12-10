# Bundled celpy

This directory is the canonical bundled celpy. Its imports point at `velocitron_cel`. Edit it here. The umbrella does not vendor a second copy.

This is the `celpy` package of [cel-python](https://github.com/cloud-custodian/cel-python) 0.5.0, by Capital One Services, LLC, under the Apache License 2.0 (`LICENSE` in this directory). velocitron bundles it so that installing velocitron does not need `google-re2` where that package has no wheel (ADR 0054).

Source: the PyPI sdist `cel_python-0.5.0.tar.gz` (sha256 `3eb0a619e8df0f338d0430cda01427a742e77e3c433a1c7c3ebd409cd804c45a`), directory `src/celpy`. Its files equal those of the PyPI wheel `cel_python-0.5.0-py3-none-any.whl`.

Taken: `__init__.py`, `adapter.py`, `celparser.py`, `celtypes.py`, `evaluation.py`, `cel.lark`. Left out: `__main__.py` (the `celpy` command line) and `c7nlib.py` (Cloud Custodian functions), which velocitron does not use and which need `jmespath` and `pyyaml`.

Changes, each marked at the top of the changed file:

- `__init__.py`, `adapter.py`, `evaluation.py`: imports of `celpy` point at `velocitron_cel._vendor.celpy`.
- `evaluation.py`: when `import re2` fails, `re2` is `velocitron_cel._re2_standin`, which is backed by Python's `re`.
- `celtypes.py`: ordering and equality compare `int`, `uint`, and `double` across those types, as the CEL spec requires. Past 2^53 the comparison converts the integer to double, matching the CEL conformance `*_lossy_double` cases. Map lookup finds a key by that same equality, so a double index can select an int or uint key. Arithmetic does not mix those types. `1.0 + 1`, `1u + 1`, `1 + 1u`, and the same pairs under `-`, `*`, `/`, and `%` are errors. Double division follows IEEE 754: `-1.0 / 0.0` is `-inf` and `0.0 / 0.0` is NaN. An ordering comparison with NaN is false. `-9223372036854775808 % -1` is an overflow error. `string(true)` is `true` and `string(false)` is `false`. `int(string)` accepts an optional sign and decimal digits, so `int(' 12')`, `int('0x10')`, and `int('1_000')` are errors. `double(string)` rejects surrounding space and underscores, so `double(' 1.5')` and `double('1_0')` are errors, while `double('inf')`, `double('NaN')`, and `double('1e400')` stay the IEEE values. A number does not repeat a string, list, or bytes value, and `2 * duration('1h')` is an error. `1 + (1/0)` stays a division by zero. The names `int` and `double` stay the types, so `type(x) == int` still holds.
- `evaluation.py`: the interpreter parses int literals, including hexadecimal, before that strict conversion, so `0xFF` is still 255 and `010` stays decimal 10. A double literal that overflows (`1e400`) is an error when the expression is evaluated. The conversion `double('1e400')` is unchanged.
- `cel.lark`: the literal `1.` is not a float. `1.0`, `1.e3`, `.5`, and `1e3` still are.
- `velocitron_cel/__init__.py` (`CelpyAdapter.eval`, not this directory's `adapter.py`): `json_to_cel` still raises `ValueError` for an integer outside int64, and `ValueError` or `TypeError` for any other context value it cannot convert, such as `bytes`. `CelpyAdapter` maps those to `CelEvalError`. The conversion runs on every field before the expression, so an unread huge integer fails the same way. The numeric table's contract for that row stays `true`, and the celpy waiver stays with it.

To update: replace these files with the new release's, apply the same changes, and update the version here and the dependencies in `packages/cel/python/pyproject.toml` (cel-python's own, less `jmespath` and `pyyaml`) and ADR 0054. The umbrella depends on this package; it does not carry the tree.

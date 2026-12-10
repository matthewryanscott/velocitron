"""Compile and evaluate a CEL expression.

``compile`` checks syntax. ``eval`` returns a Python value or raises
:class:`CelEvalError`. ``CelpyAdapter`` is the bundled celpy backend.
``CelExprAdapter`` and ``CelRustAdapter`` are optional extras, imported only
when a method runs. ``get_default_adapter`` picks Rust, then celpy.
``CelExprAdapter`` is not selected; pass it to use the C++ reference
binding (ADR 0066).

This package is the source of truth for the adapter, the result cache
(``CachingCelAdapter``), and ``slow_backend_hint``. It does not import
``velocitron``.
"""

from __future__ import annotations

import importlib.util
from typing import Any, Protocol, cast, runtime_checkable

from velocitron_cel._celpy import load_celpy, re2_standin_used

__all__ = [
    "CachingCelAdapter",
    "CelAdapter",
    "CelEvalError",
    "CelExprAdapter",
    "CelRustAdapter",
    "CelpyAdapter",
    "NO_CEL_WARNING_ENV",
    "get_default_adapter",
    "interpreter_machine",
    "load_celpy",
    "re2_standin_used",
    "rust_wheel_available",
    "slow_backend_hint",
]

# celpy is imported on first use, so a program on the Rust or C++ backend
# never imports it. celpy ships no type stubs, so the modules are typed Any;
# CelpyAdapter sets them.
celpy: Any = None
_ct: Any = None


class CelEvalError(Exception):
    """Raised by an adapter on a CEL runtime evaluation error.

    Normalizes the three backends' eval-error mechanisms to one
    raise-on-error contract: celpy's ``CELEvalError`` (raised);
    cel-expr-python's ``CelValue(type=ERROR)`` / ``CelValue(type=UNKNOWN)``
    (returned, not raised); and common-expression-language's native
    ``RuntimeError`` / ``TypeError`` / ``ArithmeticError`` (raised). Both
    eval-error and indeterminate result degrade to predicate-false in the
    engine: an indeterminate result does not enable a transition.

    References: spec/firing-semantics.md (D6).
    """


@runtime_checkable
class CelAdapter(Protocol):
    """Compile + eval surface for a CEL backend.

    ``compile`` validates syntax (free variables are deferred to eval).
    ``eval`` returns a Python primitive (``bool`` / ``int`` / ``float`` /
    ``str`` / ``None`` / ...), raising :class:`CelEvalError` on eval error so
    the engine's ``try/except`` is the sole error-handling barrier.
    """

    def compile(self, expr: str) -> Any:
        """Compile a CEL expression; raise on syntax error."""
        ...

    def eval(self, compiled: Any, data: dict[str, Any]) -> Any:
        """Evaluate ``compiled`` against ``data``.

        Returns a Python primitive, or raises :class:`CelEvalError` on eval
        error.
        """
        ...


def _celpy_to_native(value: Any) -> Any:
    """Unwrap a celpy celtypes scalar to its plain Python primitive.

    celpy returns results as celtypes wrappers (``BoolType``, ``IntType``,
    ...) which subclass the Python natives but fail identity checks —
    ``BoolType(True) is True`` is False, and ``BoolType`` is not a ``bool``
    subclass. Unwrap so ``result is True`` / ``isinstance(result, bool)``
    hold for the engine's ``bool(result)`` and for adapter tests. Containers
    are recursively unwrapped.
    """
    if isinstance(value, _ct.BoolType):
        return bool(value)
    if isinstance(value, (_ct.IntType, _ct.UintType)):
        return int(value)
    if isinstance(value, _ct.DoubleType):
        return float(value)
    if isinstance(value, _ct.StringType):
        return str(value)
    if isinstance(value, _ct.BytesType):
        return bytes(value)
    if isinstance(value, _ct.ListType):
        return [_celpy_to_native(v) for v in value]
    if isinstance(value, _ct.MapType):
        return {_celpy_to_native(k): _celpy_to_native(v) for k, v in value.items()}
    # celpy can also return PLAIN containers (a map literal evaluates to a
    # dict with celtypes keys/values), and it embeds per-entry eval errors
    # as CELEvalError VALUES instead of raising — surfaced by computed
    # produce fallbacks (ADR 0023), where a container is the expected result
    # rather than a boolean. Recurse and convert an embedded error to the
    # raise the adapter contract promises.
    if isinstance(value, celpy.CELEvalError):  # pyright: ignore[reportUnknownMemberType, reportPrivateImportUsage]
        raise CelEvalError(str(value))
    if isinstance(value, dict):
        mapping = cast("dict[Any, Any]", value)
        return {_celpy_to_native(k): _celpy_to_native(v) for k, v in mapping.items()}
    if isinstance(value, (list, tuple)):
        items = cast("list[Any] | tuple[Any, ...]", value)
        return [_celpy_to_native(v) for v in items]
    return value


class CelpyAdapter(CelAdapter):
    """Adapter over the ``celpy`` backend (default; ADR 0054 on its re2)."""

    def __init__(self) -> None:
        global celpy, _ct
        celpy = load_celpy()
        _ct = celpy.celtypes
        self._env: Any = celpy.Environment()

    def compile(self, expr: str) -> Any:
        # celpy.Environment().compile raises CELParseError on syntax error;
        # let it propagate (the parser's broad `except Exception` catches it).
        ast = self._env.compile(expr)  # pyright: ignore[reportUnknownMemberType]
        return self._env.program(ast)  # pyright: ignore[reportUnknownMemberType]

    def eval(self, compiled: Any, data: dict[str, Any]) -> Any:
        # celpy needs celtypes values in the activation: a plain Python dict
        # supports no CEL field selection ("does not support field selection"),
        # so nested access like `token.account` — required by correlated
        # inhibit activations (`{token, binding}`, ADR 0017), the timer's
        # `{clock, bind}` environment (ADR 0018), and predicates over nested
        # token data — fails without json_to_cel conversion. The C++ and Rust
        # backends handle plain nested dicts natively. Top-level scalars are
        # unaffected (json_to_cel is identity-equivalent there). Conversion is
        # per-key so the activation itself stays a plain str-keyed dict.
        # json_to_cel runs on every field before the expression, including
        # one the expression does not read. ValueError and TypeError from
        # that conversion, such as an integer outside int64 or bytes in
        # the context, are CelEvalError here.
        try:
            activation = {
                k: celpy.json_to_cel(v)  # pyright: ignore[reportUnknownMemberType, reportPrivateImportUsage]
                for k, v in data.items()
            }
        except (TypeError, ValueError) as exc:
            raise CelEvalError(str(exc)) from exc
        try:
            result = compiled.evaluate(activation)  # pyright: ignore[reportUnknownMemberType]
        except celpy.CELEvalError as exc:  # pyright: ignore[reportUnknownMemberType, reportPrivateImportUsage]
            raise CelEvalError(str(exc)) from exc
        return _celpy_to_native(result)


def _cel_expr_to_native(value: Any) -> Any:
    """Unwrap a cel-expr-python container result to plain Python values.

    ``CelValue.value()`` returns container ENTRIES as ``_CelMapItemAccessor``
    wrappers whose ``plain_value()`` yields the fully-native value — surfaced
    by computed produce fallbacks (ADR 0023), where a map is the expected
    result rather than a boolean. Scalars pass through untouched.
    """
    plain = getattr(value, "plain_value", None)
    if callable(plain):
        return plain()  # pyright: ignore[reportUnknownVariableType]
    if isinstance(value, dict):
        return {
            _cel_expr_to_native(k): _cel_expr_to_native(v)
            for k, v in value.items()  # pyright: ignore[reportUnknownVariableType]
        }
    if isinstance(value, (list, tuple)):
        return [_cel_expr_to_native(v) for v in value]  # pyright: ignore[reportUnknownVariableType]
    return value


class CelExprAdapter(CelAdapter):
    """Adapter over ``cel-expr-python`` (the official C++ CEL binding).

    A compatibility and conformance reference (ADR 0066).
    ``get_default_adapter`` returns Rust or celpy. Pass an instance of this
    class to select the C++ binding.

    The C++ binding is imported lazily inside ``compile`` / ``eval`` so the
    adapter constructs (and ``velocitron_cel`` imports) successfully without
    the optional extra installed. Methods raise ``ImportError`` only when
    actually invoked without the backend present.
    """

    def compile(self, expr: str) -> Any:
        import cel_expr_python.cel as cel  # pyright: ignore[reportMissingImports]

        env = cel.NewEnv()  # pyright: ignore[reportUnknownMemberType]
        # disable_check defers variable/type checking to runtime, matching
        # celpy (compile validates syntax only); without it, free-variable
        # expressions raise "undeclared reference" at compile time.
        return env.compile(expr, disable_check=True)  # pyright: ignore[reportUnknownMemberType]

    def eval(self, compiled: Any, data: dict[str, Any]) -> Any:
        import cel_expr_python.cel as cel  # pyright: ignore[reportMissingImports]

        result = compiled.eval(data=data)  # pyright: ignore[reportUnknownMemberType]
        # cel-expr-python returns CelValue(type=ERROR) on eval error rather
        # than raising; bool(CelValue) is always True, so .value() is required
        # for the primitive. UNKNOWN (indeterminate) degrades to error too —
        # indeterminate ⇒ do not enable a transition.
        # D6: spec/firing-semantics.md.
        if result.type() in (cel.Type.ERROR, cel.Type.UNKNOWN):  # pyright: ignore[reportUnknownMemberType]
            raise CelEvalError(f"CEL evaluation error: {result.value()!r}")
        return _cel_expr_to_native(result.value())  # pyright: ignore[reportUnknownMemberType]


class CelRustAdapter(CelAdapter):
    """Adapter over ``common-expression-language`` (the Rust ``cel-interpreter``
    binding).

    The Rust backend is imported lazily inside ``compile`` / ``eval`` so the
    adapter constructs (and ``velocitron_cel`` imports) successfully without
    the optional extra installed. Methods raise ``ImportError`` only when
    actually invoked without the backend present. It is the simplest of the
    three adapters: free-variable compile needs no flag (unlike
    ``CelExprAdapter``'s ``disable_check=True``), and results are native
    Python primitives needing no unwrapping (unlike
    ``CelpyAdapter._celpy_to_native`` and ``CelExprAdapter``'s ``.value()``).

    ``==``, ``!=``, ``in``, and indexing are rewritten (``_rust_equality``).
    0.10.0 already compares scalars, list elements, and map values on one
    number line. Map keys do not: a double is not a key, and ``int`` and
    ``uint`` keys stay distinct in the crate.
    """

    def compile(self, expr: str) -> Any:
        # common-expression-language's cel.compile raises ValueError on
        # syntax error — let it propagate (the parser's broad
        # `except Exception` catches it). Free-variable compile needs no
        # flag: variable resolution is deferred to eval by default.
        import cel  # pyright: ignore[reportMissingImports]

        from velocitron_cel._rust_equality import rewrite

        return cel.compile(rewrite(expr))  # pyright: ignore[reportUnknownMemberType]

    def eval(self, compiled: Any, data: dict[str, Any]) -> Any:
        # common-expression-language raises native Python exceptions on eval
        # error (no return-value ERROR/UNKNOWN state): RuntimeError for
        # undefined variable/missing field, TypeError for no-such-overload
        # (type mismatch), ZeroDivisionError (a subclass of ArithmeticError)
        # for divide-by-zero. Wrap the precise observed eval-error set in
        # CelEvalError; results are already native primitives, so no
        # unwrapping helper is needed. ValueError is the compile-error type,
        # deliberately not caught here. The helpers' failures surface as
        # RuntimeError as well.

        from velocitron_cel._rust_equality import evaluation_context

        try:
            return compiled.execute(evaluation_context(data))  # pyright: ignore[reportUnknownMemberType]
        except (RuntimeError, TypeError, ArithmeticError) as exc:
            raise CelEvalError(str(exc)) from exc


def get_default_adapter() -> CelAdapter:
    """Auto-detect the installed production backend.

    Preference order: Rust (``common-expression-language``), then bundled
    celpy. The C++ binding stays out of this order (ADR 0066). Pass
    ``CelExprAdapter()`` to use that reference backend.
    """

    if importlib.util.find_spec("cel") is not None:
        return CelRustAdapter()
    return CelpyAdapter()


from .defaults import (  # noqa: E402
    NO_CEL_WARNING_ENV,
    CachingCelAdapter,
    interpreter_machine,
    rust_wheel_available,
    slow_backend_hint,
)

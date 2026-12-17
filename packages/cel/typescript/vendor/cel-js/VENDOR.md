# @marcbachmann/cel-js 8.0.0

Source: [npm tarball](https://registry.npmjs.org/@marcbachmann/cel-js/-/cel-js-8.0.0.tgz).
Marc Bachmann released this library under the [MIT license](LICENSE).

Tarball integrity (npm SRI):

```text
sha512-oaTrAziGr3zDLFiMt/yLU3nZuRMawyWQB5X1a0I7s9eGy3JYzX9l8ZXXHyMd64nzbeVFZTewuUShwsZQdK6UCA==
```

The import contains `package/lib/` and `package/LICENSE` without the `package/` prefix.
The adapter imports the JavaScript files directly. Node and Deno use the same files.

## Local changes

[Issue #78](https://github.com/matthewryanscott/velocitron/issues/78) lists the conformance rows for each patch.
We edit the library in place. No install script applies patches.

- Point Deno at the bundled declarations with `@ts-self-types` directives.
- Parse map types in operator signatures and preserve key types for mixed numeric comparisons.
- Require string keys for JSON object access.
- Reject an empty string in `int()`.
- Report overflow for `-9223372036854775808 % -1`.

For an update, verify the tarball against the registry integrity value. Import the new `lib/` and `LICENSE` unchanged first.
Reapply only the changes that the adapter and numeric conformance tests still require.

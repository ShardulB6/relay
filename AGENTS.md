# Repository instructions

Relay has not launched yet. Target the current code, storage schemas, APIs, and supported
runtime versions directly. Breaking changes are acceptable during this phase.

- Do not add or retain backward compatibility layers, legacy aliases, old-format readers,
  migration code, data backfills, or fallbacks for unsupported runtime versions unless the
  user explicitly requests them.
- When changing a contract or stored format, update its producers, consumers, tests, and
  documentation together. Development data can be reset instead of migrated.
- Use defaults to initialize new data, not to fill missing fields in older stored records.
- Keep validation, error handling, and recovery needed by current features.

Validate changes with `pnpm check`, `pnpm test`, and `pnpm build`.


## Testing Rules
- Test observable behavior and real bug paths, not internal implementation details.
- Every test must be able to fail if a key condition is flipped or the function returns the wrong value. If it would still pass, delete it.
- Do not write tests that only verify mocks were called with the arguments passed in.
- Do not use weak assertions (`toBeDefined`, `not.toThrow`) as the main check.
- Do not test behavior already guaranteed by the typechecker or framework.
- Prefer one high-signal test per logical branch over many near-duplicate edge-case tests.
- For critical logic, verify new tests by temporarily breaking the target condition, running the test to confirm it fails, and then reverting the break.

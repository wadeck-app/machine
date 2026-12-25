# thinkcentre allows for the distribute real run (PARKED: needs the admin passphrase, ask only when the user is back)

OBSOLETE (2026-12-25): `distribute note add|list` was removed, the two `note` entries below are void. Only the `message-rights --list` entry still applies.

Today thinkcentre admits only `machine --version` and `machine cli update`. Two entries make `distribute` checkable there (shell `sh`, read and demo write only):

```
machine admin allow thinkcentre --shell sh -- machine distribute note list
machine admin allow thinkcentre --shell sh -- machine distribute note add <text:...>
machine admin allow thinkcentre --shell sh -- machine admin message-rights --list
```

- `note add` takes free text: an exact string per note is allowed instead (e.g. `machine distribute note add from-thinkcentre`), a typed template for free text does not exist (UNVERIFIED: check the template types in `machine admin allow --help`).
- No batch CLI verb exists (`machine admin batch-allow` is refused as unknown); the page `Allow` flow (MACH-31) is the batch route. Three signatures with the CLI, one with the page.
- Undo: `machine admin allow thinkcentre --remove --index <n>`.

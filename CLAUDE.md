# Context rules for this repo

1. Read `progress.md` FIRST. Nothing else.
2. Then read ONLY the active phase file named in CURRENT STATE, plus the files it lists.
3. **Never read the whole repo.** Never `cat` a large file in full — use `grep` or line ranges.
4. Work on the single NEXT ACTION in `progress.md` unless told otherwise.
5. Background only if needed: `docs/architecture.md` (how modules connect), `docs/decisions.md` (why X over Y).
6. Keep command/test output short — pipe through `head`/`tail`.
7. On "wrap up": update CURRENT STATE in `progress.md` and the active phase file. No code in those files.

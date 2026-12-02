# Agent Prompt: Annotate or Generate a `seqwalk` Sequence Diagram

Copy and paste the prompt below into OpenCode, Claude Code, Cursor, or any coding agent running inside your target repository.

---

```text
Create (or annotate) a Mermaid `sequenceDiagram` for `seqwalk` based on this repository and the current branch / PR diff (against `<BASE_BRANCH>`, e.g. `main`).

Inputs (provide whichever apply):
- Target flow / PR: <describe feature, PR number, or paste an existing Mermaid sequenceDiagram>
- Output file: <e.g. docs/sequences/<name>.mmd or ./seqwalk-pr.mmd>

Rules for valid `seqwalk` annotations:
1. Output valid Mermaid `sequenceDiagram` syntax (actors/participants, `->>` for requests/calls, `-->>` for responses/returns, `alt`/`else`/`end` for branching, `opt`/`end` for optional steps, `loop`/`end` for loops, `Note over/left of/right of`).
2. Attach code links using standard Mermaid comments right ABOVE the target line:
   - Prefer drift-resilient symbol/key anchors: `%% @code <repo-relative-path>#<symbol_or_key> (<short-label>)`
   - Or exact verified line ranges when no clean anchor exists: `%% @code <repo-relative-path>:<start>-<end> (<short-label>)`
   - Quote paths containing spaces: `%% @code "path with spaces/file.ts":10-24`
3. Attach `%% @code` comments to:
   - Participants/actors (their primary file or entry point)
   - Every message arrow (use 2 consecutive `%% @code` lines when an arrow crosses files: caller first, callee second)
   - Every `alt` / `else` / `opt` line (pointing to the guard/condition code so reviewers can inspect branch logic before choosing)
4. Do NOT manually add `%% @diff` tags — `seqwalk` computes live `git diff` status automatically from the linked code spans.
5. Verify EVERY file path, line number, and `#anchor` string actually exists in the current working tree before writing the output. Never guess line numbers or link `.env`/secret files.
6. Capture the full end-to-end flow (triggers, guards, unchanged steps, and downstream calls), not only the modified diff lines — `seqwalk` will highlight which steps intersect the PR diff.
7. Save the `.mmd` file and print the launch command:
   seqwalk --repo . --base <BASE_BRANCH> --diagram <output-file> --open
```

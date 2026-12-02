---
name: seqwalk
description: Generate or annotate an interactive Mermaid sequenceDiagram linked to live repo code and PR diffs, then launch seqwalk for an interactive walkthrough. Use when the user asks to walk through a PR, trace a codebase flow as a sequence diagram, or annotate a Mermaid diagram with live code links.
---

# seqwalk — Interactive Code & PR Sequence Walkthrough

Use this skill when the user wants to understand a codebase flow, review a PR interactively, or link an existing Mermaid `sequenceDiagram` to live repository code.

## Workflow

1. **Identify repo, base ref, and scope**
   - Confirm the target repository (default: current working directory).
   - If reviewing a PR (number/URL provided), check the current branch and PR base ref (e.g. `gh pr view <num> --json baseRefName,headRefName,files` or `git diff <base>...HEAD --stat`). Do not switch branches without asking if the working tree has uncommitted changes.
   - If the user provided an existing Mermaid `sequenceDiagram`, preserve its structure and actors unless the PR adds/removes steps (note any updates clearly).

2. **Trace the end-to-end execution flow**
   - Read the actual source files involved — include **both** unchanged context (entry triggers, guards, downstream calls) and the PR's changed code so the reviewer sees the full story.
   - Identify key `alt` / `else` / `opt` decision guards so the reviewer can interactively explore every branch.

3. **Draft the `sequenceDiagram` with verified `%% @code` annotations**
   - Follow standard Mermaid `sequenceDiagram` syntax:
     - Solid arrows (`->>`) for requests/calls; dashed arrows (`-->>`) for responses/returns.
     - `alt <condition>` / `else <condition>` / `end` for mutually exclusive paths; `opt <condition>` / `end` for optional steps; `loop <label>` / `end` for retries/loops.
   - Place `%% @code` comments immediately **above** the target element (participant, message arrow, `alt`, `else`, `opt`, or `Note`):
     - Prefer `#anchor` (function name, YAML key, class, Terraform resource name) over raw line numbers whenever a clear unique symbol exists:
       `%% @code path/to/file.yml#deploy_preview (guard)`
     - Use exact line ranges when pointing to inline logic without a named symbol:
       `%% @code src/checkout.ts:42-58 (caller)`
     - For cross-file arrows, stack two `%% @code` lines (caller first, callee second).
     - Quote paths with spaces: `%% @code "dir name/file.ts":10-20`.
   - Do **not** add `%% @diff` hints when running against a live git repo — `seqwalk` computes `added` / `modified` / `removed` badges automatically from live `git diff`.

4. **Verify every `@code` link before writing**
   - Check that every referenced file exists in the repo, is not a sensitive file (never link `.env`, keys, credentials), and every line range or `#anchor` matches real code in the working tree.

5. **Write the `.mmd` file and launch `seqwalk`**
   - Save the diagram where the user requested (or to a clean local file such as `docs/sequences/<slug>.mmd` if they want it committed, or `./.seqwalk-<slug>.mmd` for an ephemeral PR review).
   - Launch `seqwalk` (or print the exact command if the user prefers to run it themselves):
     ```bash
     seqwalk --repo <repo-path> --base <base-ref> --diagram <mmd-path> --open
     ```
     *(If `seqwalk` is not installed globally, invoke `node <path-to-seqwalk>/server.js` with the same flags.)*
   - Briefly mention any PR-changed files that were outside the sequence flow so nothing gets missed in review.

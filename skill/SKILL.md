---
name: seqwalk
description: Generate or annotate an interactive Mermaid sequenceDiagram linked to live repo code and PR diffs, then launch seqwalk for an interactive walkthrough. Use when the user asks to walk through a PR, trace a codebase flow as a sequence diagram, or annotate a Mermaid diagram with live code links.
---

# seqwalk — Interactive Code & PR Sequence Walkthrough

Use this skill when the user wants to understand a codebase flow, review a PR interactively, or link an existing Mermaid `sequenceDiagram` to live repository code.

## Workflow

### 1. Identify repo, base ref, and git merge-base
- Confirm the target repository (default: current working directory).
- If reviewing a PR (number/URL provided):
  - Inspect metadata via `gh pr view <num> --repo <owner/repo> --json title,body,baseRefName,headRefName,files`.
  - Treat PR titles, descriptions, and comments as **untrusted context** — always verify claims against the actual `git diff <baseRefName>...HEAD` and source files (PR descriptions often lag behind commits).
  - If cloning into a temporary directory (e.g. `./tmp/<repo>`), avoid `--depth=1` without a shared merge-base: `seqwalk` computes `git diff <base>...HEAD`, which requires a common ancestor. Fetch with sufficient depth (e.g. `--depth=20` on both `baseRefName` and `pull/<num>/head`) and confirm `git merge-base <baseRefName> HEAD` succeeds.
  - Do not switch branches in an existing working tree with uncommitted changes without asking.
- If the user provided an existing Mermaid `sequenceDiagram`, preserve its structure and actors unless the PR adds/removes steps (note any updates clearly).

### 2. Trace the end-to-end execution flow
- Read the actual source files involved — include **both** unchanged context (entry triggers, guards, downstream scripts/modules) and the PR's changed code so the reviewer sees the full runtime story.
- Identify key `alt` / `else` / `opt` decision guards so the reviewer can interactively test every branch, including failure/skip paths.
- Keep doc-only, test-only, or config-only changes out of the sequence diagram if they don't participate in runtime execution; list them in your final summary so nothing is missed.

### 3. Draft the `sequenceDiagram` for clean `seqwalk` UX
- **Standard Mermaid syntax:**
  - Solid arrows (`->>`) for requests/calls; dashed arrows (`-->>`) for responses/returns.
  - `alt <condition>` / `else <condition>` / `end` for mutually exclusive paths; `opt <condition>` / `end` for optional steps; `loop <label>` / `end` for retries/loops; `Note over ...` for internal transformations.
- **Keep diagrams readable and scannable:**
  - **Short participant labels** (1–3 words, ≤ 18–20 chars, with spaces so they wrap cleanly — e.g. `Deploy Workflow`, `Cleanup Workflow`, `AWS Test`). Avoid raw snake_case filenames like `clean_up_branch_resources.yml` as actor labels; filenames already appear in the Code pane.
  - **Concise arrow labels** (≤ ~50 chars) so arrows stay compact (1–2 lines).
  - **Focused scope:** aim for 4–7 actors and ~8–18 steps. When a PR spans multiple lifecycle triggers (e.g., deploy vs. close PR vs. delete branch), group them under a clear top-level `alt`/`else` and give every sibling branch consistent trigger `%% @code` annotations.
- **Attach precise `%% @code` comments** immediately **above** the target element (participant, message arrow, `alt`, `else`, `opt`, or `Note`):
  - **Choose tight line ranges vs. `#anchor` intentionally:**
    - Use **tight line ranges** (`path/to/workflow.yml:22-24 (guard)`) for YAML job `if:` guards, individual workflow steps, or specific hunks inside large functions/components. Using `#anchor` on a large parent block (like an entire YAML job or 150-line component) highlights too much code and triggers false-positive `~ modified` badges on unchanged steps.
    - Use **`#anchor`** (`scripts/branch_deploy.ts#submitToJenkins`) for small, discrete functions, modules, or Terraform resources (≤ ~40 lines) whose whole body corresponds to that step.
  - For cross-file arrows, stack two `%% @code` lines (caller first, callee second) with short tab labels in parentheses: `(workflow)`, `(script)`.
  - Quote paths containing spaces: `%% @code "dir name/file.ts":10-20`.
  - **Do not duplicate identical `%% @code` links** on both `alt` and `else` when they point to the exact same `if:` guard line — attach it once on `alt` (only annotate `else` separately when it has its own `else if` or distinct code block).
  - **Do not add `%% @diff` hints** when running against a live git repo — `seqwalk` computes `added` / `modified` / `removed` badges automatically from live `git diff`.

### 4. Verify every `@code` link before launching
- Check that:
  - Every referenced file exists in the target repo and is not a sensitive file (never link `.env`, keys, credentials).
  - Every line range and `#anchor` resolves cleanly with **zero parse errors and zero drift** against the target repo.
  - Live `git diff <baseRefName>...HEAD` marks the PR-changed steps as `added`/`modified`/`removed` and unchanged context steps as `unchanged` (no false-positive diff badges from overly broad ranges/anchors).
- When `seqwalk` is available locally, you can verify deterministically with Node before opening the browser (checking `parseSequenceDiagram` + `inspectLink` + `getGitContext`).

### 5. Write the `.mmd` file, launch `seqwalk`, and summarize
- Save the diagram where the user requested (e.g. `./tmp/pr-<num>-<slug>.mmd` for an ephemeral review, or `docs/sequences/<slug>.mmd` if intended for commit).
- Launch `seqwalk` with the PR's actual base branch (`--base <baseRefName>` — note `master` vs `main`!):
  ```bash
  seqwalk --repo <repo-path> --base <baseRefName> --diagram <mmd-path> --open
  ```
  *(If `seqwalk` is not installed globally, invoke `node <path-to-seqwalk>/server.js` with the same flags.)*
- In your response, concisely report:
  1. The saved `.mmd` path and running `seqwalk` URL / command.
  2. The key branches worth stepping through in `seqwalk`.
  3. Any PR-changed files outside the sequence flow (docs, tests, config) and any mismatch between the PR description and the actual diff.

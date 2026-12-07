# seqwalk

**Step through agent-generated Mermaid sequence diagrams — backed by your live code and `git diff`.**

Zero runtime dependencies · Local-only (`127.0.0.1`) · Node.js `>= 18` · MIT

![seqwalk walkthrough demo](./docs/demo.gif)

*Walking `examples/player-architecture.mmd` against `seqwalk`'s own codebase: stepping through `alt` branches (unchosen branches collapse cleanly), synced Logic Tree, live File & `git diff` inspection, and Dark / Light themes.*

---

## Why `seqwalk`?

Coding agents made writing code an order of magnitude faster. **Reviewing it didn't get any easier.**

A 500-line pull request touches a dozen files across workflows, handlers, guards, and infrastructure. GitHub's flat, alphabetical diff forces you to mentally reassemble execution order, branch conditions, and cross-file handoffs from scratch.

Having your coding agent generate a Mermaid `sequenceDiagram` is a great start — until you run into two real problems:

1. **Static diagrams turn into walls of arrows.** Once a flow has nested `alt` / `else` / `opt` branches, your eyes bounce across the canvas trying to keep track of which path is active and which edge cases you actually checked.
2. **Unlinked diagrams create a trust gap.** A diagram detached from source code can quietly simplify a condition, skip a side effect, or drift out of date. You still end up alt-tabbing back to the raw diff to verify every claim.

**`seqwalk` bridges the gap between architectural understanding and line-level code review:**

- **Walk the flow, don't skim it.** Step forward one message at a time (`Space` / `→`). At every `alt` or `opt` guard, inspect the condition code and *choose* which branch to trace (`1`–`9`), then backtrack to explore the other paths.
- **See what the PR actually changed — in execution order.** `seqwalk` runs `git diff` locally against your base branch and badges every actor, arrow, and branch whose linked code was added (`+`), modified (`~`), or removed (`−`).
- **Verify every arrow without leaving the diagram.** Standard Mermaid `%% @code` comments tie each step to real files, line ranges, or symbol anchors. The right sidebar stays synced to the active step with a **File / Diff** toggle, expandable context, and one-click `VS Code ↗` deep links.
- **Keep track of coverage with the Logic Tree.** Switch between **Logic Tree** and **Code** (`C`) to see the exact execution path you've stepped through and which branches remain unexplored.
- **Zero lock-in.** Annotations live in standard Mermaid `%%` comments, so your `.mmd` files still render cleanly on GitHub, VS Code, Notion, and Mermaid Live.

---

## The Agent-Assisted Review Workflow

`seqwalk` is built around a simple loop: **let your agent map the flow, then use `seqwalk` to audit it interactively.**

1. **Check out the PR locally:**
   ```bash
   gh pr checkout 42
   ```
2. **Have your coding agent trace the flow and annotate a `.mmd` file** (using [`AGENT_PROMPT.md`](./AGENT_PROMPT.md) or the included OpenCode skill [`skill/SKILL.md`](./skill/SKILL.md)):
   - Include both unchanged context (entry triggers, guards, downstream calls) and the PR's changes.
   - Attach `%% @code` anchors to actors, arrows, and branch guards.
3. **Walk the diagram and diff together:**
   ```bash
   seqwalk --base main --diagram ./walkthrough.mmd --open
   ```

Instead of reading 14 files in alphabetical order hoping to spot a broken guard, you step through the real runtime sequence, inspect each branch condition's live diff, and verify the agent's mental model against the actual code.

---

## Quick Start

### Install globally

```bash
git clone https://github.com/evancetesha/seqwalk.git
cd seqwalk
npm install -g .
```

Or run directly with no install:

```bash
node server.js --repo /path/to/repo --base main --open
```

> **Standalone offline mode:** Open `index.html` directly in any browser (no Node.js required) to step through diagrams and the Logic Tree without a live repo connection.

### Try it on `seqwalk` itself

```bash
cd seqwalk
seqwalk --repo . --open
```

This auto-loads [`examples/player-architecture.mmd`](./examples/player-architecture.mmd), whose `%% @code` anchors link directly into `seqwalk`'s own source files.

### Run against any local git repository

```bash
cd /path/to/your-repo
seqwalk --base main --open
```

- Any `sequenceDiagram` `*.mmd` files in the repo are auto-discovered under **Repo Diagrams** in the top-left dropdown.
- To load a specific diagram (inside the repo or anywhere on disk):
  ```bash
  seqwalk --base main --diagram ./path/to/walkthrough.mmd --open
  ```

---

## Using with Coding Agents

### OpenCode Skill (drop-in)

Install the bundled skill once:

```bash
mkdir -p ~/.config/opencode/skills/seqwalk
cp skill/SKILL.md ~/.config/opencode/skills/seqwalk/SKILL.md
```

Then in any repository, ask OpenCode:

> *"Use seqwalk to walk me through PR #42."*
> *"Trace the checkout webhook flow with seqwalk."*

### Claude Code / Cursor / Any Other Agent

Copy the prompt template in [`AGENT_PROMPT.md`](./AGENT_PROMPT.md) into your agent session. It instructs the agent to verify every path and `#anchor` against your working tree before writing the `.mmd` file.

---

## Code Link Syntax (`%% @code`)

Links use standard Mermaid comments placed immediately **above** the target `participant`/`actor`, message arrow, `alt`/`else` branch, `opt`, `loop`, or `Note`.

```mermaid
sequenceDiagram
    actor Dev
    %% @code .github/workflows/deploy_branch.yml
    participant WF as deploy_branch
    participant J as Jenkins

    %% @code .github/workflows/deploy_branch.yml:1-12
    Dev->>WF: pull_request event

    %% @code .github/workflows/deploy_branch.yml#deploy_preview (guard)
    alt PR open and has branch_env
        %% @code .github/workflows/deploy_branch.yml:22-35 (workflow)
        %% @code jenkins/deploy.groovy#deployPreview (jenkins)
        WF->>J: deploy preview
    else PR closed or no branch_env
        %% @code .github/workflows/deploy_branch.yml#skip_notice
        WF-->>Dev: job skipped
    end
```

Supported forms:

| Syntax | Behavior |
| :--- | :--- |
| `%% @code path/to/file.ts#symbolName` | **Recommended.** Resolves symbol/YAML key/brace block dynamically — resilient to line shifts. |
| `%% @code path/to/file.ts:12-28` | Exact line range. |
| `%% @code path/to/file.ts:12` | Single line. |
| `%% @code "path with spaces/file.ts":10-20 (label)` | Quoted path + custom tab label in the Code pane. |
| Multiple consecutive `%% @code` lines | Attaches multiple files/locations to one arrow (e.g. caller + callee), shown as tabs. |
| `%% @diff added\|modified\|removed` | Optional offline hint. Automatically overridden by live `git diff` when connected. |

---

## Keyboard Shortcuts

| Key | Action |
| :--- | :--- |
| `Space` / `→` | Start / Next step |
| `←` | Previous step |
| `1` – `9` | Choose an `alt` / `opt` branch |
| `C` | Toggle right sidebar (**Logic Tree** / **Code**) |
| `F` | Toggle **Focus** mode (dims inactive steps) |
| `T` | Toggle **Dark** / **Light** theme |
| `R` / `Home` | Reset sequence |
| `Esc` | Close **Source** editor drawer |
| `⌘/Ctrl + Enter` | Render diagram while editing Source |

---

## CLI Reference

```text
Usage: seqwalk [options]

  -r, --repo <path>      Target repository directory (default: current directory)
  -b, --base <git-ref>   Git base ref for live diff (default: auto main/master/HEAD)
  -d, --diagram <file>   Pre-load a specific .mmd diagram (in-repo or external path)
      --diagrams <dir>   Subdirectory inside repo to scan for *.mmd files
  -p, --port <num>       Local port on 127.0.0.1 (default: 4173, auto-increments if busy)
  -o, --open             Open browser automatically
  -v, --version          Print version
  -h, --help             Show help
```

---

## Security & Privacy

`seqwalk` runs entirely on your machine with no telemetry, no cloud backend, and zero third-party packages:

- **Localhost only:** binds strictly to `127.0.0.1`.
- **Read-only bridge:** serves read-only file slices and `git diff` output; never modifies your repo or executes shell strings from user input.
- **Strict containment:** every requested path is canonicalized with `fs.realpathSync` to reject `..` traversal and symlinks escaping the target repository.
- **Sensitive file denylist:** `.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa*`, `.npmrc`, `credentials*`, `secrets.*`, and `.git/*` are blocked with `403`.
- **Static allowlist:** the HTTP server only serves `seqwalk`'s explicit UI assets.

---

## Development & Tests

```bash
npm test
```

Runs the full parser, traversal engine, diff priority, layout, security, and HTTP bridge test suite using Node's built-in test runner (`node --test`).

## License

[MIT](./LICENSE)

# seqwalk

**Step through agent-generated Mermaid sequence diagrams — backed by live code and `git diff`.**

Zero runtime dependencies · Local-only (`127.0.0.1`) · Node.js `>= 18` · MIT

![seqwalk walkthrough demo](./docs/demo.gif)

*`examples/player-architecture.mmd` running against `seqwalk` itself — step-through branching, Logic Tree, live File/Diff view, and Dark/Light themes.*

## Why `seqwalk`?

Coding agents make it easy to ship a 500-line PR across a dozen files, but reviewing alphabetical file diffs forces you to rebuild execution order in your head. Static Mermaid diagrams help, yet nested `alt`/`opt` blocks quickly turn into walls of arrows — and unlinked diagrams can quietly diverge from the real code.

`seqwalk` turns standard Mermaid `sequenceDiagram` files into interactive, code-backed walkthroughs:

- **Step & branch interactively:** Follow one call at a time (`Space` / `→`), pick `alt`/`opt` branches (`1`–`9`), and collapse unchosen paths automatically in Focus mode.
- **Live `git diff` in execution order:** Badges every actor, arrow, and branch guard whose linked code was added (`+`), modified (`~`), or removed (`−`).
- **Synced File & Diff pane:** Press `C` to flip between the **Logic Tree** and live **Code** (`File` / `Diff` toggle + `VS Code ↗` deep links).
- **100% standard Mermaid:** Links live in `%% @code` comments, so `.mmd` files still render normally on GitHub, VS Code, and Mermaid Live.

## Quick Start

```bash
git clone https://github.com/evancetesha/seqwalk.git
cd seqwalk
npm install -g .

# Try it on seqwalk itself (auto-loads examples/player-architecture.mmd)
seqwalk --repo . --open
```

> **No install:** `node server.js --repo /path/to/repo --base main --open` · **Offline mode:** open `index.html` directly in any browser.

## Agent-Assisted PR Review

1. Check out the PR branch locally (`gh pr checkout 42`).
2. Ask your coding agent to trace the flow and generate a `%% @code`-annotated `.mmd` file:
   - **OpenCode:** install the bundled skill once:
     ```bash
     mkdir -p ~/.config/opencode/skills/seqwalk
     cp skill/SKILL.md ~/.config/opencode/skills/seqwalk/SKILL.md
     ```
     Then ask: *"Use seqwalk to walk me through PR #42."*
   - **Claude Code / Cursor / others:** paste [`AGENT_PROMPT.md`](./AGENT_PROMPT.md) into your session.
3. Launch `seqwalk` against the PR's base branch:
   ```bash
   seqwalk --base main --diagram ./walkthrough.mmd --open
   ```

## `%% @code` Syntax

Place comments directly **above** any `participant`, `actor`, arrow, `alt`/`else`, `opt`, `loop`, or `Note`:

```mermaid
sequenceDiagram
    actor Dev
    %% @code .github/workflows/deploy.yml:1-24
    participant WF as Deploy Workflow
    participant J as Jenkins

    %% @code .github/workflows/deploy.yml:22-24 (guard)
    alt PR open with branch_env
        %% @code .github/workflows/deploy.yml:30-42 (workflow)
        %% @code scripts/deploy.ts#submitToJenkins (script)
        WF->>J: trigger preview deploy
    else PR closed or no label
        WF-->>Dev: job skipped
    end
```

- `path/file.ts#symbol` — resolve a focused function/resource anchor (resilient to line shifts)
- `path/file.ts:12-28` or `:12` — exact line range (best for YAML guards and specific hunks)
- `"path with spaces/file.ts":10-20 (label)` — quoted path + custom tab label
- Stack multiple `%% @code` lines on one arrow to show caller + callee tabs

## Shortcuts & CLI

**Keys:** `Space` / `→` Next · `←` Prev · `1`–`9` Pick branch · `C` Logic Tree / Code · `F` Focus mode · `T` Dark / Light · `R` Reset · `Esc` Close Source · `⌘/Ctrl+Enter` Render

```text
seqwalk [options]
  -r, --repo <path>      Target repository directory (default: .)
  -b, --base <git-ref>   Git base ref for live diff (default: auto main/master/HEAD)
  -d, --diagram <file>   Pre-load a .mmd file (in-repo or external)
      --diagrams <dir>   Subdirectory to scan for *.mmd files
  -p, --port <num>       Local port on 127.0.0.1 (default: 4173, auto-increments)
  -o, --open             Open browser automatically
  -v, --version          Print version
```

## Security, Tests & License

- **Local & read-only:** binds strictly to `127.0.0.1`, canonicalizes paths with `fs.realpathSync`, serves only allowlisted UI assets, and blocks sensitive files (`.env*`, `*.key`, `*.pem`, `id_rsa*`, `.npmrc`, `credentials*`, `.git/*`) with `403`.
- **Tests:** `npm test` (Node built-in test runner, zero dependencies).
- **Roadmap:** See [ROADMAP.md](./ROADMAP.md) for planned improvements.
- **License:** [MIT](./LICENSE)

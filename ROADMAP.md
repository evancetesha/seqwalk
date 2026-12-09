# Roadmap

Small, practical improvements under consideration for `seqwalk` (staying zero-dependency and local-first).

## Near-Term

- **CLI diagram check (`seqwalk --check <file.mmd>`):** Validate syntax, file existence, anchor resolution, and drift from the terminal with a non-zero exit code — useful for coding agents and CI checks before launching the UI.
- **Live file watching:** Auto-reload the diagram and refresh `git diff` badges when the `.mmd` file or working tree changes on disk.
- **PR file coverage panel:** Surface PR-changed files that aren't referenced by any `%% @code` link in the diagram so reviewers see what still needs manual inspection.
- **Zoom & fit-to-width controls:** Quick `+` / `−` / `Fit` controls for wide diagrams with many participants.

## Exploring Later

- **Additional Mermaid constructs:** Support `par` / `and`, `critical` / `option`, `break`, and `activate` / `deactivate` bars.
- **External / cross-repo reference hints:** Optional non-repo link markers (e.g., external service or shared Terraform module) without triggering missing-file drift warnings.
- **Self-contained HTML export:** Bundle a diagram plus its resolved code/diff slices into a single shareable HTML file for async PR review.

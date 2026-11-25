const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const {
  createAppServer,
  isSensitivePath,
  resolveContainedPath,
  resolveAnchor,
  parseUnifiedDiffRanges,
  parseCliArgs,
} = require("../server.js");

const TMP_REPO = path.resolve(__dirname, `../.test-tmp-${process.pid}`);
let server = null;
let baseUrl = "";

function git(args) {
  execFileSync("git", args, {
    cwd: TMP_REPO,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function writeFile(rel, content) {
  const full = path.join(TMP_REPO, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
}

test.before(async () => {
  fs.rmSync(TMP_REPO, { recursive: true, force: true });
  fs.mkdirSync(TMP_REPO, { recursive: true });

  git(["init", "-b", "main"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "Test User"]);

  writeFile(
    ".github/workflows/deploy_branch.yml",
    [
      "name: deploy_branch",
      "on:",
      "  pull_request:",
      "    types: [opened, synchronize, reopened, labeled]",
      "jobs:",
      "  deploy_preview:",
      "    if: github.event.pull_request.state == 'open'",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - name: Trigger Jenkins",
      "        run: curl -X POST https://jenkins.local/build",
      "  skip_notice:",
      "    if: github.event.pull_request.state != 'open'",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: echo 'job skipped'",
      "",
    ].join("\n")
  );

  writeFile(
    "jenkins/deploy.groovy",
    [
      "def deployPreview(branch) {",
      "  echo \"Deploying ${branch}\"",
      "  sh 'terraform apply -auto-approve'",
      "}",
      "",
    ].join("\n")
  );

  writeFile("legacy/old.sh", "#!/bin/sh\necho old\n");
  writeFile(".env", "SECRET_KEY=do_not_expose\n");
  writeFile(".env.example", "SECRET_KEY=replace_me\n");

  writeFile(
    "docs/deploy.mmd",
    [
      "sequenceDiagram",
      "    actor Dev",
      "    participant GH as GitHub",
      "    participant WF as deploy_branch",
      "    %% @code .github/workflows/deploy_branch.yml#deploy_preview",
      "    Dev->>GH: open PR",
      "    %% @code .github/workflows/deploy_branch.yml:6-11",
      "    GH->>WF: trigger workflow",
      "",
    ].join("\n")
  );

  // Non-sequence mermaid file should be ignored by discovery
  writeFile("docs/arch.mmd", "flowchart LR\n    A --> B\n");

  git(["add", "."]);
  git(["commit", "-m", "initial"]);

  // Feature branch with real diff: modify workflow, add terraform file, delete legacy, add untracked script
  git(["checkout", "-b", "feat/preview-env"]);

  writeFile(
    ".github/workflows/deploy_branch.yml",
    [
      "name: deploy_branch",
      "on:",
      "  pull_request:",
      "    types: [opened, synchronize, reopened, labeled]",
      "jobs:",
      "  deploy_preview:",
      "    if: github.event.pull_request.state == 'open' && contains(labels, 'branch_env')",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - name: Trigger Jenkins Preview",
      "        run: curl -X POST https://jenkins.local/build-preview",
      "  skip_notice:",
      "    if: github.event.pull_request.state != 'open'",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: echo 'job skipped'",
      "",
    ].join("\n")
  );

  writeFile(
    "terraform/preview.tf",
    [
      'resource "aws_s3_bucket" "preview" {',
      '  bucket = "pr-preview-bucket"',
      "}",
      "",
    ].join("\n")
  );

  fs.unlinkSync(path.join(TMP_REPO, "legacy/old.sh"));

  git(["add", "-A"]);
  git(["commit", "-m", "add preview env and guard"]);

  // Untracked local file
  writeFile("scripts/notify.sh", "#!/bin/sh\necho notified\n");

  server = createAppServer({ repo: TMP_REPO, base: "main" });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  fs.rmSync(TMP_REPO, { recursive: true, force: true });
});

test("security: blocks sensitive files, .git, and path traversal while allowing .env.example", () => {
  assert.equal(isSensitivePath(".env"), true);
  assert.equal(isSensitivePath(".env.production"), true);
  assert.equal(isSensitivePath("certs/tls.key"), true);
  assert.equal(isSensitivePath("keys/server.pem"), true);
  assert.equal(isSensitivePath(".git/config"), true);
  assert.equal(isSensitivePath("../outside.txt"), true);
  assert.equal(isSensitivePath(".env.example"), false);

  const realRoot = fs.realpathSync(TMP_REPO);
  assert.equal(resolveContainedPath(realRoot, ".env").reason, "blocked_sensitive");
  assert.equal(resolveContainedPath(realRoot, "../package.json").ok, false);
  assert.equal(resolveContainedPath(realRoot, ".env.example").ok, true);
});

test("resolveAnchor finds YAML blocks and brace functions cleanly", () => {
  const yaml = [
    "jobs:",
    "  deploy_preview:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: deploy",
    "  other_job:",
    "    runs-on: ubuntu-latest",
  ];
  const yamlRes = resolveAnchor(yaml, "deploy_preview");
  assert.deepEqual(yamlRes, { startLine: 2, endLine: 5 });

  const js = [
    "function helper() { return 1; }",
    "function deployPreview(env) {",
    "  const x = env;",
    "  return x;",
    "}",
    "console.log(1);",
  ];
  const jsRes = resolveAnchor(js, "deployPreview");
  assert.deepEqual(jsRes, { startLine: 2, endLine: 5 });
});

test("GET /api/status reports git branch, changed files, and discovered sequence *.mmd diagrams", async () => {
  const resp = await fetch(`${baseUrl}/api/status`);
  assert.equal(resp.status, 200);
  const data = await resp.json();

  assert.equal(data.connected, true);
  assert.equal(data.isGitRepo, true);
  assert.equal(data.branch, "feat/preview-env");
  assert.equal(data.baseRef, "main");
  assert.ok(data.changedFilesCount >= 4);

  // Only sequenceDiagram .mmd files are discovered (arch.mmd flowchart excluded)
  assert.equal(data.diagrams.length, 1);
  assert.equal(data.diagrams[0].path, "docs/deploy.mmd");
});

test("GET /api/diagram loads repo .mmd file and blocks sensitive paths", async () => {
  const okResp = await fetch(`${baseUrl}/api/diagram?path=docs/deploy.mmd`);
  assert.equal(okResp.status, 200);
  const data = await okResp.json();
  assert.ok(data.source.includes("sequenceDiagram"));

  const blocked = await fetch(`${baseUrl}/api/diagram?path=.env`);
  assert.equal(blocked.status, 403);
});

test("POST /api/inspect resolves anchors, ranges, diff statuses, and drift in one batch", async () => {
  const resp = await fetch(`${baseUrl}/api/inspect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      links: [
        { key: "unchanged", file: ".github/workflows/deploy_branch.yml", startLine: 1, endLine: 4 },
        { key: "modified", file: ".github/workflows/deploy_branch.yml", anchor: "deploy_preview" },
        { key: "added_committed", file: "terraform/preview.tf", startLine: 1, endLine: 3 },
        { key: "added_untracked", file: "scripts/notify.sh", startLine: 1, endLine: 2 },
        { key: "deleted", file: "legacy/old.sh", startLine: 1, endLine: 2 },
        { key: "missing_anchor", file: "jenkins/deploy.groovy", anchor: "doesNotExist" },
        { key: "secret", file: ".env", startLine: 1, endLine: 1 },
      ],
    }),
  });
  assert.equal(resp.status, 200);
  const { results } = await resp.json();
  const byKey = new Map(results.map((r) => [r.key, r]));

  assert.equal(byKey.get("unchanged").diffStatus, "unchanged");
  assert.equal(byKey.get("modified").diffStatus, "modified");
  assert.equal(byKey.get("modified").resolvedStart, 6);
  assert.equal(byKey.get("modified").resolvedEnd, 11);
  assert.equal(byKey.get("added_committed").diffStatus, "added");
  assert.equal(byKey.get("added_untracked").diffStatus, "added");
  assert.equal(byKey.get("deleted").diffStatus, "removed");
  assert.equal(byKey.get("deleted").drift, "file_deleted");
  assert.equal(byKey.get("missing_anchor").drift, "anchor_not_found");
  assert.equal(byKey.get("secret").blocked, true);
  assert.equal(byKey.get("secret").exists, false);
});

test("GET /api/code returns highlighted file slice, diff lines, and VS Code link", async () => {
  const resp = await fetch(
    `${baseUrl}/api/code?file=.github/workflows/deploy_branch.yml&anchor=deploy_preview&context=2`
  );
  assert.equal(resp.status, 200);
  const data = await resp.json();

  assert.equal(data.exists, true);
  assert.equal(data.diffStatus, "modified");
  assert.equal(data.resolvedStart, 6);
  assert.equal(data.resolvedEnd, 11);
  assert.ok(data.vscodeUrl.startsWith("vscode://file/"));
  assert.ok(data.vscodeUrl.endsWith(":6"));
  assert.ok(data.lines.some((l) => l.inRange && l.diffKind === "modified"));
  assert.ok(data.diffLines.some((dl) => dl.type === "add"));
  assert.ok(data.diffLines.some((dl) => dl.type === "del"));

  const blocked = await fetch(`${baseUrl}/api/code?file=.env`);
  assert.equal(blocked.status, 403);
});

test("static UI serving uses strict allowlist and blocks traversal", async () => {
  const idx = await fetch(`${baseUrl}/`);
  assert.equal(idx.status, 200);
  const html = await idx.text();
  assert.ok(html.includes("<title>seqwalk</title>"));

  // Non-UI files inside the package root must not be served
  const serverSrc = await fetch(`${baseUrl}/server.js`);
  assert.equal(serverSrc.status, 404);
  const pkgJson = await fetch(`${baseUrl}/package.json`);
  assert.equal(pkgJson.status, 404);

  const parsedBase = new URL(baseUrl);
  const statusCode = await new Promise((resolve, reject) => {
    const req = http.get(
      {
        hostname: parsedBase.hostname,
        port: parsedBase.port,
        path: "/%2e%2e/index.html",
      },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      }
    );
    req.on("error", reject);
  });
  assert.equal(statusCode, 403);
});

test("parseUnifiedDiffRanges handles paths with spaces cleanly", () => {
  const diff = [
    "diff --git a/my workflows/deploy b/job.yml b/my workflows/deploy b/job.yml",
    "--- a/my workflows/deploy b/job.yml",
    "+++ b/my workflows/deploy b/job.yml",
    "@@ -4,1 +4,2 @@",
    "-old",
    "+new1",
    "+new2",
  ].join("\n");
  const files = parseUnifiedDiffRanges(diff);
  assert.ok(files.has("my workflows/deploy b/job.yml"));
  assert.equal(files.get("my workflows/deploy b/job.yml").hunks[0].kind, "modified");
});

test("supports --diagram preloading an external .mmd file and parses CLI flags", async () => {
  const cli = parseCliArgs(["-r", "/repo", "-b", "main", "-d", "flow.mmd", "-p", "4200", "-o"]);
  assert.equal(cli.repo, "/repo");
  assert.equal(cli.base, "main");
  assert.equal(cli.diagram, "flow.mmd");
  assert.equal(cli.port, 4200);
  assert.equal(cli.portExplicit, true);
  assert.equal(cli.open, true);

  const extDiagram = path.resolve(__dirname, `../.test-ext-${process.pid}.mmd`);
  fs.writeFileSync(extDiagram, "sequenceDiagram\n    A->>B: external walkthrough\n", "utf8");
  const extServer = createAppServer({ repo: TMP_REPO, base: "main", diagram: extDiagram });
  await new Promise((resolve) => extServer.listen(0, "127.0.0.1", resolve));
  const extUrl = `http://127.0.0.1:${extServer.address().port}`;
  try {
    const st = await (await fetch(`${extUrl}/api/status`)).json();
    assert.equal(st.initialDiagram, "__initial__");
    assert.equal(st.diagrams[0].path, "__initial__");

    const diag = await (await fetch(`${extUrl}/api/diagram?path=__initial__`)).json();
    assert.ok(diag.source.includes("external walkthrough"));
  } finally {
    await new Promise((resolve) => extServer.close(resolve));
    fs.rmSync(extDiagram, { force: true });
  }
});

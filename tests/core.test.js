const test = require("node:test");
const assert = require("node:assert/strict");

const { parseSequenceDiagram, parseCodeAnnotation } = require("../js/parser.js");
const { createEngine, OPT_ENTER, OPT_SKIP } = require("../js/engine.js");
const { computeLayout } = require("../js/renderer.js");
const { resolveElementDiffStatus } = require("../js/repo-client.js");

const ANNOTATED_DEPLOY = `sequenceDiagram
    actor Dev
    participant GH as GitHub
    %% @code .github/workflows/deploy_branch.yml
    participant WF as deploy_branch
    participant J as Jenkins deployment job
    participant AWS as AWS test

    %% @code .github/workflows/deploy_branch.yml:1-10
    Dev->>GH: open, push to, reopen or label a PR
    GH->>WF: pull_request event
    %% @code .github/workflows/deploy_branch.yml#deploy_preview (condition)
    alt PR open and has branch_env
        %% @code .github/workflows/deploy_branch.yml:22-35 (caller) | diff=modified
        %% @code "jenkins/deploy job.groovy":14-40 (callee)
        WF->>J: deploy preview
        %% @diff added
        J->>AWS: terraform apply (CloudFront, OAI, S3 bucket)
    %% @code .github/workflows/deploy_branch.yml:37-42
    else PR closed (new) or no branch_env
        WF-->>GH: job skipped
    end`;

test("parses %% @code and %% @diff annotations cleanly across actors, messages, and branches", () => {
  const { ast, errors, warnings } = parseSequenceDiagram(ANNOTATED_DEPLOY);
  assert.equal(errors.length, 0);
  assert.equal(warnings.length, 0);
  assert.ok(ast);

  const wf = ast.participants.find((p) => p.id === "WF");
  assert.equal(wf.codeLinks.length, 1);
  assert.equal(wf.codeLinks[0].file, ".github/workflows/deploy_branch.yml");
  assert.equal(wf.codeLinks[0].startLine, null);

  const msg1 = ast.nodes[0];
  assert.equal(msg1.codeLinks.length, 1);
  assert.equal(msg1.codeLinks[0].startLine, 1);
  assert.equal(msg1.codeLinks[0].endLine, 10);

  const alt = ast.nodes[2];
  assert.equal(alt.type, "alt");
  assert.equal(alt.branches[0].codeLinks[0].anchor, "deploy_preview");
  assert.equal(alt.branches[0].codeLinks[0].label, "condition");

  const deployMsg = alt.branches[0].nodes[0];
  assert.equal(deployMsg.codeLinks.length, 2);
  assert.equal(deployMsg.codeLinks[0].label, "caller");
  assert.equal(deployMsg.codeLinks[0].diffHint, "modified");
  assert.equal(deployMsg.manualDiff, "modified");
  assert.equal(deployMsg.codeLinks[1].file, "jenkins/deploy job.groovy");
  assert.equal(deployMsg.codeLinks[1].startLine, 14);
  assert.equal(deployMsg.codeLinks[1].endLine, 40);
  assert.equal(deployMsg.codeLinks[1].label, "callee");

  const tfMsg = alt.branches[0].nodes[1];
  assert.equal(tfMsg.manualDiff, "added");

  assert.equal(alt.branches[1].codeLinks.length, 1);
  assert.equal(alt.branches[1].codeLinks[0].startLine, 37);

  // Deduplicated allCodeLinks contains every unique link
  assert.equal(ast.allCodeLinks.length, 6);
});

test("parseCodeAnnotation handles single line, reversed range, anchor, and quoted paths", () => {
  const single = parseCodeAnnotation("src/app.js:42", 1);
  assert.equal(single.file, "src/app.js");
  assert.equal(single.startLine, 42);
  assert.equal(single.endLine, 42);

  const reversed = parseCodeAnnotation("src/app.js:30-10", 2);
  assert.equal(reversed.startLine, 10);
  assert.equal(reversed.endLine, 30);

  const quotedAnchor = parseCodeAnnotation('"my dir/flow.ts"#runFlow (main) | diff=added', 3);
  assert.equal(quotedAnchor.file, "my dir/flow.ts");
  assert.equal(quotedAnchor.anchor, "runFlow");
  assert.equal(quotedAnchor.label, "main");
  assert.equal(quotedAnchor.diffHint, "added");
});

test("handles hyphenated participant names ending in -x and deactivation arrows", () => {
  const src = `sequenceDiagram
    api-x->>db: query
    db-->>-api-x: rows`;
  const { ast, errors } = parseSequenceDiagram(src);
  assert.equal(errors.length, 0);
  assert.equal(ast.nodes[0].from, "api-x");
  assert.equal(ast.nodes[0].to, "db");
  assert.equal(ast.nodes[1].from, "db");
  assert.equal(ast.nodes[1].to, "api-x");
});

test("engine exposes activeCodeContext for steps and branch decisions", () => {
  const { ast } = parseSequenceDiagram(ANNOTATED_DEPLOY);
  const engine = createEngine(ast);

  let vm = engine.start();
  assert.equal(vm.activeCodeContext.links.length, 1);
  assert.equal(vm.activeCodeContext.links[0].startLine, 1);

  vm = engine.next(); // GH->>WF (no link)
  assert.equal(vm.activeCodeContext.links.length, 0);

  vm = engine.next(); // alt decision -> collects branch condition links
  assert.equal(vm.phase, "awaiting_choice");
  assert.equal(vm.activeCodeContext.sourceType, "decision");
  assert.equal(vm.activeCodeContext.links.length, 2);
  assert.equal(vm.activeCodeContext.links[0].anchor, "deploy_preview");
  assert.equal(vm.activeCodeContext.links[1].startLine, 37);

  vm = engine.selectBranch(vm.pendingDecisionId, vm.pendingOptions[0].branchId);
  assert.equal(vm.activeCodeContext.links.length, 2);
  assert.equal(vm.activeCodeContext.links[1].file, "jenkins/deploy job.groovy");
});

test("resolveElementDiffStatus prioritizes live git diff and falls back to manual diff offline", () => {
  const links = [{ key: "a.yml|1|10|" }, { key: "b.yml|5|12|" }];

  // Offline: empty inspectMap -> manual diff applies
  assert.equal(resolveElementDiffStatus(links, "modified", new Map()), "modified");

  // Live hit with unchanged overrides manual hint
  const liveUnchanged = new Map([
    ["a.yml|1|10|", { diffStatus: "unchanged" }],
    ["b.yml|5|12|", { diffStatus: "unchanged" }],
  ]);
  assert.equal(resolveElementDiffStatus(links, "modified", liveUnchanged), "unchanged");

  // Highest priority wins across multiple links (modified > removed > added)
  const liveMixed = new Map([
    ["a.yml|1|10|", { diffStatus: "added" }],
    ["b.yml|5|12|", { diffStatus: "modified" }],
  ]);
  assert.equal(resolveElementDiffStatus(links, null, liveMixed), "modified");
});

test("layout accounts for code badges without overlapping actors or frames", () => {
  const { ast } = parseSequenceDiagram(ANNOTATED_DEPLOY);
  const layout = computeLayout(ast);
  assert.ok(layout.width > 700);
  assert.ok(layout.height > 400);
  assert.equal(layout.messages.length, 5);
  assert.equal(layout.frames.length, 1);
  for (let i = 1; i < layout.actors.length; i++) {
    assert.ok(layout.actors[i].cx > layout.actors[i - 1].cx);
  }
});

test("layout collapses unchosen alt branches while preserving actor columns", () => {
  const src = `sequenceDiagram
    actor Dev
    participant A
    participant B

    alt Path one
        Dev->>A: step 1
        A->>B: step 2
        B-->>A: step 3
        A-->>Dev: step 4
    else Path two
        Dev->>B: direct step
    end`;
  const parsed = parseSequenceDiagram(src);
  assert.equal(parsed.errors.length, 0);
  const altNode = parsed.ast.nodes[0];
  const full = computeLayout(parsed.ast);
  const collapsed = computeLayout(parsed.ast, {
    collapsedBranches: new Set([`${altNode.id}::${altNode.branches[0].id}`]),
  });

  assert.ok(collapsed.height < full.height - 100);
  assert.deepEqual(
    collapsed.actors.map((a) => a.cx),
    full.actors.map((a) => a.cx)
  );
  assert.equal(collapsed.frames[0].sections[0].isCollapsed, true);
  assert.equal(collapsed.frames[0].sections[0].hiddenStepCount, 4);
  assert.equal(collapsed.frames[0].sections[1].isCollapsed, false);
});

test("supports opt enter and skip cleanly", () => {
  const src = `sequenceDiagram
    A->>B: start
    %% @code src/cache.js#store
    opt Save cache
        B->>C: set
    end
    B-->>A: done`;
  const { ast, errors } = parseSequenceDiagram(src);
  assert.equal(errors.length, 0);
  const engine = createEngine(ast);
  engine.start();
  let vm = engine.next();
  assert.equal(vm.phase, "awaiting_choice");
  assert.equal(vm.activeCodeContext.links.length, 1);
  vm = engine.selectBranch(vm.pendingDecisionId, OPT_SKIP);
  assert.equal(vm.activeNode.text, "done");
  vm = engine.switchBranch(ast.nodes[1].id, OPT_ENTER);
  assert.equal(vm.activeNode.text, "set");
});

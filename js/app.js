(function () {
  "use strict";

  const SAMPLES = [
    {
      id: "deploy-branch",
      name: "Deploy (deploy_branch.yml)",
      source: `sequenceDiagram
    actor Dev
    participant GH as GitHub
    participant WF as deploy_branch
    participant J as Jenkins deployment job
    participant AWS as AWS test

    Dev->>GH: open, push to, reopen or label a PR
    GH->>WF: pull_request event
    alt PR open and has branch_env
        WF->>J: deploy preview
        J->>AWS: terraform apply (CloudFront, OAI, S3 bucket)
    else PR closed (new) or no branch_env
        WF-->>GH: job skipped
    end`,
    },
    {
      id: "nested-checkout",
      name: "Checkout (nested alt)",
      source: `sequenceDiagram
    actor User
    participant App as Checkout UI
    participant Pay as Payment API
    participant Bank as Card Issuer

    User->>App: Submit order
    App->>Pay: POST /charge
    Pay->>Bank: Authorize card
    alt Card approved
        Bank-->>Pay: 200 Authorized
        Pay-->>App: Payment confirmed
        alt Express shipping
            App->>User: Show next-day tracking
        else Standard shipping
            App->>User: Show 5-day estimate
        end
    else Insufficient funds
        Bank-->>Pay: 402 Declined
        Pay-->>App: Payment failed
        App-->>User: Prompt another card
    else Gateway timeout
        Bank--xPay: Timeout after 8s
        Pay-->>App: Retry queued
    end`,
    },
  ];

  function init() {
    const {
      parseSequenceDiagram,
      createEngine,
      createRepoClient,
      createRenderer,
      createTreeView,
      createCodeView,
      resolveElementDiffStatus,
    } = window.SeqPlayer;

    const sampleSelect = document.getElementById("sample-select");
    const repoPill = document.getElementById("repo-pill");
    const repoPillText = document.getElementById("repo-pill-text");
    const btnRefreshRepo = document.getElementById("btn-refresh-repo");
    const subtitleEl = document.getElementById("diagram-subtitle");

    const btnToggleEditor = document.getElementById("btn-toggle-editor");
    const editorDrawer = document.getElementById("editor-drawer");
    const sourceEditor = document.getElementById("source-editor");
    const btnApplySource = document.getElementById("btn-apply-source");
    const btnCloseEditor = document.getElementById("btn-close-editor");
    const diagnosticsEl = document.getElementById("editor-diagnostics");

    const btnStart = document.getElementById("btn-start");
    const btnReset = document.getElementById("btn-reset");
    const btnPrev = document.getElementById("btn-prev");
    const btnNext = document.getElementById("btn-next");
    const btnFocus = document.getElementById("btn-focus");
    const btnTheme = document.getElementById("btn-theme");
    const btnReplay = document.getElementById("btn-replay");
    const btnStatusCode = document.getElementById("btn-status-code");
    const stepCounterEl = document.getElementById("step-counter");

    const statusStrip = document.getElementById("status-strip");
    const narrationContent = document.getElementById("narration-content");
    const choiceButtonsEl = document.getElementById("choice-buttons");

    const diagramStage = document.getElementById("diagram-stage");
    const treeStage = document.getElementById("tree-stage");
    const treeBreadcrumbs = document.getElementById("tree-breadcrumbs");
    const codeStage = document.getElementById("code-stage");
    const chkFullTree = document.getElementById("chk-full-tree");
    const treeShowAllWrap = document.getElementById("tree-show-all-wrap");

    const tabTree = document.getElementById("tab-tree");
    const tabCode = document.getElementById("tab-code");
    const codeTabBadge = document.getElementById("code-tab-badge");
    const panelTree = document.getElementById("panel-tree");
    const panelCode = document.getElementById("panel-code");

    const repoClient = createRepoClient();

    let currentAst = null;
    let engine = null;
    let focusMode = true;
    let activeTab = "tree"; // "tree" | "code"
    let activeRepoDiagramPath = null;

    function setSidebarTab(tab) {
      activeTab = tab === "code" ? "code" : "tree";
      const isTree = activeTab === "tree";

      tabTree.classList.toggle("is-active", isTree);
      tabTree.setAttribute("aria-selected", String(isTree));
      tabCode.classList.toggle("is-active", !isTree);
      tabCode.setAttribute("aria-selected", String(!isTree));

      panelTree.hidden = !isTree;
      panelCode.hidden = isTree;
      treeShowAllWrap.hidden = !isTree;

      if (!isTree && currentAst && engine) {
        codeView.update(currentAst, engine.getViewModel());
      }
    }

    const codeView = createCodeView(codeStage, repoClient, {
      onJumpToNode(nodeId) {
        if (!engine) return;
        engine.jumpToNode(nodeId);
        syncUI();
      },
    });

    function inspectNodeInCodeTab(nodeId) {
      if (!engine) return;
      const vm = engine.getViewModel();
      if (!(vm.phase === "step" && vm.activeNodeId === nodeId)) {
        engine.jumpToNode(nodeId);
      }
      codeView.clearOverrideContext();
      setSidebarTab("code");
      syncUI();
    }

    function inspectBranchInCodeTab(decisionId, branchId, branchObj) {
      if (!branchObj || !branchObj.codeLinks || branchObj.codeLinks.length === 0) return;
      codeView.setOverrideContext({
        title: `Branch: ${branchObj.label}`,
        links: branchObj.codeLinks,
        sourceType: "decision",
        sourceId: branchId || decisionId,
      });
      setSidebarTab("code");
    }

    function inspectActorInCodeTab(actorId) {
      if (!engine) return;
      const vm = engine.getViewModel();
      const participant = vm.participantById && vm.participantById.get(actorId);
      if (!participant || !participant.codeLinks || participant.codeLinks.length === 0) return;
      codeView.setOverrideContext({
        title: participant.label,
        links: participant.codeLinks,
        sourceType: "actor",
        sourceId: participant.id,
      });
      setSidebarTab("code");
    }

    const renderer = createRenderer(diagramStage, {
      onSelectBranch(decisionId, branchId) {
        if (!engine) return;
        engine.selectBranch(decisionId, branchId);
        syncUI();
      },
      onSelectNode(nodeId) {
        if (!engine) return;
        const vm = engine.getViewModel();
        if (vm.phase === "step" && vm.activeNodeId === nodeId) {
          renderer.replayAnimation(vm);
          return;
        }
        engine.jumpToNode(nodeId);
        syncUI();
      },
      onInspectNode: inspectNodeInCodeTab,
      onInspectBranch: inspectBranchInCodeTab,
      onInspectActor: inspectActorInCodeTab,
    });

    const treeView = createTreeView(treeStage, treeBreadcrumbs, {
      onSelectBranch(decisionId, branchId) {
        if (!engine) return;
        engine.selectBranch(decisionId, branchId);
        syncUI();
      },
      onJumpToNode(nodeId) {
        if (!engine) return;
        const vm = engine.getViewModel();
        if (vm.phase === "step" && vm.activeNodeId === nodeId) {
          renderer.replayAnimation(vm);
          return;
        }
        engine.jumpToNode(nodeId);
        syncUI();
      },
      onInspectNode: inspectNodeInCodeTab,
      onInspectBranch: inspectBranchInCodeTab,
    });

    function renderDiagnostics(errors, warnings) {
      diagnosticsEl.innerHTML = "";
      for (const err of errors) {
        const div = document.createElement("div");
        div.className = "diag-item diag-error";
        div.textContent = `Line ${err.line}: ${err.message}`;
        diagnosticsEl.appendChild(div);
      }
      for (const warn of warnings) {
        const div = document.createElement("div");
        div.className = "diag-item diag-warn";
        div.textContent = `Line ${warn.line}: ${warn.message}`;
        diagnosticsEl.appendChild(div);
      }
    }

    function actorName(vm, id) {
      const p = vm.participantById && vm.participantById.get(id);
      return p ? p.label : id;
    }

    function updateCodeTabBadge(vm) {
      const links = (vm.activeCodeContext && vm.activeCodeContext.links) || [];
      const inspectMap = repoClient.getInspectMap();

      codeTabBadge.className = "tab-badge";
      if (links.length > 0) {
        const manualDiff = vm.activeNode ? vm.activeNode.manualDiff : null;
        const diffStatus = resolveElementDiffStatus(links, manualDiff, inspectMap);
        codeTabBadge.hidden = false;
        if (diffStatus !== "unchanged") {
          codeTabBadge.classList.add(`diff-${diffStatus}`);
          codeTabBadge.textContent =
            diffStatus === "added" ? "+" : diffStatus === "modified" ? "~" : "−";
        } else {
          codeTabBadge.textContent = String(links.length);
        }
      } else if (currentAst && currentAst.allCodeLinks && currentAst.allCodeLinks.length > 0) {
        codeTabBadge.hidden = false;
        codeTabBadge.classList.add("is-muted");
        codeTabBadge.textContent = String(currentAst.allCodeLinks.length);
      } else {
        codeTabBadge.hidden = true;
      }
    }

    function updateStatusStrip(vm) {
      statusStrip.className = "status-strip";
      narrationContent.innerHTML = "";
      choiceButtonsEl.innerHTML = "";
      choiceButtonsEl.hidden = true;
      btnReplay.hidden = true;
      btnStatusCode.hidden = true;

      function addPill(cls, text) {
        const span = document.createElement("span");
        span.className = `kind-pill ${cls}`;
        span.textContent = text;
        narrationContent.appendChild(span);
      }

      function addSpan(cls, text) {
        const span = document.createElement("span");
        span.className = cls;
        span.textContent = text;
        narrationContent.appendChild(span);
      }

      if (vm.phase === "idle") {
        addPill("idle", "Ready");
        addSpan(
          "narration-text",
          "Press Start or → to step through. Click any arrow to jump, or press C for Code."
        );
      } else if (vm.phase === "step" && vm.activeNode) {
        const node = vm.activeNode;
        if (node.type === "message") {
          const isRes = node.messageKind === "response";
          statusStrip.classList.add(isRes ? "kind-response" : "kind-request");
          addPill(isRes ? "res" : "req", isRes ? "Response" : "Request");
          const arrow = node.lineStyle === "dashed" ? "⇢" : "→";
          addSpan(
            "narration-route",
            `${actorName(vm, node.from)} ${arrow} ${actorName(vm, node.to)}`
          );
          addSpan("narration-sep", "·");
          addSpan("narration-text", node.text.replace(/\n/g, " "));
          btnReplay.hidden = false;
        } else if (node.type === "note") {
          statusStrip.classList.add("kind-note");
          addPill("note", "Note");
          addSpan("narration-text", node.text.replace(/\n/g, " "));
        }
      } else if (vm.phase === "awaiting_choice") {
        statusStrip.classList.add("kind-decision");
        const isOpt =
          vm.pendingOptions.length > 0 && vm.pendingOptions[0].kind === "opt";
        addPill("alt", isOpt ? "Opt" : "Alt");
        addSpan("narration-route", isOpt ? "Optional step:" : "Choose branch:");

        if (vm.pendingOptions.length > 0) {
          choiceButtonsEl.hidden = false;
          for (const opt of vm.pendingOptions) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "choice-btn";

            const num = document.createElement("span");
            num.className = "choice-btn-num";
            num.textContent = String(opt.index);
            btn.appendChild(num);

            const label = document.createElement("span");
            label.textContent = opt.label;
            btn.appendChild(label);

            btn.addEventListener("click", () => {
              engine.selectBranch(opt.decisionId, opt.branchId);
              syncUI();
            });

            choiceButtonsEl.appendChild(btn);
          }
        }
      } else if (vm.phase === "completed") {
        statusStrip.classList.add("kind-done");
        addPill("done", "Complete");
        addSpan("narration-text", "End of path · ← Prev to try another branch, or Reset (R)");
      }

      const links = (vm.activeCodeContext && vm.activeCodeContext.links) || [];
      if (links.length > 0) {
        const first = links[0];
        const baseName = first.file.split("/").pop();
        const extra = links.length > 1 ? ` +${links.length - 1}` : "";
        btnStatusCode.textContent = `${baseName}${extra}`;
        btnStatusCode.hidden = false;
      }
    }

    function updateStepCounter(vm) {
      const totalText =
        vm.minTotalSteps === vm.maxTotalSteps
          ? String(vm.maxTotalSteps)
          : `${vm.minTotalSteps}–${vm.maxTotalSteps}`;

      if (vm.phase === "idle") {
        stepCounterEl.textContent = `${totalText} steps`;
      } else if (vm.phase === "awaiting_choice") {
        stepCounterEl.textContent = `Decision`;
      } else {
        stepCounterEl.textContent = `${vm.activeStepNumber} / ${totalText}`;
      }
    }

    function syncUI() {
      if (!engine || !currentAst) return;
      const vm = engine.getViewModel();
      const inspectMap = repoClient.getInspectMap();

      btnStart.disabled = !vm.canStart;
      btnReset.disabled = !vm.canReset;
      btnPrev.disabled = !vm.canPrev;
      btnNext.disabled = !vm.canNext;

      btnStart.classList.toggle("is-primary", vm.phase === "idle");
      btnNext.classList.toggle("is-primary", vm.phase === "step");
      btnReset.classList.toggle("is-primary", vm.phase === "completed");

      updateStepCounter(vm);
      updateStatusStrip(vm);
      updateCodeTabBadge(vm);

      renderer.updateState(vm, { focusMode, inspectMap });
      treeView.update(currentAst, vm, inspectMap);
      if (activeTab === "code") {
        codeView.update(currentAst, vm);
      }
    }

    function setEditorOpen(open) {
      editorDrawer.hidden = !open;
      btnToggleEditor.classList.toggle("is-on", open);
      btnToggleEditor.setAttribute("aria-expanded", String(open));
      if (open) sourceEditor.focus();
    }

    async function inspectCurrentAstLinks() {
      if (!currentAst || !repoClient.isConnected()) return;
      await repoClient.inspectLinks(currentAst.allCodeLinks || []);
      syncUI();
    }

    function loadSource(source) {
      const { ast, errors, warnings } = parseSequenceDiagram(source);
      renderDiagnostics(errors, warnings);

      if (!ast) {
        setEditorOpen(true);
        return false;
      }

      currentAst = ast;
      engine = createEngine(ast);
      codeView.clearOverrideContext();
      subtitleEl.textContent = ast.title || "";
      renderer.render(ast);
      syncUI();
      inspectCurrentAstLinks();
      return true;
    }

    function populateDiagramSelect(repoDiagrams) {
      const prevVal = sampleSelect.value;
      sampleSelect.innerHTML = "";

      if (Array.isArray(repoDiagrams) && repoDiagrams.length > 0) {
        const repoGroup = document.createElement("optgroup");
        repoGroup.label = "Repo Diagrams (*.mmd)";
        for (const d of repoDiagrams) {
          const opt = document.createElement("option");
          opt.value = `repo:${d.path}`;
          opt.textContent = d.name;
          repoGroup.appendChild(opt);
        }
        sampleSelect.appendChild(repoGroup);
      }

      const sampleGroup = document.createElement("optgroup");
      sampleGroup.label = "Built-in Examples";
      for (const sample of SAMPLES) {
        const opt = document.createElement("option");
        opt.value = `sample:${sample.id}`;
        opt.textContent = sample.name;
        sampleGroup.appendChild(opt);
      }
      sampleSelect.appendChild(sampleGroup);

      if (prevVal && Array.from(sampleSelect.options).some((o) => o.value === prevVal)) {
        sampleSelect.value = prevVal;
      }
    }

    function updateRepoPill() {
      const st = repoClient.getStatus();
      if (!st.connected) {
        repoPill.hidden = true;
        return;
      }
      repoPill.hidden = false;
      const parts = [];
      if (st.isGitRepo && st.branch) {
        parts.push(st.branch);
        if (st.changedFilesCount > 0) {
          parts.push(`${st.changedFilesCount} Δ`);
        }
      } else {
        parts.push(st.repoName);
      }
      repoPillText.textContent = parts.join(" · ");
      repoPill.title = st.isGitRepo
        ? `${st.repoName} · ${st.branch} (${st.diffBaseLabel || "working tree"})\n${st.repoRoot}`
        : `${st.repoName} (not a git repo)\n${st.repoRoot}`;
    }

    async function selectDropdownValue(val) {
      if (val.startsWith("repo:")) {
        const relPath = val.slice(5);
        try {
          const data = await repoClient.fetchDiagram(relPath);
          if (data && data.source) {
            activeRepoDiagramPath = relPath;
            sourceEditor.value = data.source;
            document.title = `seqwalk — ${data.name || relPath}`;
            loadSource(data.source);
          }
        } catch (err) {
          renderDiagnostics([{ line: 1, message: err.message || "Failed to load diagram" }], []);
          setEditorOpen(true);
        }
      } else if (val.startsWith("sample:")) {
        const sampleId = val.slice(7);
        const chosen = SAMPLES.find((s) => s.id === sampleId);
        if (!chosen) return;
        activeRepoDiagramPath = null;
        sourceEditor.value = chosen.source;
        document.title = `seqwalk — ${chosen.name}`;
        loadSource(chosen.source);
      }
    }

    sampleSelect.addEventListener("change", () => {
      selectDropdownValue(sampleSelect.value);
      sampleSelect.blur();
    });

    btnRefreshRepo.addEventListener("click", async () => {
      btnRefreshRepo.classList.add("is-spinning");
      repoClient.clearCache();
      const st = await repoClient.fetchStatus();
      updateRepoPill();
      populateDiagramSelect(st.diagrams);
      if (activeRepoDiagramPath) {
        try {
          const data = await repoClient.fetchDiagram(activeRepoDiagramPath);
          if (data && data.source && data.source !== sourceEditor.value) {
            sourceEditor.value = data.source;
            loadSource(data.source);
            btnRefreshRepo.classList.remove("is-spinning");
            return;
          }
        } catch (_) {}
      }
      await inspectCurrentAstLinks();
      btnRefreshRepo.classList.remove("is-spinning");
    });

    tabTree.addEventListener("click", () => setSidebarTab("tree"));
    tabCode.addEventListener("click", () => setSidebarTab("code"));

    btnStatusCode.addEventListener("click", () => {
      codeView.clearOverrideContext();
      setSidebarTab("code");
    });

    btnToggleEditor.addEventListener("click", () => {
      setEditorOpen(editorDrawer.hidden);
    });

    btnCloseEditor.addEventListener("click", () => {
      setEditorOpen(false);
    });

    btnApplySource.addEventListener("click", () => {
      activeRepoDiagramPath = null;
      const ok = loadSource(sourceEditor.value);
      if (ok && diagnosticsEl.childElementCount === 0) {
        setEditorOpen(false);
      }
    });

    sourceEditor.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        btnApplySource.click();
      } else if (e.key === "Escape") {
        e.preventDefault();
        setEditorOpen(false);
      }
    });

    btnStart.addEventListener("click", () => {
      if (!engine) return;
      engine.start();
      syncUI();
    });

    btnReset.addEventListener("click", () => {
      if (!engine) return;
      engine.reset();
      syncUI();
    });

    btnPrev.addEventListener("click", () => {
      if (!engine) return;
      engine.prev();
      syncUI();
    });

    btnNext.addEventListener("click", () => {
      if (!engine) return;
      engine.next();
      syncUI();
    });

    function applyTheme(theme) {
      const nextTheme = theme === "light" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", nextTheme);
      btnTheme.textContent = nextTheme === "dark" ? "Light" : "Dark";
      try {
        localStorage.setItem("seqwalk-theme", nextTheme);
      } catch (_) {}
    }

    let initialTheme = "dark";
    try {
      const saved = localStorage.getItem("seqwalk-theme");
      if (saved === "light" || saved === "dark") initialTheme = saved;
    } catch (_) {}
    applyTheme(initialTheme);

    btnTheme.addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme");
      applyTheme(cur === "dark" ? "light" : "dark");
    });

    btnFocus.addEventListener("click", () => {
      focusMode = !focusMode;
      btnFocus.classList.toggle("is-on", focusMode);
      syncUI();
    });

    btnReplay.addEventListener("click", () => {
      if (!engine) return;
      renderer.replayAnimation(engine.getViewModel());
    });

    chkFullTree.addEventListener("change", () => {
      treeView.setShowFullTree(chkFullTree.checked);
      syncUI();
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !editorDrawer.hidden) {
        e.preventDefault();
        setEditorOpen(false);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = document.activeElement && document.activeElement.tagName;
      if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT") return;
      if (!engine) return;

      const vm = engine.getViewModel();

      if (e.key === "ArrowRight") {
        e.preventDefault();
        if (vm.canNext) {
          engine.next();
          syncUI();
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (vm.canPrev) {
          engine.prev();
          syncUI();
        }
      } else if (e.key === " " || e.key === "Enter") {
        if (tag === "BUTTON") return;
        e.preventDefault();
        if (vm.phase === "idle") {
          engine.start();
          syncUI();
        } else if (vm.canNext) {
          engine.next();
          syncUI();
        }
      } else if (e.key === "r" || e.key === "R" || e.key === "Home") {
        e.preventDefault();
        engine.reset();
        syncUI();
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        btnFocus.click();
      } else if (e.key === "t" || e.key === "T") {
        e.preventDefault();
        btnTheme.click();
      } else if (e.key === "c" || e.key === "C") {
        e.preventDefault();
        setSidebarTab(activeTab === "tree" ? "code" : "tree");
      } else if (vm.phase === "awaiting_choice" && /^[1-9]$/.test(e.key)) {
        const idx = Number(e.key) - 1;
        if (idx < vm.pendingOptions.length) {
          e.preventDefault();
          const opt = vm.pendingOptions[idx];
          engine.selectBranch(opt.decisionId, opt.branchId);
          syncUI();
        }
      }
    });

    (async () => {
      const st = await repoClient.fetchStatus();
      updateRepoPill();
      populateDiagramSelect(st.diagrams);

      if (st.connected && st.initialDiagram) {
        const initVal = `repo:${st.initialDiagram}`;
        sampleSelect.value = initVal;
        await selectDropdownValue(initVal);
      } else if (st.connected && Array.isArray(st.diagrams) && st.diagrams.length > 0) {
        const firstVal = `repo:${st.diagrams[0].path}`;
        sampleSelect.value = firstVal;
        await selectDropdownValue(firstVal);
      } else {
        const firstSampleVal = `sample:${SAMPLES[0].id}`;
        sampleSelect.value = firstSampleVal;
        await selectDropdownValue(firstSampleVal);
      }
    })();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

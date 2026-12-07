(function (global) {
  "use strict";

  const DRIFT_LABELS = {
    file_not_found: "File not found in repo",
    file_deleted: "File deleted in current diff",
    anchor_not_found: "Anchor not found — showing top of file",
    line_out_of_range: "Line range beyond end of file",
    blocked_sensitive: "Blocked sensitive file",
    binary_file: "Binary file cannot be previewed",
    file_too_large: "File exceeds 1 MB preview limit",
    outside_repo: "Path outside repo root",
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function formatLocation(link, info) {
    if (info && info.resolvedStart) {
      const range =
        info.resolvedEnd && info.resolvedEnd !== info.resolvedStart
          ? `${info.resolvedStart}-${info.resolvedEnd}`
          : `${info.resolvedStart}`;
      return link.anchor ? `${link.file}:${range} (#${link.anchor})` : `${link.file}:${range}`;
    }
    if (link.anchor) return `${link.file}#${link.anchor}`;
    if (link.startLine) {
      return link.endLine && link.endLine !== link.startLine
        ? `${link.file}:${link.startLine}-${link.endLine}`
        : `${link.file}:${link.startLine}`;
    }
    return link.file;
  }

  function diffLabel(status) {
    if (status === "added") return "+ Added";
    if (status === "modified") return "~ Modified";
    if (status === "removed") return "− Removed";
    return null;
  }

  function createCodeView(containerEl, repoClient, callbacks) {
    let viewMode = "file"; // "file" | "diff"
    let contextLines = 8;
    let showFullFile = false;
    let selectedLinkIdx = 0;
    let overrideContext = null; // { title, links, sourceType, sourceId } when clicking an actor/index link
    let lastContextKey = "";
    let requestSeq = 0;
    let latestAst = null;
    let latestVm = null;

    function setOverrideContext(ctx) {
      overrideContext = ctx;
      selectedLinkIdx = 0;
      contextLines = 8;
      showFullFile = false;
      if (latestAst && latestVm) {
        update(latestAst, latestVm);
      }
    }

    function clearOverrideContext() {
      overrideContext = null;
    }

    function resolveActiveContext(vm) {
      if (overrideContext && overrideContext.links && overrideContext.links.length > 0) {
        return overrideContext;
      }
      if (vm && vm.activeCodeContext && vm.activeCodeContext.links.length > 0) {
        return vm.activeCodeContext;
      }
      return null;
    }

    function collectDiagramLinkEntries(ast, vm) {
      const entries = [];
      const inspectMap = repoClient.getInspectMap();
      const { resolveElementDiffStatus } = global.SeqPlayer;

      for (const p of ast.participants) {
        if (p.codeLinks && p.codeLinks.length > 0) {
          entries.push({
            kind: "actor",
            id: p.id,
            title: p.label,
            subtitle: p.codeLinks.map((l) => l.file).join(", "),
            links: p.codeLinks,
            diffStatus: resolveElementDiffStatus(p.codeLinks, p.manualDiff, inspectMap),
          });
        }
      }

      const walk = (nodes) => {
        for (const n of nodes) {
          if ((n.type === "message" || n.type === "note") && n.codeLinks && n.codeLinks.length > 0) {
            const pFrom = vm.participantById && vm.participantById.get(n.from);
            const pTo = vm.participantById && vm.participantById.get(n.to);
            const route =
              n.type === "message"
                ? `${pFrom ? pFrom.label : n.from} → ${pTo ? pTo.label : n.to}`
                : "Note";
            entries.push({
              kind: n.type,
              id: n.id,
              title: route,
              subtitle: n.text.replace(/\n/g, " "),
              links: n.codeLinks,
              diffStatus: resolveElementDiffStatus(n.codeLinks, n.manualDiff, inspectMap),
            });
          } else if (n.type === "alt") {
            for (const b of n.branches) {
              if (b.codeLinks && b.codeLinks.length > 0) {
                entries.push({
                  kind: "branch",
                  id: n.id,
                  branchId: b.id,
                  title: `alt: ${b.label}`,
                  subtitle: b.codeLinks.map((l) => l.file).join(", "),
                  links: b.codeLinks,
                  diffStatus: resolveElementDiffStatus(b.codeLinks, b.manualDiff, inspectMap),
                });
              }
              walk(b.nodes);
            }
          } else if (n.type === "opt" || n.type === "loop") {
            if (n.codeLinks && n.codeLinks.length > 0) {
              entries.push({
                kind: n.type,
                id: n.id,
                title: `${n.type}: ${n.label}`,
                subtitle: n.codeLinks.map((l) => l.file).join(", "),
                links: n.codeLinks,
                diffStatus: resolveElementDiffStatus(n.codeLinks, n.manualDiff, inspectMap),
              });
            }
            walk(n.nodes);
          }
        }
      };
      walk(ast.nodes);
      return entries;
    }

    function renderEmptyOrIndex(ast, vm) {
      containerEl.innerHTML = "";
      const entries = collectDiagramLinkEntries(ast, vm);

      if (entries.length === 0) {
        const empty = el("div", "code-empty-state");
        empty.appendChild(el("p", "code-empty-title", "No @code links in this diagram"));
        empty.appendChild(
          el(
            "p",
            "code-empty-desc",
            "Annotate any arrow, branch, or actor in Source with a standard Mermaid comment:"
          )
        );
        const pre = el(
          "pre",
          "code-tip-block",
          "%% @code path/to/file.yml:12-28\n%% @code src/app.js#handleRequest (handler)\nWF->>J: deploy preview"
        );
        empty.appendChild(pre);
        containerEl.appendChild(empty);
        return;
      }

      const wrap = el("div", "code-index");
      const intro = el(
        "div",
        "code-index-head",
        vm.phase === "idle"
          ? `Linked files in this diagram (${entries.length})`
          : "No @code link on active step — jump to a linked item:"
      );
      wrap.appendChild(intro);

      if (!repoClient.isConnected()) {
        wrap.appendChild(renderOfflineNotice());
      }

      const list = el("div", "code-index-list");
      for (const entry of entries) {
        const item = el("button", "code-index-item");
        item.type = "button";

        const top = el("div", "code-index-top");
        top.appendChild(el("span", "code-index-title", entry.title));
        if (entry.diffStatus && entry.diffStatus !== "unchanged") {
          top.appendChild(
            el("span", `diff-pill diff-${entry.diffStatus}`, diffLabel(entry.diffStatus))
          );
        }
        item.appendChild(top);
        item.appendChild(el("div", "code-index-sub", entry.subtitle));
        item.appendChild(
          el("div", "code-index-loc", formatLocation(entry.links[0], repoClient.getInspectMap().get(entry.links[0].key)))
        );

        item.addEventListener("click", () => {
          if (entry.kind === "actor") {
            setOverrideContext({
              title: entry.title,
              links: entry.links,
              sourceType: "actor",
              sourceId: entry.id,
            });
          } else if (entry.kind === "branch") {
            setOverrideContext({
              title: entry.title,
              links: entry.links,
              sourceType: "decision",
              sourceId: entry.branchId || entry.id,
            });
          } else if (callbacks && callbacks.onJumpToNode) {
            overrideContext = null;
            callbacks.onJumpToNode(entry.id);
          }
        });

        list.appendChild(item);
      }

      wrap.appendChild(list);
      containerEl.appendChild(wrap);
    }

    function renderOfflineNotice() {
      const note = el("div", "code-offline-banner");
      note.appendChild(
        el("div", "code-offline-title", "Standalone mode — live repo not connected")
      );
      note.appendChild(
        el(
          "div",
          "code-offline-desc",
          "Run seqwalk against a local repo to inspect live files and git diff:"
        )
      );
      note.appendChild(el("code", "code-offline-cmd", "seqwalk --repo <path> --open"));
      return note;
    }

    function renderCodeBody(ctx, link, data) {
      containerEl.innerHTML = "";
      const wrapper = el("div", "code-viewer");

      // Header with context title + optional back button for actor override
      const ctxBar = el("div", "code-context-bar");
      const titleGroup = el("div", "code-context-title-group");
      if (ctx.sourceType === "actor") {
        titleGroup.appendChild(el("span", "code-source-tag", "Actor"));
      } else if (ctx.sourceType === "decision") {
        titleGroup.appendChild(el("span", "code-source-tag is-alt", "Decision"));
      }
      titleGroup.appendChild(el("span", "code-context-title", ctx.title));
      ctxBar.appendChild(titleGroup);

      if (overrideContext) {
        const backBtn = el("button", "tool-btn btn-compact", "← Active step");
        backBtn.type = "button";
        backBtn.addEventListener("click", () => {
          overrideContext = null;
          if (latestAst && latestVm) update(latestAst, latestVm);
        });
        ctxBar.appendChild(backBtn);
      }
      wrapper.appendChild(ctxBar);

      // Multi-link switcher if step has >1 @code link
      if (ctx.links.length > 1) {
        const linkTabs = el("div", "code-link-tabs");
        ctx.links.forEach((l, idx) => {
          const baseName = l.file.split("/").pop();
          const btn = el(
            "button",
            `code-link-tab ${idx === selectedLinkIdx ? "is-active" : ""}`,
            l.label ? `${l.label} · ${baseName}` : baseName
          );
          btn.type = "button";
          btn.title = formatLocation(l, repoClient.getInspectMap().get(l.key));
          const inspect = repoClient.getInspectMap().get(l.key);
          const dStatus =
            (inspect && inspect.diffStatus !== "unchanged" && inspect.diffStatus) ||
            l.diffHint;
          if (dStatus && dStatus !== "unchanged") {
            btn.appendChild(el("span", `diff-dot diff-${dStatus}`));
          }
          btn.addEventListener("click", () => {
            selectedLinkIdx = idx;
            contextLines = 8;
            showFullFile = false;
            if (latestAst && latestVm) update(latestAst, latestVm);
          });
          linkTabs.appendChild(btn);
        });
        wrapper.appendChild(linkTabs);
      }

      // File metadata toolbar
      const toolbar = el("div", "code-file-toolbar");
      const pathRow = el("div", "code-path-row");
      const locText = formatLocation(link, data);
      const pathEl = el("span", "code-file-path", locText);
      pathEl.title = locText;
      pathRow.appendChild(pathEl);

      const effectiveDiff =
        (data && data.diffStatus && data.diffStatus !== "unchanged" && data.diffStatus) ||
        (!repoClient.isConnected() ? link.diffHint : null);
      if (effectiveDiff && effectiveDiff !== "unchanged") {
        pathRow.appendChild(
          el("span", `diff-pill diff-${effectiveDiff}`, diffLabel(effectiveDiff))
        );
      }
      toolbar.appendChild(pathRow);

      const actionRow = el("div", "code-action-row");
      const hasDiff = Boolean(data && data.diffLines && data.diffLines.length > 0);
      if (hasDiff) {
        const seg = el("div", "code-mode-toggle");
        const btnFile = el(
          "button",
          `code-mode-btn ${viewMode === "file" ? "is-active" : ""}`,
          "File"
        );
        btnFile.type = "button";
        btnFile.addEventListener("click", () => {
          viewMode = "file";
          renderCodeBody(ctx, link, data);
        });
        const btnDiff = el(
          "button",
          `code-mode-btn ${viewMode === "diff" ? "is-active" : ""}`,
          "Diff"
        );
        btnDiff.type = "button";
        btnDiff.addEventListener("click", () => {
          viewMode = "diff";
          renderCodeBody(ctx, link, data);
        });
        seg.appendChild(btnFile);
        seg.appendChild(btnDiff);
        actionRow.appendChild(seg);
      }

      if (data && data.vscodeUrl) {
        const vsLink = document.createElement("a");
        vsLink.className = "code-vscode-link";
        vsLink.href = data.vscodeUrl;
        vsLink.textContent = "VS Code ↗";
        vsLink.title = `Open ${locText} in VS Code`;
        actionRow.appendChild(vsLink);
      }

      toolbar.appendChild(actionRow);
      wrapper.appendChild(toolbar);

      // Drift warning banner if applicable
      if (data && data.drift) {
        const driftMsg = DRIFT_LABELS[data.drift] || `Notice: ${data.drift}`;
        wrapper.appendChild(el("div", "code-drift-banner", driftMsg));
      }

      // Offline fallback view
      if (!repoClient.isConnected()) {
        wrapper.appendChild(renderOfflineNotice());
        containerEl.appendChild(wrapper);
        return;
      }

      if (!data) {
        wrapper.appendChild(el("div", "code-loading", "Loading live code…"));
        containerEl.appendChild(wrapper);
        return;
      }

      const activeMode = viewMode === "diff" && hasDiff ? "diff" : data.exists ? "file" : hasDiff ? "diff" : "file";

      if (activeMode === "diff" && hasDiff) {
        const diffBox = el("div", "code-scroll-box");
        const table = el("table", "code-table is-diff");
        const tbody = document.createElement("tbody");
        let firstDiffTargetRow = null;
        const targetStart = data.resolvedStart || null;
        const targetEnd = data.resolvedEnd || targetStart;

        for (const dl of data.diffLines) {
          const tr = el("tr", `diff-line diff-line-${dl.type}`);
          if (dl.type === "hunk" || dl.type === "meta") {
            const td = el("td", "diff-hunk-cell", dl.text);
            td.colSpan = 4;
            tr.appendChild(td);
          } else {
            const lineNum = dl.newLine !== null ? dl.newLine : dl.oldLine;
            if (
              !firstDiffTargetRow &&
              targetStart !== null &&
              lineNum !== null &&
              lineNum >= targetStart &&
              lineNum <= targetEnd
            ) {
              firstDiffTargetRow = tr;
            }
            tr.appendChild(
              el("td", "code-ln", dl.oldLine !== null ? String(dl.oldLine) : "")
            );
            tr.appendChild(
              el("td", "code-ln", dl.newLine !== null ? String(dl.newLine) : "")
            );
            const sign = dl.type === "add" ? "+" : dl.type === "del" ? "−" : "";
            const gClass =
              dl.type === "add" ? "is-added" : dl.type === "del" ? "is-removed" : "";
            tr.appendChild(el("td", `code-gutter ${gClass}`, sign));
            tr.appendChild(el("td", "code-text", dl.text));
          }
          tbody.appendChild(tr);
        }

        table.appendChild(tbody);
        diffBox.appendChild(table);
        wrapper.appendChild(diffBox);

        if (firstDiffTargetRow && typeof firstDiffTargetRow.scrollIntoView === "function") {
          requestAnimationFrame(() => {
            firstDiffTargetRow.scrollIntoView({ block: "center", inline: "nearest" });
          });
        }
      } else if (data.exists && Array.isArray(data.lines)) {
        if (!showFullFile && data.viewStart > 1) {
          const expandTop = el("div", "code-expand-row");
          const btnMore = el("button", "code-expand-btn", `↑ Show more context (lines 1–${data.viewStart - 1} hidden)`);
          btnMore.type = "button";
          btnMore.addEventListener("click", () => {
            contextLines += 20;
            loadAndRenderLink(ctx, link);
          });
          const btnFull = el("button", "code-expand-btn", "Full file");
          btnFull.type = "button";
          btnFull.addEventListener("click", () => {
            showFullFile = true;
            loadAndRenderLink(ctx, link);
          });
          expandTop.appendChild(btnMore);
          expandTop.appendChild(btnFull);
          wrapper.appendChild(expandTop);
        }

        const codeBox = el("div", "code-scroll-box");
        const table = el("table", "code-table");
        const tbody = document.createElement("tbody");
        let firstHighlightRow = null;

        for (const line of data.lines) {
          const classes = ["code-line"];
          if (line.inRange) classes.push("is-linked");
          if (line.diffKind) classes.push(`has-diff-${line.diffKind}`);
          const tr = el("tr", classes.join(" "));
          if (line.inRange && !firstHighlightRow) firstHighlightRow = tr;

          const lnCell = el("td", "code-ln");
          if (data.vscodeUrl) {
            const baseVs = data.vscodeUrl.replace(/:\d+$/, "");
            const a = document.createElement("a");
            a.href = `${baseVs}:${line.number}`;
            a.className = "code-ln-link";
            a.textContent = String(line.number);
            a.title = `Open line ${line.number} in VS Code`;
            lnCell.appendChild(a);
          } else {
            lnCell.textContent = String(line.number);
          }
          tr.appendChild(lnCell);

          const gutter = el(
            "td",
            `code-gutter ${line.diffKind ? `is-${line.diffKind}` : ""}`,
            line.diffKind === "added" ? "+" : line.diffKind === "modified" ? "~" : ""
          );
          tr.appendChild(gutter);

          tr.appendChild(el("td", "code-text", line.text));
          tbody.appendChild(tr);
        }

        table.appendChild(tbody);
        codeBox.appendChild(table);
        wrapper.appendChild(codeBox);

        if (!showFullFile && data.viewEnd < data.totalLines) {
          const expandBot = el("div", "code-expand-row");
          const btnMore = el(
            "button",
            "code-expand-btn",
            `↓ Show more (${data.totalLines - data.viewEnd} lines below)`
          );
          btnMore.type = "button";
          btnMore.addEventListener("click", () => {
            contextLines += 20;
            loadAndRenderLink(ctx, link);
          });
          expandBot.appendChild(btnMore);
          wrapper.appendChild(expandBot);
        }

        if (firstHighlightRow && typeof firstHighlightRow.scrollIntoView === "function") {
          requestAnimationFrame(() => {
            firstHighlightRow.scrollIntoView({ block: "center", inline: "nearest" });
          });
        }
      } else {
        wrapper.appendChild(
          el("div", "code-empty-desc", "Unable to preview this file in the current repo.")
        );
      }

      containerEl.appendChild(wrapper);
    }

    async function loadAndRenderLink(ctx, link) {
      const seq = ++requestSeq;
      if (!repoClient.isConnected()) {
        renderCodeBody(ctx, link, null);
        return;
      }

      const fetchOpts = { context: contextLines, full: showFullFile };
      const cached =
        repoClient.getCachedCode && repoClient.getCachedCode(link, fetchOpts);
      if (cached) {
        if (!cached.hasFileDiff && viewMode === "diff" && (!cached.diffLines || cached.diffLines.length === 0)) {
          viewMode = "file";
        }
        renderCodeBody(ctx, link, cached);
        return;
      }

      renderCodeBody(ctx, link, null);
      try {
        const data = await repoClient.fetchCode(link, fetchOpts);
        if (seq !== requestSeq) return;
        if (!data || !data.hasFileDiff) {
          if (viewMode === "diff" && (!data || !data.diffLines || data.diffLines.length === 0)) {
            viewMode = "file";
          }
        }
        renderCodeBody(ctx, link, data);
      } catch (_) {
        if (seq !== requestSeq) return;
        renderCodeBody(ctx, link, {
          exists: false,
          drift: "unreadable",
          diffStatus: "unchanged",
        });
      }
    }

    function update(ast, vm) {
      latestAst = ast;
      latestVm = vm;
      if (!ast || !vm) return;

      const stepIdentity = `${vm.phase}|${vm.activeNodeId || ""}|${vm.pendingDecisionId || ""}`;
      if (stepIdentity !== lastContextKey) {
        lastContextKey = stepIdentity;
        overrideContext = null;
        selectedLinkIdx = 0;
        contextLines = 8;
        showFullFile = false;
      }

      const ctx = resolveActiveContext(vm);
      if (!ctx || ctx.links.length === 0) {
        renderEmptyOrIndex(ast, vm);
        return;
      }

      if (selectedLinkIdx >= ctx.links.length) selectedLinkIdx = 0;
      const activeLink = ctx.links[selectedLinkIdx];
      loadAndRenderLink(ctx, activeLink);
    }

    return {
      update,
      setOverrideContext,
      clearOverrideContext,
    };
  }

  const api = { createCodeView };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    global.SeqPlayer = global.SeqPlayer || {};
    global.SeqPlayer.createCodeView = createCodeView;
  }
})(typeof window !== "undefined" ? window : globalThis);

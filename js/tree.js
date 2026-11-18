(function (global) {
  "use strict";

  const OPT_ENTER = "__opt_enter__";
  const OPT_SKIP = "__opt_skip__";

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function actorLabel(participantById, id) {
    const p = participantById && participantById.get(id);
    return p ? p.label : id;
  }

  function diffGlyph(status) {
    if (status === "added") return "+";
    if (status === "modified") return "~";
    if (status === "removed") return "−";
    return null;
  }

  function createTreeView(containerEl, breadcrumbEl, callbacks) {
    let showFullTree = false;

    function setShowFullTree(enabled) {
      showFullTree = Boolean(enabled);
    }

    function getDiffStatus(codeLinks, manualDiff, inspectMap) {
      if (global.SeqPlayer && global.SeqPlayer.resolveElementDiffStatus) {
        return global.SeqPlayer.resolveElementDiffStatus(codeLinks, manualDiff, inspectMap);
      }
      return manualDiff || "unchanged";
    }

    function appendCodeChip(parent, codeLinks, diffStatus, onInspect) {
      const hasLinks = Array.isArray(codeLinks) && codeLinks.length > 0;
      const glyph = diffGlyph(diffStatus);
      if (!hasLinks && !glyph) return;

      const chip = el(
        "span",
        `tree-code-chip ${glyph ? `diff-${diffStatus}` : ""}`,
        glyph || "</>"
      );
      chip.title = hasLinks
        ? `Open code: ${codeLinks.map((l) => l.file).join(", ")}`
        : `Diff: ${diffStatus}`;
      if (hasLinks && onInspect) {
        chip.addEventListener("click", (e) => {
          e.stopPropagation();
          onInspect();
        });
      }
      parent.appendChild(chip);
    }

    function isNodeVisibleInTraversal(node, vm) {
      if (showFullTree) return true;
      if (node.type === "message" || node.type === "note") {
        return vm.visitedStepIds.has(node.id) || vm.activeNodeId === node.id;
      }
      if (node.type === "alt" || node.type === "opt") {
        return vm.reachedDecisionIds.has(node.id);
      }
      if (node.type === "loop") {
        return node.nodes.some((child) => isNodeVisibleInTraversal(child, vm));
      }
      return false;
    }

    function renderBreadcrumbs(vm) {
      if (!breadcrumbEl) return;
      breadcrumbEl.innerHTML = "";
      if (vm.breadcrumbs.length === 0) {
        breadcrumbEl.hidden = true;
        return;
      }
      breadcrumbEl.hidden = false;
      breadcrumbEl.appendChild(el("span", "crumb-prefix", "Path:"));
      vm.breadcrumbs.forEach((crumb, idx) => {
        if (idx > 0) breadcrumbEl.appendChild(el("span", "crumb-sep", "›"));
        const chip = el("button", "crumb-chip", crumb.label);
        chip.type = "button";
        chip.title = "Return to this decision";
        chip.addEventListener("click", () => {
          if (callbacks && callbacks.onJumpToNode) {
            callbacks.onJumpToNode(crumb.decisionId);
          }
        });
        breadcrumbEl.appendChild(chip);
      });
    }

    function renderNodeList(nodes, vm, listContext, inspectMap) {
      const ul = el("ul", "tree-list");

      for (const node of nodes) {
        const inUntaken = Boolean(listContext && listContext.isUntakenBranch);
        const visible = inUntaken || isNodeVisibleInTraversal(node, vm);
        if (!visible) continue;

        const li = el("li", "tree-item");

        if (node.type === "message") {
          const isActive = vm.activeNodeId === node.id;
          const isVisited = vm.visitedStepIds.has(node.id);
          const isUntaken = inUntaken || vm.untakenNodeIds.has(node.id);
          const stepNum = vm.stepNumberById.get(node.id);
          const diffStatus = getDiffStatus(node.codeLinks, node.manualDiff, inspectMap);

          const row = el(
            "button",
            [
              "tree-node",
              "tree-step",
              `tree-kind-${node.messageKind}`,
              isActive ? "is-active" : "",
              isVisited && !isActive ? "is-visited" : "",
              isUntaken ? "is-untaken" : "",
              !isActive && !isVisited && !isUntaken ? "is-pending" : "",
            ]
              .filter(Boolean)
              .join(" ")
          );
          row.type = "button";
          row.setAttribute("data-tree-node-id", node.id);

          const markerText = isActive
            ? "▶"
            : isVisited
            ? "●"
            : isUntaken
            ? "·"
            : "○";
          row.appendChild(el("span", "tree-marker", markerText));

          const body = el("div", "tree-step-body");
          const topLine = el("div", "tree-step-head");

          if (stepNum && !isUntaken) {
            topLine.appendChild(el("span", "tree-step-num", `${stepNum}.`));
          }

          const arrowGlyph = node.lineStyle === "dashed" ? "⇢" : "→";
          const route = `${actorLabel(vm.participantById, node.from)} ${arrowGlyph} ${actorLabel(vm.participantById, node.to)}`;
          topLine.appendChild(el("span", "tree-step-route", route));

          appendCodeChip(topLine, node.codeLinks, diffStatus, () => {
            if (callbacks && callbacks.onInspectNode) {
              callbacks.onInspectNode(node.id);
            }
          });

          const kindTag = el(
            "span",
            `tree-kind-badge kind-${node.messageKind}`,
            node.messageKind === "response" ? "RES" : "REQ"
          );
          topLine.appendChild(kindTag);
          body.appendChild(topLine);

          body.appendChild(
            el("div", "tree-step-msg", node.text.replace(/\n/g, " "))
          );
          row.appendChild(body);

          row.addEventListener("click", () => {
            if (callbacks && callbacks.onJumpToNode) {
              callbacks.onJumpToNode(node.id);
            }
          });

          li.appendChild(row);
        } else if (node.type === "note") {
          const isActive = vm.activeNodeId === node.id;
          const isVisited = vm.visitedStepIds.has(node.id);
          const isUntaken = inUntaken || vm.untakenNodeIds.has(node.id);
          const stepNum = vm.stepNumberById.get(node.id);
          const diffStatus = getDiffStatus(node.codeLinks, node.manualDiff, inspectMap);

          const row = el(
            "button",
            [
              "tree-node",
              "tree-step",
              "tree-kind-note",
              isActive ? "is-active" : "",
              isVisited && !isActive ? "is-visited" : "",
              isUntaken ? "is-untaken" : "",
              !isActive && !isVisited && !isUntaken ? "is-pending" : "",
            ]
              .filter(Boolean)
              .join(" ")
          );
          row.type = "button";
          row.appendChild(
            el("span", "tree-marker", isActive ? "▶" : isVisited ? "●" : isUntaken ? "·" : "○")
          );
          const body = el("div", "tree-step-body");
          const head = el("div", "tree-step-head");
          if (stepNum && !isUntaken) head.appendChild(el("span", "tree-step-num", `${stepNum}.`));
          head.appendChild(el("span", "tree-step-route", "Note"));
          appendCodeChip(head, node.codeLinks, diffStatus, () => {
            if (callbacks && callbacks.onInspectNode) callbacks.onInspectNode(node.id);
          });
          body.appendChild(head);
          body.appendChild(el("div", "tree-step-msg", node.text.replace(/\n/g, " ")));
          row.appendChild(body);

          row.addEventListener("click", () => {
            if (callbacks && callbacks.onJumpToNode) callbacks.onJumpToNode(node.id);
          });
          li.appendChild(row);
        } else if (node.type === "alt") {
          const isPending =
            !inUntaken &&
            vm.phase === "awaiting_choice" &&
            vm.pendingDecisionId === node.id;
          const chosenId = inUntaken ? null : vm.choices[node.id];

          const decisionBox = el(
            "div",
            [
              "tree-decision",
              isPending ? "is-pending-decision" : "",
              chosenId ? "is-decided" : "",
              inUntaken ? "is-untaken" : "",
            ]
              .filter(Boolean)
              .join(" ")
          );

          const header = el("button", "tree-decision-header");
          header.type = "button";
          header.appendChild(el("span", "tree-diamond", "◆"));
          header.appendChild(el("span", "tree-decision-tag", "ALT"));
          header.appendChild(
            el(
              "span",
              "tree-decision-status",
              isPending
                ? "Choose next branch"
                : chosenId
                ? "Branch chosen"
                : "Alternative"
            )
          );
          header.addEventListener("click", () => {
            if (callbacks && callbacks.onJumpToNode) callbacks.onJumpToNode(node.id);
          });
          decisionBox.appendChild(header);

          const branchesWrap = el("ul", "tree-branches");
          node.branches.forEach((branch, idx) => {
            const isChosen = chosenId === branch.id;
            const isNotChosen =
              inUntaken || (Boolean(chosenId) && chosenId !== branch.id);
            const diffStatus = getDiffStatus(branch.codeLinks, branch.manualDiff, inspectMap);

            const branchLi = el(
              "li",
              [
                "tree-branch",
                isPending ? "is-option-available" : "",
                isChosen ? "is-chosen" : "",
                isNotChosen ? "is-not-chosen" : "",
              ]
                .filter(Boolean)
                .join(" ")
            );

            const branchBtn = el("button", "tree-branch-header");
            branchBtn.type = "button";
            branchBtn.title = isNotChosen
              ? "Switch to this alternative branch"
              : isPending
              ? `Choose branch ${idx + 1}`
              : "Active branch";

            const icon = isChosen
              ? "✓"
              : isNotChosen
              ? "⊘"
              : isPending
              ? `${idx + 1}`
              : "◇";
            branchBtn.appendChild(el("span", "tree-branch-icon", icon));
            branchBtn.appendChild(el("span", "tree-branch-label", branch.label));
            appendCodeChip(branchBtn, branch.codeLinks, diffStatus, () => {
              if (callbacks && callbacks.onInspectBranch) {
                callbacks.onInspectBranch(node.id, branch.id, branch);
              }
            });
            if (isNotChosen && !inUntaken) {
              branchBtn.appendChild(el("span", "tree-branch-badge", "not chosen"));
            }

            branchBtn.addEventListener("click", () => {
              if (callbacks && callbacks.onSelectBranch) {
                callbacks.onSelectBranch(node.id, branch.id);
              }
            });

            branchLi.appendChild(branchBtn);

            if (isChosen || isNotChosen || showFullTree) {
              if (branch.nodes.length > 0) {
                const subList = renderNodeList(
                  branch.nodes,
                  vm,
                  { isUntakenBranch: isNotChosen },
                  inspectMap
                );
                if (subList.childElementCount > 0) {
                  branchLi.appendChild(subList);
                }
              } else if (isChosen || isNotChosen) {
                branchLi.appendChild(el("div", "tree-empty-branch", "(no actions)"));
              }
            }

            branchesWrap.appendChild(branchLi);
          });

          decisionBox.appendChild(branchesWrap);
          li.appendChild(decisionBox);
        } else if (node.type === "opt") {
          const isPending =
            !inUntaken &&
            vm.phase === "awaiting_choice" &&
            vm.pendingDecisionId === node.id;
          const chosen = inUntaken ? null : vm.choices[node.id];
          const diffStatus = getDiffStatus(node.codeLinks, node.manualDiff, inspectMap);

          const decisionBox = el(
            "div",
            [
              "tree-decision",
              isPending ? "is-pending-decision" : "",
              chosen ? "is-decided" : "",
              inUntaken ? "is-untaken" : "",
            ]
              .filter(Boolean)
              .join(" ")
          );

          const header = el("button", "tree-decision-header");
          header.type = "button";
          header.appendChild(el("span", "tree-diamond", "◆"));
          header.appendChild(el("span", "tree-decision-tag", "OPT"));
          header.appendChild(
            el(
              "span",
              "tree-decision-status",
              isPending ? "Take or skip?" : chosen === OPT_SKIP ? "Skipped" : "Taken"
            )
          );
          header.addEventListener("click", () => {
            if (callbacks && callbacks.onJumpToNode) callbacks.onJumpToNode(node.id);
          });
          decisionBox.appendChild(header);

          const branchesWrap = el("ul", "tree-branches");

          const enterChosen = chosen === OPT_ENTER;
          const enterSkipped = inUntaken || chosen === OPT_SKIP;
          const enterLi = el(
            "li",
            [
              "tree-branch",
              isPending ? "is-option-available" : "",
              enterChosen ? "is-chosen" : "",
              enterSkipped ? "is-not-chosen" : "",
            ]
              .filter(Boolean)
              .join(" ")
          );
          const enterBtn = el("button", "tree-branch-header");
          enterBtn.type = "button";
          enterBtn.appendChild(
            el("span", "tree-branch-icon", enterChosen ? "✓" : enterSkipped ? "⊘" : "1")
          );
          enterBtn.appendChild(el("span", "tree-branch-label", node.label));
          appendCodeChip(enterBtn, node.codeLinks, diffStatus, () => {
            if (callbacks && callbacks.onInspectBranch) {
              callbacks.onInspectBranch(node.id, OPT_ENTER, node);
            }
          });
          if (enterSkipped && !inUntaken) {
            enterBtn.appendChild(el("span", "tree-branch-badge", "not chosen"));
          }
          enterBtn.addEventListener("click", () => {
            if (callbacks && callbacks.onSelectBranch) {
              callbacks.onSelectBranch(node.id, OPT_ENTER);
            }
          });
          enterLi.appendChild(enterBtn);

          if (enterChosen || enterSkipped || showFullTree) {
            const subList = renderNodeList(
              node.nodes,
              vm,
              { isUntakenBranch: enterSkipped },
              inspectMap
            );
            if (subList.childElementCount > 0) enterLi.appendChild(subList);
          }
          branchesWrap.appendChild(enterLi);

          const skipChosen = chosen === OPT_SKIP;
          const skipNotChosen = inUntaken || chosen === OPT_ENTER;
          const skipLi = el(
            "li",
            [
              "tree-branch",
              isPending ? "is-option-available" : "",
              skipChosen ? "is-chosen" : "",
              skipNotChosen ? "is-not-chosen" : "",
            ]
              .filter(Boolean)
              .join(" ")
          );
          const skipBtn = el("button", "tree-branch-header");
          skipBtn.type = "button";
          skipBtn.appendChild(
            el("span", "tree-branch-icon", skipChosen ? "✓" : skipNotChosen ? "⊘" : "2")
          );
          skipBtn.appendChild(el("span", "tree-branch-label", `Skip (${node.label})`));
          if (skipNotChosen && !inUntaken) {
            skipBtn.appendChild(el("span", "tree-branch-badge", "not chosen"));
          }
          skipBtn.addEventListener("click", () => {
            if (callbacks && callbacks.onSelectBranch) {
              callbacks.onSelectBranch(node.id, OPT_SKIP);
            }
          });
          skipLi.appendChild(skipBtn);
          branchesWrap.appendChild(skipLi);

          decisionBox.appendChild(branchesWrap);
          li.appendChild(decisionBox);
        } else if (node.type === "loop") {
          const loopBox = el(
            "div",
            ["tree-loop", inUntaken ? "is-untaken" : ""].filter(Boolean).join(" ")
          );
          const loopHeader = el("div", "tree-loop-header");
          loopHeader.appendChild(el("span", "tree-loop-tag", "LOOP"));
          loopHeader.appendChild(el("span", "tree-loop-label", node.label));
          loopBox.appendChild(loopHeader);
          const sub = renderNodeList(
            node.nodes,
            vm,
            { isUntakenBranch: inUntaken },
            inspectMap
          );
          if (sub.childElementCount > 0) loopBox.appendChild(sub);
          li.appendChild(loopBox);
        }

        ul.appendChild(li);
      }

      return ul;
    }

    function update(ast, vm, inspectMap) {
      containerEl.innerHTML = "";
      renderBreadcrumbs(vm);

      if (!ast) return;

      if (vm.phase === "idle" && !showFullTree) {
        const empty = el("div", "tree-empty-state");
        empty.appendChild(el("p", "tree-empty-title", "Ready to traverse"));
        empty.appendChild(
          el(
            "p",
            "tree-empty-desc",
            "Press Start or Next to step through the sequence. Branch decisions and unchosen alternatives will appear here as you go."
          )
        );
        containerEl.appendChild(empty);
        return;
      }

      const rootList = renderNodeList(ast.nodes, vm, null, inspectMap);
      containerEl.appendChild(rootList);

      if (vm.phase === "completed") {
        containerEl.appendChild(el("div", "tree-complete-banner", "✓ Sequence complete"));
      }

      const activeEl =
        containerEl.querySelector(".tree-node.is-active") ||
        containerEl.querySelector(".tree-decision.is-pending-decision");
      if (activeEl && typeof activeEl.scrollIntoView === "function") {
        activeEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }

    return {
      update,
      setShowFullTree,
      getShowFullTree: () => showFullTree,
    };
  }

  const api = { createTreeView };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    global.SeqPlayer = global.SeqPlayer || {};
    global.SeqPlayer.createTreeView = createTreeView;
  }
})(typeof window !== "undefined" ? window : globalThis);

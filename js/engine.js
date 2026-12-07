(function (global) {
  "use strict";

  const OPT_ENTER = "__opt_enter__";
  const OPT_SKIP = "__opt_skip__";

  function indexAST(ast) {
    const nodeById = new Map();
    const parentById = new Map();
    const branchById = new Map();
    const participantById = new Map();

    for (const p of ast.participants) {
      participantById.set(p.id, p);
    }

    function walkList(list, parentId, branchId) {
      for (let i = 0; i < list.length; i++) {
        const node = list[i];
        nodeById.set(node.id, node);
        parentById.set(node.id, { parentId, branchId, list, index: i });

        if (node.type === "alt") {
          for (let b = 0; b < node.branches.length; b++) {
            const branch = node.branches[b];
            branchById.set(branch.id, {
              altId: node.id,
              branch,
              branchIndex: b,
            });
            walkList(branch.nodes, node.id, branch.id);
          }
        } else if (node.type === "opt" || node.type === "loop") {
          walkList(node.nodes, node.id, null);
        }
      }
    }

    walkList(ast.nodes, null, null);

    return { nodeById, parentById, branchById, participantById };
  }

  function collectSubtreeIds(nodes, nodeSet, branchSet) {
    for (const node of nodes) {
      nodeSet.add(node.id);
      if (node.type === "alt") {
        for (const branch of node.branches) {
          if (branchSet) branchSet.add(branch.id);
          collectSubtreeIds(branch.nodes, nodeSet, branchSet);
        }
      } else if (node.type === "opt" || node.type === "loop") {
        collectSubtreeIds(node.nodes, nodeSet, branchSet);
      }
    }
  }

  function countStepsRange(nodes, choices) {
    let min = 0;
    let max = 0;
    for (const node of nodes) {
      if (node.type === "message" || node.type === "note") {
        min += 1;
        max += 1;
      } else if (node.type === "loop") {
        const inner = countStepsRange(node.nodes, choices);
        min += inner.min;
        max += inner.max;
      } else if (node.type === "alt") {
        const chosenId = choices[node.id];
        if (chosenId) {
          const branch = node.branches.find((b) => b.id === chosenId);
          if (branch) {
            const inner = countStepsRange(branch.nodes, choices);
            min += inner.min;
            max += inner.max;
          }
        } else if (node.branches.length > 0) {
          let bMin = Infinity;
          let bMax = 0;
          for (const branch of node.branches) {
            const inner = countStepsRange(branch.nodes, choices);
            if (inner.min < bMin) bMin = inner.min;
            if (inner.max > bMax) bMax = inner.max;
          }
          min += bMin === Infinity ? 0 : bMin;
          max += bMax;
        }
      } else if (node.type === "opt") {
        const chosen = choices[node.id];
        if (chosen === OPT_ENTER) {
          const inner = countStepsRange(node.nodes, choices);
          min += inner.min;
          max += inner.max;
        } else if (chosen !== OPT_SKIP) {
          const inner = countStepsRange(node.nodes, choices);
          max += inner.max;
        }
      }
    }
    return { min, max };
  }

  function createEngine(ast) {
    const index = indexAST(ast);

    let state = makeInitialState();

    function makeInitialState() {
      return {
        phase: "idle",
        currentNodeId: null,
        pendingDecisionId: null,
        choices: {},
        history: [],
      };
    }

    function snapshotState(s) {
      return {
        phase: s.phase,
        currentNodeId: s.currentNodeId,
        pendingDecisionId: s.pendingDecisionId,
        choices: { ...s.choices },
      };
    }

    function enterNode(node) {
      if (!node) {
        return { phase: "completed", currentNodeId: null, pendingDecisionId: null };
      }
      if (node.type === "message" || node.type === "note") {
        return { phase: "step", currentNodeId: node.id, pendingDecisionId: null };
      }
      if (node.type === "loop") {
        if (node.nodes.length > 0) return enterNode(node.nodes[0]);
        return findNextAfter(node.id);
      }
      if (node.type === "alt" || node.type === "opt") {
        return { phase: "awaiting_choice", currentNodeId: null, pendingDecisionId: node.id };
      }
      return findNextAfter(node.id);
    }

    function findNextAfter(nodeId) {
      let curId = nodeId;
      while (curId !== null) {
        const loc = index.parentById.get(curId);
        if (!loc) break;
        if (loc.index + 1 < loc.list.length) {
          return enterNode(loc.list[loc.index + 1]);
        }
        curId = loc.parentId;
      }
      return { phase: "completed", currentNodeId: null, pendingDecisionId: null };
    }

    function getDecisionOptions(decisionId) {
      const node = index.nodeById.get(decisionId);
      if (!node) return [];
      if (node.type === "alt") {
        return node.branches.map((branch, idx) => ({
          decisionId: node.id,
          branchId: branch.id,
          label: branch.label,
          index: idx + 1,
          kind: idx === 0 ? "alt" : "else",
          codeLinks: branch.codeLinks || [],
        }));
      }
      if (node.type === "opt") {
        return [
          {
            decisionId: node.id,
            branchId: OPT_ENTER,
            label: node.label,
            index: 1,
            kind: "opt",
            codeLinks: node.codeLinks || [],
          },
          {
            decisionId: node.id,
            branchId: OPT_SKIP,
            label: `Skip (${node.label})`,
            index: 2,
            kind: "skip",
            codeLinks: [],
          },
        ];
      }
      return [];
    }

    function applyTransition(nextPos, extraChoices) {
      const prevSnap = snapshotState(state);
      const nextHistory = state.history.concat([prevSnap]);
      state = {
        phase: nextPos.phase,
        currentNodeId: nextPos.currentNodeId,
        pendingDecisionId: nextPos.pendingDecisionId,
        choices: extraChoices ? { ...state.choices, ...extraChoices } : { ...state.choices },
        history: nextHistory,
      };
      return getViewModel();
    }

    function start() {
      if (state.phase !== "idle") return getViewModel();
      const first = ast.nodes.length > 0 ? enterNode(ast.nodes[0]) : {
        phase: "completed",
        currentNodeId: null,
        pendingDecisionId: null,
      };
      return applyTransition(first);
    }

    function next() {
      if (state.phase === "idle") {
        return start();
      }
      if (state.phase === "awaiting_choice" || state.phase === "completed") {
        return getViewModel();
      }
      const nextPos = findNextAfter(state.currentNodeId);
      return applyTransition(nextPos);
    }

    function selectBranch(decisionId, branchId) {
      if (state.phase === "awaiting_choice" && state.pendingDecisionId === decisionId) {
        const node = index.nodeById.get(decisionId);
        if (!node) return getViewModel();

        let nextPos;
        if (node.type === "alt") {
          const branch = node.branches.find((b) => b.id === branchId);
          if (!branch) return getViewModel();
          nextPos =
            branch.nodes.length > 0
              ? enterNode(branch.nodes[0])
              : findNextAfter(node.id);
        } else if (node.type === "opt") {
          if (branchId === OPT_ENTER) {
            nextPos =
              node.nodes.length > 0
                ? enterNode(node.nodes[0])
                : findNextAfter(node.id);
          } else if (branchId === OPT_SKIP) {
            nextPos = findNextAfter(node.id);
          } else {
            return getViewModel();
          }
        } else {
          return getViewModel();
        }

        return applyTransition(nextPos, { [decisionId]: branchId });
      }

      return switchBranch(decisionId, branchId);
    }

    function buildRequiredChoicesFor(targetId) {
      const required = {};
      let curId = targetId;
      while (curId !== null) {
        const loc = index.parentById.get(curId);
        if (!loc || !loc.parentId) break;
        const parent = index.nodeById.get(loc.parentId);
        if (parent && parent.type === "alt" && loc.branchId) {
          required[parent.id] = loc.branchId;
        } else if (parent && parent.type === "opt") {
          required[parent.id] = OPT_ENTER;
        }
        curId = loc.parentId;
      }
      return required;
    }

    function replayUntil(stopPredicate, choiceGuide) {
      state = makeInitialState();
      if (stopPredicate(state)) return getViewModel();

      start();
      let safety = 0;
      while (safety++ < 5000) {
        if (stopPredicate(state)) return getViewModel();
        if (state.phase === "completed") return getViewModel();

        if (state.phase === "awaiting_choice") {
          const guided = choiceGuide[state.pendingDecisionId];
          if (!guided) return getViewModel();
          selectBranch(state.pendingDecisionId, guided);
        } else {
          next();
        }
      }
      return getViewModel();
    }

    function switchBranch(decisionId, branchId) {
      const decisionNode = index.nodeById.get(decisionId);
      if (!decisionNode) return getViewModel();

      const requiredAncestors = buildRequiredChoicesFor(decisionId);
      const guide = { ...state.choices, ...requiredAncestors };

      const descNodes = new Set();
      if (decisionNode.type === "alt") {
        for (const b of decisionNode.branches) collectSubtreeIds(b.nodes, descNodes);
      } else if (decisionNode.type === "opt") {
        collectSubtreeIds(decisionNode.nodes, descNodes);
      }
      for (const id of descNodes) delete guide[id];

      replayUntil(
        (s) => s.phase === "awaiting_choice" && s.pendingDecisionId === decisionId,
        guide
      );

      if (state.phase === "awaiting_choice" && state.pendingDecisionId === decisionId) {
        return selectBranch(decisionId, branchId);
      }
      return getViewModel();
    }

    function jumpToNode(targetNodeId) {
      const node = index.nodeById.get(targetNodeId);
      if (!node) return getViewModel();

      const required = buildRequiredChoicesFor(targetNodeId);
      const guide = { ...state.choices, ...required };

      if (node.type === "alt" || node.type === "opt") {
        delete guide[targetNodeId];
        return replayUntil(
          (s) => s.phase === "awaiting_choice" && s.pendingDecisionId === targetNodeId,
          guide
        );
      }

      return replayUntil(
        (s) => s.phase === "step" && s.currentNodeId === targetNodeId,
        guide
      );
    }

    function prev() {
      if (state.history.length === 0) {
        if (state.phase !== "idle") {
          state = makeInitialState();
        }
        return getViewModel();
      }
      const prevSnap = state.history[state.history.length - 1];
      state = {
        phase: prevSnap.phase,
        currentNodeId: prevSnap.currentNodeId,
        pendingDecisionId: prevSnap.pendingDecisionId,
        choices: { ...prevSnap.choices },
        history: state.history.slice(0, -1),
      };
      return getViewModel();
    }

    function reset() {
      state = makeInitialState();
      return getViewModel();
    }

    function getActiveCodeContext(vmActiveNode, pendingOptions) {
      if (vmActiveNode && vmActiveNode.codeLinks && vmActiveNode.codeLinks.length > 0) {
        return {
          title:
            vmActiveNode.type === "message"
              ? vmActiveNode.text.replace(/\n/g, " ")
              : "Note",
          links: vmActiveNode.codeLinks,
          sourceType: vmActiveNode.type,
          sourceId: vmActiveNode.id,
        };
      }
      if (state.phase === "awaiting_choice" && pendingOptions.length > 0) {
        const branchLinks = [];
        const seenKeys = new Set();
        for (const opt of pendingOptions) {
          for (const link of opt.codeLinks || []) {
            const key = link.key || `${link.file}:${link.startLine || ""}-${link.endLine || ""}:${link.anchor || ""}`;
            if (seenKeys.has(key)) continue;
            seenKeys.add(key);
            branchLinks.push({
              ...link,
              label: link.label || opt.label,
            });
          }
        }
        if (branchLinks.length > 0) {
          return {
            title: "Branch conditions",
            links: branchLinks,
            sourceType: "decision",
            sourceId: state.pendingDecisionId,
          };
        }
      }
      return { title: "", links: [], sourceType: null, sourceId: null };
    }

    function getViewModel() {
      const visitedStepIds = new Set();
      const reachedDecisionIds = new Set();
      const traversedOrder = [];

      for (const snap of state.history) {
        if (snap.phase === "step" && snap.currentNodeId) {
          visitedStepIds.add(snap.currentNodeId);
          traversedOrder.push(snap.currentNodeId);
        }
        if (snap.phase === "awaiting_choice" && snap.pendingDecisionId) {
          reachedDecisionIds.add(snap.pendingDecisionId);
        }
      }

      if (state.phase === "awaiting_choice" && state.pendingDecisionId) {
        reachedDecisionIds.add(state.pendingDecisionId);
      }

      for (const decisionId of Object.keys(state.choices)) {
        reachedDecisionIds.add(decisionId);
      }

      const activeNode =
        state.phase === "step" && state.currentNodeId
          ? index.nodeById.get(state.currentNodeId)
          : null;

      const stepNumberById = new Map();
      let stepCounter = 0;
      for (const id of traversedOrder) {
        if (!stepNumberById.has(id)) {
          stepCounter++;
          stepNumberById.set(id, stepCounter);
        }
      }
      if (activeNode && !stepNumberById.has(activeNode.id)) {
        stepCounter++;
        stepNumberById.set(activeNode.id, stepCounter);
      }

      const untakenBranchIds = new Set();
      const untakenNodeIds = new Set();
      const breadcrumbs = [];

      const seenDecisions = new Set();
      function collectDecisionMeta(nodes) {
        for (const node of nodes) {
          if (node.type === "alt") {
            const chosenId = state.choices[node.id];
            if (chosenId && !seenDecisions.has(node.id)) {
              seenDecisions.add(node.id);
              for (const branch of node.branches) {
                if (branch.id === chosenId) {
                  breadcrumbs.push({
                    decisionId: node.id,
                    branchId: branch.id,
                    label: branch.label,
                  });
                  collectDecisionMeta(branch.nodes);
                } else {
                  untakenBranchIds.add(branch.id);
                  collectSubtreeIds(branch.nodes, untakenNodeIds, untakenBranchIds);
                }
              }
            }
          } else if (node.type === "opt") {
            const chosen = state.choices[node.id];
            if (chosen && !seenDecisions.has(node.id)) {
              seenDecisions.add(node.id);
              if (chosen === OPT_SKIP) {
                breadcrumbs.push({
                  decisionId: node.id,
                  branchId: OPT_SKIP,
                  label: `Skipped: ${node.label}`,
                });
                collectSubtreeIds(node.nodes, untakenNodeIds, untakenBranchIds);
              } else {
                breadcrumbs.push({
                  decisionId: node.id,
                  branchId: OPT_ENTER,
                  label: node.label,
                });
                collectDecisionMeta(node.nodes);
              }
            }
          } else if (node.type === "loop") {
            collectDecisionMeta(node.nodes);
          }
        }
      }
      collectDecisionMeta(ast.nodes);

      const activeActors = {
        from: null,
        to: null,
        involved: new Set(),
      };
      if (activeNode) {
        if (activeNode.type === "message") {
          activeActors.from = activeNode.from;
          activeActors.to = activeNode.to;
          activeActors.involved.add(activeNode.from);
          activeActors.involved.add(activeNode.to);
        } else if (activeNode.type === "note") {
          for (const pId of activeNode.participants) {
            activeActors.involved.add(pId);
          }
        }
      }

      const range = countStepsRange(ast.nodes, state.choices);
      const activeStepNumber = activeNode
        ? stepNumberById.get(activeNode.id)
        : stepCounter;

      const pendingOptions =
        state.phase === "awaiting_choice" && state.pendingDecisionId
          ? getDecisionOptions(state.pendingDecisionId)
          : [];

      const activeCodeContext = getActiveCodeContext(activeNode, pendingOptions);

      return {
        phase: state.phase,
        activeNodeId: activeNode ? activeNode.id : null,
        activeNode,
        pendingDecisionId: state.pendingDecisionId,
        pendingOptions,
        activeCodeContext,
        choices: { ...state.choices },
        visitedStepIds,
        reachedDecisionIds,
        untakenBranchIds,
        untakenNodeIds,
        stepNumberById,
        activeStepNumber,
        minTotalSteps: range.min,
        maxTotalSteps: range.max,
        activeActors,
        breadcrumbs,
        canStart: state.phase === "idle",
        canPrev: state.phase !== "idle",
        canNext: state.phase === "idle" || state.phase === "step",
        canReset: state.phase !== "idle",
        participantById: index.participantById,
        nodeById: index.nodeById,
        branchById: index.branchById,
      };
    }

    return {
      start,
      next,
      prev,
      reset,
      selectBranch,
      switchBranch,
      jumpToNode,
      getViewModel,
      getDecisionOptions,
    };
  }

  const api = { createEngine, OPT_ENTER, OPT_SKIP };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    global.SeqPlayer = global.SeqPlayer || {};
    global.SeqPlayer.createEngine = createEngine;
    global.SeqPlayer.OPT_ENTER = OPT_ENTER;
    global.SeqPlayer.OPT_SKIP = OPT_SKIP;
  }
})(typeof window !== "undefined" ? window : globalThis);

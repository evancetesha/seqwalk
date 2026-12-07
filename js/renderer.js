(function (global) {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";

  let measureCtx = null;
  function measureTextWidth(text, fontSize, fontWeight) {
    if (typeof document !== "undefined") {
      if (!measureCtx) {
        const canvas = document.createElement("canvas");
        measureCtx = canvas.getContext("2d");
      }
      if (measureCtx) {
        measureCtx.font = `${fontWeight || 500} ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
        return measureCtx.measureText(text).width;
      }
    }
    return text.length * fontSize * 0.56;
  }

  function wrapText(text, maxWidth, fontSize, fontWeight) {
    const paragraphs = String(text || "").split("\n");
    const lines = [];
    for (const para of paragraphs) {
      const trimmed = para.trim();
      if (!trimmed) {
        lines.push("");
        continue;
      }
      const words = trimmed.split(/\s+/);
      let current = "";
      for (const word of words) {
        const test = current ? `${current} ${word}` : word;
        if (measureTextWidth(test, fontSize, fontWeight) <= maxWidth || !current) {
          current = test;
        } else {
          lines.push(current);
          current = word;
        }
      }
      if (current) lines.push(current);
    }
    return lines.length > 0 ? lines : [""];
  }

  function svgEl(tag, attrs, textContent) {
    const el = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null) el.setAttribute(k, String(v));
      }
    }
    if (textContent !== undefined) el.textContent = textContent;
    return el;
  }

  function collectParticipantsInNodes(nodes, colIndexById, acc) {
    for (const node of nodes) {
      if (node.type === "message") {
        if (colIndexById.has(node.from)) acc.add(colIndexById.get(node.from));
        if (colIndexById.has(node.to)) acc.add(colIndexById.get(node.to));
      } else if (node.type === "note") {
        for (const p of node.participants) {
          if (colIndexById.has(p)) acc.add(colIndexById.get(p));
        }
      } else if (node.type === "alt") {
        for (const b of node.branches) {
          collectParticipantsInNodes(b.nodes, colIndexById, acc);
        }
      } else if (node.type === "opt" || node.type === "loop") {
        collectParticipantsInNodes(node.nodes, colIndexById, acc);
      }
    }
  }

  function computeMaxDepth(nodes, depth) {
    let max = depth;
    for (const node of nodes) {
      if (node.type === "alt") {
        for (const b of node.branches) {
          max = Math.max(max, computeMaxDepth(b.nodes, depth + 1));
        }
      } else if (node.type === "opt" || node.type === "loop") {
        max = Math.max(max, computeMaxDepth(node.nodes, depth + 1));
      }
    }
    return max;
  }

  function hasCodeMeta(obj) {
    return Boolean(
      (obj && Array.isArray(obj.codeLinks) && obj.codeLinks.length > 0) ||
        (obj && obj.manualDiff && obj.manualDiff !== "unchanged")
    );
  }

  function countStepsInNodes(nodes) {
    let count = 0;
    for (const node of nodes || []) {
      if (node.type === "message" || node.type === "note") {
        count += 1;
      } else if (node.type === "alt") {
        for (const b of node.branches || []) count += countStepsInNodes(b.nodes);
      } else if (node.type === "opt" || node.type === "loop") {
        count += countStepsInNodes(node.nodes);
      }
    }
    return count;
  }

  function computeLayout(ast, layoutOptions) {
    const collapsedBranches =
      layoutOptions && layoutOptions.collapsedBranches instanceof Set
        ? layoutOptions.collapsedBranches
        : null;
    const participants = ast.participants;
    const colIndexById = new Map();
    participants.forEach((p, i) => colIndexById.set(p.id, i));

    const maxDepth = computeMaxDepth(ast.nodes, 0);
    const sidePad = 42 + maxDepth * 14;

    const actorBoxes = participants.map((p) => {
      const maxTextW = p.kind === "actor" ? 132 : 148;
      const lines = wrapText(p.label, maxTextW, 13, 600);
      const maxLineW = Math.max(
        ...lines.map((l) => measureTextWidth(l, 13, 600)),
        52
      );
      const width =
        p.kind === "actor"
          ? Math.max(88, Math.min(220, Math.ceil(maxLineW + 24)))
          : Math.max(114, Math.min(240, Math.ceil(maxLineW + 28)));
      const height = p.kind === "actor" ? 66 : Math.max(46, lines.length * 17 + 20);
      return { participant: p, lines, width, height };
    });

    const topActorAreaHeight = Math.max(74, ...actorBoxes.map((b) => b.height)) + 16;
    const topActorY = 28;
    const lifelineStartY = topActorY + topActorAreaHeight;

    const colX = [];
    for (let i = 0; i < participants.length; i++) {
      if (i === 0) {
        colX.push(sidePad + actorBoxes[0].width / 2);
      } else {
        const minGap = Math.max(
          158,
          (actorBoxes[i - 1].width + actorBoxes[i].width) / 2 + 34
        );
        colX.push(colX[i - 1] + minGap);
      }
    }

    let extraRightForSelf = 0;
    function inspectMessages(nodes) {
      for (const node of nodes) {
        if (node.type === "message") {
          const i1 = colIndexById.get(node.from);
          const i2 = colIndexById.get(node.to);
          if (i1 === undefined || i2 === undefined) continue;
          const badgeExtra = hasCodeMeta(node) ? 32 : 0;
          if (i1 === i2) {
            const lines = wrapText(node.text, 190, 12.5, 500);
            const labelW = Math.max(...lines.map((l) => measureTextWidth(l, 12.5, 500)), 40);
            const neededRight = 56 + labelW + 24 + badgeExtra;
            if (i1 === participants.length - 1) {
              extraRightForSelf = Math.max(extraRightForSelf, neededRight);
            } else {
              const curGap = colX[i1 + 1] - colX[i1];
              if (curGap < neededRight + 24) {
                const delta = neededRight + 24 - curGap;
                for (let k = i1 + 1; k < colX.length; k++) colX[k] += delta;
              }
            }
          } else {
            const left = Math.min(i1, i2);
            const right = Math.max(i1, i2);
            const spanCols = right - left;
            const maxWrap = spanCols === 1 ? 215 : Math.min(340, spanCols * 185);
            const lines = wrapText(node.text, maxWrap, 12.5, 500);
            const labelW = Math.max(...lines.map((l) => measureTextWidth(l, 12.5, 500)), 40);
            const neededSpan = labelW + 56 + badgeExtra;
            const currentSpan = colX[right] - colX[left];
            if (currentSpan < neededSpan) {
              const delta = (neededSpan - currentSpan) / spanCols;
              for (let k = left + 1; k < colX.length; k++) {
                colX[k] += delta * Math.min(k - left, spanCols);
              }
            }
          }
        } else if (node.type === "alt") {
          for (const b of node.branches) inspectMessages(b.nodes);
        } else if (node.type === "opt" || node.type === "loop") {
          inspectMessages(node.nodes);
        }
      }
    }
    inspectMessages(ast.nodes);

    const messages = [];
    const notes = [];
    const frames = [];

    let cursorY = lifelineStartY + 26;

    function layoutList(nodes, depth, context) {
      for (const node of nodes) {
        if (node.type === "message") {
          const i1 = colIndexById.get(node.from);
          const i2 = colIndexById.get(node.to);
          const x1 = colX[i1];
          const x2 = colX[i2];
          const isSelf = i1 === i2;

          if (isSelf) {
            const lines = wrapText(node.text, 190, 12.5, 500);
            const labelW = Math.max(...lines.map((l) => measureTextWidth(l, 12.5, 500)), 36);
            const labelH = lines.length * 16;
            const loopW = 46;
            const loopH = Math.max(28, labelH + 8);
            const startY = cursorY + 12;
            const endY = startY + loopH;
            const pathD = `M ${x1} ${startY} L ${x1 + loopW} ${startY} L ${x1 + loopW} ${endY} L ${x1 + 2} ${endY}`;

            messages.push({
              node,
              x1,
              x2: x1,
              arrowY: startY,
              endY,
              isSelf: true,
              lines,
              labelW,
              labelH,
              labelX: x1 + loopW + 10,
              labelY: startY + loopH / 2 - labelH / 2,
              labelAnchor: "start",
              pathD,
              context,
            });
            cursorY = endY + 26;
          } else {
            const spanPx = Math.abs(x2 - x1);
            const badgeExtra = hasCodeMeta(node) ? 28 : 0;
            const maxWrap = Math.max(150, Math.min(spanPx - 46 - badgeExtra, 320));
            const lines = wrapText(node.text, maxWrap, 12.5, 500);
            const labelW = Math.max(...lines.map((l) => measureTextWidth(l, 12.5, 500)), 36);
            const labelH = lines.length * 16;
            const arrowY = cursorY + labelH + 16;
            const dir = x2 > x1 ? 1 : -1;
            const endOffset = node.head === "filled" || node.head === "async" ? 3 * dir : 0;
            const pathD = `M ${x1} ${arrowY} L ${x2 - endOffset} ${arrowY}`;

            messages.push({
              node,
              x1,
              x2,
              arrowY,
              endY: arrowY,
              isSelf: false,
              lines,
              labelW,
              labelH,
              labelX: (x1 + x2) / 2 - (hasCodeMeta(node) ? 10 : 0),
              labelY: cursorY + 4,
              labelAnchor: "middle",
              pathD,
              context,
            });
            cursorY = arrowY + 26;
          }
        } else if (node.type === "note") {
          const cols = node.participants
            .map((id) => colIndexById.get(id))
            .filter((idx) => idx !== undefined);
          const minC = cols.length ? Math.min(...cols) : 0;
          const maxC = cols.length ? Math.max(...cols) : 0;

          const lines = wrapText(node.text, 220, 12, 500);
          const textW = Math.max(...lines.map((l) => measureTextWidth(l, 12, 500)), 60);
          const width = Math.max(110, textW + 28);
          const height = Math.max(34, lines.length * 16 + 16);

          let x;
          if (node.placement === "left of") {
            x = Math.max(16, colX[minC] - width - 18);
          } else if (node.placement === "right of") {
            x = colX[maxC] + 18;
          } else {
            const center = (colX[minC] + colX[maxC]) / 2;
            const spanW = maxC > minC ? colX[maxC] - colX[minC] + 64 : width;
            const finalW = Math.max(width, spanW);
            x = center - finalW / 2;
            notes.push({
              node,
              x,
              y: cursorY + 4,
              width: finalW,
              height,
              lines,
              context,
            });
            cursorY += height + 24;
            continue;
          }

          notes.push({
            node,
            x,
            y: cursorY + 4,
            width,
            height,
            lines,
            context,
          });
          cursorY += height + 24;
        } else if (node.type === "alt") {
          const involved = new Set();
          collectParticipantsInNodes([node], colIndexById, involved);
          const minC = involved.size ? Math.min(...involved) : 0;
          const maxC = involved.size ? Math.max(...involved) : participants.length - 1;

          const inset = (maxDepth - depth) * 14;
          const framePad = 42 + inset;
          let frameLeft = Math.max(14, colX[minC] - framePad);
          let frameRight = colX[maxC] + framePad;

          const maxHeaderW = Math.max(
            ...node.branches.map(
              (b, idx) =>
                measureTextWidth(`[${idx + 1}] ${b.label}`, 12, 600) +
                (hasCodeMeta(b) ? 132 : 96)
            ),
            200
          );
          if (frameRight - frameLeft < maxHeaderW) {
            frameRight = frameLeft + maxHeaderW;
          }

          const frameTop = cursorY + 4;
          const sections = [];

          node.branches.forEach((branch, idx) => {
            const sectionTop = idx === 0 ? frameTop : cursorY + 4;
            const headerY = sectionTop + 6;
            const branchKey = `${node.id}::${branch.id}`;
            const isCollapsed = !!(collapsedBranches && collapsedBranches.has(branchKey));

            if (isCollapsed) {
              const sectionBottom = sectionTop + 34;
              cursorY = sectionBottom;
              sections.push({
                branchId: branch.id,
                branch,
                label: branch.label,
                badge: idx === 0 ? "ALT" : "ELSE",
                index: idx + 1,
                y: sectionTop,
                headerY,
                height: sectionBottom - sectionTop,
                isEmpty: false,
                isCollapsed: true,
                hiddenStepCount: countStepsInNodes(branch.nodes),
              });
              return;
            }

            cursorY = sectionTop + 42;

            const bodyStartY = cursorY;
            if (branch.nodes.length === 0) {
              cursorY += 30;
            } else {
              layoutList(branch.nodes, depth + 1, {
                decisionId: node.id,
                branchId: branch.id,
              });
            }

            const sectionBottom = Math.max(bodyStartY + 24, cursorY + 4);
            cursorY = sectionBottom;

            sections.push({
              branchId: branch.id,
              branch,
              label: branch.label,
              badge: idx === 0 ? "ALT" : "ELSE",
              index: idx + 1,
              y: sectionTop,
              headerY,
              height: sectionBottom - sectionTop,
              isEmpty: branch.nodes.length === 0,
              isCollapsed: false,
              hiddenStepCount: 0,
            });
          });

          const frameBottom = cursorY + 6;
          frames.push({
            node,
            kind: "alt",
            depth,
            x: frameLeft,
            y: frameTop,
            width: frameRight - frameLeft,
            height: frameBottom - frameTop,
            sections,
            context,
          });
          cursorY = frameBottom + 22;
        } else if (node.type === "opt" || node.type === "loop") {
          const involved = new Set();
          collectParticipantsInNodes([node], colIndexById, involved);
          const minC = involved.size ? Math.min(...involved) : 0;
          const maxC = involved.size ? Math.max(...involved) : participants.length - 1;

          const inset = (maxDepth - depth) * 14;
          const framePad = 42 + inset;
          let frameLeft = Math.max(14, colX[minC] - framePad);
          let frameRight = colX[maxC] + framePad;

          const extraBadge = hasCodeMeta(node) ? 36 : 0;
          const minHeaderW =
            measureTextWidth(node.label, 12, 600) +
            (node.type === "opt" ? 180 : 100) +
            extraBadge;
          if (frameRight - frameLeft < minHeaderW) {
            frameRight = frameLeft + minHeaderW;
          }

          const frameTop = cursorY + 4;
          const optCollapsed =
            node.type === "opt" &&
            !!(collapsedBranches && collapsedBranches.has(`${node.id}::__opt_enter__`));

          let frameBottom;
          if (optCollapsed) {
            frameBottom = frameTop + 34;
            cursorY = frameBottom;
          } else {
            cursorY = frameTop + 42;
            const bodyStartY = cursorY;

            if (node.nodes.length === 0) {
              cursorY += 30;
            } else {
              layoutList(node.nodes, depth + 1, {
                decisionId: node.type === "opt" ? node.id : context && context.decisionId,
                branchId: node.type === "opt" ? "__opt_enter__" : context && context.branchId,
              });
            }

            frameBottom = Math.max(bodyStartY + 24, cursorY + 6);
          }

          frames.push({
            node,
            kind: node.type,
            depth,
            x: frameLeft,
            y: frameTop,
            width: frameRight - frameLeft,
            height: frameBottom - frameTop,
            sections: [
              {
                branchId: node.type === "opt" ? "__opt_enter__" : null,
                branch: node,
                label: node.label,
                badge: node.type.toUpperCase(),
                index: 1,
                y: frameTop,
                headerY: frameTop + 6,
                height: frameBottom - frameTop,
                isEmpty: !optCollapsed && node.nodes.length === 0,
                isCollapsed: optCollapsed,
                hiddenStepCount: optCollapsed ? countStepsInNodes(node.nodes) : 0,
              },
            ],
            context,
          });
          cursorY = frameBottom + 22;
        }
      }
    }

    layoutList(ast.nodes, 0, null);

    const lifelineEndY = cursorY + 14;
    const bottomActorY = lifelineEndY + 10;
    const totalHeight = Math.max(bottomActorY + topActorAreaHeight + 24, bottomActorY + 102);

    const lastActorRight =
      colX.length > 0
        ? colX[colX.length - 1] + actorBoxes[actorBoxes.length - 1].width / 2 + sidePad + extraRightForSelf
        : 600;
    const maxFrameRight = frames.reduce((m, f) => Math.max(m, f.x + f.width + 24), 0);
    const maxNoteRight = notes.reduce((m, n) => Math.max(m, n.x + n.width + 24), 0);
    const totalWidth = Math.max(lastActorRight, maxFrameRight, maxNoteRight, 560);

    const actorLayouts = actorBoxes.map((box, i) => {
      const topBoxY =
        box.participant.kind === "actor" ? topActorY + 2 : topActorY + (70 - box.height) / 2;
      const topBoxH = box.participant.kind === "actor" ? box.height + 2 : box.height;
      const botBoxY =
        box.participant.kind === "actor"
          ? bottomActorY + 2
          : bottomActorY + (70 - box.height) / 2;
      return {
        ...box,
        cx: colX[i],
        topY: topActorY,
        bottomY: bottomActorY,
        lifelineTopY: topBoxY + topBoxH,
        lifelineBottomY: botBoxY,
      };
    });

    return {
      width: Math.ceil(totalWidth),
      height: Math.ceil(totalHeight),
      lifelineStartY,
      lifelineEndY,
      bottomActorY,
      topActorAreaHeight,
      actors: actorLayouts,
      actorById: new Map(actorLayouts.map((a) => [a.participant.id, a])),
      messages,
      messageById: new Map(messages.map((m) => [m.node.id, m])),
      notes,
      noteById: new Map(notes.map((n) => [n.node.id, n])),
      frames,
      frameById: new Map(frames.map((f) => [f.node.id, f])),
    };
  }

  function createDefs(svgWidth, svgHeight) {
    const defs = svgEl("defs");

    const markerConfigs = [
      { id: "arrow-default", color: "var(--svg-line)", type: "filled" },
      { id: "arrow-request", color: "var(--req)", type: "filled" },
      { id: "arrow-response", color: "var(--res)", type: "filled" },
      { id: "arrow-visited", color: "var(--svg-line)", type: "filled" },
      { id: "arrow-muted", color: "var(--svg-line-muted)", type: "filled" },
      { id: "arrow-async-default", color: "var(--svg-line)", type: "async" },
      { id: "arrow-async-request", color: "var(--req)", type: "async" },
      { id: "arrow-async-response", color: "var(--res)", type: "async" },
      { id: "arrow-async-visited", color: "var(--svg-line)", type: "async" },
      { id: "arrow-async-muted", color: "var(--svg-line-muted)", type: "async" },
      { id: "arrow-cross-default", color: "var(--svg-line)", type: "cross" },
      { id: "arrow-cross-request", color: "var(--req)", type: "cross" },
      { id: "arrow-cross-response", color: "var(--res)", type: "cross" },
      { id: "arrow-cross-visited", color: "var(--svg-line)", type: "cross" },
      { id: "arrow-cross-muted", color: "var(--svg-line-muted)", type: "cross" },
    ];

    for (const cfg of markerConfigs) {
      const marker = svgEl("marker", {
        id: cfg.id,
        viewBox: "0 0 12 12",
        refX: cfg.type === "cross" ? "6" : "10",
        refY: "6",
        markerWidth: "9",
        markerHeight: "9",
        orient: "auto-start-reverse",
        markerUnits: "userSpaceOnUse",
      });
      if (cfg.type === "filled") {
        marker.appendChild(
          svgEl("path", { d: "M 1 2 L 10.5 6 L 1 10 L 3 6 Z", fill: cfg.color })
        );
      } else if (cfg.type === "async") {
        marker.appendChild(
          svgEl("path", {
            d: "M 1.5 2 L 10 6 L 1.5 10",
            fill: "none",
            stroke: cfg.color,
            "stroke-width": "1.8",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          })
        );
      } else if (cfg.type === "cross") {
        marker.appendChild(
          svgEl("path", {
            d: "M 2 2 L 10 10 M 10 2 L 2 10",
            fill: "none",
            stroke: cfg.color,
            "stroke-width": "2",
            "stroke-linecap": "round",
          })
        );
      }
      defs.appendChild(marker);
    }

    const mask = svgEl("mask", {
      id: "active-arrow-mask",
      maskUnits: "userSpaceOnUse",
      x: "0",
      y: "0",
      width: svgWidth,
      height: svgHeight,
    });
    mask.appendChild(
      svgEl("path", {
        id: "active-arrow-mask-path",
        d: "",
        fill: "none",
        stroke: "#ffffff",
        "stroke-width": "24",
        "stroke-linecap": "round",
      })
    );
    defs.appendChild(mask);

    return defs;
  }

  function createCodeBadgeSvg(x, y, onClick, titleText) {
    const g = svgEl("g", {
      class: "svg-code-badge",
      role: "button",
      tabindex: "0",
    });
    if (titleText) {
      g.appendChild(svgEl("title", null, titleText));
    }
    g.appendChild(
      svgEl("rect", {
        class: "svg-code-badge-bg",
        x,
        y,
        width: 24,
        height: 16,
        rx: 3,
      })
    );
    g.appendChild(
      svgEl(
        "text",
        {
          class: "svg-code-badge-text",
          x: x + 12,
          y: y + 11.5,
          "text-anchor": "middle",
        },
        "</>"
      )
    );
    if (onClick) {
      g.addEventListener("click", (e) => {
        e.stopPropagation();
        onClick();
      });
      g.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          onClick();
        }
      });
    }
    return g;
  }

  function applyCodeBadgeDiffState(badgeEl, diffStatus, drift) {
    if (!badgeEl) return;
    badgeEl.classList.toggle("is-diff-added", diffStatus === "added");
    badgeEl.classList.toggle("is-diff-modified", diffStatus === "modified");
    badgeEl.classList.toggle("is-diff-removed", diffStatus === "removed");
    badgeEl.classList.toggle("is-drift", Boolean(drift && diffStatus === "unchanged"));

    const textEl = badgeEl.querySelector(".svg-code-badge-text");
    if (textEl) {
      if (diffStatus === "added") textEl.textContent = "+";
      else if (diffStatus === "modified") textEl.textContent = "~";
      else if (diffStatus === "removed") textEl.textContent = "−";
      else if (drift) textEl.textContent = "!";
      else textEl.textContent = "</>";
    }
  }

  function renderActorUnit(actorLayout, baseY, positionTag, callbacks) {
    const { participant, lines, width, height, cx } = actorLayout;
    const hasLink = participant.codeLinks && participant.codeLinks.length > 0;
    const g = svgEl("g", {
      class: `svg-actor svg-actor-${positionTag}${hasLink ? " has-code-link" : ""}`,
      "data-actor-id": participant.id,
      "data-actor-kind": participant.kind,
    });

    if (participant.kind === "actor") {
      const bgY = baseY + 2;
      g.appendChild(
        svgEl("rect", {
          class: "actor-halo",
          x: cx - width / 2,
          y: bgY,
          width,
          height: height + 2,
          rx: 5,
        })
      );
      const figCenterY = baseY + 15;
      g.appendChild(
        svgEl("circle", {
          class: "actor-figure",
          cx,
          cy: figCenterY,
          r: 8,
        })
      );
      g.appendChild(
        svgEl("path", {
          class: "actor-figure",
          d: `M ${cx} ${figCenterY + 8} L ${cx} ${figCenterY + 23} M ${cx - 12} ${figCenterY + 14} L ${cx + 12} ${figCenterY + 14} M ${cx} ${figCenterY + 23} L ${cx - 9} ${figCenterY + 34} M ${cx} ${figCenterY + 23} L ${cx + 9} ${figCenterY + 34}`,
        })
      );

      lines.forEach((line, idx) => {
        g.appendChild(
          svgEl(
            "text",
            {
              class: "actor-label",
              x: cx,
              y: baseY + 60 + idx * 15,
              "text-anchor": "middle",
            },
            line
          )
        );
      });
    } else {
      const boxY = baseY + (70 - height) / 2;
      g.appendChild(
        svgEl("rect", {
          class: "actor-box",
          x: cx - width / 2,
          y: boxY,
          width,
          height,
          rx: 5,
        })
      );
      const startTextY = boxY + height / 2 - ((lines.length - 1) * 17) / 2 + 5.5;
      lines.forEach((line, idx) => {
        g.appendChild(
          svgEl(
            "text",
            {
              class: "actor-label",
              x: cx,
              y: startTextY + idx * 17,
              "text-anchor": "middle",
            },
            line
          )
        );
      });
    }

    if (hasLink) {
      g.appendChild(
        svgEl("title", null, `Inspect code: ${participant.codeLinks.map((l) => l.file).join(", ")}`)
      );
      const dotY =
        participant.kind === "actor" ? baseY + 10 : baseY + (70 - height) / 2 + 10;
      g.appendChild(
        svgEl("circle", {
          class: "actor-code-dot",
          cx: cx + width / 2 - 8,
          cy: dotY,
          r: 3,
        })
      );
      if (callbacks && callbacks.onInspectActor) {
        g.addEventListener("click", () => callbacks.onInspectActor(participant.id));
      }
    }

    const badgeY = positionTag === "top" ? baseY - 10 : baseY + 78;
    const badgeGroup = svgEl("g", { class: "actor-role-badge" });
    badgeGroup.appendChild(
      svgEl("rect", {
        class: "actor-role-pill",
        x: cx - 20,
        y: badgeY - 7.5,
        width: 40,
        height: 15,
        rx: 3,
      })
    );
    badgeGroup.appendChild(
      svgEl(
        "text",
        {
          class: "actor-role-text",
          x: cx,
          y: badgeY + 3.5,
          "text-anchor": "middle",
        },
        ""
      )
    );
    g.appendChild(badgeGroup);

    return g;
  }

  function createRenderer(containerEl, callbacks) {
    let currentAst = null;
    let currentLayout = null;
    let svgRoot = null;
    let topActorsLayer = null;
    let animFrameId = null;
    let lastAnimatedStepId = null;
    let lastCollapseSig = "";

    function cancelAnimation() {
      if (animFrameId !== null) {
        cancelAnimationFrame(animFrameId);
        animFrameId = null;
      }
    }

    function syncStickyActors() {
      if (!svgRoot || !currentLayout || !topActorsLayer) return;
      const rect = svgRoot.getBoundingClientRect();
      if (!rect || rect.height <= 0) return;

      const scaleY = currentLayout.height / rect.height;
      const containerRect = containerEl.getBoundingClientRect();
      const scrolledPastTopPx = Math.max(0, containerRect.top - rect.top);
      const maxOffset = Math.max(
        0,
        currentLayout.bottomActorY - currentLayout.lifelineStartY - 16
      );
      const offsetY = Math.min(scrolledPastTopPx * scaleY, maxOffset);

      if (offsetY > 2) {
        topActorsLayer.setAttribute("transform", `translate(0, ${offsetY.toFixed(1)})`);
        topActorsLayer.classList.add("is-sticky");
      } else {
        topActorsLayer.removeAttribute("transform");
        topActorsLayer.classList.remove("is-sticky");
      }
    }

    const onContainerScroll = () => syncStickyActors();
    if (containerEl && typeof containerEl.addEventListener === "function") {
      containerEl.addEventListener("scroll", onContainerScroll, { passive: true });
    }
    if (typeof window !== "undefined" && window.addEventListener) {
      window.addEventListener("resize", onContainerScroll, { passive: true });
    }

    function collectCollapsedBranches(ast, vm, focusMode) {
      const collapsed = new Set();
      if (!ast || !vm || !focusMode || vm.phase === "idle") return collapsed;
      const choices = vm.choices || {};

      function walk(nodes) {
        for (const node of nodes || []) {
          if (node.type === "alt") {
            const chosen = choices[node.id];
            for (const branch of node.branches || []) {
              if (chosen && chosen !== branch.id) {
                collapsed.add(`${node.id}::${branch.id}`);
              } else {
                walk(branch.nodes);
              }
            }
          } else if (node.type === "opt") {
            if (choices[node.id] === "__opt_skip__") {
              collapsed.add(`${node.id}::__opt_enter__`);
            } else {
              walk(node.nodes);
            }
          } else if (node.type === "loop") {
            walk(node.nodes);
          }
        }
      }

      walk(ast.nodes);
      return collapsed;
    }

    function markerIdFor(msg, variant) {
      if (msg.head === "none") return null;
      if (msg.head === "async") return `url(#arrow-async-${variant})`;
      if (msg.head === "cross") return `url(#arrow-cross-${variant})`;
      return `url(#arrow-${variant})`;
    }

    function render(ast, renderOptions) {
      cancelAnimation();
      const preserveScroll = !!(renderOptions && renderOptions.preserveScroll);
      const collapsedBranches =
        renderOptions && renderOptions.collapsedBranches instanceof Set
          ? renderOptions.collapsedBranches
          : new Set();

      currentAst = ast;
      lastAnimatedStepId = null;
      lastCollapseSig = Array.from(collapsedBranches).sort().join("|");
      containerEl.innerHTML = "";
      if (!preserveScroll && containerEl) {
        containerEl.scrollTop = 0;
      }

      const layout = computeLayout(ast, { collapsedBranches });
      currentLayout = layout;

      const minReadableW = Math.min(layout.width, 720);
      const svg = svgEl("svg", {
        class: "seq-svg",
        viewBox: `0 0 ${layout.width} ${layout.height}`,
        style: `width:min(100%, ${layout.width}px);min-width:${minReadableW}px;height:auto;`,
        role: "img",
        "aria-label": ast.title || "Interactive Sequence Diagram",
      });

      svg.appendChild(createDefs(layout.width, layout.height));

      // Layer 1: Lifelines
      const lifelinesLayer = svgEl("g", { class: "layer-lifelines" });
      for (const actor of layout.actors) {
        lifelinesLayer.appendChild(
          svgEl("line", {
            class: "actor-lifeline",
            "data-actor-id": actor.participant.id,
            x1: actor.cx,
            y1: actor.lifelineTopY,
            x2: actor.cx,
            y2: actor.lifelineBottomY,
          })
        );
      }
      svg.appendChild(lifelinesLayer);

      // Layer 2: Active lifelines
      const activeLifelineLayer = svgEl("g", { class: "layer-active-lifelines" });
      svg.appendChild(activeLifelineLayer);

      // Layer 3: Control frames
      const framesLayer = svgEl("g", { class: "layer-frames" });
      for (const frame of layout.frames) {
        const fg = svgEl("g", {
          class: `svg-frame svg-frame-${frame.kind}`,
          "data-frame-id": frame.node.id,
          "data-frame-kind": frame.kind,
        });

        frame.sections.forEach((sec, idx) => {
          const secGroup = svgEl("g", {
            class: sec.isCollapsed
              ? "svg-branch-section is-collapsed"
              : "svg-branch-section",
            "data-decision-id": frame.node.id,
            "data-branch-id": sec.branchId || "",
          });

          secGroup.appendChild(
            svgEl("rect", {
              class: "branch-bg",
              x: frame.x + 1,
              y: sec.y + 1,
              width: frame.width - 2,
              height: Math.max(0, sec.height - 2),
              rx: idx === 0 ? 8 : 0,
            })
          );

          if (idx > 0) {
            secGroup.appendChild(
              svgEl("line", {
                class: "branch-divider",
                x1: frame.x,
                y1: sec.y,
                x2: frame.x + frame.width,
                y2: sec.y,
              })
            );
          }

          const badgeW = sec.badge.length * 8 + 16;
          secGroup.appendChild(
            svgEl("rect", {
              class: "frame-badge-bg",
              x: frame.x + 8,
              y: sec.headerY,
              width: badgeW,
              height: 22,
              rx: 3,
            })
          );
          secGroup.appendChild(
            svgEl(
              "text",
              {
                class: "frame-badge-text",
                x: frame.x + 8 + badgeW / 2,
                y: sec.headerY + 15,
                "text-anchor": "middle",
              },
              sec.badge
            )
          );

          const isInteractive = frame.kind === "alt" || frame.kind === "opt";
          const pillText =
            frame.kind === "alt" ? `[${sec.index}] ${sec.label}` : sec.label;
          const codeAllowance = hasCodeMeta(sec.branch) ? 32 : 0;
          const pillW = Math.min(
            frame.width - badgeW - (frame.kind === "opt" ? 96 : 24) - codeAllowance,
            Math.max(88, measureTextWidth(pillText, 12, 600) + 22)
          );
          const pillX = frame.x + 14 + badgeW;

          const pillG = svgEl("g", {
            class: isInteractive ? "branch-pill is-clickable" : "branch-pill",
            "data-decision-id": frame.node.id,
            "data-branch-id": sec.branchId || "",
            tabindex: isInteractive ? "0" : null,
            role: isInteractive ? "button" : null,
          });
          pillG.appendChild(
            svgEl("rect", {
              class: "branch-pill-bg",
              x: pillX,
              y: sec.headerY,
              width: pillW,
              height: 22,
              rx: 4,
            })
          );
          pillG.appendChild(
            svgEl(
              "text",
              {
                class: "branch-pill-text",
                x: pillX + 10,
                y: sec.headerY + 15,
              },
              pillText
            )
          );
          if (isInteractive && callbacks && callbacks.onSelectBranch) {
            const pick = () => callbacks.onSelectBranch(frame.node.id, sec.branchId);
            pillG.addEventListener("click", pick);
            pillG.addEventListener("keydown", (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                pick();
              }
            });
          }
          secGroup.appendChild(pillG);

          let rightEdge = pillX + pillW;
          if (frame.kind === "opt") {
            const skipX = rightEdge + 8;
            const skipG = svgEl("g", {
              class: "branch-pill branch-pill-skip is-clickable",
              "data-decision-id": frame.node.id,
              "data-branch-id": "__opt_skip__",
              tabindex: "0",
              role: "button",
            });
            skipG.appendChild(
              svgEl("rect", {
                class: "branch-pill-bg",
                x: skipX,
                y: sec.headerY,
                width: 58,
                height: 22,
                rx: 4,
              })
            );
            skipG.appendChild(
              svgEl(
                "text",
                {
                  class: "branch-pill-text",
                  x: skipX + 29,
                  y: sec.headerY + 15,
                  "text-anchor": "middle",
                },
                "Skip"
              )
            );
            if (callbacks && callbacks.onSelectBranch) {
              const pickSkip = () => callbacks.onSelectBranch(frame.node.id, "__opt_skip__");
              skipG.addEventListener("click", pickSkip);
              skipG.addEventListener("keydown", (e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  pickSkip();
                }
              });
            }
            secGroup.appendChild(skipG);
            rightEdge = skipX + 58;
          }

          if (hasCodeMeta(sec.branch)) {
            const codeBadge = createCodeBadgeSvg(
              rightEdge + 6,
              sec.headerY + 3,
              () => {
                if (callbacks && callbacks.onInspectBranch) {
                  callbacks.onInspectBranch(frame.node.id, sec.branchId, sec.branch);
                }
              },
              (sec.branch.codeLinks || []).map((l) => l.file).join(", ")
            );
            codeBadge.setAttribute("data-branch-code-key", sec.branchId || frame.node.id);
            secGroup.appendChild(codeBadge);
          }

          if (sec.isCollapsed) {
            const countText =
              frame.kind === "opt"
                ? "skipped"
                : `${sec.hiddenStepCount} ${sec.hiddenStepCount === 1 ? "step" : "steps"} collapsed`;
            const hint = svgEl(
              "text",
              {
                class: "branch-collapsed-hint",
                x: frame.x + frame.width - 12,
                y: sec.headerY + 15,
                "text-anchor": "end",
              },
              countText
            );
            secGroup.appendChild(hint);
          } else if (sec.isEmpty) {
            secGroup.appendChild(
              svgEl(
                "text",
                {
                  class: "branch-empty-text",
                  x: frame.x + 18,
                  y: sec.headerY + 42,
                },
                "(no actions)"
              )
            );
          }

          fg.appendChild(secGroup);
        });

        fg.appendChild(
          svgEl("rect", {
            class: "frame-border",
            x: frame.x,
            y: frame.y,
            width: frame.width,
            height: frame.height,
            rx: 5,
          })
        );

        framesLayer.appendChild(fg);
      }
      svg.appendChild(framesLayer);

      // Layer 4: Notes
      const notesLayer = svgEl("g", { class: "layer-notes" });
      for (const noteLayout of layout.notes) {
        const ng = svgEl("g", {
          class: "svg-note",
          "data-node-id": noteLayout.node.id,
        });
        const fold = 10;
        const { x, y, width: w, height: h } = noteLayout;
        ng.appendChild(
          svgEl("path", {
            class: "note-box",
            d: `M ${x} ${y} L ${x + w - fold} ${y} L ${x + w} ${y + fold} L ${x + w} ${y + h} L ${x} ${y + h} Z`,
          })
        );
        ng.appendChild(
          svgEl("path", {
            class: "note-fold",
            d: `M ${x + w - fold} ${y} L ${x + w - fold} ${y + fold} L ${x + w} ${y + fold}`,
          })
        );
        noteLayout.lines.forEach((line, idx) => {
          ng.appendChild(
            svgEl(
              "text",
              {
                class: "note-text",
                x: x + w / 2,
                y: y + 20 + idx * 16,
                "text-anchor": "middle",
              },
              line
            )
          );
        });
        if (hasCodeMeta(noteLayout.node)) {
          const codeBadge = createCodeBadgeSvg(
            x + w + 5,
            y + h / 2 - 8,
            () => {
              if (callbacks && callbacks.onInspectNode) {
                callbacks.onInspectNode(noteLayout.node.id);
              }
            },
            (noteLayout.node.codeLinks || []).map((l) => l.file).join(", ")
          );
          ng.appendChild(codeBadge);
        }
        if (callbacks && callbacks.onSelectNode) {
          ng.addEventListener("click", () => callbacks.onSelectNode(noteLayout.node.id));
        }
        notesLayer.appendChild(ng);
      }
      svg.appendChild(notesLayer);

      // Layer 5: Messages
      const messagesLayer = svgEl("g", { class: "layer-messages" });
      for (const msgLayout of layout.messages) {
        const { node } = msgLayout;
        const mg = svgEl("g", {
          class: `svg-message msg-kind-${node.messageKind}`,
          "data-node-id": node.id,
          "data-kind": node.messageKind,
        });

        const pathAttrs = {
          class: `msg-line ${node.lineStyle === "dashed" ? "is-dashed" : "is-solid"}`,
          d: msgLayout.pathD,
        };
        const endMarker = markerIdFor(node, "default");
        if (endMarker) pathAttrs["marker-end"] = endMarker;
        if (node.bidirectional && endMarker) pathAttrs["marker-start"] = endMarker;

        mg.appendChild(svgEl("path", pathAttrs));

        const pillPadX = 8;
        const pillPadY = 3;
        const bgX =
          msgLayout.labelAnchor === "middle"
            ? msgLayout.labelX - msgLayout.labelW / 2 - pillPadX
            : msgLayout.labelX - pillPadX;
        const bgW = msgLayout.labelW + pillPadX * 2;
        const bgH = msgLayout.labelH + pillPadY * 2;
        mg.appendChild(
          svgEl("rect", {
            class: "msg-label-bg",
            x: bgX,
            y: msgLayout.labelY - pillPadY,
            width: bgW,
            height: bgH,
            rx: 5,
          })
        );

        msgLayout.lines.forEach((line, idx) => {
          mg.appendChild(
            svgEl(
              "text",
              {
                class: "msg-label",
                x: msgLayout.labelX,
                y: msgLayout.labelY + 12.5 + idx * 16,
                "text-anchor": msgLayout.labelAnchor,
              },
              line
            )
          );
        });

        if (hasCodeMeta(node)) {
          const codeBadge = createCodeBadgeSvg(
            bgX + bgW + 5,
            msgLayout.labelY - pillPadY + bgH / 2 - 8,
            () => {
              if (callbacks && callbacks.onInspectNode) {
                callbacks.onInspectNode(node.id);
              }
            },
            (node.codeLinks || []).map((l) => l.file).join(", ")
          );
          mg.appendChild(codeBadge);
        }

        if (callbacks && callbacks.onSelectNode) {
          mg.addEventListener("click", () => callbacks.onSelectNode(node.id));
        }
        messagesLayer.appendChild(mg);
      }
      svg.appendChild(messagesLayer);

      // Layer 6: Bottom Actors
      const bottomActorsLayer = svgEl("g", { class: "layer-actors layer-actors-bottom" });
      layout.actors.forEach((actor) => {
        bottomActorsLayer.appendChild(renderActorUnit(actor, actor.bottomY, "bottom", callbacks));
      });
      svg.appendChild(bottomActorsLayer);

      // Layer 7: Active step animation overlay
      const animLayer = svgEl("g", { class: "layer-animation" });
      svg.appendChild(animLayer);

      // Layer 8: Sticky Top Actors (renders above scrolled content)
      const topLayer = svgEl("g", { class: "layer-actors layer-actors-top" });
      topLayer.appendChild(
        svgEl("rect", {
          class: "sticky-actor-backdrop",
          x: 0,
          y: 0,
          width: layout.width,
          height: layout.lifelineStartY - 4,
        })
      );
      topLayer.appendChild(
        svgEl("line", {
          class: "sticky-actor-divider",
          x1: 0,
          y1: layout.lifelineStartY - 4,
          x2: layout.width,
          y2: layout.lifelineStartY - 4,
        })
      );
      layout.actors.forEach((actor) => {
        topLayer.appendChild(renderActorUnit(actor, actor.topY, "top", callbacks));
      });
      svg.appendChild(topLayer);

      topActorsLayer = topLayer;
      svgRoot = svg;
      containerEl.appendChild(svg);
      syncStickyActors();
    }

    function playStepAnimation(msgLayout, activeKind) {
      cancelAnimation();
      if (!svgRoot || !currentLayout) return;

      const animLayer = svgRoot.querySelector(".layer-animation");
      const activeLifelineLayer = svgRoot.querySelector(".layer-active-lifelines");
      animLayer.innerHTML = "";
      activeLifelineLayer.innerHTML = "";

      const color = activeKind === "response" ? "var(--res)" : "var(--req)";

      const fromActor = currentLayout.actorById.get(msgLayout.node.from);
      const toActor = currentLayout.actorById.get(msgLayout.node.to);
      if (fromActor) {
        activeLifelineLayer.appendChild(
          svgEl("line", {
            class: `active-lifeline active-lifeline-${activeKind}`,
            x1: fromActor.cx,
            y1: fromActor.lifelineTopY,
            x2: fromActor.cx,
            y2: msgLayout.arrowY,
          })
        );
      }
      if (toActor && toActor !== fromActor) {
        activeLifelineLayer.appendChild(
          svgEl("line", {
            class: `active-lifeline active-lifeline-${activeKind}`,
            x1: toActor.cx,
            y1: toActor.lifelineTopY,
            x2: toActor.cx,
            y2: msgLayout.endY,
          })
        );
      }

      const reducedMotion =
        typeof window !== "undefined" &&
        window.matchMedia &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      const overlayPathAttrs = {
        class: `msg-overlay-path msg-overlay-${activeKind} ${msgLayout.node.lineStyle === "dashed" ? "is-dashed" : "is-solid"}`,
        d: msgLayout.pathD,
        stroke: color,
      };
      const activeMarker = markerIdFor(msgLayout.node, activeKind);
      if (activeMarker) overlayPathAttrs["marker-end"] = activeMarker;
      if (msgLayout.node.bidirectional && activeMarker) {
        overlayPathAttrs["marker-start"] = activeMarker;
      }

      if (reducedMotion) {
        animLayer.appendChild(svgEl("path", overlayPathAttrs));
        return;
      }

      const measurePath = svgEl("path", { d: msgLayout.pathD, fill: "none" });
      animLayer.appendChild(measurePath);
      const totalLen = Math.max(1, measurePath.getTotalLength());
      animLayer.removeChild(measurePath);

      const maskPath = svgRoot.querySelector("#active-arrow-mask-path");
      maskPath.setAttribute("d", msgLayout.pathD);
      maskPath.setAttribute("stroke-dasharray", `${totalLen} ${totalLen}`);
      maskPath.setAttribute("stroke-dashoffset", String(totalLen));

      overlayPathAttrs.mask = "url(#active-arrow-mask)";
      const overlayPath = svgEl("path", overlayPathAttrs);
      animLayer.appendChild(overlayPath);

      const coreDot = svgEl("circle", {
        class: "packet-core",
        r: 3.6,
        fill: color,
        stroke: "var(--bg)",
        "stroke-width": "1.4",
      });
      animLayer.appendChild(coreDot);

      const durationMs = Math.min(540, Math.max(300, totalLen * 1.25));
      const startTime = performance.now();

      function easeOutCubic(t) {
        return 1 - Math.pow(1 - t, 3);
      }

      function tick(now) {
        const raw = Math.min(1, (now - startTime) / durationMs);
        const eased = easeOutCubic(raw);
        const dist = eased * totalLen;
        const pt = overlayPath.getPointAtLength(dist);

        maskPath.setAttribute("stroke-dashoffset", String(Math.max(0, totalLen - dist)));
        coreDot.setAttribute("cx", pt.x);
        coreDot.setAttribute("cy", pt.y);

        if (raw < 1) {
          animFrameId = requestAnimationFrame(tick);
        } else {
          overlayPath.removeAttribute("mask");
          coreDot.remove();
          animFrameId = null;
        }
      }

      animFrameId = requestAnimationFrame(tick);
    }

    function updateState(vm, options) {
      if (!svgRoot || !currentLayout) return;
      const focusMode = options && options.focusMode !== undefined ? options.focusMode : true;
      const inspectMap = options && options.inspectMap ? options.inspectMap : null;

      if (currentAst) {
        const collapsedBranches = collectCollapsedBranches(currentAst, vm, focusMode);
        const collapseSig = Array.from(collapsedBranches).sort().join("|");
        if (collapseSig !== lastCollapseSig) {
          render(currentAst, { collapsedBranches, preserveScroll: true });
          if (containerEl && containerEl.scrollHeight <= containerEl.clientHeight + 40) {
            containerEl.scrollTop = 0;
          }
        }
      }
      const resolveDiff =
        global.SeqPlayer && global.SeqPlayer.resolveElementDiffStatus
          ? global.SeqPlayer.resolveElementDiffStatus
          : () => "unchanged";
      const resolveDrift =
        global.SeqPlayer && global.SeqPlayer.resolveElementDrift
          ? global.SeqPlayer.resolveElementDrift
          : () => null;

      const isIdle = vm.phase === "idle";
      const isCompleted = vm.phase === "completed";

      svgRoot.classList.toggle("is-focus-mode", focusMode && !isIdle);
      svgRoot.classList.toggle("is-idle", isIdle);

      const activeKind =
        vm.activeNode && vm.activeNode.type === "message"
          ? vm.activeNode.messageKind
          : "request";

      // 1. Actors
      svgRoot.querySelectorAll(".svg-actor").forEach((el) => {
        const actorId = el.getAttribute("data-actor-id");
        const isFrom = vm.activeActors.from === actorId;
        const isTo = vm.activeActors.to === actorId;
        const isInvolved = vm.activeActors.involved.has(actorId);

        el.classList.toggle("is-active-actor", isInvolved);
        el.classList.toggle("is-source-actor", isFrom);
        el.classList.toggle("is-target-actor", isTo && !isFrom);
        el.classList.toggle("is-kind-request", isInvolved && activeKind === "request");
        el.classList.toggle("is-kind-response", isInvolved && activeKind === "response");

        const badgeText = el.querySelector(".actor-role-text");
        if (badgeText) {
          if (isFrom && isTo) badgeText.textContent = "SELF";
          else if (isFrom) badgeText.textContent = "FROM";
          else if (isTo) badgeText.textContent = "TO";
          else if (isInvolved) badgeText.textContent = "NOTE";
          else badgeText.textContent = "";
        }

        const actorLayout = currentLayout.actorById.get(actorId);
        const dot = el.querySelector(".actor-code-dot");
        if (actorLayout && dot) {
          const dStatus = resolveDiff(
            actorLayout.participant.codeLinks,
            actorLayout.participant.manualDiff,
            inspectMap
          );
          dot.classList.toggle("is-diff-added", dStatus === "added");
          dot.classList.toggle("is-diff-modified", dStatus === "modified");
          dot.classList.toggle("is-diff-removed", dStatus === "removed");
        }
      });

      svgRoot.querySelectorAll(".actor-lifeline").forEach((el) => {
        const actorId = el.getAttribute("data-actor-id");
        el.classList.toggle("is-active-lifeline", vm.activeActors.involved.has(actorId));
      });

      // 2. Frames & branches
      svgRoot.querySelectorAll(".svg-frame").forEach((el) => {
        const frameId = el.getAttribute("data-frame-id");
        const isPending = vm.phase === "awaiting_choice" && vm.pendingDecisionId === frameId;
        const isDecided = Boolean(vm.choices[frameId]);
        const isUntaken = vm.untakenNodeIds.has(frameId);

        el.classList.toggle("is-pending-decision", isPending);
        el.classList.toggle("is-decided", isDecided);
        el.classList.toggle("is-untaken", isUntaken);
      });

      svgRoot.querySelectorAll(".svg-branch-section").forEach((el) => {
        const decisionId = el.getAttribute("data-decision-id");
        const branchId = el.getAttribute("data-branch-id");
        const frame = currentLayout.frameById.get(decisionId);
        const sec =
          frame &&
          frame.sections.find((s) => (s.branchId || "") === (branchId || ""));

        if (sec) {
          const codeBadge = el.querySelector(".svg-code-badge");
          if (codeBadge) {
            const dStatus = resolveDiff(
              sec.branch.codeLinks,
              sec.branch.manualDiff,
              inspectMap
            );
            const drift = resolveDrift(sec.branch.codeLinks, inspectMap);
            applyCodeBadgeDiffState(codeBadge, dStatus, drift);
          }
        }

        if (!branchId) return;

        const chosenId = vm.choices[decisionId];
        const isPending = vm.phase === "awaiting_choice" && vm.pendingDecisionId === decisionId;
        const isChosen = chosenId === branchId;
        const isUntaken =
          vm.untakenBranchIds.has(branchId) ||
          (chosenId === "__opt_skip__" && branchId === "__opt_enter__");

        el.classList.toggle("is-pending-option", isPending);
        el.classList.toggle("is-chosen-branch", isChosen);
        el.classList.toggle("is-untaken-branch", isUntaken);

        const skipPill = el.querySelector(".branch-pill-skip");
        if (skipPill) {
          skipPill.classList.toggle("is-chosen-pill", chosenId === "__opt_skip__");
          skipPill.classList.toggle("is-pending-pill", isPending);
        }
      });

      // 3. Messages
      svgRoot.querySelectorAll(".svg-message").forEach((el) => {
        const id = el.getAttribute("data-node-id");
        const isActive = vm.activeNodeId === id;
        const isVisited = vm.visitedStepIds.has(id);
        const isUntaken = vm.untakenNodeIds.has(id);
        const isUpcoming = !isIdle && !isActive && !isVisited && !isUntaken && !isCompleted;

        el.classList.toggle("is-active", isActive);
        el.classList.toggle("is-visited", isVisited && !isActive);
        el.classList.toggle("is-untaken", isUntaken);
        el.classList.toggle("is-upcoming", isUpcoming);

        const msgLayout = currentLayout.messageById.get(id);
        const lineEl = el.querySelector(".msg-line");
        if (msgLayout && lineEl) {
          const variant = isActive
            ? msgLayout.node.messageKind
            : isUntaken
            ? "muted"
            : isVisited
            ? "visited"
            : "default";
          const mUrl = markerIdFor(msgLayout.node, variant);
          if (mUrl) {
            lineEl.setAttribute("marker-end", mUrl);
            if (msgLayout.node.bidirectional) lineEl.setAttribute("marker-start", mUrl);
          }
        }
        if (msgLayout) {
          const codeBadge = el.querySelector(".svg-code-badge");
          if (codeBadge) {
            const dStatus = resolveDiff(
              msgLayout.node.codeLinks,
              msgLayout.node.manualDiff,
              inspectMap
            );
            const drift = resolveDrift(msgLayout.node.codeLinks, inspectMap);
            applyCodeBadgeDiffState(codeBadge, dStatus, drift);
          }
        }
      });

      // 4. Notes
      svgRoot.querySelectorAll(".svg-note").forEach((el) => {
        const id = el.getAttribute("data-node-id");
        const isActive = vm.activeNodeId === id;
        const isVisited = vm.visitedStepIds.has(id);
        const isUntaken = vm.untakenNodeIds.has(id);
        const isUpcoming = !isIdle && !isActive && !isVisited && !isUntaken && !isCompleted;

        el.classList.toggle("is-active", isActive);
        el.classList.toggle("is-visited", isVisited && !isActive);
        el.classList.toggle("is-untaken", isUntaken);
        el.classList.toggle("is-upcoming", isUpcoming);

        const noteLayout = currentLayout.noteById.get(id);
        if (noteLayout) {
          const codeBadge = el.querySelector(".svg-code-badge");
          if (codeBadge) {
            const dStatus = resolveDiff(
              noteLayout.node.codeLinks,
              noteLayout.node.manualDiff,
              inspectMap
            );
            const drift = resolveDrift(noteLayout.node.codeLinks, inspectMap);
            applyCodeBadgeDiffState(codeBadge, dStatus, drift);
          }
        }
      });

      // 5. Animation
      const animLayer = svgRoot.querySelector(".layer-animation");
      const activeLifelineLayer = svgRoot.querySelector(".layer-active-lifelines");

      if (vm.phase === "step" && vm.activeNode && vm.activeNode.type === "message") {
        const msgLayout = currentLayout.messageById.get(vm.activeNode.id);
        if (msgLayout && lastAnimatedStepId !== vm.activeNode.id) {
          lastAnimatedStepId = vm.activeNode.id;
          playStepAnimation(msgLayout, vm.activeNode.messageKind);
        }
        scrollTargetIntoView(
          svgRoot.querySelector(`.svg-message[data-node-id="${CSS.escape(vm.activeNode.id)}"]`)
        );
      } else {
        cancelAnimation();
        lastAnimatedStepId = null;
        if (animLayer) animLayer.innerHTML = "";
        if (activeLifelineLayer) activeLifelineLayer.innerHTML = "";

        if (vm.phase === "step" && vm.activeNode && vm.activeNode.type === "note") {
          scrollTargetIntoView(
            svgRoot.querySelector(`.svg-note[data-node-id="${CSS.escape(vm.activeNode.id)}"]`)
          );
        } else if (vm.phase === "awaiting_choice" && vm.pendingDecisionId) {
          scrollTargetIntoView(
            svgRoot.querySelector(`.svg-frame[data-frame-id="${CSS.escape(vm.pendingDecisionId)}"]`)
          );
        }
      }
      syncStickyActors();
    }

    function scrollTargetIntoView(el) {
      if (!el || !containerEl || !svgRoot || !currentLayout) return;
      const containerRect = containerEl.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const svgRect = svgRoot.getBoundingClientRect();
      const scaleY = svgRect.height > 0 ? svgRect.height / currentLayout.height : 1;
      const stickyClearance = (currentLayout.lifelineStartY - 4) * scaleY + 14;
      const safeTop = containerRect.top + stickyClearance;
      const safeBottom = containerRect.bottom - 24;

      if (elRect.top < safeTop) {
        containerEl.scrollTo({
          top: Math.max(0, containerEl.scrollTop + (elRect.top - safeTop)),
          behavior: "smooth",
        });
      } else if (elRect.bottom > safeBottom) {
        const desired = containerEl.scrollTop + (elRect.bottom - safeBottom);
        const maxWithoutHidingTop = containerEl.scrollTop + (elRect.top - safeTop);
        containerEl.scrollTo({
          top: Math.max(0, Math.min(desired, maxWithoutHidingTop)),
          behavior: "smooth",
        });
      }
      syncStickyActors();
    }

    function replayAnimation(vm) {
      lastAnimatedStepId = null;
      if (vm && vm.phase === "step" && vm.activeNode && vm.activeNode.type === "message") {
        const msgLayout = currentLayout && currentLayout.messageById.get(vm.activeNode.id);
        if (msgLayout) {
          lastAnimatedStepId = vm.activeNode.id;
          playStepAnimation(msgLayout, vm.activeNode.messageKind);
        }
      }
    }

    function destroy() {
      cancelAnimation();
      if (containerEl && typeof containerEl.removeEventListener === "function") {
        containerEl.removeEventListener("scroll", onContainerScroll);
      }
      if (typeof window !== "undefined" && window.removeEventListener) {
        window.removeEventListener("resize", onContainerScroll);
      }
    }

    return {
      render,
      updateState,
      replayAnimation,
      getLayout: () => currentLayout,
      destroy,
    };
  }

  const api = { computeLayout, createRenderer };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    global.SeqPlayer = global.SeqPlayer || {};
    global.SeqPlayer.computeLayout = computeLayout;
    global.SeqPlayer.createRenderer = createRenderer;
  }
})(typeof window !== "undefined" ? window : globalThis);

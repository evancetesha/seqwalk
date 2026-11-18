(function (global) {
  "use strict";

  const ARROW_RE =
    /^(.+?)(<<-->>|<<->>|-->>|->>|-->|->|--x|-x|--\)|-\))([+-]?)(?!\s*[->])(.+?)\s*:\s*(.*)$/;
  const PARTICIPANT_RE = /^(actor|participant)\s+(.+)$/i;
  const NOTE_RE = /^note\s+(left of|right of|over)\s+([^:]+):\s*(.*)$/i;
  const ALT_RE = /^alt(?:\s+(.*))?$/i;
  const ELSE_RE = /^else(?:\s+(.*))?$/i;
  const OPT_RE = /^opt(?:\s+(.*))?$/i;
  const LOOP_RE = /^loop(?:\s+(.*))?$/i;
  const IGNORED_BLOCK_RE = /^(rect|box)\b/i;
  const IGNORED_LINE_RE =
    /^(autonumber\b|activate\s+|deactivate\s+|create\s+|destroy\s+|link\s+|links\s+|properties\s+)/i;
  const CODE_ANNOTATION_RE = /^%%\s*@code\s+(.+)$/i;
  const DIFF_ANNOTATION_RE = /^%%\s*@diff\s+(added|modified|removed|unchanged)\b/i;
  const VALID_DIFFS = new Set(["added", "modified", "removed", "unchanged"]);

  function cleanLabel(text) {
    return text.replace(/<br\s*\/?>/gi, "\n").trim();
  }

  function stripQuotes(id) {
    const trimmed = id.trim();
    if (
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'"))
    ) {
      return trimmed.slice(1, -1).trim();
    }
    return trimmed;
  }

  function makeCodeLinkKey(link) {
    return `${link.file}|${link.startLine || ""}|${link.endLine || ""}|${link.anchor || ""}`;
  }

  function parseCodeAnnotation(rawBody, lineNumber) {
    let body = String(rawBody || "").trim();
    if (!body) return null;

    let diffHint = null;
    const pipeIdx = body.indexOf("|");
    if (pipeIdx !== -1) {
      const metaPart = body.slice(pipeIdx + 1).trim();
      body = body.slice(0, pipeIdx).trim();
      const diffMatch = metaPart.match(/\bdiff\s*=\s*(added|modified|removed|unchanged)\b/i);
      if (diffMatch) {
        diffHint = diffMatch[1].toLowerCase();
      }
    }

    let label = null;
    const labelMatch = body.match(/\s+\(([^()]+)\)\s*$/);
    if (labelMatch) {
      label = labelMatch[1].trim();
      body = body.slice(0, labelMatch.index).trim();
    }

    let file = "";
    let locPart = "";

    if (body.startsWith('"') || body.startsWith("'")) {
      const quote = body[0];
      const closeIdx = body.indexOf(quote, 1);
      if (closeIdx === -1) return null;
      file = body.slice(1, closeIdx).trim();
      locPart = body.slice(closeIdx + 1).trim();
    } else {
      const hashIdx = body.indexOf("#");
      const lineMatch = body.match(/:(\d+)(?:-(\d+))?$/);
      if (hashIdx !== -1) {
        file = body.slice(0, hashIdx).trim();
        locPart = body.slice(hashIdx).trim();
      } else if (lineMatch) {
        file = body.slice(0, lineMatch.index).trim();
        locPart = lineMatch[0];
      } else {
        file = body.trim();
      }
    }

    if (!file) return null;

    let startLine = null;
    let endLine = null;
    let anchor = null;

    if (locPart.startsWith("#")) {
      anchor = locPart.slice(1).trim() || null;
    } else if (locPart.startsWith(":")) {
      const m = locPart.match(/^:(\d+)(?:-(\d+))?$/);
      if (m) {
        startLine = Number(m[1]);
        endLine = m[2] ? Number(m[2]) : startLine;
        if (endLine < startLine) {
          const tmp = startLine;
          startLine = endLine;
          endLine = tmp;
        }
      }
    }

    const link = {
      file,
      startLine,
      endLine,
      anchor,
      label,
      diffHint,
      lineNumber,
    };
    link.key = makeCodeLinkKey(link);
    return link;
  }

  function parseArrowMeta(arrow) {
    const dashed = arrow.startsWith("--") || arrow === "<<-->>";
    const bidirectional = arrow.startsWith("<<");
    let head = "filled";
    if (arrow.endsWith("x")) head = "cross";
    else if (arrow.endsWith(")")) head = "async";
    else if (arrow === "->" || arrow === "-->") head = "none";

    return {
      lineStyle: dashed ? "dashed" : "solid",
      messageKind: dashed ? "response" : "request",
      head,
      bidirectional,
    };
  }

  function parseSequenceDiagram(source) {
    const errors = [];
    const warnings = [];
    const participants = [];
    const participantMap = new Map();

    const rawLines = String(source || "")
      .replace(/\r\n?/g, "\n")
      .split("\n");

    const lines = rawLines.map((text, idx) => ({
      text: text.trim(),
      lineNumber: idx + 1,
    }));

    let startIdx = 0;
    while (startIdx < lines.length && lines[startIdx].text === "") startIdx++;
    let endIdx = lines.length - 1;
    while (endIdx >= startIdx && lines[endIdx].text === "") endIdx--;

    if (startIdx <= endIdx && /^```/.test(lines[startIdx].text)) {
      startIdx++;
      if (endIdx >= startIdx && /^```\s*$/.test(lines[endIdx].text)) {
        endIdx--;
      }
    }

    const activeLines = lines.slice(startIdx, endIdx + 1);

    let headerFound = false;
    let title = "";
    const counters = { msg: 0, note: 0, alt: 0, opt: 0, loop: 0 };

    const rootNodes = [];
    const blockStack = [{ kind: "root", nodes: rootNodes, lineNumber: 0 }];

    let pendingLinks = [];
    let pendingDiff = null;

    function consumePendingMeta() {
      const links = pendingLinks;
      let manualDiff = pendingDiff;
      if (!manualDiff) {
        for (const l of links) {
          if (l.diffHint && VALID_DIFFS.has(l.diffHint)) {
            manualDiff = l.diffHint;
            break;
          }
        }
      }
      pendingLinks = [];
      pendingDiff = null;
      return { codeLinks: links, manualDiff };
    }

    function clearPendingMeta() {
      pendingLinks = [];
      pendingDiff = null;
    }

    function currentNodeList() {
      for (let i = blockStack.length - 1; i >= 0; i--) {
        const frame = blockStack[i];
        if (frame.kind === "ignored") continue;
        if (frame.kind === "alt") return frame.currentBranch.nodes;
        return frame.nodes;
      }
      return rootNodes;
    }

    function ensureParticipant(rawId, explicitKind, explicitLabel, meta) {
      const id = stripQuotes(rawId);
      if (!id) return null;
      const existing = participantMap.get(id);
      if (existing) {
        if (explicitKind) existing.kind = explicitKind;
        if (explicitLabel) existing.label = cleanLabel(explicitLabel);
        if (meta && meta.codeLinks.length > 0) {
          existing.codeLinks = existing.codeLinks.concat(meta.codeLinks);
        }
        if (meta && meta.manualDiff && !existing.manualDiff) {
          existing.manualDiff = meta.manualDiff;
        }
        return existing;
      }
      const p = {
        id,
        label: explicitLabel ? cleanLabel(explicitLabel) : id,
        kind: explicitKind || "participant",
        codeLinks: meta ? meta.codeLinks : [],
        manualDiff: meta ? meta.manualDiff : null,
      };
      participants.push(p);
      participantMap.set(id, p);
      return p;
    }

    for (const { text, lineNumber } of activeLines) {
      if (!text) continue;

      if (text.startsWith("%%")) {
        if (headerFound) {
          const codeMatch = text.match(CODE_ANNOTATION_RE);
          if (codeMatch) {
            const parsed = parseCodeAnnotation(codeMatch[1], lineNumber);
            if (parsed) {
              pendingLinks.push(parsed);
            } else {
              warnings.push({
                line: lineNumber,
                message: `Could not parse @code annotation: "${text}"`,
              });
            }
            continue;
          }
          const diffMatch = text.match(DIFF_ANNOTATION_RE);
          if (diffMatch) {
            pendingDiff = diffMatch[1].toLowerCase();
            continue;
          }
        }
        continue;
      }

      if (!headerFound) {
        if (/^sequenceDiagram$/i.test(text)) {
          headerFound = true;
          continue;
        }
        errors.push({
          line: lineNumber,
          message: `Expected "sequenceDiagram" header, found "${text}".`,
        });
        return { ast: null, errors, warnings };
      }

      if (/^title(?::|\s+)/i.test(text)) {
        title = text.replace(/^title(?::|\s+)/i, "").trim();
        continue;
      }

      if (IGNORED_LINE_RE.test(text)) {
        continue;
      }

      if (IGNORED_BLOCK_RE.test(text)) {
        const keyword = text.split(/\s+/)[0].toLowerCase();
        blockStack.push({ kind: "ignored", keyword, lineNumber });
        continue;
      }

      const partMatch = text.match(PARTICIPANT_RE);
      if (partMatch) {
        const meta = consumePendingMeta();
        const kind = partMatch[1].toLowerCase();
        const rest = partMatch[2].trim();
        const asMatch = rest.match(/^(.+?)\s+as\s+(.+)$/);
        if (asMatch) {
          ensureParticipant(asMatch[1], kind, asMatch[2], meta);
        } else {
          ensureParticipant(rest, kind, rest, meta);
        }
        continue;
      }

      const altMatch = text.match(ALT_RE);
      if (altMatch) {
        const meta = consumePendingMeta();
        counters.alt++;
        const altId = `alt-${counters.alt}`;
        const firstBranch = {
          id: `${altId}-b0`,
          label: (altMatch[1] || "Condition").trim(),
          nodes: [],
          codeLinks: meta.codeLinks,
          manualDiff: meta.manualDiff,
          lineNumber,
        };
        const altNode = {
          id: altId,
          type: "alt",
          branches: [firstBranch],
          lineNumber,
        };
        currentNodeList().push(altNode);
        blockStack.push({
          kind: "alt",
          node: altNode,
          currentBranch: firstBranch,
          lineNumber,
        });
        continue;
      }

      const elseMatch = text.match(ELSE_RE);
      if (elseMatch) {
        const meta = consumePendingMeta();
        const top = blockStack[blockStack.length - 1];
        if (!top || top.kind !== "alt") {
          errors.push({
            line: lineNumber,
            message: `"else" found without a matching open "alt" block.`,
          });
          continue;
        }
        const branchIndex = top.node.branches.length;
        const nextBranch = {
          id: `${top.node.id}-b${branchIndex}`,
          label: (elseMatch[1] || "Otherwise").trim(),
          nodes: [],
          codeLinks: meta.codeLinks,
          manualDiff: meta.manualDiff,
          lineNumber,
        };
        top.node.branches.push(nextBranch);
        top.currentBranch = nextBranch;
        continue;
      }

      const optMatch = text.match(OPT_RE);
      if (optMatch) {
        const meta = consumePendingMeta();
        counters.opt++;
        const optNode = {
          id: `opt-${counters.opt}`,
          type: "opt",
          label: (optMatch[1] || "Optional").trim(),
          nodes: [],
          codeLinks: meta.codeLinks,
          manualDiff: meta.manualDiff,
          lineNumber,
        };
        currentNodeList().push(optNode);
        blockStack.push({
          kind: "opt",
          node: optNode,
          nodes: optNode.nodes,
          lineNumber,
        });
        continue;
      }

      const loopMatch = text.match(LOOP_RE);
      if (loopMatch) {
        const meta = consumePendingMeta();
        counters.loop++;
        const loopNode = {
          id: `loop-${counters.loop}`,
          type: "loop",
          label: (loopMatch[1] || "Loop").trim(),
          nodes: [],
          codeLinks: meta.codeLinks,
          manualDiff: meta.manualDiff,
          lineNumber,
        };
        currentNodeList().push(loopNode);
        blockStack.push({
          kind: "loop",
          node: loopNode,
          nodes: loopNode.nodes,
          lineNumber,
        });
        continue;
      }

      if (/^end$/i.test(text)) {
        clearPendingMeta();
        if (blockStack.length <= 1) {
          errors.push({
            line: lineNumber,
            message: `Unexpected "end" with no open block.`,
          });
          continue;
        }
        blockStack.pop();
        continue;
      }

      const noteMatch = text.match(NOTE_RE);
      if (noteMatch) {
        const meta = consumePendingMeta();
        counters.note++;
        const placement = noteMatch[1].toLowerCase();
        const noteTargets = noteMatch[2]
          .split(",")
          .map((s) => stripQuotes(s))
          .filter(Boolean);
        for (const pId of noteTargets) ensureParticipant(pId);
        currentNodeList().push({
          id: `note-${counters.note}`,
          type: "note",
          placement,
          participants: noteTargets,
          text: cleanLabel(noteMatch[3]),
          codeLinks: meta.codeLinks,
          manualDiff: meta.manualDiff,
          lineNumber,
        });
        continue;
      }

      const msgMatch = text.match(ARROW_RE);
      if (msgMatch) {
        const meta = consumePendingMeta();
        const fromId = stripQuotes(msgMatch[1]);
        const arrow = msgMatch[2];
        const toId = stripQuotes(msgMatch[4]);
        const msgText = cleanLabel(msgMatch[5]);

        if (!fromId || !toId) {
          errors.push({
            line: lineNumber,
            message: `Invalid message syntax: "${text}".`,
          });
          continue;
        }

        ensureParticipant(fromId);
        ensureParticipant(toId);
        counters.msg++;
        const arrowMeta = parseArrowMeta(arrow);

        currentNodeList().push({
          id: `msg-${counters.msg}`,
          type: "message",
          from: fromId,
          to: toId,
          text: msgText,
          arrow,
          lineStyle: arrowMeta.lineStyle,
          messageKind: arrowMeta.messageKind,
          head: arrowMeta.head,
          bidirectional: arrowMeta.bidirectional,
          isSelf: fromId === toId,
          codeLinks: meta.codeLinks,
          manualDiff: meta.manualDiff,
          lineNumber,
        });
        continue;
      }

      warnings.push({
        line: lineNumber,
        message: `Ignored unrecognized line: "${text}"`,
      });
    }

    if (!headerFound) {
      errors.push({
        line: 1,
        message: `Missing "sequenceDiagram" header.`,
      });
      return { ast: null, errors, warnings };
    }

    while (blockStack.length > 1) {
      const unclosed = blockStack.pop();
      errors.push({
        line: unclosed.lineNumber,
        message: `Unclosed "${unclosed.keyword || unclosed.kind}" block (missing "end").`,
      });
    }

    if (errors.length === 0 && rootNodes.length === 0) {
      errors.push({
        line: 1,
        message: `Sequence diagram has no messages or blocks to play.`,
      });
    }

    if (errors.length > 0) {
      return { ast: null, errors, warnings };
    }

    // Collect deduplicated list of all @code links across the AST for batch inspection
    const uniqueLinks = new Map();
    const registerLinks = (links) => {
      if (!links) return;
      for (const link of links) {
        if (!uniqueLinks.has(link.key)) {
          uniqueLinks.set(link.key, link);
        }
      }
    };
    for (const p of participants) registerLinks(p.codeLinks);
    const walkLinks = (nodes) => {
      for (const n of nodes) {
        registerLinks(n.codeLinks);
        if (n.type === "alt") {
          for (const b of n.branches) {
            registerLinks(b.codeLinks);
            walkLinks(b.nodes);
          }
        } else if (n.type === "opt" || n.type === "loop") {
          walkLinks(n.nodes);
        }
      }
    };
    walkLinks(rootNodes);

    return {
      ast: {
        title,
        participants,
        nodes: rootNodes,
        allCodeLinks: Array.from(uniqueLinks.values()),
      },
      errors,
      warnings,
    };
  }

  const api = {
    parseSequenceDiagram,
    parseCodeAnnotation,
    makeCodeLinkKey,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    global.SeqPlayer = global.SeqPlayer || {};
    global.SeqPlayer.parseSequenceDiagram = parseSequenceDiagram;
    global.SeqPlayer.parseCodeAnnotation = parseCodeAnnotation;
    global.SeqPlayer.makeCodeLinkKey = makeCodeLinkKey;
  }
})(typeof window !== "undefined" ? window : globalThis);

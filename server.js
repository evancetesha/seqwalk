#!/usr/bin/env node
"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawn } = require("node:child_process");

const PKG = require("./package.json");
const UI_ROOT = fs.realpathSync(__dirname);
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_DIAGRAMS = 50;
const MAX_SCAN_DEPTH = 6;
const EMPTY_TREE_HASH = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const INITIAL_DIAGRAM_KEY = "__initial__";

const SAFE_REF_RE = /^[A-Za-z0-9._/~^][A-Za-z0-9._/~^-]*$/;

const ALLOWED_STATIC = new Map([
  ["/", "index.html"],
  ["/index.html", "index.html"],
  ["/styles.css", "styles.css"],
  ["/js/parser.js", "js/parser.js"],
  ["/js/engine.js", "js/engine.js"],
  ["/js/repo-client.js", "js/repo-client.js"],
  ["/js/renderer.js", "js/renderer.js"],
  ["/js/tree.js", "js/tree.js"],
  ["/js/code-view.js", "js/code-view.js"],
  ["/js/app.js", "js/app.js"],
]);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
};

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".nuxt",
  "vendor",
  "__pycache__",
  ".venv",
  "venv",
  "coverage",
  ".cache",
  "tmp",
  ".tmp",
]);

const SENSITIVE_BASENAMES = new Set([
  ".env",
  ".npmrc",
  ".netrc",
  ".pypirc",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "credentials",
  "credentials.json",
  "secrets.json",
  "secrets.yml",
  "secrets.yaml",
]);

const ENV_ALLOWLIST = new Set([
  ".env.example",
  ".env.sample",
  ".env.template",
]);

const SENSITIVE_EXTS = new Set([
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".jks",
  ".keystore",
  ".secret",
]);

function normalizeRelPath(raw) {
  if (typeof raw !== "string") return "";
  return raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "");
}

function isSensitivePath(relPath) {
  const normalized = normalizeRelPath(relPath);
  if (!normalized) return true;
  const parts = normalized.split("/");
  for (const part of parts) {
    if (part === ".git" || part === ".." || part === ".") return true;
  }
  const base = parts[parts.length - 1].toLowerCase();
  if (ENV_ALLOWLIST.has(base)) return false;
  if (base === ".env" || base.startsWith(".env.")) return true;
  if (SENSITIVE_BASENAMES.has(base)) return true;
  if (SENSITIVE_EXTS.has(path.extname(base))) return true;
  return false;
}

function resolveContainedPath(repoRoot, rawRelPath) {
  const relPath = normalizeRelPath(rawRelPath);
  if (!relPath) return { ok: false, reason: "invalid_path" };
  if (isSensitivePath(relPath)) return { ok: false, reason: "blocked_sensitive" };

  const candidate = path.resolve(repoRoot, relPath);
  if (candidate !== repoRoot && !candidate.startsWith(repoRoot + path.sep)) {
    return { ok: false, reason: "outside_repo" };
  }

  if (fs.existsSync(candidate)) {
    let real;
    try {
      real = fs.realpathSync(candidate);
    } catch (_) {
      return { ok: false, reason: "unreadable" };
    }
    if (real !== repoRoot && !real.startsWith(repoRoot + path.sep)) {
      return { ok: false, reason: "symlink_outside_repo" };
    }
    const stat = fs.statSync(real);
    if (!stat.isFile()) {
      return { ok: false, reason: "not_a_file" };
    }
    return { ok: true, exists: true, absPath: real, relPath, size: stat.size };
  }

  return { ok: true, exists: false, absPath: candidate, relPath, size: 0 };
}

function readTextFileSafe(absPath, size) {
  if (size > MAX_FILE_BYTES) {
    return { ok: false, reason: "file_too_large" };
  }
  let buf;
  try {
    buf = fs.readFileSync(absPath);
  } catch (_) {
    return { ok: false, reason: "unreadable" };
  }
  const probeLen = Math.min(buf.length, 8192);
  for (let i = 0; i < probeLen; i++) {
    if (buf[i] === 0) return { ok: false, reason: "binary_file" };
  }
  const text = buf.toString("utf8");
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return { ok: true, text, lines };
}

function buildVscodeUrl(absPath, line) {
  const encoded = absPath
    .split(path.sep)
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  const prefix = absPath.startsWith("/") ? "" : "/";
  const lineSuffix = line && line > 0 ? `:${line}` : "";
  return `vscode://file${prefix}${encoded}${lineSuffix}`;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function resolveAnchor(lines, anchor) {
  const needle = String(anchor || "").trim();
  if (!needle || !lines || lines.length === 0) return null;

  const esc = escapeRegExp(needle);
  const defPatterns = [
    new RegExp(`^\\s*["']?${esc}["']?\\s*:`),
    new RegExp(
      `\\b(?:export\\s+)?(?:async\\s+)?(?:function|class|def|func|fn|const|let|var|interface|type)\\s+${esc}\\b`
    ),
    new RegExp(`^\\s*(?:async\\s+)?${esc}\\s*\\(`),
    new RegExp(
      `\\b(?:resource|data|module|stage)\\s*\\(?\\s*["'][^"']*["']?\\s*,?\\s*["']?${esc}["']?`
    ),
  ];

  let matchIdx = -1;
  for (const re of defPatterns) {
    matchIdx = lines.findIndex((line) => re.test(line));
    if (matchIdx !== -1) break;
  }
  if (matchIdx === -1) {
    matchIdx = lines.findIndex((line) => line.includes(needle));
  }
  if (matchIdx === -1) {
    const lower = needle.toLowerCase();
    matchIdx = lines.findIndex((line) => line.toLowerCase().includes(lower));
  }
  if (matchIdx === -1) return null;

  let endIdx = matchIdx;
  const startLineText = lines[matchIdx];
  const nextLineText = lines[matchIdx + 1] || "";

  const opensBrace = startLineText.includes("{") || /^\s*\{/.test(nextLineText);
  if (opensBrace) {
    let depth = 0;
    let sawOpen = false;
    const limit = Math.min(lines.length - 1, matchIdx + 34);
    for (let i = matchIdx; i <= limit; i++) {
      for (const ch of lines[i]) {
        if (ch === "{") {
          depth++;
          sawOpen = true;
        } else if (ch === "}") {
          depth--;
        }
      }
      endIdx = i;
      if (sawOpen && depth <= 0) break;
    }
  } else {
    const baseIndent = startLineText.match(/^\s*/)[0].length;
    let nextNonEmpty = matchIdx + 1;
    while (nextNonEmpty < lines.length && lines[nextNonEmpty].trim() === "") {
      nextNonEmpty++;
    }
    if (
      nextNonEmpty < lines.length &&
      lines[nextNonEmpty].match(/^\s*/)[0].length > baseIndent
    ) {
      const limit = Math.min(lines.length - 1, matchIdx + 24);
      let lastContentIdx = matchIdx;
      for (let i = matchIdx + 1; i <= limit; i++) {
        if (lines[i].trim() === "") continue;
        const ind = lines[i].match(/^\s*/)[0].length;
        if (ind <= baseIndent) break;
        lastContentIdx = i;
      }
      endIdx = lastContentIdx;
    } else {
      endIdx = Math.min(lines.length - 1, matchIdx + 8);
    }
  }

  return { startLine: matchIdx + 1, endLine: endIdx + 1 };
}

function runGit(repoRoot, args) {
  try {
    return {
      ok: true,
      stdout: execFileSync("git", args, {
        cwd: repoRoot,
        encoding: "utf8",
        maxBuffer: 10 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    };
  } catch (err) {
    return { ok: false, stdout: "", stderr: err.stderr ? String(err.stderr) : err.message };
  }
}

function stripDiffPrefix(rawPath) {
  let p = rawPath.trim().replace(/\t.*$/, "");
  if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1);
  if (p.startsWith("a/") || p.startsWith("b/")) p = p.slice(2);
  return normalizeRelPath(p);
}

function parseUnifiedDiffRanges(diffText) {
  const files = new Map();
  if (!diffText) return files;

  const lines = diffText.replace(/\r\n?/g, "\n").split("\n");
  let current = null;
  let oldPath = "";

  const attachEntry = (relPath) => {
    if (!relPath || !current) return;
    if (current.file && current.file !== relPath) {
      files.delete(current.file);
    }
    current.file = relPath;
    files.set(relPath, current);
  };

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      current = { file: "", fileStatus: "modified", hunks: [] };
      oldPath = "";
      const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      if (m) {
        oldPath = normalizeRelPath(m[1]);
        attachEntry(normalizeRelPath(m[2]));
      }
      continue;
    }
    if (!current) continue;

    if (line.startsWith("new file mode ")) {
      current.fileStatus = "added";
    } else if (line.startsWith("deleted file mode ")) {
      current.fileStatus = "removed";
    } else if (line.startsWith("--- ")) {
      const p = line.slice(4).trim();
      if (p !== "/dev/null") oldPath = stripDiffPrefix(p);
    } else if (line.startsWith("+++ ")) {
      const p = line.slice(4).trim();
      if (p === "/dev/null") {
        current.fileStatus = "removed";
        if (oldPath) attachEntry(oldPath);
      } else {
        attachEntry(stripDiffPrefix(p));
      }
    } else if (line.startsWith("@@ ")) {
      const hm = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (hm) {
        const oldStart = Number(hm[1]);
        const oldCount = hm[2] !== undefined ? Number(hm[2]) : 1;
        const newStart = Number(hm[3]);
        const newCount = hm[4] !== undefined ? Number(hm[4]) : 1;

        let kind = "modified";
        if (oldCount === 0 && newCount > 0) kind = "added";
        else if (oldCount > 0 && newCount === 0) kind = "removed";

        const rangeStart = newCount > 0 ? newStart : Math.max(1, newStart);
        const rangeEnd = newCount > 0 ? newStart + newCount - 1 : Math.max(1, newStart);

        current.hunks.push({
          oldStart,
          oldCount,
          newStart,
          newCount,
          rangeStart,
          rangeEnd,
          kind,
        });
      }
    }
  }

  return files;
}

function parseUnifiedDiffLines(diffText) {
  if (!diffText) return [];
  const raw = diffText.replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let inHunk = false;
  let oldLine = 0;
  let newLine = 0;

  for (const line of raw) {
    if (line.startsWith("@@ ")) {
      const hm = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
      if (hm) {
        inHunk = true;
        oldLine = Number(hm[1]);
        newLine = Number(hm[3]);
        out.push({ type: "hunk", oldLine: null, newLine: null, text: line });
      }
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("diff --git ")) {
      inHunk = false;
      continue;
    }
    if (line.startsWith("+")) {
      out.push({ type: "add", oldLine: null, newLine: newLine++, text: line.slice(1) });
    } else if (line.startsWith("-")) {
      out.push({ type: "del", oldLine: oldLine++, newLine: null, text: line.slice(1) });
    } else if (line.startsWith(" ")) {
      out.push({ type: "ctx", oldLine: oldLine++, newLine: newLine++, text: line.slice(1) });
    } else if (line.startsWith("\\ No newline")) {
      out.push({ type: "meta", oldLine: null, newLine: null, text: line });
    }
  }

  return out;
}

function computeSpanDiffStatus(fileEntry, startLine, endLine) {
  if (!fileEntry) {
    return { status: "unchanged", changedLinesCount: 0, lineKinds: new Map() };
  }
  if (fileEntry.fileStatus === "added" && fileEntry.untracked) {
    const lineKinds = new Map();
    const s = startLine || 1;
    const e = endLine || s;
    for (let ln = s; ln <= e; ln++) lineKinds.set(ln, "added");
    return { status: "added", changedLinesCount: e - s + 1, lineKinds };
  }
  if (fileEntry.fileStatus === "removed") {
    return { status: "removed", changedLinesCount: 1, lineKinds: new Map() };
  }

  const lineKinds = new Map();
  let overlapAdded = 0;
  let overlapModified = 0;
  let overlapRemoved = 0;

  for (const h of fileEntry.hunks) {
    if (h.newCount > 0) {
      for (let ln = h.rangeStart; ln <= h.rangeEnd; ln++) {
        lineKinds.set(ln, h.kind);
      }
    }
    const intersects =
      !startLine || !endLine
        ? true
        : h.rangeStart <= endLine && h.rangeEnd >= startLine;
    if (intersects) {
      if (h.kind === "added") overlapAdded += Math.max(1, h.newCount);
      else if (h.kind === "removed") overlapRemoved += Math.max(1, h.oldCount);
      else overlapModified += Math.max(1, h.newCount);
    }
  }

  if (fileEntry.fileStatus === "added") {
    return { status: "added", changedLinesCount: overlapAdded || 1, lineKinds };
  }
  if (overlapModified > 0 || (overlapAdded > 0 && overlapRemoved > 0)) {
    return {
      status: "modified",
      changedLinesCount: overlapModified + overlapAdded + overlapRemoved,
      lineKinds,
    };
  }
  if (overlapAdded > 0) {
    return { status: "added", changedLinesCount: overlapAdded, lineKinds };
  }
  if (overlapRemoved > 0) {
    return { status: "removed", changedLinesCount: overlapRemoved, lineKinds };
  }
  return { status: "unchanged", changedLinesCount: 0, lineKinds };
}

function getGitContext(repoRoot, explicitBase) {
  const inside = runGit(repoRoot, ["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok || inside.stdout.trim() !== "true") {
    return {
      isGitRepo: false,
      branch: null,
      baseRef: null,
      diffTarget: null,
      diffBaseLabel: null,
      files: new Map(),
    };
  }

  const branchRes = runGit(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const hasHead = runGit(repoRoot, ["rev-parse", "--verify", "HEAD"]).ok;
  const branch = branchRes.ok ? branchRes.stdout.trim() : hasHead ? "HEAD" : "(unborn)";

  let diffTarget = null;
  let baseRef = null;
  let diffBaseLabel = "working tree";

  const tryBase = (ref) => {
    if (!ref || !SAFE_REF_RE.test(ref)) return false;
    if (!runGit(repoRoot, ["rev-parse", "--verify", ref]).ok) return false;
    baseRef = ref;
    if (hasHead && ref !== "HEAD") {
      const mb = runGit(repoRoot, ["merge-base", ref, "HEAD"]);
      diffTarget = mb.ok && mb.stdout.trim() ? mb.stdout.trim() : ref;
      diffBaseLabel = `vs ${ref}`;
    } else {
      diffTarget = ref;
      diffBaseLabel = ref === "HEAD" ? "working tree" : `vs ${ref}`;
    }
    return true;
  };

  if (explicitBase) tryBase(explicitBase);
  if (!diffTarget) {
    if (hasHead && branch !== "main" && tryBase("main")) {
      // default to main
    } else if (hasHead && branch !== "master" && tryBase("master")) {
      // default to master
    } else if (hasHead) {
      diffTarget = "HEAD";
      baseRef = "HEAD";
      diffBaseLabel = "working tree";
    } else {
      diffTarget = EMPTY_TREE_HASH;
      baseRef = null;
      diffBaseLabel = "initial files";
    }
  }

  const diffRes = runGit(repoRoot, [
    "-c",
    "core.quotepath=false",
    "diff",
    "--no-color",
    "--unified=0",
    "--no-ext-diff",
    diffTarget,
    "--",
  ]);
  const files = parseUnifiedDiffRanges(diffRes.ok ? diffRes.stdout : "");

  const untrackedRes = runGit(repoRoot, [
    "-c",
    "core.quotepath=false",
    "ls-files",
    "--others",
    "--exclude-standard",
  ]);
  if (untrackedRes.ok && untrackedRes.stdout.trim()) {
    for (const rawPath of untrackedRes.stdout.trim().split("\n")) {
      const rel = normalizeRelPath(rawPath);
      if (!rel || isSensitivePath(rel)) continue;
      if (!files.has(rel)) {
        files.set(rel, {
          file: rel,
          fileStatus: "added",
          untracked: true,
          hunks: [],
        });
      }
    }
  }

  return {
    isGitRepo: true,
    branch,
    baseRef,
    diffTarget,
    diffBaseLabel,
    files,
  };
}

function getFileDiffLines(repoRoot, gitCtx, relPath, fileEntry, fileLines) {
  if (!gitCtx.isGitRepo || !fileEntry) return [];
  if (fileEntry.untracked && fileLines) {
    const out = [
      {
        type: "hunk",
        oldLine: null,
        newLine: null,
        text: `@@ -0,0 +1,${fileLines.length} @@ (new file)`,
      },
    ];
    fileLines.forEach((text, i) => {
      out.push({ type: "add", oldLine: null, newLine: i + 1, text });
    });
    return out;
  }
  const diffRes = runGit(repoRoot, [
    "-c",
    "core.quotepath=false",
    "diff",
    "--no-color",
    "--unified=3",
    "--no-ext-diff",
    gitCtx.diffTarget,
    "--",
    relPath,
  ]);
  return diffRes.ok ? parseUnifiedDiffLines(diffRes.stdout) : [];
}

function isSequenceMmdFile(absPath) {
  try {
    const fd = fs.openSync(absPath, "r");
    const buf = Buffer.alloc(1024);
    const bytes = fs.readSync(fd, buf, 0, 1024, 0);
    fs.closeSync(fd);
    const head = buf.slice(0, bytes).toString("utf8");
    const nonEmpty = head
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("%%") && !l.startsWith("```"));
    return nonEmpty.length > 0 && /^sequenceDiagram$/i.test(nonEmpty[0]);
  } catch (_) {
    return false;
  }
}

function discoverDiagrams(repoRoot, diagramsSubdir) {
  const results = [];
  let scanRoot = repoRoot;
  if (diagramsSubdir) {
    const resolved = path.resolve(repoRoot, diagramsSubdir);
    if (
      (resolved === repoRoot || resolved.startsWith(repoRoot + path.sep)) &&
      fs.existsSync(resolved)
    ) {
      scanRoot = fs.realpathSync(resolved);
    }
  }

  function walk(dir, depth) {
    if (depth > MAX_SCAN_DEPTH || results.length >= MAX_DIAGRAMS) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (results.length >= MAX_DIAGRAMS) break;
      if (entry.isDirectory()) {
        if (
          SKIP_DIRS.has(entry.name) ||
          entry.name.startsWith(".test-tmp") ||
          entry.name.startsWith(".verify")
        ) {
          continue;
        }
        walk(path.join(dir, entry.name), depth + 1);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".mmd")) {
        const abs = path.join(dir, entry.name);
        const rel = normalizeRelPath(path.relative(repoRoot, abs));
        if (isSensitivePath(rel)) continue;
        if (!isSequenceMmdFile(abs)) continue;
        results.push({ path: rel, name: rel });
      }
    }
  }

  walk(scanRoot, 0);
  return results;
}

function inspectLink(repoRoot, gitCtx, linkReq, includeCodeOptions) {
  const pathCheck = resolveContainedPath(repoRoot, linkReq.file);
  if (!pathCheck.ok) {
    return {
      key: linkReq.key || "",
      file: linkReq.file,
      exists: false,
      blocked: pathCheck.reason === "blocked_sensitive",
      drift: pathCheck.reason,
      diffStatus: "unchanged",
      changedLinesCount: 0,
      resolvedStart: null,
      resolvedEnd: null,
      totalLines: 0,
      vscodeUrl: null,
    };
  }

  const fileEntry = gitCtx.files.get(pathCheck.relPath) || null;

  if (!pathCheck.exists) {
    const isDeleted = Boolean(fileEntry && fileEntry.fileStatus === "removed");
    const result = {
      key: linkReq.key || "",
      file: pathCheck.relPath,
      exists: false,
      blocked: false,
      drift: isDeleted ? "file_deleted" : "file_not_found",
      diffStatus: isDeleted ? "removed" : "unchanged",
      changedLinesCount: isDeleted ? 1 : 0,
      resolvedStart: linkReq.startLine || null,
      resolvedEnd: linkReq.endLine || null,
      totalLines: 0,
      vscodeUrl: null,
    };
    if (includeCodeOptions && isDeleted) {
      result.lines = [];
      result.diffLines = getFileDiffLines(repoRoot, gitCtx, pathCheck.relPath, fileEntry, null);
    }
    return result;
  }

  const readRes = readTextFileSafe(pathCheck.absPath, pathCheck.size);
  if (!readRes.ok) {
    return {
      key: linkReq.key || "",
      file: pathCheck.relPath,
      exists: true,
      blocked: false,
      drift: readRes.reason,
      diffStatus: fileEntry ? fileEntry.fileStatus : "unchanged",
      changedLinesCount: 0,
      resolvedStart: null,
      resolvedEnd: null,
      totalLines: 0,
      vscodeUrl: buildVscodeUrl(pathCheck.absPath, linkReq.startLine || 1),
    };
  }

  const totalLines = readRes.lines.length;
  let resolvedStart = linkReq.startLine ? Number(linkReq.startLine) : null;
  let resolvedEnd = linkReq.endLine ? Number(linkReq.endLine) : resolvedStart;
  let drift = null;
  let resolvedBy = "file";

  if (linkReq.anchor && !resolvedStart) {
    const found = resolveAnchor(readRes.lines, linkReq.anchor);
    if (found) {
      resolvedStart = found.startLine;
      resolvedEnd = found.endLine;
      resolvedBy = "anchor";
    } else {
      drift = "anchor_not_found";
      resolvedStart = 1;
      resolvedEnd = Math.min(totalLines, 25);
      resolvedBy = "fallback";
    }
  } else if (resolvedStart) {
    resolvedBy = "lines";
    if (resolvedStart > totalLines) {
      drift = "line_out_of_range";
      resolvedStart = Math.max(1, totalLines);
      resolvedEnd = Math.max(1, totalLines);
    } else {
      if (resolvedStart < 1) resolvedStart = 1;
      if (resolvedEnd > totalLines) resolvedEnd = totalLines;
    }
  } else {
    resolvedStart = 1;
    resolvedEnd = Math.min(totalLines, 40);
    resolvedBy = "file";
  }

  const spanDiff = computeSpanDiffStatus(
    fileEntry,
    resolvedBy === "file" ? null : resolvedStart,
    resolvedBy === "file" ? null : resolvedEnd
  );

  const baseResult = {
    key: linkReq.key || "",
    file: pathCheck.relPath,
    exists: true,
    blocked: false,
    drift,
    resolvedBy,
    resolvedStart,
    resolvedEnd,
    totalLines,
    diffStatus: spanDiff.status,
    changedLinesCount: spanDiff.changedLinesCount,
    vscodeUrl: buildVscodeUrl(pathCheck.absPath, resolvedStart || 1),
  };

  if (includeCodeOptions) {
    const context = Math.max(0, Math.min(200, Number(includeCodeOptions.context) || 8));
    const full = Boolean(includeCodeOptions.full);
    const viewStart = full ? 1 : Math.max(1, resolvedStart - context);
    const viewEnd = full ? totalLines : Math.min(totalLines, resolvedEnd + context);

    const linesSlice = [];
    for (let ln = viewStart; ln <= viewEnd; ln++) {
      linesSlice.push({
        number: ln,
        text: readRes.lines[ln - 1],
        inRange: ln >= resolvedStart && ln <= resolvedEnd,
        diffKind: spanDiff.lineKinds.get(ln) || null,
      });
    }

    baseResult.viewStart = viewStart;
    baseResult.viewEnd = viewEnd;
    baseResult.lines = linesSlice;
    baseResult.hasFileDiff = Boolean(fileEntry);
    baseResult.diffLines = fileEntry
      ? getFileDiffLines(repoRoot, gitCtx, pathCheck.relPath, fileEntry, readRes.lines)
      : [];
  }

  return baseResult;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function resolveInitialDiagram(repoRoot, rawDiagramPath) {
  if (!rawDiagramPath) return null;
  const candidate = path.isAbsolute(rawDiagramPath)
    ? rawDiagramPath
    : fs.existsSync(path.resolve(process.cwd(), rawDiagramPath))
    ? path.resolve(process.cwd(), rawDiagramPath)
    : path.resolve(repoRoot, rawDiagramPath);
  if (!fs.existsSync(candidate)) return null;
  const real = fs.realpathSync(candidate);
  const stat = fs.statSync(real);
  if (!stat.isFile()) return null;

  const insideRepo = real === repoRoot || real.startsWith(repoRoot + path.sep);
  if (insideRepo) {
    const rel = normalizeRelPath(path.relative(repoRoot, real));
    if (isSensitivePath(rel)) return null;
    return { key: rel, name: rel, absPath: real, isExternal: false };
  }
  return {
    key: INITIAL_DIAGRAM_KEY,
    name: path.basename(real),
    absPath: real,
    isExternal: true,
  };
}

function createAppServer(options) {
  const repoRoot = fs.realpathSync(path.resolve(options.repo || process.cwd()));
  const defaultBase = options.base || null;
  const diagramsSubdir = options.diagrams || null;
  const initialDiagram = resolveInitialDiagram(repoRoot, options.diagram || null);
  const repoName = path.basename(repoRoot);

  let cachedGit = { key: "", at: 0, ctx: null };
  function resolveGit(requestedBase, forceFresh) {
    const key = requestedBase || "";
    const now = Date.now();
    if (!forceFresh && cachedGit.ctx && cachedGit.key === key && now - cachedGit.at < 2000) {
      return cachedGit.ctx;
    }
    const ctx = getGitContext(repoRoot, requestedBase);
    cachedGit = { key, at: now, ctx };
    return ctx;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url, "http://127.0.0.1");
      const pathname = reqUrl.pathname;

      if (pathname === "/api/status" && req.method === "GET") {
        const requestedBase = reqUrl.searchParams.get("base") || defaultBase;
        const gitCtx = resolveGit(requestedBase, true);
        const diagrams = discoverDiagrams(repoRoot, diagramsSubdir);
        if (initialDiagram && initialDiagram.isExternal) {
          diagrams.unshift({ path: initialDiagram.key, name: initialDiagram.name });
        }
        const changedFiles = Array.from(gitCtx.files.values()).map((f) => ({
          file: f.file,
          status: f.fileStatus,
        }));
        sendJson(res, 200, {
          connected: true,
          repoName,
          repoRoot,
          isGitRepo: gitCtx.isGitRepo,
          branch: gitCtx.branch,
          baseRef: gitCtx.baseRef,
          diffBaseLabel: gitCtx.diffBaseLabel,
          changedFilesCount: changedFiles.length,
          changedFiles,
          initialDiagram: initialDiagram ? initialDiagram.key : null,
          diagrams,
        });
        return;
      }

      if (pathname === "/api/diagram" && req.method === "GET") {
        const rel = reqUrl.searchParams.get("path") || "";
        if (rel === INITIAL_DIAGRAM_KEY && initialDiagram) {
          const stat = fs.statSync(initialDiagram.absPath);
          const readRes = readTextFileSafe(initialDiagram.absPath, stat.size);
          if (!readRes.ok) {
            sendJson(res, 400, { error: readRes.reason });
            return;
          }
          sendJson(res, 200, {
            path: initialDiagram.key,
            name: initialDiagram.name,
            source: readRes.text,
          });
          return;
        }
        const check = resolveContainedPath(repoRoot, rel);
        if (!check.ok || !check.exists) {
          sendJson(res, check.reason === "blocked_sensitive" ? 403 : 404, {
            error: check.reason || "Diagram not found",
          });
          return;
        }
        const readRes = readTextFileSafe(check.absPath, check.size);
        if (!readRes.ok) {
          sendJson(res, 400, { error: readRes.reason });
          return;
        }
        sendJson(res, 200, {
          path: check.relPath,
          name: check.relPath,
          source: readRes.text,
        });
        return;
      }

      if (pathname === "/api/inspect" && req.method === "POST") {
        const rawBody = await readRequestBody(req, 256 * 1024);
        let parsed;
        try {
          parsed = JSON.parse(rawBody || "{}");
        } catch (_) {
          sendJson(res, 400, { error: "Invalid JSON body" });
          return;
        }
        const links = Array.isArray(parsed.links) ? parsed.links.slice(0, 200) : [];
        const requestedBase = parsed.base || defaultBase;
        const gitCtx = resolveGit(requestedBase, false);
        const results = links.map((link) => inspectLink(repoRoot, gitCtx, link, null));
        sendJson(res, 200, {
          isGitRepo: gitCtx.isGitRepo,
          branch: gitCtx.branch,
          diffBaseLabel: gitCtx.diffBaseLabel,
          results,
        });
        return;
      }

      if (pathname === "/api/code" && req.method === "GET") {
        const file = reqUrl.searchParams.get("file") || "";
        const startParam = reqUrl.searchParams.get("start");
        const endParam = reqUrl.searchParams.get("end");
        const anchor = reqUrl.searchParams.get("anchor") || null;
        const context = reqUrl.searchParams.get("context") || "8";
        const full = reqUrl.searchParams.get("full") === "1";
        const requestedBase = reqUrl.searchParams.get("base") || defaultBase;

        const gitCtx = resolveGit(requestedBase, false);
        const result = inspectLink(
          repoRoot,
          gitCtx,
          {
            file,
            startLine: startParam ? Number(startParam) : null,
            endLine: endParam ? Number(endParam) : null,
            anchor,
          },
          { context, full }
        );

        sendJson(res, result.blocked ? 403 : 200, result);
        return;
      }

      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405);
        res.end("Method Not Allowed");
        return;
      }

      // Serve strictly allowlisted static UI files
      const rawPathPart = String(req.url || "/").split("?")[0];
      let decodedRaw;
      try {
        decodedRaw = decodeURIComponent(rawPathPart);
      } catch (_) {
        res.writeHead(400);
        res.end("Bad Request");
        return;
      }
      if (decodedRaw.includes("..") || decodedRaw.includes("\\")) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }

      const relStatic = ALLOWED_STATIC.get(pathname);
      if (!relStatic) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      const target = path.join(UI_ROOT, relStatic);
      const ext = path.extname(target).toLowerCase();
      res.writeHead(200, {
        "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
        "Cache-Control": "no-store",
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      fs.createReadStream(target).pipe(res);
    } catch (_) {
      sendJson(res, 500, { error: "Internal server error" });
    }
  });

  return server;
}

function openBrowserUrl(url) {
  let cmd;
  let args;
  if (process.platform === "darwin") {
    cmd = "open";
    args = [url];
  } else if (process.platform === "win32") {
    cmd = "cmd";
    args = ["/c", "start", "", url];
  } else {
    cmd = "xdg-open";
    args = [url];
  }
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.unref();
  } catch (_) {}
}

function parseCliArgs(argv) {
  const args = {
    repo: process.cwd(),
    base: null,
    port: 4173,
    portExplicit: false,
    diagrams: null,
    diagram: null,
    open: false,
    help: false,
    version: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if ((token === "--repo" || token === "-r") && argv[i + 1]) {
      args.repo = argv[++i];
    } else if ((token === "--base" || token === "-b") && argv[i + 1]) {
      args.base = argv[++i];
    } else if ((token === "--port" || token === "-p") && argv[i + 1]) {
      args.port = Number(argv[++i]);
      args.portExplicit = true;
    } else if (token === "--diagrams" && argv[i + 1]) {
      args.diagrams = argv[++i];
    } else if ((token === "--diagram" || token === "-d") && argv[i + 1]) {
      args.diagram = argv[++i];
    } else if (token === "--open" || token === "-o") {
      args.open = true;
    } else if (token === "--version" || token === "-v") {
      args.version = true;
    } else if (token === "--help" || token === "-h") {
      args.help = true;
    }
  }
  return args;
}

function listenWithFallback(server, startPort, allowFallback) {
  return new Promise((resolve, reject) => {
    let port = startPort;
    const maxTries = allowFallback ? 10 : 1;
    let tries = 0;

    function attempt() {
      tries++;
      server.once("error", (err) => {
        if (err.code === "EADDRINUSE" && tries < maxTries) {
          port++;
          attempt();
        } else {
          reject(err);
        }
      });
      server.listen(port, "127.0.0.1", () => resolve(server.address().port));
    }

    attempt();
  });
}

if (require.main === module) {
  const cli = parseCliArgs(process.argv.slice(2));
  if (cli.version) {
    console.log(`seqwalk ${PKG.version}`);
    process.exit(0);
  }
  if (cli.help) {
    console.log(
      [
        `seqwalk ${PKG.version} — Interactive Mermaid sequence diagram & live repo code walkthrough`,
        "",
        "Usage: seqwalk [options]",
        "",
        "Options:",
        "  -r, --repo <path>      Target repository directory (default: current directory)",
        "  -b, --base <git-ref>   Git base ref for live diff (default: auto main/master/HEAD)",
        "  -d, --diagram <file>   Pre-load a specific .mmd diagram (in-repo or external path)",
        "      --diagrams <dir>   Subdirectory inside repo to scan for *.mmd files",
        "  -p, --port <num>       Local port on 127.0.0.1 (default: 4173)",
        "  -o, --open             Open browser automatically",
        "  -v, --version          Print version",
        "  -h, --help             Show this help",
      ].join("\n")
    );
    process.exit(0);
  }
  if (!Number.isInteger(cli.port) || cli.port < 0 || cli.port > 65535) {
    console.error(`Error: invalid port "${cli.port}"`);
    process.exit(1);
  }
  const repoPath = path.resolve(cli.repo);
  if (!fs.existsSync(repoPath) || !fs.statSync(repoPath).isDirectory()) {
    console.error(`Error: repo directory not found: ${repoPath}`);
    process.exit(1);
  }
  if (cli.diagram && !resolveInitialDiagram(fs.realpathSync(repoPath), cli.diagram)) {
    console.error(`Error: diagram file not found or unreadable: ${cli.diagram}`);
    process.exit(1);
  }

  const server = createAppServer({
    repo: repoPath,
    base: cli.base,
    diagrams: cli.diagrams,
    diagram: cli.diagram,
  });

  listenWithFallback(server, cli.port, !cli.portExplicit)
    .then((boundPort) => {
      const url = `http://127.0.0.1:${boundPort}`;
      console.log(`seqwalk listening at ${url}`);
      console.log(`repo: ${fs.realpathSync(repoPath)}`);
      if (cli.base) console.log(`base: ${cli.base}`);
      if (cli.diagram) console.log(`diagram: ${cli.diagram}`);
      if (cli.open) openBrowserUrl(url);
    })
    .catch((err) => {
      console.error(`Error starting seqwalk: ${err.message}`);
      process.exit(1);
    });
}

module.exports = {
  createAppServer,
  resolveContainedPath,
  isSensitivePath,
  resolveAnchor,
  parseUnifiedDiffRanges,
  parseUnifiedDiffLines,
  computeSpanDiffStatus,
  getGitContext,
  discoverDiagrams,
  inspectLink,
  parseCliArgs,
};

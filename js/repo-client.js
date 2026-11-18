(function (global) {
  "use strict";

  const DIFF_PRIORITY = {
    unchanged: 0,
    added: 1,
    removed: 2,
    modified: 3,
  };

  function resolveElementDiffStatus(codeLinks, manualDiff, inspectMap) {
    let best = null;
    let hasLiveHit = false;

    if (Array.isArray(codeLinks) && inspectMap) {
      for (const link of codeLinks) {
        const info = inspectMap.get(link.key);
        if (!info) continue;
        hasLiveHit = true;
        if (info.diffStatus && info.diffStatus !== "unchanged") {
          if (!best || DIFF_PRIORITY[info.diffStatus] > DIFF_PRIORITY[best]) {
            best = info.diffStatus;
          }
        }
      }
    }

    if (best) return best;
    if (!hasLiveHit && manualDiff && manualDiff !== "unchanged") {
      return manualDiff;
    }
    return "unchanged";
  }

  function resolveElementDrift(codeLinks, inspectMap) {
    if (!Array.isArray(codeLinks) || !inspectMap) return null;
    for (const link of codeLinks) {
      const info = inspectMap.get(link.key);
      if (info && info.drift) return info.drift;
    }
    return null;
  }

  function createRepoClient() {
    const canUseHttp =
      typeof window !== "undefined" &&
      window.location &&
      (window.location.protocol === "http:" || window.location.protocol === "https:");

    let status = {
      connected: false,
      repoName: "",
      repoRoot: "",
      isGitRepo: false,
      branch: null,
      baseRef: null,
      diffBaseLabel: null,
      changedFilesCount: 0,
      changedFiles: [],
      diagrams: [],
    };

    const inspectMap = new Map();
    const codeCache = new Map();

    async function fetchStatus() {
      if (!canUseHttp) {
        status = { ...status, connected: false };
        return status;
      }
      try {
        const resp = await fetch("/api/status", { cache: "no-store" });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        status = { ...data, connected: true };
        return status;
      } catch (_) {
        status = { ...status, connected: false };
        return status;
      }
    }

    async function fetchDiagram(relPath) {
      if (!status.connected) return null;
      const resp = await fetch(`/api/diagram?path=${encodeURIComponent(relPath)}`, {
        cache: "no-store",
      });
      if (!resp.ok) throw new Error(`Failed to load diagram (${resp.status})`);
      return resp.json();
    }

    async function inspectLinks(links) {
      inspectMap.clear();
      codeCache.clear();
      if (!status.connected || !Array.isArray(links) || links.length === 0) {
        return inspectMap;
      }
      try {
        const resp = await fetch("/api/inspect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            links: links.map((l) => ({
              key: l.key,
              file: l.file,
              startLine: l.startLine,
              endLine: l.endLine,
              anchor: l.anchor,
            })),
          }),
        });
        if (!resp.ok) return inspectMap;
        const data = await resp.json();
        if (Array.isArray(data.results)) {
          for (const item of data.results) {
            inspectMap.set(item.key, item);
          }
        }
      } catch (_) {
        // Keep graceful offline behavior
      }
      return inspectMap;
    }

    function codeCacheKey(link, options) {
      const context = options && options.context !== undefined ? options.context : 8;
      const full = Boolean(options && options.full);
      return `${link.key}|c=${context}|f=${full ? 1 : 0}`;
    }

    function getCachedCode(link, options) {
      if (!link) return null;
      return codeCache.get(codeCacheKey(link, options)) || null;
    }

    async function fetchCode(link, options) {
      if (!status.connected || !link) return null;
      const context = options && options.context !== undefined ? options.context : 8;
      const full = Boolean(options && options.full);
      const cacheKey = codeCacheKey(link, options);
      if (codeCache.has(cacheKey)) {
        return codeCache.get(cacheKey);
      }

      const params = new URLSearchParams();
      params.set("file", link.file);
      if (link.startLine) params.set("start", String(link.startLine));
      if (link.endLine) params.set("end", String(link.endLine));
      if (link.anchor) params.set("anchor", link.anchor);
      params.set("context", String(context));
      if (full) params.set("full", "1");

      const resp = await fetch(`/api/code?${params.toString()}`, {
        cache: "no-store",
      });
      const data = await resp.json();
      codeCache.set(cacheKey, data);
      if (link.key) {
        inspectMap.set(link.key, data);
      }
      return data;
    }

    function clearCache() {
      codeCache.clear();
    }

    return {
      fetchStatus,
      fetchDiagram,
      inspectLinks,
      fetchCode,
      getCachedCode,
      clearCache,
      getStatus: () => status,
      getInspectMap: () => inspectMap,
      isConnected: () => Boolean(status.connected),
    };
  }

  const api = {
    createRepoClient,
    resolveElementDiffStatus,
    resolveElementDrift,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    global.SeqPlayer = global.SeqPlayer || {};
    global.SeqPlayer.createRepoClient = createRepoClient;
    global.SeqPlayer.resolveElementDiffStatus = resolveElementDiffStatus;
    global.SeqPlayer.resolveElementDrift = resolveElementDrift;
  }
})(typeof window !== "undefined" ? window : globalThis);

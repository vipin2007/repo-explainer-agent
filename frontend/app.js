const CACHE_KEY = "repo_explainer_code_graph_cache_v1";

const state = {
  data: null,
  stages: [],
  activeNodeId: null, // null = full repo flow in canvas; stage id = drilled flow in same canvas
  mermaidCode: "",
  zoom: 1,
  history: [{ nodeId: null }],
  historyIndex: 0,
  cache: {},
};

const el = (id) => document.getElementById(id);

function loadCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveCache() {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(state.cache));
  } catch {}
}

function makeCacheKey(repo, ref, layer) {
  return `${(repo || "").trim()}::${(ref || "default").trim()}::${(layer || "all").trim()}`;
}

function sanitize(text, max = 28) {
  return String(text || "")
    .replace(/["\[\]()]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function githubUrl(repoSpec, filePath, ref) {
  const cleaned = String(repoSpec || "").trim().replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "");
  if (!cleaned.includes("/")) return null;
  const branch = (ref || "main").trim();
  return `https://github.com/${cleaned}/blob/${encodeURIComponent(branch)}/${filePath}`;
}

function syncNav() {
  const drilled = state.activeNodeId !== null;
  el("backBtn").style.display = drilled ? "inline-block" : "none";
  el("homeBtn").style.display = drilled ? "inline-block" : "none";
  el("backBtn").disabled = state.historyIndex <= 0;
}

function setZoom(val) {
  state.zoom = Math.min(1.8, Math.max(0.6, Number(val.toFixed(2))));
  el("zoomBox").style.transform = `scale(${state.zoom})`;
  el("zoomLabel").textContent = `${Math.round(state.zoom * 100)}%`;
}

function buildStages(data) {
  const comps = data?.components || [];
  const repo = data?.repo || "repository";
  const buckets = [
    { id: "n0", name: "Entrypoint", files: [], roles: [] },
    { id: "n1", name: "Routing / API", files: [], roles: [] },
    { id: "n2", name: "Core Logic", files: [], roles: [] },
    { id: "n3", name: "Data / Storage", files: [], roles: [] },
    { id: "n4", name: "Tests / Config", files: [], roles: [] },
  ];

  for (const c of comps) {
    const k = `${c.name} ${c.kind || ""}`.toLowerCase();
    let idx = 2;
    if (/(api|route|ui|web|cli|app|entry)/.test(k)) idx = 0;
    else if (/(controller|handler|graph|agent|middleware)/.test(k)) idx = 1;
    else if (/(service|domain|core|engine|logic)/.test(k)) idx = 2;
    else if (/(repo|repository|db|store|loader|client|sql|entity|dto)/.test(k)) idx = 3;
    else if (/(test|spec|build|config|yml|yaml)/.test(k)) idx = 4;
    buckets[idx].files.push(...(c.files || []));
    buckets[idx].roles.push(c.name);
  }

  const allFiles = comps.flatMap((c) => c.files || []);
  if (allFiles.length && buckets.every((b) => b.files.length === 0)) {
    const step = Math.max(1, Math.ceil(allFiles.length / 5));
    buckets.forEach((b, i) => { b.files = allFiles.slice(i * step, (i + 1) * step); });
  }

  return buckets.map((b, i) => {
    const prev = i > 0 ? buckets[i - 1] : null;
    const next = i < buckets.length - 1 ? buckets[i + 1] : null;
    const lines = ["flowchart LR"];
    lines.push(
      prev
        ? `  UP["${sanitize(prev.name)}"] --> CUR["${sanitize(b.name)}"]`
        : `  REPO["${sanitize(repo)}"] --> CUR["${sanitize(b.name)}"]`
    );
    b.files.slice(0, 5).forEach((fp, j) => {
      lines.push(`  CUR --> F${j}["${sanitize(fp.split("/").slice(-2).join("/"))}"]`);
    });
    if (next) lines.push(`  CUR --> DN["${sanitize(next.name)}"]`);
    return {
      ...b,
      index: i,
      prevId: prev?.id || null,
      nextId: next?.id || null,
      mermaid: lines.join("\n"),
      clickMap: {
        ...(prev ? { UP: prev.id } : {}),
        ...(next ? { DN: next.id } : {}),
      },
    };
  });
}

function buildCodeGraph(repo, stages, data, existingGraph = null) {
  const nodes = {
    repo: { id: "repo", type: "repository", label: repo, verified: data?.verification_status || "passed" },
  };
  const edges = [];

  stages.forEach((st, i) => {
    nodes[st.id] = { id: st.id, type: "layer", label: st.name, fileCount: st.files.length };
    edges.push({ from: i === 0 ? "repo" : stages[i - 1].id, to: st.id, relation: i === 0 ? "entry" : "flows_to" });
    st.files.slice(0, 25).forEach((fp) => {
      const fid = `file:${fp}`;
      if (!nodes[fid]) nodes[fid] = { id: fid, type: "file", path: fp };
      edges.push({ from: st.id, to: fid, relation: "contains" });
    });
  });

  const notes = { ...(existingGraph?.notes || {}) };
  if (data?.overview) notes.overview = data.overview;
  return { nodes, edges, notes };
}

function recordGraphNote(key, scope, text) {
  const entry = state.cache[key];
  if (!entry || !text) return;
  entry.graph = entry.graph || { nodes: {}, edges: [], notes: {} };
  entry.graph.notes = entry.graph.notes || {};
  entry.graph.notes[scope] = text;
  entry.savedAt = new Date().toISOString();
  saveCache();
}

function refreshCachedDropdown(selectedKey = "") {
  const sel = el("cachedSelect");
  const entries = Object.values(state.cache).sort((a, b) => (b.savedAt || "").localeCompare(a.savedAt || ""));
  if (!entries.length) {
    sel.innerHTML = `<option value="">Cached repos (none yet)</option>`;
    return;
  }
  sel.innerHTML = [
    `<option value="">Cached repos (${entries.length})</option>`,
    ...entries.map((e) => {
      const label = `${e.repo}${e.ref ? `@${e.ref}` : ""}${e.layer ? ` [${e.layer}]` : ""}`;
      return `<option value="${e.key}" ${e.key === selectedKey ? "selected" : ""}>${label}</option>`;
    }),
  ].join("");
}

function resolveStageFromSvgNode(nodeEl, clickMap = {}) {
  const rawId = nodeEl?.id || "";
  const match = rawId.match(/flowchart-(?:[A-Za-z0-9_]+-)?([A-Za-z0-9_]+)-\d+/);
  const token = match ? match[1] : rawId;

  if (token === "REPO") return null;
  if (/^N(\d+)$/.test(token)) {
    const stage = state.stages[Number(RegExp.$1)];
    return stage ? stage.id : undefined;
  }
  if (Object.prototype.hasOwnProperty.call(clickMap, token)) {
    return clickMap[token];
  }
  return undefined;
}

function bindSvgNodeClicks(containerId, clickMap = {}) {
  const svg = el(containerId)?.querySelector("svg");
  if (!svg) return;

  svg.querySelectorAll("g.node, .node").forEach((nodeEl) => {
    const targetId = resolveStageFromSvgNode(nodeEl, clickMap);
    if (targetId === undefined) return;
    nodeEl.style.cursor = "pointer";
    nodeEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (targetId === null) goFullDiagram(true);
      else openNode(targetId, true);
    });
  });
}

async function renderMermaid(id, def, clickMap = {}) {
  const box = el(id);
  if (!box) return;
  box.removeAttribute("data-processed");
  box.textContent = def;
  if (window.__mermaid) {
    try {
      const { svg } = await window.__mermaid.render(`${id}-${Date.now()}`, def);
      box.innerHTML = svg;
      bindSvgNodeClicks(id, clickMap);
    } catch {
      box.textContent = def;
    }
  }
}

function renderInspector() {
  const repo = el("repoInput").value.trim();
  const ref = el("refInput").value.trim();
  const key = makeCacheKey(repo, ref, el("layerSelect").value);
  const notes = state.cache[key]?.graph?.notes || {};
  const st = state.stages.find((s) => s.id === state.activeNodeId);

  el("instructionsText").textContent =
    `# Run & inspect\n` +
    `uvicorn backend.app:app --reload --port 8080\n` +
    `python -m cli --repo ${repo}${ref ? ` --ref ${ref}` : ""}`;

  if (!st) {
    el("inspectorTitle").textContent = repo || "Repository Overview";
    el("inspectorScope").textContent = "repo";
    el("prevNodeBtn").disabled = true;
    el("nextNodeBtn").disabled = true;
    el("summaryText").textContent = notes.overview || state.data?.overview || "Repository architecture overview.";
    el("logicText").textContent =
      `Stages: ${state.stages.map((s) => `${s.name} (${s.files.length})`).join(" -> ") || "pending"}.\n` +
      `Click any box in the diagram to drill into its connected flow in place.`;
    const allFiles = (state.data?.components || []).flatMap((c) => c.files || []).slice(0, 20);
    el("filesList").innerHTML = allFiles.length
      ? allFiles.map((f) => {
          const href = githubUrl(repo, f, ref);
          return href ? `<li><a href="${href}" target="_blank" rel="noreferrer">${f}</a></li>` : `<li>${f}</li>`;
        }).join("")
      : "<li>No files indexed.</li>";
    el("codeSnippet").textContent = state.mermaidCode || "";
    el("aiOutput").textContent = notes.overview || "Click \"Explain with AI\" to explain the full repository.";
    return;
  }

  const prevName = st.prevId ? state.stages[st.index - 1]?.name : "Repository Entry";
  const nextName = st.nextId ? state.stages[st.index + 1]?.name : "Exit";
  el("inspectorTitle").textContent = st.name;
  el("inspectorScope").textContent = `stage ${st.index + 1}/${state.stages.length}`;
  el("prevNodeBtn").disabled = !st.prevId;
  el("nextNodeBtn").disabled = !st.nextId;

  el("summaryText").textContent =
    `${st.name} groups ${st.files.length} file(s)` +
    (st.roles.length ? ` across [${st.roles.join(", ")}].` : ".");

  el("logicText").textContent =
    `Upstream: ${prevName}\n` +
    `Current:  ${st.name}\n` +
    `Downstream: ${nextName}\n` +
    `Click UP/DN in the diagram (or Prev/Next) to step across connected flows.`;

  el("filesList").innerHTML = st.files.length
    ? st.files.slice(0, 25).map((f) => {
        const href = githubUrl(repo, f, ref);
        return href ? `<li><a href="${href}" target="_blank" rel="noreferrer">${f}</a></li>` : `<li>${f}</li>`;
      }).join("")
    : "<li>No files mapped to this stage.</li>";

  el("codeSnippet").textContent = st.mermaid;

  const scope = `layer:${st.name}`;
  el("aiOutput").textContent =
    notes[scope] ||
    `Selected component: ${st.name}. Click "Explain with AI" to generate a detailed explanation for this component.`;
}

async function renderCanvasForActiveNode() {
  const repo = state.data?.repo || el("repoInput").value.trim();
  const st = state.stages.find((s) => s.id === state.activeNodeId);

  if (!st) {
    el("diagramTitle").textContent = repo;
    await renderMermaid("mainMermaid", state.mermaidCode);
  } else {
    el("diagramTitle").textContent = `${repo} / ${st.name}`;
    await renderMermaid("mainMermaid", st.mermaid, st.clickMap);
  }
  renderInspector();
}

async function openNode(nodeId, push = true) {
  state.activeNodeId = nodeId;
  if (push) {
    const prev = state.history[state.historyIndex];
    if (!prev || prev.nodeId !== nodeId) {
      state.history = state.history.slice(0, state.historyIndex + 1);
      state.history.push({ nodeId });
      state.historyIndex = state.history.length - 1;
    }
  }
  syncNav();
  await renderCanvasForActiveNode();
}

async function goFullDiagram(push = true) {
  state.activeNodeId = null;
  if (push) {
    const prev = state.history[state.historyIndex];
    if (!prev || prev.nodeId !== null) {
      state.history = state.history.slice(0, state.historyIndex + 1);
      state.history.push({ nodeId: null });
      state.historyIndex = state.history.length - 1;
    }
  }
  syncNav();
  await renderCanvasForActiveNode();
}

async function applyExplainedData(data, key, fromCache = false) {
  const repo = data?.repo || el("repoInput").value.trim();
  state.data = data;
  state.stages = buildStages(data);

  const existing = state.cache[key]?.graph || null;
  const graph = buildCodeGraph(repo, state.stages, data, existing);
  state.cache[key] = {
    key,
    repo,
    ref: el("refInput").value.trim(),
    layer: el("layerSelect").value || "",
    savedAt: new Date().toISOString(),
    data,
    graph,
  };
  saveCache();
  refreshCachedDropdown(key);

  const lines = [
    "flowchart TD",
    `  REPO["${sanitize(repo, 36)}"]`,
    ...state.stages.map((s, i) => `  N${i}["${sanitize(s.name)} (${s.files.length})"]`),
    `  REPO --> N0`,
    ...state.stages.slice(0, -1).map((_, i) => `  N${i} --> N${i + 1}`),
  ];
  state.mermaidCode = lines.join("\n");

  await renderCanvasForActiveNode();

  const nodeCount = Object.keys(graph.nodes).length;
  const edgeCount = graph.edges.length;
  el("statusText").textContent = `${fromCache ? "cache hit" : data.source || "ok"} · verify=${data.verification_status || "passed"}`;
  el("metaText").textContent = `tokens=${data.estimated_tokens ?? "logged"} · graph=${nodeCount}n/${edgeCount}e`;
}

async function generate(dryRun = false, forceRefresh = false) {
  const repo = el("repoInput").value.trim();
  const ref = el("refInput").value.trim();
  const layer = el("layerSelect").value || "";
  if (!repo) return;

  const key = makeCacheKey(repo, ref, layer);
  if (!dryRun && !forceRefresh && state.cache[key]?.data) {
    await applyExplainedData(state.cache[key].data, key, true);
    return;
  }

  el("statusText").textContent = dryRun ? "dry-running..." : "generating...";
  try {
    const res = await fetch("/api/explain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo, ref: ref || undefined, layer: layer || undefined, dry_run: dryRun }),
    });
    const data = await res.json();
    await applyExplainedData(data, key, false);
  } catch (err) {
    el("statusText").textContent = `error: ${err.message}`;
  }
}

async function explainWithAi() {
  const repo = el("repoInput").value.trim();
  const key = makeCacheKey(repo, el("refInput").value.trim(), el("layerSelect").value);
  const st = state.stages.find((s) => s.id === state.activeNodeId);
  const scope = st ? `layer:${st.name}` : "overview";

  const cached = state.cache[key]?.graph?.notes?.[scope];
  if (cached) {
    el("aiOutput").textContent = cached;
    return;
  }

  el("aiOutput").textContent = "Generating AI explanation...";
  try {
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repo,
        component: st?.name || null,
        question: st
          ? `Explain the ${st.name} component in ${repo}: responsibilities, upstream/downstream logic, key files, and edge cases.`
          : `Explain the architecture and main data flows of ${repo}.`,
      }),
    });
    const data = await res.json();
    const answer = data.answer || JSON.stringify(data, null, 2);
    el("aiOutput").textContent = answer;
    recordGraphNote(key, scope, answer);
  } catch (err) {
    el("aiOutput").textContent = `Error: ${err.message}`;
  }
}

async function askQuestion() {
  const q = el("questionInput").value.trim();
  if (!q) return;
  const repo = el("repoInput").value.trim();
  const key = makeCacheKey(repo, el("refInput").value.trim(), el("layerSelect").value);
  const st = state.stages.find((s) => s.id === state.activeNodeId);
  const scope = `qa:${st?.name || "repo"}:${q.toLowerCase()}`;

  const cached = state.cache[key]?.graph?.notes?.[scope];
  if (cached) {
    el("aiOutput").textContent = cached;
    return;
  }

  el("aiOutput").textContent = "Asking agent...";
  try {
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo, component: st?.name || null, question: q }),
    });
    const data = await res.json();
    const answer = data.answer || JSON.stringify(data, null, 2);
    el("aiOutput").textContent = answer;
    recordGraphNote(key, scope, answer);
  } catch (err) {
    el("aiOutput").textContent = `Error: ${err.message}`;
  }
}

el("cachedSelect").addEventListener("change", async (e) => {
  const key = e.target.value;
  if (!key || !state.cache[key]) return;
  const entry = state.cache[key];
  el("repoInput").value = entry.repo;
  el("refInput").value = entry.ref || "";
  el("layerSelect").value = entry.layer || "";
  state.activeNodeId = null;
  state.history = [{ nodeId: null }];
  state.historyIndex = 0;
  syncNav();
  await applyExplainedData(entry.data, key, true);
});

el("clearCacheBtn").addEventListener("click", () => {
  state.cache = {};
  saveCache();
  refreshCachedDropdown("");
  el("statusText").textContent = "cache cleared";
});

el("repoForm").addEventListener("submit", (e) => { e.preventDefault(); generate(false, true); });
el("dryRunBtn").addEventListener("click", () => generate(true, true));

el("zoomInBtn").addEventListener("click", () => setZoom(state.zoom + 0.15));
el("zoomOutBtn").addEventListener("click", () => setZoom(state.zoom - 0.15));
el("zoomResetBtn").addEventListener("click", () => setZoom(1));

el("copyCodeBtn").addEventListener("click", async () => {
  if (!state.mermaidCode) return;
  await navigator.clipboard?.writeText(state.mermaidCode);
  el("statusText").textContent = "mermaid copied";
});
el("downloadSvgBtn").addEventListener("click", () => {
  const svg = el("mainMermaid")?.querySelector("svg");
  if (!svg) return;
  const blob = new Blob([svg.outerHTML], { type: "image/svg+xml" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "diagram.svg";
  a.click();
  URL.revokeObjectURL(url);
});

el("graphBtn").addEventListener("click", () => {
  const repo = el("repoInput").value.trim();
  const key = makeCacheKey(repo, el("refInput").value.trim(), el("layerSelect").value);
  const entry = state.cache[key];
  if (!entry?.graph) return;
  const nodes = Object.values(entry.graph.nodes);
  el("aiOutput").textContent = JSON.stringify({
    repo: entry.repo,
    savedAt: entry.savedAt,
    layers: nodes.filter((n) => n.type === "layer").length,
    files: nodes.filter((n) => n.type === "file").length,
    edges: entry.graph.edges.length,
    notes: entry.graph.notes || {},
  }, null, 2);
});

el("mermaidBtn").addEventListener("click", () => {
  const st = state.stages.find((s) => s.id === state.activeNodeId);
  el("aiOutput").textContent = st ? st.mermaid : state.mermaidCode || "";
});

el("explainAiBtn").addEventListener("click", explainWithAi);
el("askBtn").addEventListener("click", askQuestion);

el("homeBtn").addEventListener("click", () => goFullDiagram(true));
el("backBtn").addEventListener("click", async () => {
  if (state.historyIndex <= 0) return;
  state.historyIndex -= 1;
  const prev = state.history[state.historyIndex];
  if (prev.nodeId) await openNode(prev.nodeId, false);
  else await goFullDiagram(false);
});
el("prevNodeBtn").addEventListener("click", () => {
  const st = state.stages.find((s) => s.id === state.activeNodeId);
  if (st?.prevId) openNode(st.prevId, true);
});
el("nextNodeBtn").addEventListener("click", () => {
  const st = state.stages.find((s) => s.id === state.activeNodeId);
  if (st?.nextId) openNode(st.nextId, true);
});

state.cache = loadCache();
refreshCachedDropdown("");
syncNav();
generate(false, false);

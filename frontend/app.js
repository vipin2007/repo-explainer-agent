const CACHE_KEY = "repo_explainer_arch_cache_v4";

const state = {
  data: null,
  profile: "generic", // "spring-boot" | "react-mfe" | "python-api" | "generic"
  components: [],
  activeCompId: null,
  activeFile: null,
  mermaidCode: "",
  zoom: 1,
  history: [{ compId: null, file: null }],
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

function sanitize(text, max = 32) {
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
  const drilled = state.activeCompId !== null || state.activeFile !== null;
  el("backBtn").style.display = drilled ? "inline-block" : "none";
  el("homeBtn").style.display = drilled ? "inline-block" : "none";
  el("backBtn").disabled = state.historyIndex <= 0;
}

function setZoom(val) {
  state.zoom = Math.min(1.8, Math.max(0.75, Number(val.toFixed(2))));
  el("zoomBox").style.transform = `scale(${state.zoom})`;
  el("zoomLabel").textContent = `${Math.round(state.zoom * 100)}%`;
}

function detectAppProfile(repo, data) {
  const allFiles = (data?.components || []).flatMap((c) => c.files || []).join(" ").toLowerCase();
  const compNames = (data?.components || []).map((c) => `${c.name} ${c.kind || ""}`).join(" ").toLowerCase();
  const hay = `${repo} ${allFiles} ${compNames}`.toLowerCase();

  if (/(pom\.xml|build\.gradle|application\.properties|application\.yml|\.java$|spring)/.test(hay)) {
    return "spring-boot";
  }
  if (/(package\.json|tsconfig\.json|\.tsx?|\.jsx?|vite\.config|next\.config|webpack)/.test(hay)) {
    return "react-mfe";
  }
  if (/(pyproject\.toml|requirements\.txt|uvicorn|fastapi|flask|langgraph|langchain)/.test(hay)) {
    return "python-api";
  }
  return "generic";
}

function profileLabel(profile) {
  if (profile === "spring-boot") return "Spring Boot";
  if (profile === "react-mfe") return "Frontend / MFE";
  if (profile === "python-api") return "Python Service";
  return "Application";
}

function detectLayerOrder(name, kind = "", files = [], profile = "generic") {
  const hay = `${name} ${kind} ${files.join(" ")}`.toLowerCase();
  if (profile === "spring-boot") {
    if (/(application\.java|config|security|properties|yml|pom\.xml|gradle)/.test(hay)) return 0;
    if (/(controller|rest|endpoint|web|resource)/.test(hay)) return 1;
    if (/(service|facade|usecase|business|manager)/.test(hay)) return 2;
    if (/(dto|model|entity|domain|record|schema)/.test(hay)) return 3;
    if (/(repository|repo|dao|jpa|jdbc|db)/.test(hay)) return 4;
    if (/(test|spec)/.test(hay)) return 5;
  }
  if (/(ui|frontend|web|client|static|view|component|page)/.test(hay)) return 1;
  if (/(controller|rest|endpoint|route|api|handler)/.test(hay)) return 2;
  if (/(service|agent|graph|orchestrat|workflow|usecase|business)/.test(hay)) return 3;
  if (/(model|domain|entity|dto|schema|record)/.test(hay)) return 4;
  if (/(repository|repo|dao|db|database|store|persistence|sql)/.test(hay)) return 5;
  if (/(config|security|filter|boot|application|main|cli|entry)/.test(hay)) return 0;
  if (/(test|spec|verify)/.test(hay)) return 6;
  return 3;
}

function inferRoleSummary(comp, profile) {
  const hay = `${comp.name} ${comp.kind || ""} ${comp.files.join(" ")}`.toLowerCase();
  if (profile === "spring-boot") {
    if (/(controller|rest|endpoint|web)/.test(hay)) {
      return "Spring MVC / WebFlux controller layer — maps HTTP requests, binds DTOs, delegates to @Service beans, and returns responses.";
    }
    if (/(service|business|usecase)/.test(hay)) {
      return "Spring @Service layer — encapsulates transactions, orchestration, and domain rules before calling repositories.";
    }
    if (/(repository|repo|dao|jpa)/.test(hay)) {
      return "Spring Data / persistence layer — manages entity queries, JDBC/JPA connections, and database reads/writes.";
    }
    if (/(model|entity|dto|record)/.test(hay)) {
      return "Domain & DTO layer — holds JPA entities, Java records/DTOs, and serialization contracts.";
    }
    if (/(config|boot|application|security)/.test(hay)) {
      return "Spring Boot bootstrap & config — @SpringBootApplication entry, bean wiring, security filters, and build descriptors.";
    }
  }
  if (/(controller|rest|endpoint|route|api)/.test(hay)) {
    return "API / routing boundary — validates inputs, dispatches requests, and formats responses.";
  }
  if (/(service|business|orchestrat|agent|graph)/.test(hay)) {
    return "Core orchestration layer — coordinates workflows, state transitions, and domain logic.";
  }
  if (/(repository|dao|db|store|persistence)/.test(hay)) {
    return "Data / persistence layer — handles storage reads, writes, and external clients.";
  }
  if (/(test|spec)/.test(hay)) {
    return "Verification layer — automated tests and contract checks.";
  }
  return comp.summary || `${comp.name} component (${comp.files.length} file(s)).`;
}

function buildComponents(data, profile) {
  const raw = (data?.components || []).filter((c) => c && ((c.files || []).length > 0 || c.name));
  const repo = data?.repo || "repository";

  const ordered = raw
    .map((c, idx) => ({
      id: `C${idx}`,
      name: c.name || `Component ${idx + 1}`,
      kind: c.kind || "",
      summary: c.summary || "",
      files: (c.files || []).filter(Boolean),
      order: detectLayerOrder(c.name || "", c.kind || "", c.files || [], profile),
    }))
    .filter((c) => c.files.length > 0)
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));

  if (!ordered.length) {
    ordered.push({
      id: "C0",
      name: repo.split("/").pop() || repo,
      kind: "application",
      summary: data?.overview || "Repository root component",
      files: [],
      order: 2,
    });
  }

  return ordered.map((c, i) => {
    const prev = i > 0 ? ordered[i - 1] : null;
    const next = i < ordered.length - 1 ? ordered[i + 1] : null;
    return {
      ...c,
      id: `C${i}`,
      index: i,
      prevId: prev ? `C${i - 1}` : null,
      nextId: next ? `C${i + 1}` : null,
      roleSummary: inferRoleSummary(c, profile),
    };
  });
}

function buildHighLevelMermaid(repo, comps, profile) {
  const lines = ["flowchart LR"];
  const startLabel =
    profile === "spring-boot"
      ? "Client / DispatcherServlet"
      : profile === "react-mfe"
        ? "Browser / Host Shell"
        : profile === "python-api"
          ? "CLI / ASGI Entrypoint"
          : `Entry: ${sanitize(repo.split("/").pop() || repo, 22)}`;

  lines.push(`  REPO["${startLabel}"]`);
  comps.forEach((c, i) => {
    lines.push(`  C${i}["${sanitize(c.name, 26)}<br/>${c.files.length} file(s)"]`);
  });

  if (comps.length) {
    lines.push("  REPO --> C0");
    for (let i = 0; i < comps.length - 1; i++) {
      lines.push(`  C${i} --> C${i + 1}`);
    }
  }
  return lines.join("\n");
}

function buildComponentMermaid(comp, comps) {
  const prev = comp.prevId ? comps.find((c) => c.id === comp.prevId) : null;
  const next = comp.nextId ? comps.find((c) => c.id === comp.nextId) : null;
  const clickMap = { REPO: { compId: null, file: null } };

  const lines = ["flowchart LR"];
  if (prev) {
    lines.push(`  UP["<- ${sanitize(prev.name, 22)}"] --> CUR["${sanitize(comp.name, 26)}"]`);
    clickMap.UP = { compId: prev.id, file: null };
  } else {
    lines.push(`  REPO["High-Level Map"] --> CUR["${sanitize(comp.name, 26)}"]`);
  }

  comp.files.slice(0, 8).forEach((fp, j) => {
    const shortName = sanitize(fp.split("/").pop() || fp, 26);
    const fid = `F${j}`;
    lines.push(`  CUR --> ${fid}["${shortName}"]`);
    clickMap[fid] = { compId: comp.id, file: fp };
  });

  if (next) {
    lines.push(`  CUR --> DN["${sanitize(next.name, 22)} ->"]`);
    clickMap.DN = { compId: next.id, file: null };
  }

  return { def: lines.join("\n"), clickMap };
}

function buildFileMermaid(comp, filePath, comps) {
  const prev = comp.prevId ? comps.find((c) => c.id === comp.prevId) : null;
  const next = comp.nextId ? comps.find((c) => c.id === comp.nextId) : null;
  const shortFile = sanitize(filePath.split("/").pop() || filePath, 28);
  const clickMap = {
    PARENT: { compId: comp.id, file: null },
    REPO: { compId: null, file: null },
  };

  const lines = [
    "flowchart LR",
    `  REPO["High-Level Map"] --> PARENT["${sanitize(comp.name, 24)}"]`,
    `  PARENT --> FILE["${shortFile}"]`,
  ];
  if (prev) {
    lines.push(`  UP["<- ${sanitize(prev.name, 20)}"] -.-> FILE`);
    clickMap.UP = { compId: prev.id, file: null };
  }
  if (next) {
    lines.push(`  FILE --> DN["${sanitize(next.name, 20)} ->"]`);
    clickMap.DN = { compId: next.id, file: null };
  }
  return { def: lines.join("\n"), clickMap };
}

function buildCodeGraph(repo, comps, data, profile, existingGraph = null) {
  const nodes = {
    repo: { id: "repo", type: "repository", label: repo, profile, verified: data?.verification_status || "passed" },
  };
  const edges = [];

  comps.forEach((c, i) => {
    nodes[c.id] = { id: c.id, type: "component", label: c.name, fileCount: c.files.length };
    edges.push({ from: i === 0 ? "repo" : comps[i - 1].id, to: c.id, relation: "flows_to" });
    c.files.slice(0, 25).forEach((fp) => {
      const fid = `file:${fp}`;
      nodes[fid] = { id: fid, type: "file", path: fp };
      edges.push({ from: c.id, to: fid, relation: "contains" });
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
  const hasSelected = selectedKey && Boolean(state.cache[selectedKey]);

  const baseOption = `<option value="" ${hasSelected ? "" : "selected"}>-- New / Custom Repo --</option>`;
  if (!entries.length) {
    sel.innerHTML = baseOption;
    return;
  }

  const cachedOptions = entries
    .map((e) => {
      const tag = profileLabel(e.profile || "generic");
      const label = `${e.repo} · ${tag}${e.ref ? `@${e.ref}` : ""}`;
      return `<option value="${e.key}" ${e.key === selectedKey ? "selected" : ""}>${label}</option>`;
    })
    .join("");

  sel.innerHTML = `${baseOption}<optgroup label="Cached Repos (${entries.length})">${cachedOptions}</optgroup>`;
}

function syncDropdownWithInputs() {
  const key = makeCacheKey(el("repoInput").value, el("refInput").value, el("layerSelect").value);
  el("cachedSelect").value = state.cache[key] ? key : "";
}

function resolveClickTarget(nodeEl, clickMap = {}) {
  const rawId = nodeEl?.id || "";
  const match = rawId.match(/flowchart-(?:[A-Za-z0-9_]+-)?([A-Za-z0-9_]+)-\d+/);
  const token = match ? match[1] : rawId;

  if (Object.prototype.hasOwnProperty.call(clickMap, token)) {
    return clickMap[token];
  }
  if (token === "REPO") return { compId: null, file: null };
  if (/^C(\d+)$/.test(token)) {
    const comp = state.components[Number(RegExp.$1)];
    return comp ? { compId: comp.id, file: null } : undefined;
  }
  return undefined;
}

function bindSvgNodeClicks(containerId, clickMap = {}) {
  const svg = el(containerId)?.querySelector("svg");
  if (!svg) return;

  const viewBox = svg.getAttribute("viewBox");
  if (viewBox) {
    const parts = viewBox.split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      const aspect = parts[3] / parts[2];
      const desiredHeight = Math.max(460, Math.min(720, Math.round(920 * aspect)));
      svg.setAttribute("width", "100%");
      svg.setAttribute("height", String(desiredHeight));
      svg.style.width = "100%";
      svg.style.minHeight = `${Math.min(desiredHeight, 520)}px`;
      svg.style.maxHeight = "760px";
    }
  }

  svg.querySelectorAll("g.node, .node").forEach((nodeEl) => {
    const target = resolveClickTarget(nodeEl, clickMap);
    if (!target) return;
    nodeEl.style.cursor = "pointer";
    nodeEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      navigate(target.compId, target.file, true);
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

function renderInspector(activeDef) {
  const repo = el("repoInput").value.trim();
  const ref = el("refInput").value.trim();
  const key = makeCacheKey(repo, ref, el("layerSelect").value);
  const notes = state.cache[key]?.graph?.notes || {};
  const comp = state.components.find((c) => c.id === state.activeCompId);
  const appType = profileLabel(state.profile);

  el("codeSnippet").textContent = activeDef || state.mermaidCode || "";

  if (!comp) {
    el("inspectorTitle").textContent = `${appType} Architecture`;
    el("inspectorScope").textContent = appType;
    el("prevNodeBtn").disabled = true;
    el("nextNodeBtn").disabled = true;
    el("summaryText").textContent = notes.overview || state.data?.overview || "Repository architecture overview.";
    el("connectionsList").innerHTML = state.components
      .map((c) => `<li><strong>${c.name}</strong> (${c.files.length} file(s))</li>`)
      .join("");
    el("logicText").textContent =
      `Detected app type: ${appType}\nFlow: ${state.components.map((c) => c.name).join(" -> ")}\n\nClick any component box to inspect its files and connected flow.`;
    const allFiles = state.components.flatMap((c) => c.files).slice(0, 20);
    el("filesList").innerHTML = allFiles.length
      ? allFiles.map((f) => {
          const href = githubUrl(repo, f, ref);
          return href ? `<li><a href="${href}" target="_blank" rel="noreferrer">${f}</a></li>` : `<li>${f}</li>`;
        }).join("")
      : "<li>No files indexed.</li>";
    el("aiOutput").textContent = notes.overview || `Click "Explain with AI" for a ${appType} architecture breakdown.`;
    return;
  }

  const prevName = comp.prevId ? state.components[comp.index - 1]?.name : profileLabel(state.profile) + " Entry";
  const nextName = comp.nextId ? state.components[comp.index + 1]?.name : "Exit";

  if (state.activeFile) {
    el("inspectorTitle").textContent = state.activeFile.split("/").pop() || state.activeFile;
    el("inspectorScope").textContent = `${appType} · ${comp.name}`;
    el("prevNodeBtn").disabled = !comp.prevId;
    el("nextNodeBtn").disabled = !comp.nextId;
    el("summaryText").textContent = `File: ${state.activeFile}\nComponent: ${comp.name}\n${comp.roleSummary}`;
    el("connectionsList").innerHTML = [
      `<li><strong>Upstream:</strong> ${prevName}</li>`,
      `<li><strong>Parent component:</strong> ${comp.name}</li>`,
      `<li><strong>Downstream:</strong> ${nextName}</li>`,
    ].join("");
    el("logicText").textContent = "Click 'High-Level Map' or '<- Back' to return, or click 'Explain with AI' to analyze this file.";
    const href = githubUrl(repo, state.activeFile, ref);
    el("filesList").innerHTML = href
      ? `<li><a href="${href}" target="_blank" rel="noreferrer">${state.activeFile} (Open on GitHub)</a></li>`
      : `<li>${state.activeFile}</li>`;
    const scope = `file:${state.activeFile}`;
    el("aiOutput").textContent = notes[scope] || `Click "Explain with AI" to explain ${state.activeFile}.`;
    return;
  }

  el("inspectorTitle").textContent = comp.name;
  el("inspectorScope").textContent = `${appType} · ${comp.index + 1}/${state.components.length}`;
  el("prevNodeBtn").disabled = !comp.prevId;
  el("nextNodeBtn").disabled = !comp.nextId;
  el("summaryText").textContent = comp.roleSummary;
  el("connectionsList").innerHTML = [
    `<li><strong>Upstream caller:</strong> ${prevName}</li>`,
    `<li><strong>Active component:</strong> ${comp.name} (${comp.files.length} file(s))</li>`,
    `<li><strong>Downstream target:</strong> ${nextName}</li>`,
  ].join("");
  el("logicText").textContent =
    "Click any file box inside the diagram to drill one level deeper, or use Prev / Next to move across the architecture.";
  el("filesList").innerHTML = comp.files.length
    ? comp.files.slice(0, 25).map((f) => {
        const href = githubUrl(repo, f, ref);
        return href ? `<li><a href="${href}" target="_blank" rel="noreferrer">${f}</a></li>` : `<li>${f}</li>`;
      }).join("")
    : "<li>No files in this component.</li>";
  const scope = `component:${comp.name}`;
  el("aiOutput").textContent = notes[scope] || `Click "Explain with AI" to explain ${comp.name} and its connected flow.`;
}

async function renderCanvasForActiveState() {
  const repo = state.data?.repo || el("repoInput").value.trim();
  const comp = state.components.find((c) => c.id === state.activeCompId);
  const tag = profileLabel(state.profile);
  setZoom(1);

  if (!comp) {
    el("diagramTitle").textContent = `${repo} [${tag}] — High-Level Architecture`;
    await renderMermaid("mainMermaid", state.mermaidCode);
    renderInspector(state.mermaidCode);
    return;
  }

  if (state.activeFile) {
    el("diagramTitle").textContent = `${repo} [${tag}] / ${comp.name} / ${state.activeFile.split("/").pop()}`;
    const { def, clickMap } = buildFileMermaid(comp, state.activeFile, state.components);
    await renderMermaid("mainMermaid", def, clickMap);
    renderInspector(def);
    return;
  }

  el("diagramTitle").textContent = `${repo} [${tag}] / ${comp.name}`;
  const { def, clickMap } = buildComponentMermaid(comp, state.components);
  await renderMermaid("mainMermaid", def, clickMap);
  renderInspector(def);
}

async function navigate(compId, file = null, push = true) {
  state.activeCompId = compId;
  state.activeFile = file;
  if (push) {
    const prev = state.history[state.historyIndex];
    if (!prev || prev.compId !== compId || prev.file !== file) {
      state.history = state.history.slice(0, state.historyIndex + 1);
      state.history.push({ compId, file });
      state.historyIndex = state.history.length - 1;
    }
  }
  syncNav();
  await renderCanvasForActiveState();
}

async function applyExplainedData(data, key, fromCache = false) {
  const repo = data?.repo || el("repoInput").value.trim();
  state.data = data;
  state.profile = detectAppProfile(repo, data);
  state.components = buildComponents(data, state.profile);
  state.mermaidCode = buildHighLevelMermaid(repo, state.components, state.profile);

  const existing = state.cache[key]?.graph || null;
  const graph = buildCodeGraph(repo, state.components, data, state.profile, existing);
  state.cache[key] = {
    key,
    repo,
    profile: state.profile,
    ref: el("refInput").value.trim(),
    layer: el("layerSelect").value || "",
    savedAt: new Date().toISOString(),
    data,
    graph,
  };
  saveCache();
  refreshCachedDropdown(key);

  await renderCanvasForActiveState();
  el("statusText").textContent = `${fromCache ? "cache hit" : data.source || "ok"} · ${profileLabel(state.profile)}`;
  el("metaText").textContent = `${state.components.length} component(s) · graph=${Object.keys(graph.nodes).length}n/${graph.edges.length}e`;
}

async function generate(dryRun = false, forceRefresh = false) {
  const repo = el("repoInput").value.trim();
  const ref = el("refInput").value.trim();
  const layer = el("layerSelect").value || "";
  if (!repo) {
    el("statusText").textContent = "enter a repository URL, owner/repo, or local path";
    el("repoInput").focus();
    return;
  }

  const key = makeCacheKey(repo, ref, layer);
  if (!dryRun && !forceRefresh && state.cache[key]?.data) {
    await applyExplainedData(state.cache[key].data, key, true);
    return;
  }

  el("statusText").textContent = dryRun ? "dry-running..." : "analyzing...";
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
  const comp = state.components.find((c) => c.id === state.activeCompId);
  const scope = state.activeFile ? `file:${state.activeFile}` : comp ? `component:${comp.name}` : "overview";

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
        component: comp?.name || null,
        question: state.activeFile
          ? `Explain ${state.activeFile} in this ${profileLabel(state.profile)} app (${repo}): role, key methods/classes, and connected flow.`
          : comp
            ? `Explain the ${comp.name} component in this ${profileLabel(state.profile)} app (${repo}): responsibilities, classes/methods, and request flow.`
            : `Explain the high-level ${profileLabel(state.profile)} architecture of ${repo} end to end.`,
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
  const comp = state.components.find((c) => c.id === state.activeCompId);
  const scope = `qa:${comp?.name || "repo"}:${q.toLowerCase()}`;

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
      body: JSON.stringify({ repo, component: comp?.name || null, question: q }),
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
  if (!key) {
    el("repoInput").value = "";
    el("refInput").value = "";
    el("layerSelect").value = "";
    el("statusText").textContent = "new / custom repo mode — enter a repo and click Explain Repo";
    el("repoInput").focus();
    return;
  }
  if (!state.cache[key]) return;
  const entry = state.cache[key];
  el("repoInput").value = entry.repo;
  el("refInput").value = entry.ref || "";
  el("layerSelect").value = entry.layer || "";
  state.activeCompId = null;
  state.activeFile = null;
  state.history = [{ compId: null, file: null }];
  state.historyIndex = 0;
  syncNav();
  await applyExplainedData(entry.data, key, true);
});

el("repoInput").addEventListener("input", syncDropdownWithInputs);
el("refInput").addEventListener("input", syncDropdownWithInputs);
el("layerSelect").addEventListener("change", syncDropdownWithInputs);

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
  await navigator.clipboard?.writeText(el("codeSnippet").textContent || state.mermaidCode);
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
  el("aiOutput").textContent = JSON.stringify({
    repo: entry.repo,
    profile: entry.profile,
    savedAt: entry.savedAt,
    nodes: Object.keys(entry.graph.nodes).length,
    edges: entry.graph.edges.length,
    notes: entry.graph.notes || {},
  }, null, 2);
});

el("mermaidBtn").addEventListener("click", () => {
  el("aiOutput").textContent = el("codeSnippet").textContent || state.mermaidCode;
});

el("explainAiBtn").addEventListener("click", explainWithAi);
el("askBtn").addEventListener("click", askQuestion);

el("homeBtn").addEventListener("click", () => navigate(null, null, true));
el("backBtn").addEventListener("click", async () => {
  if (state.historyIndex <= 0) return;
  state.historyIndex -= 1;
  const prev = state.history[state.historyIndex];
  await navigate(prev.compId, prev.file, false);
});
el("prevNodeBtn").addEventListener("click", () => {
  const comp = state.components.find((c) => c.id === state.activeCompId);
  if (comp?.prevId) navigate(comp.prevId, null, true);
});
el("nextNodeBtn").addEventListener("click", () => {
  const comp = state.components.find((c) => c.id === state.activeCompId);
  if (comp?.nextId) navigate(comp.nextId, null, true);
});

state.cache = loadCache();
refreshCachedDropdown("");
syncNav();
generate(false, false);

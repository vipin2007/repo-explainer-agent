const CACHE_KEY = "repo_explainer_arch_cache_v6";

const state = {
  data: null,
  profile: "generic",
  components: [],
  entrypoints: [],
  techRadar: [],
  fileEdges: [],
  componentEdges: [],
  executionFlow: [],
  activeCompId: null,
  activeFile: null,
  mermaidCode: "",
  zoom: 1,
  history: [{ compId: null, file: null }],
  historyIndex: 0,
  cache: {},
  sourceCache: {},     // `${repo}::${ref}::${filePath}` -> { text, symbols }
  traceSteps: [],
  traceIndex: 0,
  activeSymbols: [],
  symbolFilter: "all",
  explainSeq: 0,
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

function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function parseGithubRepo(repoSpec) {
  const cleaned = String(repoSpec || "")
    .trim()
    .replace(/^https?:\/\/github\.com\//i, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
  const parts = cleaned.split("/");
  if (parts.length >= 2 && parts[0] && parts[1] && !cleaned.includes("\\") && !cleaned.startsWith(".")) {
    return `${parts[0]}/${parts[1]}`;
  }
  return null;
}

function githubUrl(repoSpec, filePath, ref) {
  const gh = parseGithubRepo(repoSpec);
  if (!gh) return null;
  const branch = (ref || "main").trim();
  return `https://github.com/${gh}/blob/${encodeURIComponent(branch)}/${filePath}`;
}

function isUnavailableData(data) {
  const src = String(data?.source || "").toLowerCase();
  return src.startsWith("unavailable") || src.startsWith("error");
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

function scrollInspectorToTop() {
  const body = el("inspectorBody");
  if (body) body.scrollTo({ top: 0, behavior: "smooth" });
}

function detectAppProfile(repo, data) {
  if (data?.stack && data.stack !== "generic") return data.stack;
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

function findComponentIdForFile(filePath) {
  const comp = state.components.find((c) => c.files.includes(filePath));
  return comp ? comp.id : (state.components[0]?.id || null);
}

function inferRoleSummary(comp, profile) {
  const hay = `${comp.name} ${comp.kind || ""}`.toLowerCase();
  if (profile === "spring-boot") {
    if (hay.includes("bootstrap")) return "Spring Boot entrypoints (@SpringBootApplication / main) that wire beans and start the server.";
    if (hay.includes("controller")) return "Spring REST/MVC controllers handling incoming HTTP requests and delegating to services.";
    if (hay.includes("service")) return "Spring @Service layer executing business rules and orchestrating repositories.";
    if (hay.includes("repositor")) return "Spring Data / persistence layer reading and writing entities to the database.";
    if (hay.includes("domain") || hay.includes("dto")) return "Domain entities, DTOs, and request/response data contracts.";
  }
  if (hay.includes("entrypoint") || hay.includes("cli")) return "Primary CLI / application entrypoints where execution starts.";
  if (hay.includes("api-server")) return "HTTP / FastAPI server layer exposing endpoints and invoking backend agents.";
  if (hay.includes("pipeline-agents")) return "Agentic pipeline & LangGraph orchestration nodes (discover -> profile -> summarize -> render -> verify).";
  if (hay.includes("core-llm")) return "Shared LLM client factory, config, caching, repository loader, and structural indexer.";
  if (hay.includes("frontend")) return "Interactive browser UI (HTML/JS/Mermaid) communicating with backend APIs.";
  if (hay.includes("test")) return "Automated verification and regression test suite.";
  return comp.summary || `${comp.name} component (${comp.files.length} file(s)).`;
}

function buildComponents(data, profile) {
  const raw = (data?.components || []).filter((c) => c && (c.files || []).length > 0);
  const repo = data?.repo || "repository";

  if (!raw.length) {
    return [{
      id: "C0",
      index: 0,
      name: repo.split("/").pop() || repo,
      kind: "application",
      summary: data?.overview || "Repository root component",
      files: [],
      prevId: null,
      nextId: null,
      roleSummary: data?.overview || "Repository root component",
    }];
  }

  return raw.map((c, i) => ({
    id: `C${i}`,
    index: i,
    name: c.name || `Component ${i + 1}`,
    kind: c.kind || "",
    summary: c.summary || "",
    files: (c.files || []).filter(Boolean),
    prevId: i > 0 ? `C${i - 1}` : null,
    nextId: i < raw.length - 1 ? `C${i + 1}` : null,
    roleSummary: inferRoleSummary(c, profile),
  }));
}

/* ---------- Entrypoints & Tech Radar Strip ---------- */

function renderIntelStrip() {
  const epWrap = el("entrypointsWrap");
  const trWrap = el("techRadarWrap");

  if (!state.entrypoints.length) {
    epWrap.innerHTML = `<span class="trace-counter">No explicit entrypoints detected yet.</span>`;
  } else {
    epWrap.innerHTML = state.entrypoints
      .slice(0, 6)
      .map((ep, idx) => `
        <button class="entry-pill" type="button" data-ep="${idx}" title="${escapeHtml(`${ep.file}:${ep.line} — ${ep.symbol}`)}">
          ▶ ${escapeHtml(ep.kind)}: ${escapeHtml(ep.file.split("/").pop())}:${ep.line}
        </button>
      `)
      .join("");

    epWrap.querySelectorAll("button[data-ep]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ep = state.entrypoints[Number(btn.dataset.ep)];
        if (!ep) return;
        const compId = findComponentIdForFile(ep.file);
        await navigate(compId, ep.file, true, { skipAutoExplain: true });
        runAgentPrompt(
          `ep:${ep.file}:${ep.line}`,
          `Entrypoint: ${ep.file.split("/").pop()}`,
          `Explain how execution starts at entrypoint \`${ep.file}\` (line ${ep.line}, ${ep.kind}: \`${ep.symbol}\`) in ${el("repoInput").value.trim()}, and trace step by step which files and functions it calls next.`,
          { scrollTop: true }
        );
      });
    });
  }

  if (!state.techRadar.length) {
    trWrap.innerHTML = `<span class="trace-counter">No major frameworks detected.</span>`;
  } else {
    trWrap.innerHTML = state.techRadar
      .map((t, idx) => {
        if (t.status === "not-used") {
          return `<span class="tech-pill absent" title="${escapeHtml(t.name)} is not imported in this repository">${escapeHtml(t.name)}: Not used</span>`;
        }
        const first = t.locations[0];
        const tip = first ? `${first.file}:${first.line} — ${first.evidence}` : t.category;
        return `
          <button class="tech-pill" type="button" data-tech="${idx}" title="${escapeHtml(tip)}">
            ${escapeHtml(t.name)} (${t.locations.length})
          </button>`;
      })
      .join("");

    trWrap.querySelectorAll("button[data-tech]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const tech = state.techRadar[Number(btn.dataset.tech)];
        if (!tech || !tech.locations.length) return;
        const loc = tech.locations[0];
        const compId = findComponentIdForFile(loc.file);
        await navigate(compId, loc.file, true, { skipAutoExplain: true });
        const allLocs = tech.locations.map((l) => `${l.file}:${l.line} (${l.evidence})`).join("; ");
        runAgentPrompt(
          `tech:${tech.name}`,
          `Tech: ${tech.name}`,
          `Explain exactly where and how **${tech.name}** is used in ${el("repoInput").value.trim()}. Grounded locations: ${allLocs}. Walk through when it is instantiated/called and how it fits into the overall flow.`,
          { scrollTop: true }
        );
      });
    });
  }
}

/* ---------- Live Source Fetch (Backend /api/file first, GitHub raw fallback) ---------- */

async function fetchRawFile(repoSpec, filePath, ref) {
  const key = `${repoSpec}::${ref || "default"}::${filePath}`;
  if (state.sourceCache[key]) return state.sourceCache[key];

  // 1. Try backend /api/file first (works for local folders + private repos + cached GitHub repos!)
  try {
    const res = await fetch("/api/file", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo: repoSpec, path: filePath, ref: ref || undefined }),
    });
    if (res.ok) {
      const payload = await res.json();
      if (typeof payload.content === "string") {
        const symbols = extractCodeSymbols(filePath, payload.content);
        const result = { text: payload.content, symbols };
        state.sourceCache[key] = result;
        return result;
      }
    }
  } catch {}

  // 2. Fallback to public GitHub raw
  const gh = parseGithubRepo(repoSpec);
  if (!gh) return null;
  const branches = ref ? [ref] : ["main", "master"];
  for (const br of branches) {
    try {
      const url = `https://raw.githubusercontent.com/${gh}/${encodeURIComponent(br)}/${filePath}`;
      const res = await fetch(url);
      if (res.ok) {
        const text = await res.text();
        const symbols = extractCodeSymbols(filePath, text);
        const result = { text, symbols };
        state.sourceCache[key] = result;
        return result;
      }
    } catch {}
  }
  return null;
}

function extractCodeSymbols(filePath, text) {
  const lines = String(text || "").split(/\r?\n/);
  const symbols = [];
  const fnNames = new Set();

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trim();
    const ln = idx + 1;
    if (!line || line.startsWith("//") || line.startsWith("#") || line.startsWith("*")) return;

    if (/^@(Get|Post|Put|Delete|Patch|Request)Mapping|^@RestController|^@Service|^@Repository|^@SpringBootApplication|^@(app|router)\.(get|post|put|delete|patch)/i.test(line)) {
      symbols.push({ kind: "endpoint", group: "cls", name: line.slice(0, 72), line: ln, file: filePath, calls: [], code: line });
      return;
    }

    const clsMatch = line.match(/^(?:export\s+)?(?:public\s+|private\s+|protected\s+)?(?:abstract\s+|final\s+)?(class|interface|record|enum)\s+([A-Za-z0-9_]+)/);
    if (clsMatch) {
      symbols.push({ kind: clsMatch[1], group: "cls", name: `${clsMatch[1]} ${clsMatch[2]}`, line: ln, file: filePath, calls: [], code: line });
      return;
    }

    const pyFn = line.match(/^(?:async\s+)?def\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)/);
    if (pyFn) {
      fnNames.add(pyFn[1]);
      symbols.push({ kind: "function", group: "fn", name: `${pyFn[1]}(${pyFn[2].slice(0, 34)})`, rawName: pyFn[1], line: ln, file: filePath, calls: [], code: line });
      return;
    }

    const jsFn = line.match(/^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)/);
    if (jsFn) {
      fnNames.add(jsFn[1]);
      symbols.push({ kind: "function", group: "fn", name: `${jsFn[1]}(${jsFn[2].slice(0, 34)})`, rawName: jsFn[1], line: ln, file: filePath, calls: [], code: line });
      return;
    }

    const javaFn = line.match(/^(?:public|private|protected)\s+(?:static\s+)?(?:final\s+)?[A-Za-z0-9_<>\[\],\s]+\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)\s*(?:throws\s+[A-Za-z0-9_,\s]+)?\{?/);
    if (javaFn && !["if", "for", "while", "switch", "catch"].includes(javaFn[1])) {
      fnNames.add(javaFn[1]);
      symbols.push({ kind: "method", group: "fn", name: `${javaFn[1]}(${javaFn[2].slice(0, 34)})`, rawName: javaFn[1], line: ln, file: filePath, calls: [], code: line });
      return;
    }

    if (/^(if|elif|else\s+if|switch|try|catch|except|for|while)\b/.test(line)) {
      const kw = line.match(/^(if|elif|else\s+if|switch|try|catch|except|for|while)/)[1];
      symbols.push({ kind: kw, group: "cond", name: line.slice(0, 76), line: ln, file: filePath, calls: [], code: line });
      return;
    }

    if (/^(return|throw|raise|await)\b/.test(line) && line.length > 8) {
      const kw = line.match(/^(return|throw|raise|await)/)[1];
      symbols.push({ kind: kw, group: "stmt", name: line.slice(0, 76), line: ln, file: filePath, calls: [], code: line });
    }
  });

  const fnSymbols = symbols.filter((s) => s.group === "fn");
  fnSymbols.forEach((fn, i) => {
    const startIdx = fn.line;
    const endIdx = i + 1 < fnSymbols.length ? fnSymbols[i + 1].line - 1 : Math.min(lines.length, fn.line + 45);
    const body = lines.slice(startIdx, endIdx).join("\n");
    const foundCalls = new Set();
    const callRegex = /\b([A-Za-z_][A-Za-z0-9_]{2,})\s*\(/g;
    let m;
    while ((m = callRegex.exec(body)) !== null) {
      const callee = m[1];
      if (callee !== fn.rawName && !["if", "for", "while", "switch", "return", "catch", "print", "console", "len", "str", "int"].includes(callee)) {
        if (fnNames.has(callee) || foundCalls.size < 4) foundCalls.add(callee);
      }
    }
    fn.calls = Array.from(foundCalls).slice(0, 5);
  });

  return symbols.slice(0, 48);
}

/* ---------- Real Call-Graph Mermaid Builders ---------- */

function buildHighLevelMermaid(repo, comps, profile) {
  const lines = ["flowchart LR"];
  const compIdByName = {};
  const primaryEp = state.entrypoints[0];
  const startLabel = primaryEp
    ? `START: ${sanitize(primaryEp.file.split("/").pop(), 22)}:${primaryEp.line}`
    : profile === "spring-boot"
      ? "Client / DispatcherServlet"
      : profile === "react-mfe"
        ? "Browser / Host Shell"
        : `Entry: ${sanitize(repo.split("/").pop() || repo, 22)}`;

  lines.push(`  REPO["${startLabel}"]`);
  comps.forEach((c, i) => {
    const cid = `C${i}`;
    compIdByName[c.name] = cid;
    lines.push(`  ${cid}["${sanitize(c.name, 26)}<br/>${c.files.length} file(s)"]`);
  });

  // Connect START to the component owning the primary entrypoint (or C0)
  if (comps.length) {
    const entryCompId = primaryEp ? findComponentIdForFile(primaryEp.file) : "C0";
    lines.push(`  REPO --> ${entryCompId || "C0"}`);
  }

  // Use real cross-component edges detected by backend/indexer.py!
  let addedEdges = 0;
  const seen = new Set();
  state.componentEdges.forEach((edge) => {
    const src = compIdByName[edge.source];
    const dst = compIdByName[edge.target];
    if (src && dst && src !== dst && !seen.has(`${src}->${dst}`)) {
      seen.add(`${src}->${dst}`);
      lines.push(`  ${src} --> ${dst}`);
      addedEdges += 1;
    }
  });

  // Fallback linear chain only if no static import edges exist
  if (!addedEdges) {
    for (let i = 0; i < comps.length - 1; i++) {
      lines.push(`  C${i} --> C${i + 1}`);
    }
  }
  return lines.join("\n");
}

function buildComponentMermaid(comp, comps) {
  const clickMap = { REPO: { compId: null, file: null } };
  const lines = ["flowchart LR"];
  lines.push(`  REPO["↑ High-Level Map"] --> CUR["${sanitize(comp.name, 26)}"]`);

  const shownFiles = comp.files.slice(0, 10);
  const fileIdByPath = {};
  shownFiles.forEach((fp, j) => {
    const fid = `F${j}`;
    fileIdByPath[fp] = fid;
    lines.push(`  CUR --> ${fid}["${sanitize(fp.split("/").pop() || fp, 26)}"]`);
    clickMap[fid] = { compId: comp.id, file: fp };
  });

  // Add real file-to-file call/import edges inside & out of this component
  const extTargets = new Map();
  let extIdx = 0;
  state.fileEdges.forEach((edge) => {
    const srcId = fileIdByPath[edge.source];
    if (!srcId) return;
    if (fileIdByPath[edge.target]) {
      lines.push(`  ${srcId} --> ${fileIdByPath[edge.target]}`);
    } else if (extTargets.size < 4) {
      let extId = extTargets.get(edge.target);
      if (!extId) {
        extId = `EXT${extIdx++}`;
        extTargets.set(edge.target, extId);
        lines.push(`  ${extId}["→ ${sanitize(edge.target.split("/").pop() || edge.target, 22)}"]`);
        clickMap[extId] = { compId: findComponentIdForFile(edge.target), file: edge.target };
      }
      lines.push(`  ${srcId} -.-> ${extId}`);
    }
  });

  return { def: lines.join("\n"), clickMap };
}

function buildFileMermaid(comp, filePath, comps, symbols = []) {
  const shortFile = sanitize(filePath.split("/").pop() || filePath, 28);
  const clickMap = {
    PARENT: { compId: comp.id, file: null },
    REPO: { compId: null, file: null },
  };

  const lines = [
    "flowchart LR",
    `  REPO["↑ High-Level Map"] --> PARENT["${sanitize(comp.name, 22)}"]`,
    `  PARENT --> FILE["${shortFile}"]`,
  ];

  // Show real callers (files importing this file)
  const callers = state.fileEdges.filter((e) => e.target === filePath).slice(0, 3);
  callers.forEach((e, i) => {
    const id = `IN${i}`;
    lines.push(`  ${id}["← ${sanitize(e.source.split("/").pop() || e.source, 22)}"] --> FILE`);
    clickMap[id] = { compId: findComponentIdForFile(e.source), file: e.source };
  });

  // Show extracted functions/endpoints inside this file
  const keyFns = symbols.filter((s) => s.group === "fn" || s.group === "cls").slice(0, 5);
  keyFns.forEach((fn, idx) => {
    const nid = `S${idx}`;
    lines.push(`  FILE --> ${nid}["${sanitize(fn.name, 26)}"]`);
    clickMap[nid] = { explainSymbol: fn };
  });

  // Show real callees (files this file imports/calls)
  const callees = state.fileEdges.filter((e) => e.source === filePath).slice(0, 4);
  callees.forEach((e, i) => {
    const id = `OUT${i}`;
    lines.push(`  FILE --> ${id}["→ ${sanitize(e.target.split("/").pop() || e.target, 22)}"]`);
    clickMap[id] = { compId: findComponentIdForFile(e.target), file: e.target };
  });

  return { def: lines.join("\n"), clickMap };
}

/* ---------- Code Graph & Cache ---------- */

function buildCodeGraph(repo, comps, data, profile, existingGraph = null) {
  const nodes = {
    repo: { id: "repo", type: "repository", label: repo, profile, verified: data?.verification_status || "passed" },
  };
  const edges = [];

  comps.forEach((c) => {
    nodes[c.id] = { id: c.id, type: "component", label: c.name, fileCount: c.files.length };
    c.files.slice(0, 25).forEach((fp) => {
      const fid = `file:${fp}`;
      nodes[fid] = { id: fid, type: "file", path: fp };
      edges.push({ from: c.id, to: fid, relation: "contains" });
    });
  });
  state.fileEdges.forEach((e) => {
    edges.push({ from: `file:${e.source}`, to: `file:${e.target}`, relation: e.kind });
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

/* ---------- SVG Click Binding ---------- */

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
      if (target.explainSymbol) {
        askAgentAboutItem(target.explainSymbol);
      } else {
        navigate(target.compId, target.file, true);
      }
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

/* ---------- Step-by-Step Tracer & Symbol Explorer ---------- */

function buildTraceSteps(comp, symbols = []) {
  const repo = el("repoInput").value.trim();
  const appType = profileLabel(state.profile);

  // Level 1: Real BFS execution flow starting from detected entrypoints!
  if (!comp) {
    if (state.executionFlow.length) {
      return state.executionFlow.slice(0, 12).map((fp, idx) => {
        const ep = state.entrypoints.find((e) => e.file === fp);
        const outs = state.fileEdges.filter((e) => e.source === fp).map((e) => e.target.split("/").pop()).slice(0, 3);
        return {
          title: `${fp.split("/").pop()}${ep ? ` [${ep.kind}]` : ""}`,
          detail: `${fp}${outs.length ? ` -> calls ${outs.join(", ")}` : ""}`,
          targetCompId: findComponentIdForFile(fp),
          targetFile: fp,
          prompt: `Trace execution step ${idx + 1} (\`${fp}\`) in this ${appType} app (${repo}): why does execution hit this file, what key functions/methods run here, and what does it call next?`,
        };
      });
    }
    return state.components.map((c, idx) => ({
      title: `${c.name} (${c.files.length} file(s))`,
      detail: c.roleSummary,
      targetCompId: c.id,
      targetFile: null,
      prompt: `Trace step ${idx + 1} (${c.name}) in ${repo}: how does execution enter this component and what runs here?`,
    }));
  }

  // Level 3: File-level method/condition trace
  if (state.activeFile) {
    if (symbols.length) {
      return symbols.slice(0, 14).map((s) => ({
        title: `[${s.kind}] ${s.name}`,
        detail: `Line ${s.line}${s.calls.length ? ` · calls: ${s.calls.join(", ")}` : ""}`,
        symbol: s,
        prompt: `In ${state.activeFile} (line ${s.line}) of ${repo}, explain the exact purpose and runtime behavior of this ${s.kind}: \`${s.code}\`.`,
      }));
    }
    return [{
      title: state.activeFile.split("/").pop() || state.activeFile,
      detail: `Inside ${comp.name}`,
      prompt: `Trace ${state.activeFile} inside ${comp.name} of ${repo} step by step.`,
    }];
  }

  // Level 2: Component-level trace (real files + their outgoing connections)
  return comp.files.slice(0, 12).map((fp) => {
    const outs = state.fileEdges.filter((e) => e.source === fp).map((e) => e.target.split("/").pop()).slice(0, 3);
    return {
      title: fp.split("/").pop() || fp,
      detail: `${fp}${outs.length ? ` -> ${outs.join(", ")}` : ""}`,
      targetCompId: comp.id,
      targetFile: fp,
      prompt: `Explain how \`${fp}\` works inside component \`${comp.name}\` of ${repo}: its main functions, conditions, and what it calls.`,
    };
  });
}

function renderTrace() {
  const list = el("traceList");
  const steps = state.traceSteps;
  if (!steps.length) {
    el("traceCounter").textContent = "0 / 0";
    el("tracePrevBtn").disabled = true;
    el("traceNextBtn").disabled = true;
    el("traceExplainBtn").disabled = true;
    list.innerHTML = `<li class="trace-step"><span class="trace-num">-</span><div><div class="trace-title">No trace steps available</div></div><span></span></li>`;
    return;
  }

  state.traceIndex = Math.max(0, Math.min(state.traceIndex, steps.length - 1));
  el("traceCounter").textContent = `${state.traceIndex + 1} / ${steps.length}`;
  el("tracePrevBtn").disabled = state.traceIndex <= 0;
  el("traceNextBtn").disabled = state.traceIndex >= steps.length - 1;
  el("traceExplainBtn").disabled = false;

  list.innerHTML = steps
    .map((step, i) => `
      <li class="trace-step ${i === state.traceIndex ? "active" : ""}" data-step="${i}">
        <span class="trace-num">${i + 1}</span>
        <div>
          <div class="trace-title">${escapeHtml(step.title)}</div>
          <div class="trace-detail">${escapeHtml(step.detail)}</div>
        </div>
        <button class="chip-btn trace-ask-btn" type="button" data-ask-step="${i}">Ask AI</button>
      </li>
    `)
    .join("");

  list.querySelectorAll(".trace-step").forEach((row) => {
    row.addEventListener("click", (ev) => {
      if (ev.target.closest(".trace-ask-btn")) return;
      const idx = Number(row.dataset.step);
      state.traceIndex = idx;
      renderTrace();
      const step = state.traceSteps[idx];
      if (step?.symbol) {
        askAgentAboutItem(step.symbol);
      } else if (step?.targetFile && !state.activeFile) {
        navigate(step.targetCompId, step.targetFile, true);
      } else if (step?.prompt) {
        runAgentPrompt(`step:${step.title}`, step.title, step.prompt, { file: step.targetFile });
      }
    });
  });

  list.querySelectorAll(".trace-ask-btn").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const idx = Number(btn.dataset.askStep);
      state.traceIndex = idx;
      renderTrace();
      const step = state.traceSteps[idx];
      if (step) runAgentPrompt(`step:${step.title}`, step.title, step.prompt, { file: step.targetFile });
    });
  });
}

function kindBadgeClass(group) {
  if (group === "fn") return "kind-fn";
  if (group === "cond") return "kind-cond";
  if (group === "cls") return "kind-cls";
  return "kind-stmt";
}

function renderSymbols() {
  const list = el("symbolList");
  const filtered = state.symbolFilter === "all"
    ? state.activeSymbols
    : state.activeSymbols.filter((s) => s.group === state.symbolFilter);

  if (!filtered.length) {
    list.innerHTML = `
      <li class="symbol-item" id="fallbackExplainSymbols">
        <div class="symbol-sig">No parsed ${state.symbolFilter === "all" ? "symbols" : state.symbolFilter} loaded for this view yet.</div>
        <div class="symbol-meta">Click here or click "Explain with AI" to ask the agent to list functions, methods, conditions, and connections.</div>
      </li>`;
    el("fallbackExplainSymbols")?.addEventListener("click", () => explainWithAi(true));
    return;
  }

  list.innerHTML = filtered
    .map((s, idx) => `
      <li class="symbol-item" data-sym="${idx}">
        <div class="symbol-top">
          <span class="kind-pill ${kindBadgeClass(s.group)}">${escapeHtml(s.kind)}</span>
          <span class="symbol-meta">${escapeHtml(s.file.split("/").pop() || s.file)} : L${s.line}</span>
        </div>
        <div class="symbol-sig">${escapeHtml(s.name)}</div>
        ${s.calls.length ? `<div class="symbol-meta">connects to -> ${escapeHtml(s.calls.join(", "))}</div>` : `<div class="symbol-meta">click to ask agent what this ${escapeHtml(s.kind)} does</div>`}
      </li>
    `)
    .join("");

  list.querySelectorAll(".symbol-item").forEach((item) => {
    item.addEventListener("click", () => {
      const sym = filtered[Number(item.dataset.sym)];
      if (sym) askAgentAboutItem(sym);
    });
  });
}

function renderSourceCode(filePath, sourceObj) {
  const box = el("sourceBox");
  if (!filePath || !sourceObj?.text) {
    box.style.display = "none";
    return;
  }
  box.style.display = "grid";
  const lines = sourceObj.text.split(/\r?\n/);
  el("sourceTitle").textContent = `${filePath.split("/").pop()} — Click any line to ask AI`;
  el("sourceMeta").textContent = `${lines.length} lines`;

  const container = el("sourceLines");
  container.innerHTML = lines
    .slice(0, 240)
    .map((line, i) => `
      <div class="code-line" data-ln="${i + 1}">
        <span class="code-ln">${i + 1}</span>
        <span class="code-txt">${escapeHtml(line || " ")}</span>
      </div>
    `)
    .join("");

  container.querySelectorAll(".code-line").forEach((row) => {
    row.addEventListener("click", () => {
      const ln = Number(row.dataset.ln);
      const code = lines[ln - 1]?.trim();
      if (!code) return;
      askAgentAboutItem({
        kind: "statement",
        group: "stmt",
        name: code.slice(0, 70),
        line: ln,
        file: filePath,
        code,
        calls: [],
      });
    });
  });
}

/* ---------- AI Agent Calls ---------- */

function buildInstantLocalDetail(comp) {
  const appType = profileLabel(state.profile);
  if (!comp) {
    const eps = state.entrypoints.slice(0, 3).map((e) => `${e.file}:${e.line} (${e.kind})`).join(", ");
    const flow = state.executionFlow.slice(0, 6).map((f) => f.split("/").pop()).join(" -> ");
    return [
      state.data?.overview || `${appType} repository overview.`,
      eps ? `\nStart here: ${eps}` : "",
      flow ? `\nReal execution chain: ${flow}` : "",
    ].join("");
  }

  const lines = [
    state.activeFile ? `File: ${state.activeFile} (${comp.name})` : `Component: ${comp.name} (${comp.files.length} file(s))`,
    `Role: ${comp.roleSummary}`,
  ];
  if (state.activeFile) {
    const ins = state.fileEdges.filter((e) => e.target === state.activeFile).map((e) => e.source);
    const outs = state.fileEdges.filter((e) => e.source === state.activeFile).map((e) => e.target);
    if (ins.length) lines.push(`Called / imported by: ${ins.slice(0, 5).join(", ")}`);
    if (outs.length) lines.push(`Calls / imports: ${outs.slice(0, 5).join(", ")}`);
  }
  const fns = state.activeSymbols.filter((s) => s.group === "fn" || s.group === "cls").slice(0, 6);
  if (fns.length) {
    lines.push("", "Key functions / endpoints:");
    fns.forEach((f) => lines.push(`- ${f.name} (L${f.line})${f.calls.length ? ` -> ${f.calls.join(", ")}` : ""}`));
  }
  return lines.join("\n");
}

async function runAgentPrompt(scope, badgeLabel, promptText, { scrollTop = true, forceRefresh = false, file = null } = {}) {
  const repo = el("repoInput").value.trim();
  const key = makeCacheKey(repo, el("refInput").value.trim(), el("layerSelect").value);
  const comp = state.components.find((c) => c.id === state.activeCompId);

  if (scrollTop) scrollInspectorToTop();
  el("aiContextBadge").textContent = badgeLabel.slice(0, 32);

  const cached = !forceRefresh ? state.cache[key]?.graph?.notes?.[scope] : null;
  if (cached) {
    el("aiOutput").textContent = cached;
    return;
  }

  const seq = ++state.explainSeq;
  const fallbackPreview = buildInstantLocalDetail(comp);
  el("aiOutput").textContent = `${fallbackPreview}\n\nLoading AI explanation for ${badgeLabel}...`;

  try {
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repo,
        component: comp?.name || null,
        file: file || state.activeFile || null,
        question: promptText,
      }),
    });
    const data = await res.json();
    if (seq !== state.explainSeq) return;
    const answer = data.answer || JSON.stringify(data, null, 2);
    el("aiOutput").textContent = answer;
    recordGraphNote(key, scope, answer);
  } catch (err) {
    if (seq !== state.explainSeq) return;
    el("aiOutput").textContent = `${fallbackPreview}\n\n[Agent unavailable: ${err.message}]`;
  }
}

function askAgentAboutItem(sym) {
  const repo = el("repoInput").value.trim();
  const appType = profileLabel(state.profile);
  const scope = `sym:${sym.file}:L${sym.line}:${sym.kind}`;
  const label = `${sym.kind} @ L${sym.line}`;
  const prompt =
    `In this ${appType} repository (${repo}), inspect file \`${sym.file}\` at line ${sym.line}:\n` +
    `${sym.kind}: \`${sym.code}\`\n` +
    `Explain clearly: (1) what is the exact use of this ${sym.kind}/statement, (2) what triggers it, ` +
    `(3) what functions/methods or files it connects to, and (4) what happens if it fails.`;
  runAgentPrompt(scope, label, prompt, { scrollTop: true, file: sym.file });
}

async function explainWithAi(forceRefresh = false, { scrollTop = true } = {}) {
  const repo = el("repoInput").value.trim();
  const appType = profileLabel(state.profile);
  const comp = state.components.find((c) => c.id === state.activeCompId);
  const scope = state.activeFile ? `file:${state.activeFile}` : comp ? `component:${comp.name}` : "overview";
  const label = state.activeFile ? state.activeFile.split("/").pop() : comp ? comp.name : `${appType} overview`;

  const prompt = state.activeFile
    ? `Explain the complete functioning and execution flow of \`${state.activeFile}\` in this ${appType} app (${repo}): list its main functions, methods, conditions, and which upstream/downstream files it connects to.`
    : comp
      ? `Explain how the \`${comp.name}\` component works in this ${appType} app (${repo}): walk through its main files, entrypoints, functions/methods, and how execution flows through them.`
      : `Explain the end-to-end execution flow of this ${appType} app (${repo}): which main file starts execution, how control flows across files/components, and where key frameworks/LLMs are used.`;

  await runAgentPrompt(scope, label, prompt, { scrollTop, forceRefresh, file: state.activeFile });
}

async function askQuestion() {
  const q = el("questionInput").value.trim();
  if (!q) return;
  const comp = state.components.find((c) => c.id === state.activeCompId);
  const scope = `qa:${state.activeFile || comp?.name || "repo"}:${q.toLowerCase()}`;
  await runAgentPrompt(scope, "custom Q&A", q, { scrollTop: true, file: state.activeFile });
}

/* ---------- Inspector & Canvas Rendering ---------- */

async function loadSymbolsForSelection(comp) {
  const repo = el("repoInput").value.trim();
  const ref = el("refInput").value.trim();
  el("symbolStatus").textContent = "scanning code...";

  if (state.activeFile) {
    const src = await fetchRawFile(repo, state.activeFile, ref);
    state.activeSymbols = src?.symbols || [];
    el("symbolStatus").textContent = src
      ? `${state.activeSymbols.length} item(s) · click any to ask AI`
      : "source unavailable · click Explain with AI";
    renderSourceCode(state.activeFile, src);
    return src;
  }

  renderSourceCode(null, null);
  const targetFiles = comp
    ? comp.files.slice(0, 4)
    : (state.executionFlow.length ? state.executionFlow.slice(0, 4) : state.components.map((c) => c.files[0]).filter(Boolean).slice(0, 4));

  const fetched = await Promise.all(targetFiles.map((fp) => fetchRawFile(repo, fp, ref)));
  const combined = fetched.flatMap((res) => res?.symbols || []);
  state.activeSymbols = combined.slice(0, 48);
  el("symbolStatus").textContent = combined.length
    ? `${state.activeSymbols.length} item(s) across ${targetFiles.length} file(s) · click any to ask AI`
    : "click any step or Explain with AI";
  return null;
}

function renderFilesList(comp) {
  const repo = el("repoInput").value.trim();
  const ref = el("refInput").value.trim();
  const list = el("filesList");
  const items = comp
    ? comp.files.slice(0, 25).map((f) => ({ compId: comp.id, file: f }))
    : state.components.flatMap((c) => c.files.slice(0, 5).map((f) => ({ compId: c.id, file: f }))).slice(0, 20);

  if (!items.length) {
    list.innerHTML = "<li>No files indexed.</li>";
    return;
  }

  list.innerHTML = items
    .map(({ compId, file }, idx) => {
      const href = githubUrl(repo, file, ref);
      return `
        <li class="file-row">
          <button class="file-link-btn" type="button" data-fidx="${idx}">${escapeHtml(file)}</button>
          ${href ? `<a class="ext-link" href="${href}" target="_blank" rel="noreferrer">GitHub ↗</a>` : ""}
        </li>`;
    })
    .join("");

  list.querySelectorAll(".file-link-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const item = items[Number(btn.dataset.fidx)];
      if (item) navigate(item.compId, item.file, true);
    });
  });
}

function renderInspector(activeDef) {
  const repo = el("repoInput").value.trim();
  const ref = el("refInput").value.trim();
  const key = makeCacheKey(repo, ref, el("layerSelect").value);
  const notes = state.cache[key]?.graph?.notes || {};
  const comp = state.components.find((c) => c.id === state.activeCompId);
  const appType = profileLabel(state.profile);

  el("codeSnippet").textContent = activeDef || state.mermaidCode || "";
  renderFilesList(comp);

  if (!comp) {
    el("inspectorTitle").textContent = `${appType} Architecture`;
    el("inspectorScope").textContent = appType;
    el("prevNodeBtn").disabled = true;
    el("nextNodeBtn").disabled = true;
    el("summaryText").textContent = `${appType} · ${state.entrypoints.length} entrypoint(s) · ${state.fileEdges.length} call edge(s)`;
    el("aiContextBadge").textContent = "overview";
    el("aiOutput").textContent = notes.overview || buildInstantLocalDetail(null);
    return;
  }

  if (state.activeFile) {
    el("inspectorTitle").textContent = state.activeFile.split("/").pop() || state.activeFile;
    el("inspectorScope").textContent = `${appType} · ${comp.name}`;
    el("prevNodeBtn").disabled = !comp.prevId;
    el("nextNodeBtn").disabled = !comp.nextId;
    el("summaryText").textContent = `${state.activeFile} — ${comp.roleSummary}`;
    const scope = `file:${state.activeFile}`;
    el("aiContextBadge").textContent = state.activeFile.split("/").pop();
    el("aiOutput").textContent = notes[scope] || buildInstantLocalDetail(comp);
    return;
  }

  el("inspectorTitle").textContent = comp.name;
  el("inspectorScope").textContent = `${appType} · ${comp.index + 1}/${state.components.length}`;
  el("prevNodeBtn").disabled = !comp.prevId;
  el("nextNodeBtn").disabled = !comp.nextId;
  el("summaryText").textContent = comp.roleSummary;
  const scope = `component:${comp.name}`;
  el("aiContextBadge").textContent = comp.name;
  el("aiOutput").textContent = notes[scope] || buildInstantLocalDetail(comp);
}

async function renderCanvasForActiveState({ skipAutoExplain = false } = {}) {
  const repo = state.data?.repo || el("repoInput").value.trim();
  const comp = state.components.find((c) => c.id === state.activeCompId);
  const tag = profileLabel(state.profile);
  setZoom(1);

  const srcObj = await loadSymbolsForSelection(comp);
  state.traceSteps = buildTraceSteps(comp, state.activeSymbols);
  state.traceIndex = 0;

  let activeDef = state.mermaidCode;
  if (!comp) {
    el("diagramTitle").textContent = `${repo} [${tag}] — Real Execution Architecture`;
    await renderMermaid("mainMermaid", state.mermaidCode);
  } else if (state.activeFile) {
    el("diagramTitle").textContent = `${repo} [${tag}] / ${comp.name} / ${state.activeFile.split("/").pop()}`;
    const built = buildFileMermaid(comp, state.activeFile, state.components, srcObj?.symbols || state.activeSymbols);
    activeDef = built.def;
    await renderMermaid("mainMermaid", built.def, built.clickMap);
  } else {
    el("diagramTitle").textContent = `${repo} [${tag}] / ${comp.name}`;
    const built = buildComponentMermaid(comp, state.components);
    activeDef = built.def;
    await renderMermaid("mainMermaid", built.def, built.clickMap);
  }

  renderInspector(activeDef);
  renderTrace();
  renderSymbols();

  if (comp && !skipAutoExplain && !isUnavailableData(state.data)) {
    explainWithAi(false, { scrollTop: false });
  }
}

async function navigate(compId, file = null, push = true, opts = {}) {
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
  await renderCanvasForActiveState(opts);
}

async function applyExplainedData(data, key, fromCache = false) {
  const repo = data?.repo || el("repoInput").value.trim();
  state.data = data;
  state.profile = detectAppProfile(repo, data);
  state.entrypoints = data?.entrypoints || [];
  state.techRadar = data?.tech_radar || [];
  state.fileEdges = data?.file_edges || [];
  state.componentEdges = data?.component_edges || [];
  state.executionFlow = data?.execution_flow || [];
  state.components = buildComponents(data, state.profile);
  state.mermaidCode = buildHighLevelMermaid(repo, state.components, state.profile);

  const existing = state.cache[key]?.graph || null;
  const graph = buildCodeGraph(repo, state.components, data, state.profile, existing);

  if (!isUnavailableData(data)) {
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
  } else {
    refreshCachedDropdown("");
  }

  renderIntelStrip();
  await renderCanvasForActiveState();
  el("statusText").textContent = `${fromCache ? "cache hit" : data.source || "ok"} · ${profileLabel(state.profile)}`;
  el("metaText").textContent = `${state.entrypoints.length} entrypoint(s) · ${state.fileEdges.length} call edge(s) · ${state.components.length} component(s)`;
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

  el("statusText").textContent = dryRun ? "dry-running..." : "analyzing real entrypoints & call graph...";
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

/* ---------- Event Wiring ---------- */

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
  state.sourceCache = {};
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
  scrollInspectorToTop();
  el("aiContextBadge").textContent = "code graph";
  el("aiOutput").textContent = JSON.stringify({
    repo: entry.repo,
    profile: entry.profile,
    entrypoints: state.entrypoints.length,
    fileEdges: state.fileEdges.length,
    nodes: Object.keys(entry.graph.nodes).length,
    edges: entry.graph.edges.length,
  }, null, 2);
});

el("mermaidBtn").addEventListener("click", () => {
  scrollInspectorToTop();
  el("aiContextBadge").textContent = "mermaid";
  el("aiOutput").textContent = el("codeSnippet").textContent || state.mermaidCode;
});

el("explainAiBtn").addEventListener("click", () => explainWithAi(true, { scrollTop: true }));
el("askBtn").addEventListener("click", askQuestion);

el("tracePrevBtn").addEventListener("click", () => {
  if (state.traceIndex <= 0) return;
  state.traceIndex -= 1;
  renderTrace();
});
el("traceNextBtn").addEventListener("click", () => {
  if (state.traceIndex >= state.traceSteps.length - 1) return;
  state.traceIndex += 1;
  renderTrace();
});
el("traceExplainBtn").addEventListener("click", () => {
  const step = state.traceSteps[state.traceIndex];
  if (!step) return;
  if (step.symbol) askAgentAboutItem(step.symbol);
  else runAgentPrompt(`step:${step.title}`, step.title, step.prompt, { file: step.targetFile });
});

el("symbolFilters").querySelectorAll("button[data-filter]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.symbolFilter = btn.dataset.filter;
    el("symbolFilters").querySelectorAll("button").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    renderSymbols();
  });
});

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

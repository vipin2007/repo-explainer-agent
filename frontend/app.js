const CACHE_KEY = "repo_explainer_arch_cache_v5";

const state = {
  data: null,
  profile: "generic",
  components: [],
  activeCompId: null,
  activeFile: null,
  mermaidCode: "",
  zoom: 1,
  history: [{ compId: null, file: null }],
  historyIndex: 0,
  cache: {},
  sourceCache: {},     // `${repo}::${ref}::${filePath}` -> { text, symbols }
  traceSteps: [],      // [{ title, detail, targetCompId, targetFile, prompt }]
  traceIndex: 0,
  activeSymbols: [],   // [{ kind, group, name, line, file, calls, code }]
  symbolFilter: "all",
  explainSeq: 0,       // prevents stale async AI responses from overwriting newer selections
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

/* ---------- Live Source Fetch & Symbol/Statement Analyzer ---------- */

async function fetchRawFile(repoSpec, filePath, ref) {
  const key = `${repoSpec}::${ref || "default"}::${filePath}`;
  if (state.sourceCache[key]) return state.sourceCache[key];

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
        const result = { text, symbols, branch: br };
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

    if (/^@(Get|Post|Put|Delete|Patch|Request)Mapping|^@RestController|^@Service|^@Repository|^@(app|router)\.(get|post|put|delete|patch)/i.test(line)) {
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

/* ---------- Mermaid Builders ---------- */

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

function buildFileMermaid(comp, filePath, comps, symbols = []) {
  const next = comp.nextId ? comps.find((c) => c.id === comp.nextId) : null;
  const shortFile = sanitize(filePath.split("/").pop() || filePath, 28);
  const clickMap = {
    PARENT: { compId: comp.id, file: null },
    REPO: { compId: null, file: null },
  };

  const lines = [
    "flowchart LR",
    `  REPO["High-Level Map"] --> PARENT["${sanitize(comp.name, 22)}"]`,
    `  PARENT --> FILE["${shortFile}"]`,
  ];

  const keyFns = symbols.filter((s) => s.group === "fn" || s.group === "cls").slice(0, 6);
  keyFns.forEach((fn, idx) => {
    const nid = `S${idx}`;
    lines.push(`  FILE --> ${nid}["${sanitize(fn.name, 26)}"]`);
    clickMap[nid] = { explainSymbol: fn };
  });

  if (next) {
    const tail = keyFns.length ? `S${keyFns.length - 1}` : "FILE";
    lines.push(`  ${tail} --> DN["${sanitize(next.name, 20)} ->"]`);
    clickMap.DN = { compId: next.id, file: null };
  }

  return { def: lines.join("\n"), clickMap };
}

/* ---------- Code Graph & Cache ---------- */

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

  if (!comp) {
    return state.components.map((c, idx) => ({
      title: `${c.name} (${c.files.length} file(s))`,
      detail: c.roleSummary,
      targetCompId: c.id,
      targetFile: null,
      prompt: `Trace step ${idx + 1} (${c.name}) in this ${appType} app (${repo}): how does execution enter this component, what methods run, and what does it hand off next?`,
    }));
  }

  if (state.activeFile) {
    if (symbols.length) {
      return symbols.slice(0, 14).map((s) => ({
        title: `[${s.kind}] ${s.name}`,
        detail: `Line ${s.line}${s.calls.length ? ` · calls: ${s.calls.join(", ")}` : ""}`,
        symbol: s,
        prompt: `In ${state.activeFile} (line ${s.line}) of ${repo}, explain the exact purpose and runtime behavior of this ${s.kind}: \`${s.code}\`. What triggers it, what condition/logic does it evaluate, and what does it connect to?`,
      }));
    }
    return [{
      title: state.activeFile.split("/").pop() || state.activeFile,
      detail: `Inside ${comp.name} — click Explain Step to trace its execution with AI`,
      prompt: `Trace ${state.activeFile} inside ${comp.name} of ${repo} step by step: list its key functions, methods, conditions, and connections.`,
    }];
  }

  const keySymbols = symbols.filter((s) => s.group === "fn" || s.group === "cls").slice(0, 10);
  if (keySymbols.length) {
    return keySymbols.map((s) => ({
      title: `${s.name}`,
      detail: `${s.file.split("/").pop()}:${s.line}${s.calls.length ? ` -> ${s.calls.join(", ")}` : ""}`,
      targetCompId: comp.id,
      targetFile: s.file,
      symbol: s,
      prompt: `Explain how ${s.kind} \`${s.code}\` in ${s.file} (line ${s.line}) works inside the ${comp.name} component of ${repo}, and how it connects to other functions/layers.`,
    }));
  }

  return comp.files.slice(0, 10).map((fp) => ({
    title: fp.split("/").pop() || fp,
    detail: fp,
    targetCompId: comp.id,
    targetFile: fp,
    prompt: `Explain how ${fp} functions inside ${comp.name} of ${repo}: its main methods, conditions, and connections.`,
  }));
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
      } else if (step?.prompt) {
        runAgentPrompt(`step:${step.title}`, step.title, step.prompt);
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
      if (step) runAgentPrompt(`step:${step.title}`, step.title, step.prompt);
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
    .slice(0, 220)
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

/* ---------- AI Agent Calls (rendered directly under Functioning & Step-by-Step Trace) ---------- */

function buildInstantLocalDetail(comp) {
  const appType = profileLabel(state.profile);
  if (!comp) {
    const flow = state.components.map((c) => `${c.name} (${c.files.length})`).join(" -> ");
    return `${state.data?.overview || `${appType} repository overview.`}\n\nFlow: ${flow}`;
  }
  const fns = state.activeSymbols.filter((s) => s.group === "fn" || s.group === "cls").slice(0, 6);
  const conds = state.activeSymbols.filter((s) => s.group === "cond").slice(0, 4);
  const lines = [
    state.activeFile ? `File: ${state.activeFile} (${comp.name})` : `Component: ${comp.name} (${comp.files.length} file(s))`,
    `Role: ${comp.roleSummary}`,
  ];
  if (fns.length) {
    lines.push("", "Key functions / endpoints:");
    fns.forEach((f) => lines.push(`- ${f.name} (L${f.line})${f.calls.length ? ` -> ${f.calls.join(", ")}` : ""}`));
  }
  if (conds.length) {
    lines.push("", "Key conditions / branches:");
    conds.forEach((c) => lines.push(`- ${c.name} (L${c.line})`));
  }
  return lines.join("\n");
}

async function runAgentPrompt(scope, badgeLabel, promptText, { scrollTop = true, forceRefresh = false } = {}) {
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
      body: JSON.stringify({ repo, component: comp?.name || null, question: promptText }),
    });
    const data = await res.json();
    if (seq !== state.explainSeq) return; // ignore stale response after user navigated away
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
    `Explain clearly: (1) what is the exact use of this ${sym.kind}/statement, (2) what inputs or conditions trigger it, ` +
    `(3) what functions/methods or components it connects to, and (4) what happens if it fails or changes.`;
  runAgentPrompt(scope, label, prompt, { scrollTop: true });
}

async function explainWithAi(forceRefresh = false, { scrollTop = true } = {}) {
  const repo = el("repoInput").value.trim();
  const appType = profileLabel(state.profile);
  const comp = state.components.find((c) => c.id === state.activeCompId);
  const scope = state.activeFile ? `file:${state.activeFile}` : comp ? `component:${comp.name}` : "overview";
  const label = state.activeFile ? state.activeFile.split("/").pop() : comp ? comp.name : `${appType} overview`;

  const prompt = state.activeFile
    ? `Explain the complete functioning and execution flow of \`${state.activeFile}\` in this ${appType} app (${repo}): list its main functions, methods, key conditions/branches, instructions, and how they connect step by step.`
    : comp
      ? `Explain how the \`${comp.name}\` component works in this ${appType} app (${repo}): describe the end-to-end flow, key functions/methods/instructions across its files, and how they connect.`
      : `Explain the end-to-end functioning and architecture flow of this ${appType} app (${repo}): walk through each component, its main entrypoints/methods, and how data flows between them.`;

  await runAgentPrompt(scope, label, prompt, { scrollTop, forceRefresh });
}

async function askQuestion() {
  const q = el("questionInput").value.trim();
  if (!q) return;
  const comp = state.components.find((c) => c.id === state.activeCompId);
  const scope = `qa:${state.activeFile || comp?.name || "repo"}:${q.toLowerCase()}`;
  const contextPrefix = state.activeFile
    ? `Regarding file \`${state.activeFile}\` in component \`${comp?.name || ""}\`: `
    : comp
      ? `Regarding component \`${comp.name}\`: `
      : "";
  await runAgentPrompt(scope, "custom Q&A", `${contextPrefix}${q}`, { scrollTop: true });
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
      : "local/private repo · click Explain with AI";
    renderSourceCode(state.activeFile, src);
    return src;
  }

  renderSourceCode(null, null);
  const targetFiles = comp
    ? comp.files.slice(0, 4)
    : state.components.map((c) => c.files[0]).filter(Boolean).slice(0, 4);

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
    el("summaryText").textContent = `${appType} · ${state.components.length} component(s)`;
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

async function renderCanvasForActiveState() {
  const repo = state.data?.repo || el("repoInput").value.trim();
  const comp = state.components.find((c) => c.id === state.activeCompId);
  const tag = profileLabel(state.profile);
  setZoom(1);

  const srcObj = await loadSymbolsForSelection(comp);
  state.traceSteps = buildTraceSteps(comp, state.activeSymbols);
  state.traceIndex = 0;

  let activeDef = state.mermaidCode;
  if (!comp) {
    el("diagramTitle").textContent = `${repo} [${tag}] — High-Level Architecture`;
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

  // Auto-populate detailed explanation right under "Functioning & Step-by-Step Trace" when a component or file is selected
  if (comp && !isUnavailableData(state.data)) {
    explainWithAi(false, { scrollTop: false });
  }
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

  // Do not pollute localStorage cache with failed/404 fallback lookups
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
    savedAt: entry.savedAt,
    nodes: Object.keys(entry.graph.nodes).length,
    edges: entry.graph.edges.length,
    notes: entry.graph.notes || {},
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
  else runAgentPrompt(`step:${step.title}`, step.title, step.prompt);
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

const NODE_SPECS = {
  discover: {
    title: "1. DISCOVER — Repository Walk & Layer Classification",
    inputs: ["Local path or GitHub URL + optional --ref", "GITHUB_TOKEN (optional for private repos)", "Skip list: target/, .git/, node_modules/"],
    steps: [
      "Resolve local directory or fetch recursive git tree",
      "Filter binary/oversized files (>200KB)",
      "Classify into controller, service, repository, entity-dto, config, test",
    ],
    outputs: ["Indexed file manifest", "Layer buckets for deterministic profiling"],
    mermaid: `flowchart LR
  Input[Repo Path / GitHub URL] --> Walk[Recursive Tree Walk]
  Walk --> Filter[Skip .git / target / node_modules]
  Filter --> Class[Classify Layers: Controller / Service / Repo / Config]
  Class --> Manifest[(File Manifest)]`,
  },
  profile: {
    title: "2. PROFILE — Deterministic AST / Metadata Extraction (No LLM)",
    inputs: ["File manifest from discover", "Maven pom.xml / Gradle build descriptors", "Java annotations (@RestController, @GetMapping, @Entity)"],
    steps: [
      "Parse Java/Spring Boot version & key dependencies",
      "Extract REST endpoints & HTTP verbs",
      "Build deterministic controller -> service -> repository call edges",
    ],
    outputs: ["Endpoint inventory", "Call-edge graph", "DB entity & repository map"],
    mermaid: `flowchart LR
  Manifest[(File Manifest)] --> Pom[Parse pom.xml / Java Version]
  Manifest --> Routes[Extract @RequestMapping / @GetMapping]
  Manifest --> Edges[Call Edges: Controller -> Service -> Repository]
  Edges --> DB[Entities & DB Access]`,
  },
  summarize: {
    title: "3. SUMMARIZE — Batched Gemini Digests & Hash Cache",
    inputs: ["Layer profiles & compact file digests", "SHA-256 file cache", "Hard batch & token caps"],
    steps: [
      "Check file hash cache; skip unchanged files",
      "Send signatures, annotations & javadoc in bounded batches",
      "Retry up to 2x on transient errors; record failures in gaps[]",
    ],
    outputs: ["Per-class & per-layer summaries", "Logged token usage", "gaps[] list"],
    mermaid: `flowchart LR
  Profile[Layer Profiles] --> Hash{Hash Cache Hit?}
  Hash -- Yes --> Reuse[Reuse Cached Summary]
  Hash -- No --> Batch[Compact Digest Batch]
  Batch --> Gemini[Gemini LLM Call]
  Gemini --> Retry{Success?}
  Retry -- No (<2) --> Batch
  Retry -- Fail --> Gaps[Record in gaps[]]`,
  },
  render: {
    title: "4. RENDER — Markdown & Mermaid Artifact Generation",
    inputs: ["Summaries from summarize node", "Endpoint & call-edge graph", "--out docs & --refresh flags"],
    steps: [
      "Write OVERVIEW.md (purpose, tech stack, run guide)",
      "Write ARCHITECTURE.md + FLOWS.md (Mermaid sequence diagrams)",
      "Write CODE_EXPLAINED.md & GLOSSARY.md under docs/<repo>/",
    ],
    outputs: ["OVERVIEW.md", "ARCHITECTURE.md", "FLOWS.md", "CODE_EXPLAINED.md", "GLOSSARY.md"],
    mermaid: `flowchart LR
  Sum[Summaries & Edges] --> Ov[OVERVIEW.md]
  Sum --> Ar[ARCHITECTURE.md + Component Graph]
  Sum --> Fl[FLOWS.md + sequenceDiagram]
  Sum --> Co[CODE_EXPLAINED.md]
  Sum --> Gl[GLOSSARY.md]`,
  },
  verify: {
    title: "5. VERIFY — Grounding & Syntax Verification Gate",
    inputs: ["Rendered Markdown & Mermaid blocks", "Repository symbol & file index"],
    steps: [
      "Verify every referenced class/method exists in indexed repo",
      "Validate Mermaid diagram syntax & edge labels",
      "Flag unsupported claims and emit verification report",
    ],
    outputs: ["verification_status (passed / warning / failed)", "Unsupported claim & gap report"],
    mermaid: `flowchart LR
  Docs[Rendered Docs] --> Sym[Symbol Cross-Check]
  Docs --> Mmd[Mermaid Syntax Check]
  Sym --> Gate{All Grounded?}
  Mmd --> Gate
  Gate -- Yes --> Pass[verification_status: passed]
  Gate -- No --> Warn[Flag Claims & Gaps]`,
  },
};

const state = {
  data: null,
  selectedComponent: null,
  activeTab: "overview",
  activeNode: null, // null = main page; string = deep flow page
  focusMode: "default",
  shrunk: { left: false, center: false, right: false },
  history: [{ view: "main", tab: "overview", node: null, component: null }],
  historyIndex: 0,
};

const el = (id) => document.getElementById(id);

function isOnMainPage() {
  return state.activeNode === null && state.activeTab === "overview";
}

function syncNavButtons() {
  const showNav = !isOnMainPage();
  el("backBtn").style.display = showNav ? "inline-flex" : "none";
  el("homeBtn").style.display = showNav ? "inline-flex" : "none";
  el("backBtn").disabled = state.historyIndex <= 0;
}

function pushRoute(route) {
  const prev = state.history[state.historyIndex];
  if (prev && JSON.stringify(prev) === JSON.stringify(route)) return;
  state.history = state.history.slice(0, state.historyIndex + 1);
  state.history.push(route);
  state.historyIndex = state.history.length - 1;
  syncNavButtons();
}

function applyPanels() {
  const grid = el("blueprintGrid");
  grid.classList.remove("left-focus", "center-focus", "right-focus");
  if (state.focusMode !== "default") grid.classList.add(state.focusMode);

  for (const key of ["left", "center", "right"]) {
    el(`${key}Panel`).classList.toggle("shrunk", state.shrunk[key]);
    el(`${key}ShrinkBtn`).textContent = state.shrunk[key] ? "Open" : "Shrink";
  }
  el("leftExpandBtn").textContent = state.focusMode === "left-focus" ? "Restore" : "Expand";
  el("centerExpandBtn").textContent = state.focusMode === "center-focus" ? "Restore" : "Expand";
  el("rightExpandBtn").textContent = state.focusMode === "right-focus" ? "Restore" : "Expand";
}

function setNodeStatuses(label, dryRun = false) {
  const nodes = ["discover", "profile", "summarize", "render", "verify"];
  nodes.forEach((n, i) => {
    const nodeEl = el(`st-${n}`);
    if (!nodeEl) return;
    nodeEl.textContent = dryRun && i >= 2 ? "Skipped (dry-run)" : label;
  });
}

function syncActiveTabUI() {
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === state.activeTab));
  document.querySelectorAll(".doc-card").forEach((c) => c.classList.toggle("active", c.dataset.tab === state.activeTab));
  document.querySelectorAll(".node-box").forEach((n) => n.classList.toggle("active", n.dataset.node === state.activeNode));
}

async function renderMermaidInto(containerId, definition) {
  const box = el(containerId);
  if (!box) return;
  box.removeAttribute("data-processed");
  box.textContent = definition;
  if (window.__mermaid) {
    try {
      const { svg } = await window.__mermaid.render(`${containerId}-${Date.now()}`, definition);
      box.innerHTML = svg;
    } catch {
      box.textContent = definition;
    }
  }
}

function buildFullFlowMermaid(data) {
  const comps = data?.components || [];
  const compNodes = comps.slice(0, 4).map((c, i) => {
    const safe = String(c.name || `Layer ${i + 1}`).replace(/["\[\]]/g, "");
    return `  L${i}["${safe}"]`;
  });
  const edges = [];
  for (let i = 0; i < compNodes.length - 1; i++) edges.push(`  L${i} --> L${i + 1}`);
  return [
    "flowchart LR",
    '  SRC["Input Source<br/>Local / GitHub"] --> D["1. DISCOVER<br/>Walk & Classify"]',
    '  D --> P["2. PROFILE<br/>pom.xml & Call Edges"]',
    '  P --> S["3. SUMMARIZE<br/>Gemini Batches"]',
    '  S --> R["4. RENDER<br/>5 Markdown Docs"]',
    '  R --> V["5. VERIFY<br/>Grounding Gate"]',
    ...compNodes,
    ...edges,
    ...(compNodes.length ? ["  V --> L0"] : []),
  ].join("\n");
}

async function renderDeepNodeView() {
  const view = el("deepNodeView");
  if (!state.activeNode || !NODE_SPECS[state.activeNode]) {
    view.classList.remove("open");
    return;
  }
  const spec = NODE_SPECS[state.activeNode];
  view.classList.add("open");
  el("deepNodeBadge").textContent = `NODE: ${state.activeNode.toUpperCase()}`;
  el("deepNodeTitle").textContent = spec.title;

  const matchedFiles = (state.data?.components || [])
    .flatMap((c) => c.files || [])
    .slice(0, 6);

  el("deepInputs").innerHTML = spec.inputs.map((x) => `<li>${x}</li>`).join("");
  el("deepSteps").innerHTML = spec.steps.map((x) => `<li>${x}</li>`).join("");
  el("deepOutputs").innerHTML = [
    ...spec.outputs.map((x) => `<li>${x}</li>`),
    ...(matchedFiles.length ? [`<li>Files: <code>${matchedFiles.join(", ")}</code></li>`] : []),
  ].join("");

  await renderMermaidInto("deepMermaidDiagram", spec.mermaid);
}

async function renderDiagramAndDoc() {
  syncActiveTabUI();
  syncNavButtons();
  await renderDeepNodeView();

  const data = state.data || {};
  const def =
    state.activeTab === "flows"
      ? [
          "sequenceDiagram",
          "  participant Client",
          "  participant Controller",
          "  participant Service",
          "  participant Repository",
          "  Client->>Controller: HTTP Request",
          "  Controller->>Service: Delegate",
          "  Service->>Repository: Query / Persist",
          "  Repository-->>Client: Response",
        ].join("\n")
      : buildFullFlowMermaid(data);
  await renderMermaidInto("mermaidDiagram", def);

  const comps = data.components || [];
  const gaps = data.gaps || [];
  const steps = data.walkthrough || [];
  const tabMap = {
    overview: `${data.repo || "Repository"}\n\n${data.overview || ""}\n\nWalkthrough:\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}`,
    architecture: `ARCHITECTURE.md\n\nComponents: ${comps.map((c) => c.name).join(", ") || "none"}`,
    flows: `FLOWS.md\n\nSequence flow across controller, service, and repository layers.`,
    code: `CODE_EXPLAINED.md\n\n${comps.map((c) => `- ${c.name}: ${c.summary || ""}`).join("\n") || "No components."}`,
    glossary: `GLOSSARY.md\n\n- discover: repo walk & classification\n- profile: deterministic pom.xml & edges\n- summarize: batched Gemini + hash cache\n- verify: grounding & Mermaid checks`,
    verify: `Verify & Gaps\n\nStatus: ${data.verification_status || "checked"}\nGaps: ${gaps.length ? gaps.join("; ") : "none"}`,
  };
  el("docViewer").textContent = tabMap[state.activeTab] || tabMap.overview;
}

function renderComponents(components) {
  const list = el("componentsList");
  list.innerHTML = "";
  const layer = el("layerSelect").value;
  const items = layer
    ? components.filter((c) => JSON.stringify(c).toLowerCase().includes(layer))
    : components;
  if (!items.length) {
    list.innerHTML = `<div class="kv">No components for this filter.</div>`;
    return;
  }
  items.forEach((c, i) => {
    const div = document.createElement("div");
    div.className = "doc-card" + (state.selectedComponent?.name === c.name ? " active" : "");
    div.innerHTML = `<div class="doc-name">${c.name || `Component ${i + 1}`}</div><div class="doc-desc">${c.summary || ""}</div>`;
    div.addEventListener("click", () => {
      state.selectedComponent = c;
      renderComponents(components);
    });
    list.appendChild(div);
  });
}

async function runExplain(dryRun = false) {
  const repo = el("repoInput").value.trim();
  const ref = el("refInput").value.trim();
  if (!repo) return;
  el("heroRepo").textContent = repo;
  el("statusLine").textContent = `Status: ${dryRun ? "Dry-running..." : "Analyzing..."}`;
  setNodeStatuses("Running...", dryRun);
  try {
    const res = await fetch("/api/explain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo, ref: ref || undefined, dry_run: dryRun }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.data = data;
    state.selectedComponent = (data.components && data.components[0]) || null;
    el("statusLine").textContent = `Status: ${dryRun ? "Dry-Run Complete" : "Completed"}`;
    el("tokenLine").textContent = `Tokens: ${data.estimated_tokens ?? "logged"}`;
    el("verifyLine").textContent = `Verify: ${data.verification_status || "passed"}`;
    setNodeStatuses("Done", dryRun);
    renderComponents(data.components || []);
    await renderDiagramAndDoc();
  } catch (err) {
    el("statusLine").textContent = `Status: Error (${err.message})`;
    setNodeStatuses("Check logs", dryRun);
  }
}

async function runAiAction(mode) {
  const repo = el("repoInput").value.trim();
  if (!repo) return;
  const target = state.activeNode
    ? `${state.activeNode} stage`
    : state.selectedComponent?.name || "entire project";
  const drawer = el("aiDrawer");
  drawer.classList.add("open");
  drawer.textContent = mode === "summary" ? `Summarizing ${repo}...` : `Explaining ${target} with AI...`;
  try {
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repo,
        component: state.activeNode || state.selectedComponent?.name || null,
        question:
          mode === "summary"
            ? `Give a concise executive summary of ${repo}, its layers, modules, and risks.`
            : `Explain ${target} in ${repo}: responsibilities, data flow, dependencies, and edge cases.`,
      }),
    });
    const data = await res.json();
    drawer.textContent = data.answer || JSON.stringify(data, null, 2);
  } catch (err) {
    drawer.textContent = `Error: ${err.message}`;
  }
}

async function askQuestion() {
  const question = el("questionInput").value.trim();
  if (!question) return;
  el("answerBox").textContent = "Querying agent...";
  try {
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repo: el("repoInput").value.trim(),
        component: state.activeNode || state.selectedComponent?.name || null,
        question,
      }),
    });
    const data = await res.json();
    el("answerBox").textContent = data.answer || JSON.stringify(data, null, 2);
  } catch (err) {
    el("answerBox").textContent = `Error: ${err.message}`;
  }
}

async function goMainPage() {
  state.activeNode = null;
  state.activeTab = "overview";
  pushRoute({ view: "main", tab: "overview", node: null, component: state.selectedComponent?.name || null });
  await renderDiagramAndDoc();
}

document.querySelectorAll(".node-box").forEach((btn) => {
  btn.addEventListener("click", async () => {
    state.activeNode = btn.dataset.node;
    pushRoute({ view: "node", tab: state.activeTab, node: state.activeNode, component: state.selectedComponent?.name || null });
    await renderDiagramAndDoc();
  });
});

document.querySelectorAll(".tab, .doc-card").forEach((item) => {
  item.addEventListener("click", async () => {
    state.activeTab = item.dataset.tab;
    pushRoute({ view: state.activeNode ? "node" : "main", tab: state.activeTab, node: state.activeNode, component: state.selectedComponent?.name || null });
    await renderDiagramAndDoc();
  });
});

el("backBtn").addEventListener("click", async () => {
  if (state.historyIndex <= 0) return;
  state.historyIndex -= 1;
  const prev = state.history[state.historyIndex];
  state.activeNode = prev.node || null;
  state.activeTab = prev.tab || "overview";
  await renderDiagramAndDoc();
});

el("homeBtn").addEventListener("click", goMainPage);
el("deepBackBtn").addEventListener("click", goMainPage);
el("deepAskAiBtn").addEventListener("click", () => runAiAction("explain"));

for (const panel of ["left", "center", "right"]) {
  el(`${panel}ExpandBtn`).addEventListener("click", () => {
    state.shrunk[panel] = false;
    const mode = `${panel}-focus`;
    state.focusMode = state.focusMode === mode ? "default" : mode;
    applyPanels();
  });
  el(`${panel}ShrinkBtn`).addEventListener("click", () => {
    state.shrunk[panel] = !state.shrunk[panel];
    applyPanels();
  });
}

el("resetPanelsBtn").addEventListener("click", () => {
  state.focusMode = "default";
  state.shrunk = { left: false, center: false, right: false };
  applyPanels();
});

el("explainBtn").addEventListener("click", () => runExplain(false));
el("dryRunBtn").addEventListener("click", () => runExplain(true));
el("explainAiBtn").addEventListener("click", () => runAiAction("explain"));
el("summaryBtn").addEventListener("click", () => runAiAction("summary"));
el("layerSelect").addEventListener("change", () => {
  if (state.data) renderComponents(state.data.components || []);
});
el("askBtn").addEventListener("click", askQuestion);

applyPanels();
syncNavButtons();
runExplain(false);

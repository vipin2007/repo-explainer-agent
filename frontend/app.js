const state = {
  data: null,
  selectedComponent: null,
  activeTab: "overview",
  focusMode: "default", // default | left-focus | center-focus | right-focus
  shrunk: { left: false, center: false, right: false },
  history: [],
  historyIndex: -1,
};

const el = (id) => document.getElementById(id);

function syncBackButton() {
  el("backBtn").disabled = state.historyIndex <= 0;
}

function recordHistory(entry) {
  const prev = state.history[state.historyIndex];
  const snap = JSON.stringify(entry);
  if (prev && JSON.stringify(prev) === snap) return;
  state.history = state.history.slice(0, state.historyIndex + 1);
  state.history.push(entry);
  state.historyIndex = state.history.length - 1;
  syncBackButton();
}

function applyPanels() {
  const grid = el("blueprintGrid");
  grid.classList.remove("left-focus", "center-focus", "right-focus");
  if (state.focusMode !== "default") grid.classList.add(state.focusMode);

  for (const key of ["left", "center", "right"]) {
    const panel = el(`${key}Panel`);
    panel.classList.toggle("shrunk", state.shrunk[key]);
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
  document.querySelectorAll(".node-box").forEach((n) => n.classList.toggle("active", n.dataset.tab === state.activeTab));
}

function buildMermaid(data) {
  if (state.activeTab === "flows") {
    return [
      "sequenceDiagram",
      "  participant Client",
      "  participant Controller",
      "  participant Service",
      "  participant Repository",
      "  Client->>Controller: Request",
      "  Controller->>Service: Delegate",
      "  Service->>Repository: Query",
      "  Repository-->>Client: Response",
    ].join("\n");
  }
  const comps = data?.components || [];
  if (!comps.length) {
    return `flowchart LR
  D[1. DISCOVER] --> P[2. PROFILE]
  P --> S[3. SUMMARIZE]
  S --> R[4. RENDER]
  R --> V[5. VERIFY]`;
  }
  const lines = ["flowchart LR"];
  comps.forEach((c, i) => {
    const label = String(c.name || `Comp ${i + 1}`).replace(/["\[\]]/g, "");
    lines.push(`  N${i}["${label}"]`);
    if (i > 0) lines.push(`  N${i - 1} --> N${i}`);
  });
  return lines.join("\n");
}

async function renderDiagramAndDoc() {
  syncActiveTabUI();
  const data = state.data || {};
  const box = el("mermaidDiagram");
  const def = buildMermaid(data);
  box.removeAttribute("data-processed");
  box.textContent = def;
  if (window.__mermaid) {
    try {
      const { svg } = await window.__mermaid.render(`mmd-${Date.now()}`, def);
      box.innerHTML = svg;
    } catch {
      box.textContent = def;
    }
  }

  const comps = data.components || [];
  const gaps = data.gaps || [];
  const steps = data.walkthrough || [];
  const tabMap = {
    overview: `${data.repo || "Repository"}\n\n${data.overview || ""}\n\nWalkthrough:\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}`,
    architecture: `ARCHITECTURE.md\n\nLayers profiled: controller / service / repository\nComponents: ${comps.map((c) => c.name).join(", ") || "none"}`,
    flows: `FLOWS.md\n\nEndpoint sequence flow across controller, service, and repository layers.`,
    code: `CODE_EXPLAINED.md\n\n${comps.map((c) => `- ${c.name}: ${c.summary || ""}`).join("\n") || "No components."}`,
    glossary: `GLOSSARY.md\n\n- discover: repo walk & layer classification\n- profile: deterministic pom.xml & call edges\n- summarize: batched LLM digests + hash cache\n- verify: grounding & Mermaid checks`,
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
      recordHistory({
        repo: el("repoInput").value.trim(),
        ref: el("refInput").value.trim(),
        tab: state.activeTab,
        component: c.name || null,
        data: state.data,
      });
    });
    list.appendChild(div);
  });
}

async function runExplain(dryRun = false, pushHistory = true) {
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
    if (pushHistory) {
      recordHistory({
        repo,
        ref,
        tab: state.activeTab,
        component: state.selectedComponent?.name || null,
        data,
      });
    }
  } catch (err) {
    el("statusLine").textContent = `Status: Error (${err.message})`;
    setNodeStatuses("Check logs", dryRun);
  }
}

async function runAiAction(mode) {
  const repo = el("repoInput").value.trim();
  if (!repo) return;
  const target = state.selectedComponent?.name || "entire project";
  const drawer = el("aiDrawer");
  drawer.classList.add("open");
  drawer.textContent = mode === "summary" ? `Summarizing ${repo}...` : `Explaining ${target} with AI...`;
  try {
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repo,
        component: mode === "summary" ? null : state.selectedComponent?.name || null,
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
        component: state.selectedComponent?.name || null,
        question,
      }),
    });
    const data = await res.json();
    el("answerBox").textContent = data.answer || JSON.stringify(data, null, 2);
  } catch (err) {
    el("answerBox").textContent = `Error: ${err.message}`;
  }
}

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

document.querySelectorAll("[data-tab]").forEach((node) => {
  node.addEventListener("click", async () => {
    state.activeTab = node.dataset.tab;
    await renderDiagramAndDoc();
    if (state.data) {
      recordHistory({
        repo: el("repoInput").value.trim(),
        ref: el("refInput").value.trim(),
        tab: state.activeTab,
        component: state.selectedComponent?.name || null,
        data: state.data,
      });
    }
  });
});

el("backBtn").addEventListener("click", async () => {
  if (state.historyIndex <= 0) return;
  state.historyIndex -= 1;
  const prev = state.history[state.historyIndex];
  el("repoInput").value = prev.repo || "";
  el("refInput").value = prev.ref || "";
  state.activeTab = prev.tab || "overview";
  state.data = prev.data || null;
  const comps = state.data?.components || [];
  state.selectedComponent = comps.find((c) => c.name === prev.component) || comps[0] || null;
  renderComponents(comps);
  await renderDiagramAndDoc();
  syncBackButton();
});

el("explainBtn").addEventListener("click", () => runExplain(false, true));
el("dryRunBtn").addEventListener("click", () => runExplain(true, true));
el("explainAiBtn").addEventListener("click", () => runAiAction("explain"));
el("summaryBtn").addEventListener("click", () => runAiAction("summary"));
el("layerSelect").addEventListener("change", () => {
  if (state.data) renderComponents(state.data.components || []);
});
el("askBtn").addEventListener("click", askQuestion);

applyPanels();
syncBackButton();
runExplain(false, true);

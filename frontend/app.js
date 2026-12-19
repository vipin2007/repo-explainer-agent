const state = {
  data: null,
  selectedFlowId: null,
  activeTab: "flow",
  activeNode: null, // null = main flow view; stage-0..stage-4 = deep flow view
  flowStages: [],
  focusMode: "default",
  shrunk: { left: false, center: false, right: false },
  history: [{ tab: "flow", node: null, flowId: null }],
  historyIndex: 0,
};

const el = (id) => document.getElementById(id);

function isOnMainPage() {
  return state.activeNode === null && state.activeTab === "flow";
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

function detectStack(components) {
  const allFiles = components.flatMap((c) => c.files || []).map((f) => f.toLowerCase());
  const tags = new Set();
  if (allFiles.some((f) => f.endsWith(".java") || f.endsWith("pom.xml") || f.endsWith("build.gradle"))) tags.add("Java / Spring Boot");
  if (allFiles.some((f) => f.endsWith(".tsx") || f.endsWith(".jsx"))) tags.add("React / UI");
  if (allFiles.some((f) => f.endsWith("package.json") || f.endsWith(".ts") || f.endsWith(".js"))) tags.add("Node.js / TS");
  if (allFiles.some((f) => f.endsWith(".py") || f.endsWith("pyproject.toml"))) tags.add("Python / AI-Agent");
  return tags.size ? Array.from(tags).join(" · ") : "General Repo";
}

function sanitizeLabel(text, maxLen = 32) {
  return String(text || "")
    .replace(/["\[\]()]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function buildFlowStages(data) {
  const comps = data?.components || [];
  const repo = data?.repo || "selected-project";
  const allFiles = comps.flatMap((c) => c.files || []);

  const buckets = [
    { id: "stage-0", label: "Entrypoints", subtitle: "CLI / Routes / UI", files: [], roles: [] },
    { id: "stage-1", label: "Orchestration", subtitle: "Controllers / Graphs", files: [], roles: [] },
    { id: "stage-2", label: "Domain Logic", subtitle: "Services / Agents", files: [], roles: [] },
    { id: "stage-3", label: "Data & I/O", subtitle: "Repos / APIs / DB", files: [], roles: [] },
    { id: "stage-4", label: "Tests & Build", subtitle: "Specs / Config / Ops", files: [], roles: [] },
  ];

  for (const c of comps) {
    const key = `${c.name} ${c.kind || ""}`.toLowerCase();
    const files = c.files || [];
    let targetIdx = 2;
    if (/(api|route|ui|web|frontend|cli|app|entry)/.test(key)) targetIdx = 0;
    else if (/(controller|handler|graph|agent|orchestrat|middleware)/.test(key)) targetIdx = 1;
    else if (/(service|domain|core|model|engine|logic)/.test(key)) targetIdx = 2;
    else if (/(repo|repository|db|store|loader|client|sql|entity|dto)/.test(key)) targetIdx = 3;
    else if (/(test|spec|build|config|yml|yaml|docker|ci)/.test(key)) targetIdx = 4;
    buckets[targetIdx].files.push(...files);
    buckets[targetIdx].roles.push(c.name);
  }

  // Fallback distribution if a repo only has generic groups
  if (allFiles.length && buckets.every((b) => b.files.length === 0)) {
    const chunk = Math.max(1, Math.ceil(allFiles.length / 5));
    buckets.forEach((b, i) => {
      b.files = allFiles.slice(i * chunk, (i + 1) * chunk);
    });
  }

  return buckets.map((b, i) => {
    const prev = i > 0 ? buckets[i - 1] : null;
    const next = i < buckets.length - 1 ? buckets[i + 1] : null;
    const fileNodes = b.files.slice(0, 4).map((fp, j) => {
      const shortFp = sanitizeLabel(fp.split("/").slice(-2).join("/"), 28);
      return `  CURR --> F${j}["${shortFp}"]`;
    });
    const mermaidLines = [
      "flowchart LR",
      ...(prev ? [`  PREV["${i}. ${sanitizeLabel(prev.label, 22)}"] --> CURR["${i + 1}. ${sanitizeLabel(b.label, 22)}"]`] : [`  SRC["${sanitizeLabel(repo, 24)}"] --> CURR["${i + 1}. ${sanitizeLabel(b.label, 22)}"]`]),
      ...fileNodes,
      ...(next ? [`  CURR --> NEXT["${i + 2}. ${sanitizeLabel(next.label, 22)}"]`] : []),
    ];
    return {
      ...b,
      index: i,
      title: `${i + 1}. ${b.label}`,
      summary: b.roles.length ? `${b.roles.join(", ")} (${b.files.length} files)` : `${b.subtitle} (${b.files.length} files)`,
      prevId: prev ? prev.id : null,
      nextId: next ? next.id : null,
      mermaid: mermaidLines.join("\n"),
    };
  });
}

function hydrateProjectChrome(data) {
  const repo = data?.repo || el("repoInput").value.trim() || "Target Project";
  const comps = data?.components || [];
  const allFiles = comps.flatMap((c) => c.files || []);
  const stages = buildFlowStages(data);
  state.flowStages = stages;
  if (!state.selectedFlowId && stages.length) state.selectedFlowId = stages[0].id;

  const stack = detectStack(comps);
  const shortRepo = repo.split("/").pop() || repo;
  el("heroTitle").textContent = `${shortRepo} — Code Flow`;
  el("heroSubtitle").textContent = `${repo} · ${stack} · ${allFiles.length} files · Click any flow node to deep-dive & traverse edges`;
  el("heroRepo").textContent = repo;
  el("stackLabel").textContent = stack;
  el("sourceLabel").textContent = data?.source || "selected target";

  el("detectedLayersList").innerHTML = comps.length
    ? comps.slice(0, 7).map((c) => `<li><strong>${c.name}</strong>: ${(c.files || []).length} file(s)</li>`).join("")
    : "<li>No files detected yet</li>";

  el("projectPurposeText").textContent = data?.overview || `Inspecting ${repo}.`;
  const entryCandidates = allFiles
    .filter((f) => /(main|app|server|index|cli|pom\.xml|package\.json|pyproject\.toml)/i.test(f))
    .slice(0, 5);
  el("entrypointsText").textContent = entryCandidates.length
    ? entryCandidates.join(", ")
    : `${allFiles.length} files mapped across 5 flow stages`;

  const ref = el("refInput").value.trim();
  el("cliSnippet").textContent = `python -m explainer --repo ${repo}${ref ? ` --ref ${ref}` : ""}`;

  stages.forEach((st, idx) => {
    const subEl = el(`n-sub-${idx}`);
    const listEl = el(`n-list-${idx}`);
    const btn = document.querySelector(`.node-box[data-node="${st.id}"]`);
    if (btn) {
      const numEl = btn.querySelector(".node-num");
      if (numEl) numEl.textContent = idx < 4 ? `${idx + 1}. ${st.label.toUpperCase()} →` : `${idx + 1}. ${st.label.toUpperCase()}`;
    }
    if (subEl) subEl.textContent = `${st.files.length} file(s) · ${st.subtitle}`;
    if (listEl) {
      const names = st.files.slice(0, 2).map((f) => f.split("/").pop());
      listEl.innerHTML = names.length ? names.map((n) => `<li><code>${n}</code></li>`).join("") : `<li>${st.subtitle}</li>`;
    }
  });

  const gaps = data?.gaps || [];
  el("gapsSummaryList").innerHTML = gaps.length
    ? gaps.map((g) => `<li>Gap: ${g}</li>`).join("")
    : "<li>No gaps or ungrounded references reported for this project.</li>";
  el("runSummaryList").innerHTML = [
    `<li>Engine: <code>${data?.engine || "5-node"}</code> · Verification: <code>${data?.verification_status || "checked"}</code></li>`,
    `<li>Stages: ${stages.map((s) => `${s.label} (${s.files.length})`).join(" → ")}</li>`,
  ].join("");
}

function setNodeStatuses(label, dryRun = false) {
  for (let i = 0; i < 5; i++) {
    const nodeEl = el(`st-${i}`);
    if (!nodeEl) continue;
    nodeEl.textContent = dryRun && i >= 2 ? "Skipped (dry-run)" : label;
  }
}

function syncActiveUI() {
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === state.activeTab));
  document.querySelectorAll(".node-box").forEach((n) => n.classList.toggle("active", n.dataset.node === (state.activeNode || state.selectedFlowId)));
  document.querySelectorAll(".flow-node-card").forEach((c) => c.classList.toggle("active", c.dataset.flowId === (state.activeNode || state.selectedFlowId)));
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

function buildGeneralFlowMermaid(data) {
  const repo = sanitizeLabel(data?.repo || "Project", 24);
  const stages = state.flowStages.length ? state.flowStages : buildFlowStages(data);
  const lines = ["flowchart LR", `  SRC["${repo}"]`];
  stages.forEach((st, i) => {
    const id = `S${i}`;
    lines.push(`  ${id}["${i + 1}. ${sanitizeLabel(st.label, 18)}<br/>${st.files.length} files"]`);
    lines.push(i === 0 ? `  SRC --> ${id}` : `  S${i - 1} --> ${id}`);
  });
  return lines.join("\n");
}

function renderConnectedStrip(stage) {
  const strip = el("connectedFlowsStrip");
  const prev = stage.prevId ? state.flowStages.find((s) => s.id === stage.prevId) : null;
  const next = stage.nextId ? state.flowStages.find((s) => s.id === stage.nextId) : null;
  const parts = [];
  if (prev) parts.push(`<button class="conn-btn upstream" data-jump="${prev.id}" type="button">↑ Upstream: ${prev.title}</button>`);
  parts.push(`<span class="kv"><strong>Active Flow:</strong> ${stage.title}</span>`);
  if (next) parts.push(`<button class="conn-btn downstream" data-jump="${next.id}" type="button">↓ Downstream: ${next.title}</button>`);
  strip.innerHTML = parts.join("");

  strip.querySelectorAll("[data-jump]").forEach((btn) => {
    btn.addEventListener("click", () => openDeepFlow(btn.dataset.jump));
  });
}

async function renderDeepFlowView() {
  const view = el("deepNodeView");
  const stage = state.flowStages.find((s) => s.id === state.activeNode);
  if (!stage) {
    view.classList.remove("open");
    return;
  }
  view.classList.add("open");
  el("deepNodeBadge").textContent = `FLOW ${stage.index + 1} OF ${state.flowStages.length}`;
  el("deepNodeTitle").textContent = `${stage.title} — ${state.data?.repo || ""}`;
  el("prevStageBtn").disabled = !stage.prevId;
  el("nextStageBtn").disabled = !stage.nextId;

  renderConnectedStrip(stage);

  el("deepInputs").innerHTML = stage.files.length
    ? stage.files.slice(0, 10).map((f) => `<li><code>${f}</code></li>`).join("")
    : "<li>No direct files mapped to this flow stage</li>";

  const steps = (state.data?.walkthrough || []).slice(0, 4);
  el("deepSteps").innerHTML = [
    `<li>Stage role: ${stage.subtitle}</li>`,
    ...(steps.length ? steps.map((s) => `<li>${s}</li>`) : [`<li>Trace calls entering and leaving ${stage.label}</li>`]),
  ].join("");

  const gaps = state.data?.gaps || [];
  el("deepOutputs").innerHTML = [
    `<li>Matched groups: ${stage.roles.join(", ") || "general files"}</li>`,
    `<li>Upstream: ${stage.prevId ? state.flowStages[stage.index - 1]?.title : "Repository Entry"}</li>`,
    `<li>Downstream: ${stage.nextId ? state.flowStages[stage.index + 1]?.title : "End of Flow"}</li>`,
    `<li>Gaps: ${gaps.length ? gaps.join("; ") : "none"}</li>`,
  ].join("");

  await renderMermaidInto("deepMermaidDiagram", stage.mermaid);
}

async function renderDiagramAndDoc() {
  syncActiveUI();
  syncNavButtons();
  await renderDeepFlowView();

  const data = state.data || {};
  const stages = state.flowStages.length ? state.flowStages : buildFlowStages(data);
  const comps = data.components || [];
  const gaps = data.gaps || [];

  let def = buildGeneralFlowMermaid(data);
  let text = `${data.repo || "Repository"}\n\n${data.overview || ""}\n\nFlow Stages:\n${stages.map((s) => `- ${s.title}: ${s.summary}`).join("\n")}`;

  if (state.activeTab === "sequence") {
    def = [
      "sequenceDiagram",
      "  participant Caller",
      ...stages.slice(0, 4).map((s, i) => `  participant S${i} as ${sanitizeLabel(s.label, 18).replace(/\s+/g, "_")}`),
      "  Caller->>S0: Entry / Request",
      "  S0->>S1: Route & Guard",
      "  S1->>S2: Execute Logic",
      "  S2->>S3: Read / Persist",
      "  S3-->>Caller: Result",
    ].join("\n");
    text = `Sequence Flow (${data.repo || ""})\n\nEnd-to-end execution sequence across ${stages.length} stages.`;
  } else if (state.activeTab === "structure") {
    text = `Folder & Layer Structure (${data.repo || ""})\n\n${comps.map((c) => `[${c.name}] (${(c.files || []).length})\n  ${(c.files || []).slice(0, 8).join("\n  ")}`).join("\n\n") || "No modules."}`;
  } else if (state.activeTab === "modules") {
    text = `Module Breakdown (${data.repo || ""})\n\n${comps.map((c) => `- ${c.name}: ${c.summary || ""}`).join("\n") || "No modules."}`;
  } else if (state.activeTab === "verify") {
    text = `Gaps & Checks (${data.repo || ""})\n\nStatus: ${data.verification_status || "checked"}\nGaps: ${gaps.length ? gaps.join("; ") : "none"}`;
  }

  await renderMermaidInto("mermaidDiagram", def);
  el("docViewer").textContent = text;
}

function renderFlowNodeList() {
  const list = el("componentsList");
  list.innerHTML = "";
  const layer = el("layerSelect").value.trim().toLowerCase();
  const stages = state.flowStages.filter((s) => {
    if (!layer) return true;
    const hay = `${s.label} ${s.roles.join(" ")} ${s.files.join(" ")}`.toLowerCase();
    return hay.includes(layer);
  });

  const items = stages.length ? stages : state.flowStages;
  items.forEach((st) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.flowId = st.id;
    const activeId = state.activeNode || state.selectedFlowId;
    btn.className = "flow-node-card" + (activeId === st.id ? " active" : "");
    const edges = [
      st.prevId ? `← ${state.flowStages[st.index - 1]?.label}` : "← Entry",
      st.nextId ? `${state.flowStages[st.index + 1]?.label} →` : "Exit →",
    ].join("  |  ");
    btn.innerHTML = `
      <div class="flow-node-title">${st.title}</div>
      <div class="flow-node-meta">${st.files.length} file(s) · ${st.subtitle}</div>
      <div class="flow-node-edges">${edges}</div>
    `;
    btn.addEventListener("click", () => openDeepFlow(st.id));
    list.appendChild(btn);
  });
}

async function openDeepFlow(stageId) {
  state.activeNode = stageId;
  state.selectedFlowId = stageId;
  pushRoute({ tab: state.activeTab, node: stageId, flowId: stageId });
  renderFlowNodeList();
  await renderDiagramAndDoc();
}

async function goMainFlow() {
  state.activeNode = null;
  state.activeTab = "flow";
  pushRoute({ tab: "flow", node: null, flowId: state.selectedFlowId });
  renderFlowNodeList();
  await renderDiagramAndDoc();
}

async function runExplain(dryRun = false) {
  const repo = el("repoInput").value.trim();
  const ref = el("refInput").value.trim();
  const layer = el("layerSelect").value.trim() || undefined;
  if (!repo) return;
  el("heroRepo").textContent = repo;
  el("statusLine").textContent = `Status: ${dryRun ? "Dry-running..." : "Analyzing..."}`;
  setNodeStatuses("Running...", dryRun);
  try {
    const res = await fetch("/api/explain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo, ref: ref || undefined, layer, dry_run: dryRun }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.data = data;
    el("statusLine").textContent = `Status: ${dryRun ? "Dry-Run Complete" : "Completed"}`;
    el("tokenLine").textContent = `Tokens: ${data.estimated_tokens ?? "logged"}`;
    el("verifyLine").textContent = `Verify: ${data.verification_status || "passed"}`;
    setNodeStatuses("Done", dryRun);
    hydrateProjectChrome(data);
    renderFlowNodeList();
    await renderDiagramAndDoc();
  } catch (err) {
    el("statusLine").textContent = `Status: Error (${err.message})`;
    setNodeStatuses("Check logs", dryRun);
  }
}

async function runAiAction(mode) {
  const repo = el("repoInput").value.trim();
  if (!repo) return;
  const activeStage = state.flowStages.find((s) => s.id === (state.activeNode || state.selectedFlowId));
  const target = activeStage?.title || repo;
  const drawer = el("aiDrawer");
  drawer.classList.add("open");
  drawer.textContent = mode === "summary" ? `Summarizing ${repo}...` : `Explaining ${target} flow with AI...`;
  try {
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repo,
        component: mode === "summary" ? null : activeStage?.label || null,
        question:
          mode === "summary"
            ? `Give a concise executive summary of ${repo}, its stack, code flow stages, entrypoints, and risks.`
            : `Explain the ${target} flow in ${repo}, its connected upstream/downstream stages, files, and edge cases.`,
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
  const activeStage = state.flowStages.find((s) => s.id === (state.activeNode || state.selectedFlowId));
  el("answerBox").textContent = "Querying agent...";
  try {
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repo: el("repoInput").value.trim(),
        component: activeStage?.label || null,
        question,
      }),
    });
    const data = await res.json();
    el("answerBox").textContent = data.answer || JSON.stringify(data, null, 2);
  } catch (err) {
    el("answerBox").textContent = `Error: ${err.message}`;
  }
}

document.querySelectorAll(".node-box").forEach((btn) => {
  btn.addEventListener("click", () => openDeepFlow(btn.dataset.node));
});

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", async () => {
    state.activeTab = tab.dataset.tab;
    pushRoute({ tab: state.activeTab, node: state.activeNode, flowId: state.selectedFlowId });
    await renderDiagramAndDoc();
  });
});

el("prevStageBtn").addEventListener("click", () => {
  const cur = state.flowStages.find((s) => s.id === state.activeNode);
  if (cur?.prevId) openDeepFlow(cur.prevId);
});
el("nextStageBtn").addEventListener("click", () => {
  const cur = state.flowStages.find((s) => s.id === state.activeNode);
  if (cur?.nextId) openDeepFlow(cur.nextId);
});

el("backBtn").addEventListener("click", async () => {
  if (state.historyIndex <= 0) return;
  state.historyIndex -= 1;
  const prev = state.history[state.historyIndex];
  state.activeTab = prev.tab || "flow";
  state.activeNode = prev.node || null;
  state.selectedFlowId = prev.flowId || state.selectedFlowId;
  renderFlowNodeList();
  await renderDiagramAndDoc();
});

el("homeBtn").addEventListener("click", goMainFlow);
el("deepBackBtn").addEventListener("click", goMainFlow);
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
  if (state.data) renderFlowNodeList();
});
el("askBtn").addEventListener("click", askQuestion);

applyPanels();
syncNavButtons();
runExplain(false);

const state = {
  data: null,
  selectedComponent: null,
  activeTab: "overview",
  activeNode: null, // null = main page; index into flowBlocks = deep flow page
  flowBlocks: [],
  focusMode: "default",
  shrunk: { left: false, center: false, right: false },
  history: [{ tab: "overview", node: null, component: null }],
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

function detectStack(components) {
  const allFiles = components.flatMap((c) => c.files || []).map((f) => f.toLowerCase());
  const tags = new Set();
  if (allFiles.some((f) => f.endsWith(".java") || f.endsWith("pom.xml") || f.endsWith("build.gradle"))) tags.add("Java / Spring Boot");
  if (allFiles.some((f) => f.endsWith(".tsx") || f.endsWith(".jsx"))) tags.add("React / UI");
  if (allFiles.some((f) => f.endsWith("package.json") || f.endsWith(".ts") || f.endsWith(".js"))) tags.add("Node.js / TS");
  if (allFiles.some((f) => f.endsWith(".py") || f.endsWith("pyproject.toml"))) tags.add("Python / AI-Agent");
  return tags.size ? Array.from(tags).join(" · ") : "Polyglot / General Repo";
}

function buildFlowBlocksFromProject(data) {
  const comps = data?.components || [];
  const repo = data?.repo || "selected-project";
  const allFiles = comps.flatMap((c) => c.files || []);
  const stageLabels = [
    ["Entry & Files", "Repository scan"],
    ["Structure & Config", "Manifests & routing"],
    ["Core Logic", "Domain & agents"],
    ["Interfaces & I/O", "APIs, UI & data"],
    ["Verification & Gaps", "Checks & coverage"],
  ];

  const blocks = [];
  for (let i = 0; i < 5; i++) {
    const comp = comps[i];
    const [defaultTitle, defaultSub] = stageLabels[i];
    const name = comp ? comp.name : defaultTitle;
    const files = comp?.files || [];
    const summary = comp?.summary || `${defaultSub} for ${repo}`;
    const safeName = String(name).replace(/["\[\]]/g, "");
    const fileNodes = files.slice(0, 4).map((fp, j) => {
      const shortFp = fp.split("/").slice(-2).join("/").replace(/["\[\]]/g, "");
      return `  M${i} --> F${i}_${j}["${shortFp}"]`;
    });

    blocks.push({
      id: `block-${i}`,
      index: i,
      title: `${i + 1}. ${name}`,
      subtitle: summary,
      files,
      summary,
      mermaid: [
        "flowchart LR",
        `  SRC["${repo.replace(/["\[\]]/g, "")}"] --> M${i}["${safeName}"]`,
        ...(fileNodes.length ? fileNodes : [`  M${i} --> OUT["${summary.replace(/["\[\]]/g, "").slice(0, 42)}"]`]),
      ].join("\n"),
    });
  }

  // If project has >5 modules, attach remaining modules to the last block's metadata
  if (comps.length > 5) {
    const extraFiles = comps.slice(5).flatMap((c) => c.files || []);
    blocks[4].files = [...blocks[4].files, ...extraFiles];
  }
  return { blocks, allFiles };
}

function hydrateProjectChrome(data) {
  const repo = data?.repo || el("repoInput").value.trim() || "Target Project";
  const comps = data?.components || [];
  const { blocks, allFiles } = buildFlowBlocksFromProject(data);
  state.flowBlocks = blocks;

  const stack = detectStack(comps);
  const shortRepo = repo.split("/").pop() || repo;
  el("heroTitle").textContent = `${shortRepo} — Architecture`;
  el("heroSubtitle").textContent = `${repo} · ${stack} · ${allFiles.length} indexed files · ${comps.length} modules`;
  el("heroRepo").textContent = repo;
  el("stackLabel").textContent = stack;
  el("sourceLabel").textContent = data?.source || "selected target";

  el("detectedLayersList").innerHTML = comps.length
    ? comps.slice(0, 6).map((c) => `<li><strong>${c.name}</strong>: ${(c.files || []).length} file(s)</li>`).join("")
    : "<li>No modules detected yet</li>";

  el("projectPurposeText").textContent = data?.overview || `Inspecting ${repo}.`;
  const entryCandidates = allFiles
    .filter((f) => /(main|app|server|index|cli|pom\.xml|package\.json|pyproject\.toml)/i.test(f))
    .slice(0, 5);
  el("entrypointsText").textContent = entryCandidates.length
    ? entryCandidates.join(", ")
    : `${allFiles.length} files discovered across ${comps.length} groups`;

  const ref = el("refInput").value.trim();
  el("cliSnippet").textContent = `python -m explainer --repo ${repo}${ref ? ` --ref ${ref}` : ""}`;

  // Hydrate the 5 clickable flow boxes with the selected project's actual modules
  document.querySelectorAll(".node-box").forEach((btn, idx) => {
    const blk = blocks[idx];
    if (!blk) return;
    btn.dataset.node = blk.id;
    const numEl = btn.querySelector(".node-num");
    const subEl = btn.querySelector(".node-sub");
    const listEl = btn.querySelector(".node-bullets");
    if (numEl) numEl.textContent = idx < 4 ? `${idx + 1}. ${blk.title.replace(/^\d+\.\s*/, "")} →` : `${idx + 1}. ${blk.title.replace(/^\d+\.\s*/, "")}`;
    if (subEl) subEl.textContent = blk.summary;
    if (listEl) {
      const topFiles = (blk.files || []).slice(0, 2).map((f) => f.split("/").pop());
      listEl.innerHTML = topFiles.length
        ? topFiles.map((f) => `<li><code>${f}</code></li>`).join("")
        : `<li>${blk.files.length} file(s)</li>`;
    }
  });

  const gaps = data?.gaps || [];
  el("gapsSummaryList").innerHTML = gaps.length
    ? gaps.map((g) => `<li>Gap: ${g}</li>`).join("")
    : "<li>No ungrounded claims or gaps reported for this project.</li>";
  el("runSummaryList").innerHTML = [
    `<li>Engine: <code>${data?.engine || "5-node"}</code> · Verification: <code>${data?.verification_status || "checked"}</code></li>`,
    `<li>Walkthrough steps: ${(data?.walkthrough || []).length}</li>`,
  ].join("");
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

function buildSelectedProjectMermaid(data) {
  const repo = (data?.repo || "Project").replace(/["\[\]]/g, "");
  const comps = data?.components || [];
  if (!comps.length) {
    return `flowchart LR\n  P["${repo}"] --> F["Indexed Files"]`;
  }
  const lines = ["flowchart LR", `  ROOT["${repo}"]`];
  const slice = comps.slice(0, 6);
  slice.forEach((c, i) => {
    const id = `M${i}`;
    const label = `${String(c.name || `Module ${i + 1}`).replace(/["\[\]]/g, "")} (${(c.files || []).length})`;
    lines.push(`  ${id}["${label}"]`);
    lines.push(i === 0 ? `  ROOT --> ${id}` : `  M${i - 1} --> ${id}`);
  });
  return lines.join("\n");
}

async function renderDeepNodeView() {
  const view = el("deepNodeView");
  const blk = state.flowBlocks.find((b) => b.id === state.activeNode);
  if (!blk) {
    view.classList.remove("open");
    return;
  }
  view.classList.add("open");
  el("deepNodeBadge").textContent = `MODULE FLOW ${blk.index + 1} / ${state.flowBlocks.length}`;
  el("deepNodeTitle").textContent = `${blk.title} — ${state.data?.repo || ""}`;

  const files = blk.files || [];
  el("deepInputs").innerHTML = files.length
    ? files.slice(0, 8).map((f) => `<li><code>${f}</code></li>`).join("")
    : "<li>No direct files mapped in this bucket</li>";

  const walkthrough = state.data?.walkthrough || [];
  const stepLines = walkthrough.length
    ? walkthrough.slice(0, 4).map((s) => `<li>${s}</li>`)
    : [`<li>Inspect ${blk.summary}</li>`];
  el("deepSteps").innerHTML = stepLines.join("");

  const gaps = state.data?.gaps || [];
  el("deepOutputs").innerHTML = [
    `<li>Summary: ${blk.summary}</li>`,
    `<li>Total files in block: ${files.length}</li>`,
    `<li>Gaps: ${gaps.length ? gaps.join("; ") : "none"}</li>`,
  ].join("");

  await renderMermaidInto("deepMermaidDiagram", blk.mermaid);
}

async function renderDiagramAndDoc() {
  syncActiveTabUI();
  syncNavButtons();
  await renderDeepNodeView();

  const data = state.data || {};
  const comps = data.components || [];
  const def =
    state.activeTab === "flows"
      ? [
          "sequenceDiagram",
          "  participant Caller",
          ...(comps.slice(0, 3).map((c, i) => `  participant L${i} as ${String(c.name).replace(/[^a-zA-Z0-9_-]/g, "_")}`)),
          "  Caller->>L0: Entry Request",
          ...(comps.length > 1 ? ["  L0->>L1: Delegate / Transform"] : []),
          ...(comps.length > 2 ? ["  L1->>L2: Persist / Query"] : []),
        ].join("\n")
      : buildSelectedProjectMermaid(data);
  await renderMermaidInto("mermaidDiagram", def);

  const gaps = data.gaps || [];
  const steps = data.walkthrough || [];
  const tabMap = {
    overview: `${data.repo || "Repository"}\n\n${data.overview || ""}\n\nWalkthrough:\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}`,
    architecture: `ARCHITECTURE.md (${data.repo || ""})\n\n${comps.map((c) => `- ${c.name}: ${(c.files || []).join(", ")}`).join("\n") || "No modules."}`,
    flows: `FLOWS.md (${data.repo || ""})\n\nEnd-to-end execution flow across detected project modules.`,
    code: `CODE_EXPLAINED.md (${data.repo || ""})\n\n${comps.map((c) => `- ${c.name}: ${c.summary || ""}`).join("\n") || "No modules."}`,
    glossary: `GLOSSARY.md (${data.repo || ""})\n\n${comps.map((c) => `- ${c.name}: ${c.kind || "module"} (${(c.files || []).length} files)`).join("\n") || "No terms."}`,
    verify: `Verify & Gaps (${data.repo || ""})\n\nStatus: ${data.verification_status || "checked"}\nGaps: ${gaps.length ? gaps.join("; ") : "none"}`,
  };
  el("docViewer").textContent = tabMap[state.activeTab] || tabMap.overview;
}

function renderComponents(components) {
  const list = el("componentsList");
  list.innerHTML = "";
  const layer = el("layerSelect").value.trim().toLowerCase();
  const items = layer
    ? components.filter((c) => JSON.stringify(c).toLowerCase().includes(layer))
    : components;
  if (!items.length) {
    list.innerHTML = `<div class="kv">No modules match this filter.</div>`;
    return;
  }
  items.forEach((c, i) => {
    const div = document.createElement("div");
    div.className = "doc-card" + (state.selectedComponent?.name === c.name ? " active" : "");
    div.innerHTML = `<div class="doc-name">${c.name || `Module ${i + 1}`}</div><div class="doc-desc">${c.summary || ""}</div>`;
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
    state.selectedComponent = (data.components && data.components[0]) || null;
    el("statusLine").textContent = `Status: ${dryRun ? "Dry-Run Complete" : "Completed"}`;
    el("tokenLine").textContent = `Tokens: ${data.estimated_tokens ?? "logged"}`;
    el("verifyLine").textContent = `Verify: ${data.verification_status || "passed"}`;
    setNodeStatuses("Done", dryRun);
    hydrateProjectChrome(data);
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
  const blk = state.flowBlocks.find((b) => b.id === state.activeNode);
  const target = blk?.title || state.selectedComponent?.name || repo;
  const drawer = el("aiDrawer");
  drawer.classList.add("open");
  drawer.textContent = mode === "summary" ? `Summarizing ${repo}...` : `Explaining ${target} with AI...`;
  try {
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repo,
        component: mode === "summary" ? null : blk?.title || state.selectedComponent?.name || null,
        question:
          mode === "summary"
            ? `Give a concise executive summary of ${repo}, its stack, modules, entrypoints, and risks.`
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

async function goMainPage() {
  state.activeNode = null;
  state.activeTab = "overview";
  pushRoute({ tab: "overview", node: null, component: state.selectedComponent?.name || null });
  await renderDiagramAndDoc();
}

document.querySelectorAll(".node-box").forEach((btn) => {
  btn.addEventListener("click", async () => {
    state.activeNode = btn.dataset.node;
    pushRoute({ tab: state.activeTab, node: state.activeNode, component: state.selectedComponent?.name || null });
    await renderDiagramAndDoc();
  });
});

document.querySelectorAll(".tab, .doc-card").forEach((item) => {
  item.addEventListener("click", async () => {
    state.activeTab = item.dataset.tab;
    pushRoute({ tab: state.activeTab, node: state.activeNode, component: state.selectedComponent?.name || null });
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

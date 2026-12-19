const state = {
  data: null,
  stages: [],
  activeStageId: null, // null = main flow; string = dug-down flow
  layoutMode: "split", // split | left-full | right-full
  history: [{ stageId: null }],
  historyIndex: 0,
};

const el = (id) => document.getElementById(id);

function clean(text, max = 28) {
  return String(text || "")
    .replace(/["\[\]()]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function syncNav() {
  const inSubflow = state.activeStageId !== null;
  el("backBtn").style.display = inSubflow ? "inline-block" : "none";
  el("homeBtn").style.display = inSubflow ? "inline-block" : "none";
  el("backBtn").disabled = state.historyIndex <= 0;
}

function applyLayout() {
  const grid = el("layoutGrid");
  grid.classList.remove("left-full", "right-full");
  if (state.layoutMode === "left-full") grid.classList.add("left-full");
  if (state.layoutMode === "right-full") grid.classList.add("right-full");
}

function buildStages(data) {
  const comps = data?.components || [];
  const repo = data?.repo || "project";
  const buckets = [
    { id: "s0", name: "Entry", files: [], roles: [] },
    { id: "s1", name: "Routing", files: [], roles: [] },
    { id: "s2", name: "Logic", files: [], roles: [] },
    { id: "s3", name: "Data / I/O", files: [], roles: [] },
    { id: "s4", name: "Tests / Config", files: [], roles: [] },
  ];

  for (const c of comps) {
    const k = `${c.name} ${c.kind || ""}`.toLowerCase();
    let i = 2;
    if (/(api|route|ui|web|cli|app|entry)/.test(k)) i = 0;
    else if (/(controller|handler|graph|agent|middleware)/.test(k)) i = 1;
    else if (/(service|domain|core|engine|logic)/.test(k)) i = 2;
    else if (/(repo|repository|db|store|loader|client|sql|entity|dto)/.test(k)) i = 3;
    else if (/(test|spec|build|config|yml|yaml)/.test(k)) i = 4;
    buckets[i].files.push(...(c.files || []));
    buckets[i].roles.push(c.name);
  }

  const allFiles = comps.flatMap((c) => c.files || []);
  if (allFiles.length && buckets.every((b) => b.files.length === 0)) {
    const size = Math.max(1, Math.ceil(allFiles.length / 5));
    buckets.forEach((b, i) => { b.files = allFiles.slice(i * size, (i + 1) * size); });
  }

  return buckets.map((b, i) => {
    const prev = i > 0 ? buckets[i - 1] : null;
    const next = i < buckets.length - 1 ? buckets[i + 1] : null;
    const lines = ["flowchart LR"];
    lines.push(
      prev
        ? `  P["${clean(prev.name)}"] --> C["${clean(b.name)} (${b.files.length})"]`
        : `  R["${clean(repo)}"] --> C["${clean(b.name)} (${b.files.length})"]`
    );
    b.files.slice(0, 4).forEach((fp, j) => {
      lines.push(`  C --> F${j}["${clean(fp.split("/").slice(-2).join("/"))}"]`);
    });
    if (next) lines.push(`  C --> N["${clean(next.name)}"]`);
    return {
      ...b,
      index: i,
      prevId: prev ? prev.id : null,
      nextId: next ? next.id : null,
      mermaid: lines.join("\n"),
    };
  });
}

async function renderMermaid(id, def) {
  const box = el(id);
  if (!box) return;
  box.removeAttribute("data-processed");
  box.textContent = def;
  if (window.__mermaid) {
    try {
      const { svg } = await window.__mermaid.render(`${id}-${Date.now()}`, def);
      box.innerHTML = svg;
    } catch {
      box.textContent = def;
    }
  }
}

function renderTree(data) {
  const comps = data?.components || [];
  const ul = el("treeList");
  const items = comps.flatMap((c) => c.files || []).slice(0, 40);
  ul.innerHTML = items.length ? items.map((f) => `<li>${f}</li>`).join("") : "<li>No files indexed.</li>";
}

function renderFlowButtons() {
  const wrap = el("flowButtons");
  wrap.innerHTML = "";
  state.stages.forEach((st, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "flow-node" + (state.activeStageId === st.id ? " active" : "");
    btn.textContent = `${st.name} (${st.files.length})`;
    btn.addEventListener("click", () => digIntoStage(st.id, true));
    wrap.appendChild(btn);
    if (i < state.stages.length - 1) {
      const arr = document.createElement("span");
      arr.className = "arrow";
      arr.textContent = "->";
      wrap.appendChild(arr);
    }
  });
}

async function renderSubflow() {
  const box = el("subflowBox");
  const st = state.stages.find((s) => s.id === state.activeStageId);
  if (!st) {
    box.classList.remove("open");
    return;
  }
  box.classList.add("open");
  el("subflowTitle").textContent = `${st.name} — connected flow`;
  el("prevFlowBtn").disabled = !st.prevId;
  el("nextFlowBtn").disabled = !st.nextId;
  el("subFiles").innerHTML = st.files.length
    ? st.files.slice(0, 15).map((f) => `<li>${f}</li>`).join("")
    : "<li>No files in this stage.</li>";
  await renderMermaid("subMermaid", st.mermaid);
  el("explainBox").textContent =
    `Stage: ${st.name}\n` +
    `Files: ${st.files.length}\n` +
    `Roles: ${st.roles.join(", ") || "general"}\n` +
    `Upstream: ${st.prevId ? state.stages[st.index - 1].name : "Entry"}\n` +
    `Downstream: ${st.nextId ? state.stages[st.index + 1].name : "End"}`;
}

async function digIntoStage(stageId, push = true) {
  state.activeStageId = stageId;
  if (push) {
    const prev = state.history[state.historyIndex];
    if (!prev || prev.stageId !== stageId) {
      state.history = state.history.slice(0, state.historyIndex + 1);
      state.history.push({ stageId });
      state.historyIndex = state.history.length - 1;
    }
  }
  syncNav();
  renderFlowButtons();
  await renderSubflow();
}

async function goMain(push = true) {
  state.activeStageId = null;
  if (push) {
    const prev = state.history[state.historyIndex];
    if (!prev || prev.stageId !== null) {
      state.history = state.history.slice(0, state.historyIndex + 1);
      state.history.push({ stageId: null });
      state.historyIndex = state.history.length - 1;
    }
  }
  syncNav();
  renderFlowButtons();
  el("subflowBox").classList.remove("open");
  if (state.data) el("explainBox").textContent = state.data.overview || "No overview.";
}

async function runExplain(dryRun = false) {
  const repo = el("repoInput").value.trim();
  const ref = el("refInput").value.trim();
  const layer = el("layerSelect").value || undefined;
  if (!repo) return;
  el("metaLine").textContent = dryRun ? "Dry-running..." : "Loading...";
  try {
    const res = await fetch("/api/explain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo, ref: ref || undefined, layer, dry_run: dryRun }),
    });
    const data = await res.json();
    state.data = data;
    state.stages = buildStages(data);
    el("flowTitle").textContent = `${repo} — Flow`;
    el("metaLine").textContent = `source: ${data.source || "repo"} | tokens: ${data.estimated_tokens ?? "logged"} | verify: ${data.verification_status || "ok"}`;
    el("explainBox").textContent = data.overview || "No overview.";

    const def = [
      "flowchart LR",
      `  R["${clean(repo)}"]`,
      ...state.stages.map((s, i) => `  S${i}["${clean(s.name)} (${s.files.length})"]`),
      `  R --> S0`,
      ...state.stages.slice(0, -1).map((_, i) => `  S${i} --> S${i + 1}`),
    ].join("\n");
    await renderMermaid("mainMermaid", def);
    renderFlowButtons();
    renderTree(data);
    await renderSubflow();
  } catch (err) {
    el("metaLine").textContent = `Error: ${err.message}`;
  }
}

async function runAi(mode) {
  const repo = el("repoInput").value.trim();
  const st = state.stages.find((s) => s.id === state.activeStageId);
  el("explainBox").textContent = "Loading AI explanation...";
  try {
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repo,
        component: mode === "summary" ? null : st?.name || null,
        question: mode === "summary"
          ? `Summarize ${repo} concisely.`
          : `Explain ${st ? st.name + " flow in " : ""}${repo} concisely.`,
      }),
    });
    const data = await res.json();
    el("explainBox").textContent = data.answer || JSON.stringify(data, null, 2);
  } catch (err) {
    el("explainBox").textContent = `Error: ${err.message}`;
  }
}

async function ask() {
  const q = el("questionInput").value.trim();
  if (!q) return;
  const st = state.stages.find((s) => s.id === state.activeStageId);
  el("answerBox").textContent = "Asking...";
  try {
    const res = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo: el("repoInput").value.trim(), component: st?.name || null, question: q }),
    });
    const data = await res.json();
    el("answerBox").textContent = data.answer || JSON.stringify(data, null, 2);
  } catch (err) {
    el("answerBox").textContent = `Error: ${err.message}`;
  }
}

el("explainBtn").addEventListener("click", () => runExplain(false));
el("dryRunBtn").addEventListener("click", () => runExplain(true));
el("summaryBtn").addEventListener("click", () => runAi("summary"));
el("explainAiBtn").addEventListener("click", () => runAi("explain"));
el("askBtn").addEventListener("click", ask);

el("homeBtn").addEventListener("click", () => goMain(true));
el("closeSubflowBtn").addEventListener("click", () => goMain(true));
el("backBtn").addEventListener("click", async () => {
  if (state.historyIndex <= 0) return;
  state.historyIndex -= 1;
  const prev = state.history[state.historyIndex];
  if (prev.stageId) await digIntoStage(prev.stageId, false);
  else await goMain(false);
});
el("prevFlowBtn").addEventListener("click", () => {
  const st = state.stages.find((s) => s.id === state.activeStageId);
  if (st?.prevId) digIntoStage(st.prevId, true);
});
el("nextFlowBtn").addEventListener("click", () => {
  const st = state.stages.find((s) => s.id === state.activeStageId);
  if (st?.nextId) digIntoStage(st.nextId, true);
});

el("leftExpandBtn").addEventListener("click", () => { state.layoutMode = "left-full"; applyLayout(); });
el("rightExpandBtn").addEventListener("click", () => { state.layoutMode = "right-full"; applyLayout(); });
el("leftResetBtn").addEventListener("click", () => { state.layoutMode = "split"; applyLayout(); });
el("rightResetBtn").addEventListener("click", () => { state.layoutMode = "split"; applyLayout(); });

syncNav();
runExplain(false);

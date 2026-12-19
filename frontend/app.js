const state = {
  data: null,
  selectedComponent: null,
  activeTab: "overview",
};

const el = (id) => document.getElementById(id);

function setPipelineStatus(statusText, isDryRun = false) {
  const nodes = ["discover", "profile", "summarize", "render", "verify"];
  nodes.forEach((n, idx) => {
    const target = el(`node-${n}`);
    if (!target) return;
    if (isDryRun && idx >= 2) {
      target.textContent = "Skipped (dry-run)";
    } else {
      target.textContent = statusText;
    }
  });
}

function buildMermaidFromData(data) {
  const comps = data.components || [];
  if (!comps.length) {
    return `flowchart LR
  Discover[discover] --> Profile[profile]
  Profile --> Summarize[summarize]
  Summarize --> Render[render]
  Render --> Verify[verify]`;
  }
  const lines = ["flowchart LR"];
  const ids = comps.map((c, i) => `C${i}`);
  comps.forEach((c, i) => {
    const safeLabel = String(c.name || `Comp ${i}`).replace(/["\[\]]/g, "");
    lines.push(`  ${ids[i]}["${safeLabel}"]`);
  });
  for (let i = 0; i < ids.length - 1; i++) {
    lines.push(`  ${ids[i]} --> ${ids[i + 1]}`);
  }
  return lines.join("\n");
}

async function renderMermaid(definition) {
  const box = el("mermaidDiagram");
  if (!box) return;
  box.removeAttribute("data-processed");
  box.textContent = definition;
  if (window.__mermaid) {
    try {
      const id = `mmd-${Date.now()}`;
      const { svg } = await window.__mermaid.render(id, definition);
      box.innerHTML = svg;
    } catch {
      box.textContent = definition;
    }
  }
}

function renderComponents(components) {
  const list = el("componentsList");
  list.innerHTML = "";
  const layer = el("layerSelect").value;
  const filtered = layer
    ? components.filter((c) => JSON.stringify(c).toLowerCase().includes(layer))
    : components;

  if (!filtered.length) {
    list.innerHTML = `<div class="muted">No components match the current filter.</div>`;
    return;
  }

  filtered.forEach((comp, idx) => {
    const item = document.createElement("div");
    item.className = "comp-item" + (state.selectedComponent?.name === comp.name ? " selected" : "");
    const files = (comp.files || []).join(", ") || "n/a";
    item.innerHTML = `
      <div class="comp-title">${comp.name || `Component ${idx + 1}`}</div>
      <div class="comp-sub">${comp.summary || ""}</div>
      <div class="comp-sub"><code>${files}</code></div>
    `;
    item.addEventListener("click", () => {
      state.selectedComponent = comp;
      renderComponents(components);
    });
    list.appendChild(item);
  });
}

async function renderTabContent() {
  const data = state.data;
  const container = el("tabContent");
  if (!data) return;

  const repo = data.repo || el("repoInput").value.trim();
  const overview = data.overview || "";
  const steps = data.walkthrough || [];
  const comps = data.components || [];

  if (state.activeTab === "overview") {
    container.innerHTML = `
      <h2>${repo} — Overview</h2>
      <p class="muted">${overview}</p>
      <div class="diagram-box"><pre class="mermaid" id="mermaidDiagram"></pre></div>
      <h3>Layer & Execution Walkthrough</h3>
      <ol class="walkthrough">${steps.map((s) => `<li>${s}</li>`).join("")}</ol>
    `;
    await renderMermaid(buildMermaidFromData(data));
  } else if (state.activeTab === "architecture") {
    container.innerHTML = `
      <h2>ARCHITECTURE.md</h2>
      <p class="muted">Deterministic layer profiling + Mermaid component graph.</p>
      <div class="diagram-box"><pre class="mermaid" id="mermaidDiagram"></pre></div>
    `;
    await renderMermaid(buildMermaidFromData(data));
  } else if (state.activeTab === "flows") {
    const seq = [
      "sequenceDiagram",
      "  participant Client",
      "  participant Controller",
      "  participant Service",
      "  participant Repository",
      "  Client->>Controller: HTTP Request",
      "  Controller->>Service: Delegate",
      "  Service->>Repository: Query / Persist",
      "  Repository-->>Client: Response",
    ].join("\n");
    container.innerHTML = `
      <h2>FLOWS.md</h2>
      <p class="muted">Request sequence flow across layers.</p>
      <div class="diagram-box"><pre class="mermaid" id="mermaidDiagram"></pre></div>
    `;
    await renderMermaid(seq);
  } else if (state.activeTab === "code") {
    container.innerHTML = `
      <h2>CODE_EXPLAINED.md</h2>
      <div class="comp-list">
        ${comps.map((c) => `<div class="comp-item"><div class="comp-title">${c.name}</div><div class="comp-sub">${c.summary || ""}</div></div>`).join("")}
      </div>
    `;
  } else if (state.activeTab === "glossary") {
    container.innerHTML = `
      <h2>GLOSSARY.md</h2>
      <ul class="walkthrough">
        <li><strong>discover</strong>: Walks local/GitHub repo and classifies Java/Spring Boot files.</li>
        <li><strong>profile</strong>: Deterministic parser for <code>pom.xml</code>, endpoints, and call edges.</li>
        <li><strong>summarize</strong>: Batched LLM digests with file-hash caching and token caps.</li>
        <li><strong>verify</strong>: Cross-checks symbols, Mermaid syntax, and unsupported claims.</li>
      </ul>
    `;
  } else if (state.activeTab === "verify") {
    const gaps = data.gaps || [];
    container.innerHTML = `
      <h2>Verify & Gaps Report</h2>
      <p class="muted">Verification status: <code>${data.verification_status || "checked"}</code></p>
      <p class="muted">${gaps.length ? gaps.join("<br/>") : "No ungrounded symbol claims or gaps reported."}</p>
    `;
  }
}

async function runExplain(dryRun = false) {
  const repo = el("repoInput").value.trim();
  const ref = el("refInput").value.trim();
  if (!repo) return;

  el("statusPill").textContent = dryRun ? "Dry-running..." : "Analyzing...";
  el("statusPill").className = "pill warn";
  el("repoPill").textContent = `repo: ${repo}${ref ? `@${ref}` : ""}`;
  setPipelineStatus("Running...", dryRun);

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

    el("statusPill").textContent = dryRun ? "Dry-Run Complete" : "Completed";
    el("statusPill").className = "pill ok";
    el("modePill").textContent = `engine: ${data.engine || "5-node"}`;
    el("tokenPill").textContent = `tokens: ${data.estimated_tokens ?? "logged"}`;
    setPipelineStatus("Done", dryRun);

    renderComponents(data.components || []);
    await renderTabContent();
  } catch (err) {
    el("statusPill").textContent = "Error";
    el("statusPill").className = "pill";
    setPipelineStatus("Check logs", dryRun);
    el("tabContent").innerHTML = `<h2>Run Failed</h2><p class="muted">${err.message}</p>`;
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

document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", async () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    btn.classList.add("active");
    state.activeTab = btn.dataset.tab;
    await renderTabContent();
  });
});

el("explainBtn").addEventListener("click", () => runExplain(false));
el("dryRunBtn").addEventListener("click", () => runExplain(true));
el("layerSelect").addEventListener("change", () => {
  if (state.data) renderComponents(state.data.components || []);
});
el("askBtn").addEventListener("click", askQuestion);

runExplain(false);

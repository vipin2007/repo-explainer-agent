let currentRepoId = null;
let selectedNode = null;
let stack = [{ node_id: "repo:root", label: "Repository", scope_path: "", depth: 0 }];

async function loadLevel() {
  const source = document.getElementById("sourceInput").value.trim();
  const top = stack[stack.length - 1];
  document.getElementById("summary").textContent = "Analyzing...";

  const res = await fetch("/api/explain", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      source,
      node_id: top.node_id,
      scope_path: top.scope_path,
      depth: top.depth,
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    document.getElementById("summary").textContent = `Error: ${data.detail || res.statusText}`;
    return;
  }

  currentRepoId = data.repo_id;
  document.getElementById("title").textContent = data.title;
  document.getElementById("summary").textContent = data.summary;

  renderBreadcrumbs();
  renderSteps(data.step_by_step || []);
  await renderMermaid(data.mermaid || "flowchart TD\n  Root[Repo]");
  renderNodes(data.nodes || []);
}

function renderBreadcrumbs() {
  const el = document.getElementById("breadcrumbs");
  el.innerHTML = "";
  stack.forEach((item, idx) => {
    const btn = document.createElement("button");
    btn.className = "secondary";
    btn.textContent = item.label;
    btn.onclick = () => {
      stack = stack.slice(0, idx + 1);
      loadLevel();
    };
    el.appendChild(btn);
  });
}

function renderSteps(steps) {
  const ol = document.getElementById("stepsList");
  ol.innerHTML = "";
  for (const step of steps) {
    const li = document.createElement("li");
    li.textContent = step;
    ol.appendChild(li);
  }
}

async function renderMermaid(code) {
  const target = document.getElementById("diagram");
  if (!window.__mermaid) {
    target.innerHTML = `<pre>${code}</pre>`;
    return;
  }
  try {
    const id = "m_" + Date.now();
    const { svg } = await window.__mermaid.render(id, code);
    target.innerHTML = svg;
  } catch {
    target.innerHTML = `<pre>${code}</pre>`;
  }
}

function renderNodes(nodes) {
  const list = document.getElementById("nodesList");
  list.innerHTML = "";
  for (const node of nodes) {
    const div = document.createElement("div");
    div.className = "node-item";
    div.innerHTML = `
      <strong>${node.label}</strong> <span class="meta">[${node.kind}]</span>
      <div>${node.one_line_role || node.summary || ""}</div>
      <div class="meta">Files: ${(node.files || []).join(", ")}</div>
    `;
    div.onclick = () => {
      selectedNode = node;
      renderSteps(node.step_by_step || []);
      if (node.can_drill_deeper) {
        const current = stack[stack.length - 1];
        stack.push({
          node_id: node.id,
          label: node.label,
          scope_path: node.scope_path || current.scope_path,
          depth: current.depth + 1,
        });
        loadLevel();
      }
    };
    list.appendChild(div);
  }
}

document.getElementById("analyzeBtn").onclick = () => {
  const source = document.getElementById("sourceInput").value.trim();
  stack = [{ node_id: "repo:root", label: source || "Repository", scope_path: "", depth: 0 }];
  loadLevel();
};

document.getElementById("askBtn").onclick = async () => {
  if (!currentRepoId) return;
  const question = document.getElementById("questionInput").value.trim();
  if (!question) return;
  const res = await fetch("/api/ask", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      repo_id: currentRepoId,
      node_label: selectedNode ? selectedNode.label : "Repository",
      files: selectedNode ? selectedNode.files || [] : [],
      question,
    }),
  });
  const data = await res.json();
  document.getElementById("answerBox").textContent = data.answer || JSON.stringify(data, null, 2);
};

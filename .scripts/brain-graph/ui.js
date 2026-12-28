(() => {
  "use strict";

  const VAULT = JSON.parse(document.getElementById("vault-data").textContent);
  const ls = {
    get(key, fallback) {
      try {
        const raw = localStorage.getItem("brain-graph:" + key);
        return raw === null ? fallback : JSON.parse(raw);
      } catch {
        return fallback;
      }
    },
    set(key, value) {
      try {
        localStorage.setItem("brain-graph:" + key, JSON.stringify(value));
      } catch { /* private mode */ }
    },
  };

  const FOLDER_COLORS = {
    root: "#9aa0b0",
    brain: "#a78bfa",
    memories: "#f472b6",
    work: "#38bdf8",
    perf: "#fbbf24",
    org: "#34d399",
    reference: "#22d3ee",
    thinking: "#fb923c",
    templates: "#7c8798",
    bases: "#818cf8",
  };
  const palette = ["#c084fc", "#f87171", "#4ade80", "#facc15", "#60a5fa", "#f472b6", "#2dd4bf", "#fb923c"];
  const folderColor = (folder, index) =>
    FOLDER_COLORS[folder] || palette[index % palette.length];

  /* ---------------------------------------------------------------- model */

  const nodes = VAULT.nodes.map((node, index) => {
    const angle = index * 2.399963; // golden angle: even spread without a grid
    const radius = 30 + Math.sqrt(index) * 42;
    return {
      ...node,
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
      vx: 0,
      vy: 0,
      r: Math.min(17, 4 + Math.sqrt(node.degree + 1) * 2.4),
      color: folderColor(node.folder, VAULT.folders.indexOf(node.folder)),
      visible: true,
      dim: false,
    };
  });
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const links = VAULT.links
    .map(([a, b]) => ({ a: byId.get(a), b: byId.get(b) }))
    .filter((link) => link.a && link.b);
  const neighbors = new Map(nodes.map((node) => [node.id, new Set()]));
  for (const { a, b } of links) {
    neighbors.get(a.id).add(b.id);
    neighbors.get(b.id).add(a.id);
  }
  const backlinks = new Map(nodes.map((node) => [node.id, []]));
  for (const { a, b } of links) backlinks.get(b.id).push(a.id);

  /**
   * Canvas label. Every dated note -- memories, work notes, session logs --
   * carries a `YYYY-MM-DD` stem prefix, so a cluster of them renders as a wall
   * of identical dates with the distinguishing half pushed off the end. The
   * date stays in `node.name`, which is what search and the detail panel read,
   * so dropping it here costs nothing but the clutter.
   */
  const graphLabel = (node) => node.name.replace(/^\d{4}-\d{2}-\d{2}[ \-_]+/, "") || node.name;

  const byName = new Map();
  for (const node of nodes) {
    const key = node.name.toLowerCase();
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(node);
    for (const alias of [].concat(VAULT.notes[node.id]?.fm?.aliases || [])) {
      if (typeof alias !== "string") continue;
      const aliasKey = alias.toLowerCase();
      if (!byName.has(aliasKey)) byName.set(aliasKey, []);
      byName.get(aliasKey).push(node);
    }
  }
  // byId is keyed on the real, case-sensitive path, so a path-qualified link
  // needs its own lowercased index to hit at all.
  const byPathLower = new Map(nodes.map((node) => [node.id.toLowerCase(), node]));
  const mdFirst = (node) => (node.kind === "md" ? 0 : 1);
  const resolveLink = (target) => {
    const cleaned = target.replace(/\.(md|base)$/i, "").toLowerCase();
    const exact = byPathLower.get(cleaned + ".md") || byPathLower.get(cleaned + ".base");
    if (exact) return exact;
    const hits = byName.get(cleaned.split("/").pop());
    if (!hits || !hits.length) return null;
    // Shallowest wins, and a real note beats a Base view when the depth ties.
    return hits
      .slice()
      .sort((a, b) => a.id.split("/").length - b.id.split("/").length || mdFirst(a) - mdFirst(b))[0];
  };

  /* --------------------------------------------------------------- canvas */

  const canvas = document.getElementById("graph");
  const ctx = canvas.getContext("2d");
  const camera = {
    x: ls.get("camx", 0),
    y: ls.get("camy", 0),
    zoom: ls.get("zoom", 1),
  };
  let dpr = Math.min(2.5, window.devicePixelRatio || 1);
  let width = 0;
  let height = 0;

  const resize = () => {
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = width + "px";
    canvas.style.height = height + "px";
    draw();
  };

  const toWorld = (sx, sy) => ({
    x: (sx - width / 2) / camera.zoom + camera.x,
    y: (sy - height / 2) / camera.zoom + camera.y,
  });
  const toScreen = (wx, wy) => ({
    x: (wx - camera.x) * camera.zoom + width / 2,
    y: (wy - camera.y) * camera.zoom + height / 2,
  });

  /* ----------------------------------------------------------- simulation */

  const sim = { alpha: 1, paused: false, settled: false };

  const tick = () => {
    if (sim.paused || sim.settled) return;
    const alpha = sim.alpha;
    if (alpha < 0.004) {
      sim.settled = true;
      return;
    }
    const visible = nodes.filter((node) => node.visible);
    const repulsion = 2600;

    for (let i = 0; i < visible.length; i++) {
      const a = visible[i];
      for (let j = i + 1; j < visible.length; j++) {
        const b = visible[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) {
          dx = (Math.random() - 0.5) * 2;
          dy = (Math.random() - 0.5) * 2;
          d2 = dx * dx + dy * dy + 0.01;
        }
        if (d2 > 250000) continue; // far pairs barely matter
        const d = Math.sqrt(d2);
        const force = (repulsion * alpha) / d2;
        const fx = (dx / d) * force;
        const fy = (dy / d) * force;
        a.vx -= fx;
        a.vy -= fy;
        b.vx += fx;
        b.vy += fy;
      }
    }

    const targetLength = 70;
    for (const link of links) {
      if (!link.a.visible || !link.b.visible) continue;
      const dx = link.b.x - link.a.x;
      const dy = link.b.y - link.a.y;
      const d = Math.hypot(dx, dy) || 0.01;
      const force = ((d - targetLength) / d) * 0.045 * alpha;
      const fx = dx * force;
      const fy = dy * force;
      link.a.vx += fx;
      link.a.vy += fy;
      link.b.vx -= fx;
      link.b.vy -= fy;
    }

    for (const node of visible) {
      node.vx -= node.x * 0.0022 * alpha;
      node.vy -= node.y * 0.0022 * alpha;
      if (node === dragging) continue;
      node.vx *= 0.82;
      node.vy *= 0.82;
      const speed = Math.hypot(node.vx, node.vy);
      const max = 26;
      if (speed > max) {
        node.vx = (node.vx / speed) * max;
        node.vy = (node.vy / speed) * max;
      }
      node.x += node.vx;
      node.y += node.vy;
    }

    sim.alpha *= 0.985;
  };

  const reheat = (amount = 0.55) => {
    sim.alpha = Math.max(sim.alpha, amount);
    sim.settled = false;
    schedule();
  };

  /* -------------------------------------------------------------- drawing */

  let showLabels = ls.get("labels", true);
  let hovered = null;
  let selected = null;
  const pointer = { x: 0, y: 0, down: false, moved: false, startX: 0, startY: 0 };
  let dragging = null;
  let panning = false;
  let hoverFrame = 0;

  const linkKey = (a, b) => (a.id < b.id ? a.id + "\u0000" + b.id : b.id + "\u0000" + a.id);
  const highlightedLinks = () => {
    if (!selected) return null;
    const set = new Set();
    for (const id of neighbors.get(selected.id) || []) set.add(linkKey(selected, byId.get(id)));
    return set;
  };
  let activeLinks = null;

  const draw = () => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const zoom = camera.zoom;
    activeLinks = highlightedLinks();

    ctx.lineWidth = 1;
    for (const link of links) {
      if (!link.a.visible || !link.b.visible) continue;
      const pa = toScreen(link.a.x, link.a.y);
      const pb = toScreen(link.b.x, link.b.y);
      if (pa.x < -80 && pb.x < -80) continue;
      if (pa.y < -80 && pb.y < -80) continue;
      if (pa.x > width + 80 && pb.x > width + 80) continue;
      if (pa.y > height + 80 && pb.y > height + 80) continue;

      const key = linkKey(link.a, link.b);
      const isActive = activeLinks && activeLinks.has(key);
      ctx.strokeStyle = isActive ? "rgba(167,139,250,.75)" : "rgba(120,124,150,.20)";
      ctx.globalAlpha = activeLinks && !isActive ? 0.35 : 1;
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    const labelMin = 13 / zoom;
    for (const node of nodes) {
      if (!node.visible) continue;
      const p = toScreen(node.x, node.y);
      if (p.x < -60 || p.y < -60 || p.x > width + 60 || p.y > height + 60) continue;

      const radius = Math.max(2.2, node.r * Math.min(1.35, zoom * 0.9));
      const faded = activeLinks && node !== selected && !neighbors.get(selected.id)?.has(node.id);
      ctx.globalAlpha = node.dim ? 0.18 : faded ? 0.35 : 1;

      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = node.color;
      ctx.fill();

      if (node === selected) {
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2;
        ctx.stroke();
      } else if (node === hovered) {
        ctx.strokeStyle = "rgba(255,255,255,.65)";
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }

      if (showLabels && (radius > labelMin || node === hovered || node === selected || neighbors.get(selected?.id)?.has(node.id))) {
        const text = graphLabel(node);
        ctx.font = `${Math.max(10, Math.min(14, 11 * Math.sqrt(zoom)))}px -apple-system, system-ui, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        const labelY = p.y + radius + 4;
        ctx.lineWidth = 3;
        ctx.strokeStyle = "rgba(18,18,22,.85)";
        ctx.strokeText(text, p.x, labelY);
        ctx.fillStyle = faded ? "rgba(220,220,228,.35)" : "#d7d7e0";
        ctx.fillText(text, p.x, labelY);
      }
      ctx.globalAlpha = 1;
    }
  };

  let rafPending = false;
  // The frame chain stops itself once the layout settles; anything that moves a
  // node or changes the view calls schedule() to start it again.
  const frame = () => {
    rafPending = false;
    tick();
    draw();
    if (!sim.paused && !sim.settled) {
      rafPending = true;
      requestAnimationFrame(frame);
    }
  };

  const schedule = () => {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(frame);
  };

  /* ---------------------------------------------------------- interaction */

  const hitTest = (sx, sy) => {
    const world = toWorld(sx, sy);
    let best = null;
    let bestDist = Infinity;
    for (const node of nodes) {
      if (!node.visible) continue;
      const dx = node.x - world.x;
      const dy = node.y - world.y;
      const d = Math.hypot(dx, dy);
      const radius = Math.max(node.r, 10 / camera.zoom);
      if (d <= radius && d < bestDist) {
        best = node;
        bestDist = d;
      }
    }
    return best;
  };

  canvas.addEventListener("pointerdown", (event) => {
    const node = hitTest(event.clientX, event.clientY);
    pointer.down = true;
    pointer.moved = false;
    pointer.startX = event.clientX;
    pointer.startY = event.clientY;
    if (node) {
      dragging = node;
      canvas.classList.add("dragging");
    } else {
      panning = true;
      canvas.classList.add("dragging");
    }
    canvas.setPointerCapture(event.pointerId);
  });

  canvas.addEventListener("pointermove", (event) => {
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    if (dragging) {
      const world = toWorld(event.clientX, event.clientY);
      dragging.x = world.x;
      dragging.y = world.y;
      dragging.vx = 0;
      dragging.vy = 0;
      pointer.moved = true;
      reheat(0.32);
      schedule();
      return;
    }
    if (panning && pointer.down) {
      const dx = event.clientX - pointer.startX;
      const dy = event.clientY - pointer.startY;
      camera.x -= dx / camera.zoom;
      camera.y -= dy / camera.zoom;
      pointer.startX = event.clientX;
      pointer.startY = event.clientY;
      pointer.moved = true;
      draw();
      return;
    }
    if (hoverFrame) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      const node = hitTest(event.clientX, event.clientY);
      if (node !== hovered) {
        hovered = node;
        canvas.classList.toggle("pointing", Boolean(node));
        draw();
      }
    });
  });

  const endPointer = (event) => {
    const wasClick = pointer.down && !pointer.moved;
    pointer.down = false;
    panning = false;
    canvas.classList.remove("dragging");
    if (dragging) {
      if (wasClick && hitTest(event.clientX, event.clientY) === dragging) openNode(dragging.id);
      dragging = null;
      reheat(0.25);
    } else if (wasClick) {
      const node = hitTest(event.clientX, event.clientY);
      if (node) openNode(node.id);
    }
    ls.set("camx", camera.x);
    ls.set("camy", camera.y);
    schedule();
  };
  canvas.addEventListener("pointerup", endPointer);
  canvas.addEventListener("pointercancel", () => {
    pointer.down = false;
    panning = false;
    dragging = null;
    canvas.classList.remove("dragging");
  });

  canvas.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      const before = toWorld(event.clientX, event.clientY);
      const factor = Math.exp(-event.deltaY * 0.0016);
      camera.zoom = Math.min(6, Math.max(0.12, camera.zoom * factor));
      const after = toWorld(event.clientX, event.clientY);
      camera.x += before.x - after.x;
      camera.y += before.y - after.y;
      ls.set("zoom", camera.zoom);
      ls.set("camx", camera.x);
      ls.set("camy", camera.y);
      draw();
      updateHud();
    },
    { passive: false },
  );

  canvas.addEventListener("dblclick", (event) => {
    const node = hitTest(event.clientX, event.clientY);
    if (node) focusNode(node);
  });

  const fit = () => {
    const visible = nodes.filter((node) => node.visible);
    if (!visible.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const node of visible) {
      minX = Math.min(minX, node.x);
      minY = Math.min(minY, node.y);
      maxX = Math.max(maxX, node.x);
      maxY = Math.max(maxY, node.y);
    }
    const pad = 90;
    const zx = (width - pad * 2) / Math.max(1, maxX - minX);
    const zy = (height - pad * 2 - 52) / Math.max(1, maxY - minY);
    camera.zoom = Math.min(2.2, Math.max(0.15, Math.min(zx, zy)));
    camera.x = (minX + maxX) / 2;
    camera.y = (minY + maxY) / 2;
    ls.set("zoom", camera.zoom);
    ls.set("camx", camera.x);
    ls.set("camy", camera.y);
    draw();
    updateHud();
  };

  const focusNode = (node) => {
    camera.x = node.x;
    camera.y = node.y;
    camera.zoom = Math.max(camera.zoom, 1.5);
    ls.set("zoom", camera.zoom);
    ls.set("camx", camera.x);
    ls.set("camy", camera.y);
    draw();
    updateHud();
  };

  /* ---------------------------------------------------------------- panel */

  const panel = document.getElementById("panel");
  const panelTitle = panel.querySelector(".ph-title");
  const panelBody = panel.querySelector(".panel-body");
  const obsidianLink = panel.querySelector(".open-obsidian");
  const vaultName = VAULT.title;

  const escapeHtml = (text) =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const unescapeHtml = (text) =>
    text.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

  const inline = (text) => {
    let out = escapeHtml(text);
    out = out.replace(/`([^`]+)`/g, (_, code) => `<code>${code}</code>`);
    // Everything below matches against already-escaped text, so a capture has to be
    // decoded before it is compared to a note name or escaped again -- otherwise
    // [[People & Context]] looks up "People &amp; Context" and never resolves.
    out = out.replace(/!\[\[([^\]|#]+)(?:#([^\]|]*))?(?:\|([^\]]*))?\]\]/g, (_, rawTarget, rawHeading, rawLabel) => {
      const target = unescapeHtml(rawTarget);
      const heading = unescapeHtml(rawHeading || "");
      const label = unescapeHtml(rawLabel || "");
      const node = resolveLink(target);
      if (!node) return `<span class="wikilink missing">${escapeHtml(target)}${heading ? " › " + escapeHtml(heading) : ""}</span>`;
      const shown = label || node.name;
      return `<a class="wikilink" data-embed="1" data-target="${escapeHtml(node.id)}">▸ ${escapeHtml(shown)}${heading ? ` <small>› ${escapeHtml(heading)}</small>` : ""}</a>`;
    });
    out = out.replace(/\[\[([^\]|#]+)(?:#([^\]|]*))?(?:\|([^\]]*))?\]\]/g, (_, rawTarget, rawHeading, rawLabel) => {
      const target = unescapeHtml(rawTarget);
      const heading = unescapeHtml(rawHeading || "");
      const label = unescapeHtml(rawLabel || "");
      const node = resolveLink(target);
      if (!node) return `<span class="wikilink missing">${escapeHtml(label || target)}</span>`;
      return `<a class="wikilink" data-target="${escapeHtml(node.id)}" data-heading="${escapeHtml(heading)}">${escapeHtml(label || node.name)}${heading ? `<small> › ${escapeHtml(heading)}</small>` : ""}</a>`;
    });
    out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => {
      const href = url.trim(); // already escaped by escapeHtml above; escaping twice breaks &
      if (/^(https?:|mailto:)/i.test(href)) {
        return `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;
      }
      return `<span class="wikilink missing">${label}</span>`;
    });
    out = out.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_, lead, url) =>
      `${lead}<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);
    out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    out = out.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
    out = out.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    out = out.replace(/==([^=]+)==/g, "<mark>$1</mark>");
    return out;
  };

  const renderMarkdown = (body) => {
    const lines = body.split(/\r?\n/);
    const html = [];
    let paragraph = [];
    let list = null; // { tag, items: [] }
    let quote = null; // { title, lines: [] }
    let code = null; // { lang, lines: [] }
    let table = null;

    const flushParagraph = () => {
      if (paragraph.length) {
        html.push(`<p>${inline(paragraph.join(" "))}</p>`);
        paragraph = [];
      }
    };
    const flushList = () => {
      if (list) {
        html.push(`<${list.tag}>${list.items.map((item) => `<li>${inline(item)}</li>`).join("")}</${list.tag}>`);
        list = null;
      }
    };
    const flushQuote = () => {
      if (quote) {
        html.push(
          `<div class="callout">${quote.title ? `<div class="callout-title">${escapeHtml(quote.title)}</div>` : ""}${quote.lines.map((line) => `<p>${inline(line)}</p>`).join("")}</div>`,
        );
        quote = null;
      }
    };
    const flushTable = () => {
      if (!table) return;
      const head = table.shift();
      const bodyRows = table.filter((row) => !row.every((cell) => /^:?-{2,}:?$/.test(cell.trim())));
      html.push(
        `<table><thead><tr>${head.map((cell) => `<th>${inline(cell.trim())}</th>`).join("")}</tr></thead><tbody>${bodyRows
          .map((row) => `<tr>${row.map((cell) => `<td>${inline(cell.trim())}</td>`).join("")}</tr>`)
          .join("")}</tbody></table>`,
      );
      table = null;
    };
    const flushAll = () => {
      flushParagraph();
      flushList();
      flushQuote();
      flushTable();
    };

    for (const line of lines) {
      if (code) {
        if (/^\s*```/.test(line)) {
          html.push(`<pre><code>${escapeHtml(code.lines.join("\n"))}</code></pre>`);
          code = null;
        } else {
          code.lines.push(line);
        }
        continue;
      }
      const fence = /^\s*```(\S*)/.exec(line);
      if (fence) {
        flushAll();
        code = { lang: fence[1], lines: [] };
        continue;
      }
      if (/^\s*\|.*\|\s*$/.test(line)) {
        flushParagraph();
        flushList();
        flushQuote();
        if (!table) table = [];
        table.push(line.trim().slice(1, -1).split("|"));
        continue;
      }
      flushTable();

      const quoteLine = /^>\s?(.*)$/.exec(line);
      if (quoteLine) {
        flushParagraph();
        flushList();
        const content = quoteLine[1];
        const callout = /^\[!([A-Za-z]+)\]\s*(.*)$/.exec(content);
        if (callout) {
          flushQuote();
          quote = { title: (callout[2] || callout[1]).trim(), lines: [] };
        } else if (quote) {
          quote.lines.push(content);
        } else {
          quote = { title: "", lines: [content] };
        }
        continue;
      }
      flushQuote();

      if (!line.trim()) {
        flushParagraph();
        flushList();
        continue;
      }
      const heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) {
        flushAll();
        const level = Math.min(4, heading[1].length);
        html.push(`<h${level}>${inline(heading[2].replace(/\s+#+\s*$/, ""))}</h${level}>`);
        continue;
      }
      if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(line)) {
        flushAll();
        html.push("<hr>");
        continue;
      }
      const listItem = /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(line);
      if (listItem) {
        flushParagraph();
        const tag = /^\d/.test(listItem[2]) ? "ol" : "ul";
        if (!list || list.tag !== tag) {
          flushList();
          list = { tag, items: [] };
        }
        list.items.push(listItem[3]);
        continue;
      }
      if (list && /^\s{2,}\S/.test(line)) {
        list.items[list.items.length - 1] += " " + line.trim();
        continue;
      }
      flushList();
      if (/^\s*<!--/.test(line) || /^\s*-->/.test(line)) continue;
      paragraph.push(line.trim());
    }
    if (code) html.push(`<pre><code>${escapeHtml(code.lines.join("\n"))}</code></pre>`);
    flushAll();
    return html.join("\n");
  };

  const openNode = (id, options = {}) => {
    const node = byId.get(id);
    if (!node) return;
    selected = node;
    const note = VAULT.notes[id];
    panelTitle.textContent = node.name;
    obsidianLink.href = `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(node.path.replace(/\.(md|base)$/i, ""))}`;

    const chips = [];
    chips.push(`<span class="chip plain">${escapeHtml(node.path)}</span>`);
    if (node.date) chips.push(`<span class="chip plain">${escapeHtml(String(node.date))}</span>`);
    if (node.status) chips.push(`<span class="chip">${escapeHtml(node.status)}</span>`);
    if (node.kind === "base") chips.push(`<span class="chip">base view</span>`);
    for (const tag of node.tags.slice(0, 8)) chips.push(`<span class="chip">#${escapeHtml(tag.replace(/^#/, ""))}</span>`);
    chips.push(`<span class="chip plain">${node.degree} links</span>`);

    let bodyHtml;
    if (node.kind === "base") {
      bodyHtml = `<p class="desc">Obsidian Base view — open in Obsidian to query the vault.</p><pre><code>${escapeHtml(note?.body || "")}</code></pre>`;
    } else {
      bodyHtml = renderMarkdown(note?.body || "");
    }

    const inbound = (backlinks.get(id) || []).map((sourceId) => byId.get(sourceId)).filter(Boolean);
    if (inbound.length) {
      bodyHtml += `<div class="backlinks"><h3>Linked from ${inbound.length}</h3>${inbound
        .map((source) => `<a data-target="${escapeHtml(source.id)}">${escapeHtml(source.name)}<small> · ${escapeHtml(source.path)}</small></a>`)
        .join("")}</div>`;
    }

    panelBody.innerHTML =
      `<div class="meta">${chips.join("")}</div>` +
      (node.desc ? `<p class="desc">${escapeHtml(node.desc)}</p>` : "") +
      bodyHtml;
    panelBody.scrollTop = 0;
    panel.hidden = false;
    requestAnimationFrame(() => panel.classList.add("open"));

    history.replaceState(null, "", "#" + encodeURIComponent(id));

    if (options.scrollToHeading) {
      const wanted = options.scrollToHeading.toLowerCase().replace(/\s+/g, "-");
      const headings = [...panelBody.querySelectorAll("h1,h2,h3,h4")];
      const hit = headings.find((h) => h.textContent.toLowerCase().replace(/\s+/g, "-") === wanted);
      if (hit) hit.scrollIntoView({ block: "start" });
    }

    schedule();
  };

  const closePanel = () => {
    selected = null;
    panel.classList.remove("open");
    setTimeout(() => {
      if (!selected) panel.hidden = true;
    }, 220);
    history.replaceState(null, "", location.pathname + location.search);
    draw();
  };

  panel.addEventListener("click", (event) => {
    const link = event.target.closest("a[data-target]");
    if (link) {
      event.preventDefault();
      openNode(link.dataset.target, { scrollToHeading: link.dataset.heading });
      return;
    }
    if (event.target.closest(".close")) closePanel();
  });
  panel.querySelector(".close").addEventListener("click", closePanel);

  /* --------------------------------------------------------------- legend */

  const legend = document.getElementById("legend");
  // Templates are scaffolding, not thinking: start hidden, toggle from the legend.
  const hiddenFolders = new Set(ls.get("hidden", ["templates"]));
  const folderCounts = new Map();
  for (const node of nodes) folderCounts.set(node.folder, (folderCounts.get(node.folder) || 0) + 1);

  const applyFilters = () => {
    for (const node of nodes) node.visible = !hiddenFolders.has(node.folder);
    reheat(0.4);
    draw();
    updateHud();
  };

  legend.innerHTML =
    `<h4>Folders</h4>` +
    [...folderCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([folder, count]) => {
        const color = folderColor(folder, VAULT.folders.indexOf(folder));
        return `<button data-folder="${escapeHtml(folder)}" class="${hiddenFolders.has(folder) ? "off" : ""}"><span class="dot" style="background:${color}"></span>${escapeHtml(folder)}<span class="n">${count}</span></button>`;
      })
      .join("");

  legend.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-folder]");
    if (!button) return;
    const folder = button.dataset.folder;
    if (hiddenFolders.has(folder)) hiddenFolders.delete(folder);
    else if (hiddenFolders.size < folderCounts.size - 1) hiddenFolders.add(folder);
    button.classList.toggle("off", hiddenFolders.has(folder));
    ls.set("hidden", [...hiddenFolders]);
    applyFilters();
  });

  /* ---------------------------------------------------------------- search */

  const search = document.getElementById("search");
  const suggest = document.getElementById("suggest");
  let suggestions = [];
  let suggestionIndex = 0;

  const scoreMatch = (needle, haystack) => {
    const text = haystack.toLowerCase();
    const index = text.indexOf(needle);
    if (index >= 0) return 1000 - index;
    let cursor = 0;
    let score = 0;
    for (const char of needle) {
      const found = text.indexOf(char, cursor);
      if (found < 0) return -1;
      score += 10 - Math.min(9, found - cursor);
      cursor = found + 1;
    }
    return score;
  };

  const renderSuggest = () => {
    if (!suggestions.length) {
      suggest.hidden = true;
      suggest.innerHTML = "";
      return;
    }
    suggest.innerHTML = suggestions
      .map((node, index) => {
        const term = search.value.trim();
        let name = escapeHtml(node.name);
        if (term) {
          const at = node.name.toLowerCase().indexOf(term.toLowerCase());
          if (at >= 0) {
            name =
              escapeHtml(node.name.slice(0, at)) +
              `<mark>${escapeHtml(node.name.slice(at, at + term.length))}</mark>` +
              escapeHtml(node.name.slice(at + term.length));
          }
        }
        return `<li data-id="${escapeHtml(node.id)}" aria-selected="${index === suggestionIndex}"><span class="s-name">${name}</span><span class="s-path">${escapeHtml(node.path)}</span></li>`;
      })
      .join("");
    suggest.hidden = false;
    const active = suggest.querySelector('[aria-selected="true"]');
    if (active) active.scrollIntoView({ block: "nearest" });
  };

  const runSearch = () => {
    const term = search.value.trim().toLowerCase();
    for (const node of nodes) {
      node.dim = false;
      node.visible = true; // search reaches notes the folder filter hides
    }
    if (!term) {
      suggestions = [];
      renderSuggest();
      applyFilters();
      return;
    }
    const scored = [];
    for (const node of nodes) {
      const score = Math.max(
        scoreMatch(term, node.name) * 2,
        scoreMatch(term, node.path),
        node.tags.some((tag) => tag.toLowerCase().includes(term)) ? 40 : -1,
        node.desc.toLowerCase().includes(term) ? 30 : -1,
      );
      if (score >= 0) scored.push([score, node]);
    }
    scored.sort((a, b) => b[0] - a[0]);
    suggestions = scored.slice(0, 40).map(([, node]) => node);
    suggestionIndex = 0;
    for (const node of nodes) node.dim = !suggestions.includes(node);
    renderSuggest();
    draw();
    updateHud();
  };

  search.addEventListener("input", runSearch);
  search.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      suggestionIndex = Math.min(suggestions.length - 1, suggestionIndex + 1);
      renderSuggest();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      suggestionIndex = Math.max(0, suggestionIndex - 1);
      renderSuggest();
    } else if (event.key === "Enter") {
      const node = suggestions[suggestionIndex];
      if (node) {
        openNode(node.id);
        focusNode(node);
        search.blur();
        search.value = "";
        runSearch();
      }
    } else if (event.key === "Escape") {
      search.value = "";
      search.blur();
      runSearch();
    }
  });
  search.addEventListener("blur", () => setTimeout(() => (suggest.hidden = true), 120));
  search.addEventListener("focus", () => {
    if (suggestions.length) suggest.hidden = false;
  });
  suggest.addEventListener("mousedown", (event) => {
    const item = event.target.closest("li[data-id]");
    if (!item) return;
    event.preventDefault();
    openNode(item.dataset.id);
    focusNode(byId.get(item.dataset.id));
    search.value = "";
    search.blur();
    runSearch();
  });

  /* ------------------------------------------------------- toolbar & keys */

  const hud = document.getElementById("hud");
  const updateHud = () => {
    const visible = nodes.filter((node) => node.visible).length;
    const visibleLinks = links.filter((link) => link.a.visible && link.b.visible).length;
    hud.textContent = `${visible} notes · ${visibleLinks} links · ${Math.round(camera.zoom * 100)}%`;
  };

  const labelsButton = document.getElementById("labels");
  labelsButton.classList.toggle("on", showLabels);
  labelsButton.addEventListener("click", () => {
    showLabels = !showLabels;
    labelsButton.classList.toggle("on", showLabels);
    ls.set("labels", showLabels);
    draw();
  });

  const freezeButton = document.getElementById("freeze");
  const setPaused = (paused) => {
    sim.paused = paused;
    freezeButton.textContent = paused ? "Resume" : "Pause";
    freezeButton.classList.toggle("on", paused);
    if (!paused) {
      sim.settled = false;
      reheat(0.3);
    }
    schedule();
  };
  freezeButton.addEventListener("click", () => setPaused(!sim.paused));

  document.getElementById("fit").addEventListener("click", fit);

  window.addEventListener("keydown", (event) => {
    const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || "");
    if (event.key === "/" && !typing) {
      event.preventDefault();
      search.focus();
      search.select();
    } else if (event.key === "Escape") {
      if (document.activeElement === search) {
        search.value = "";
        search.blur();
        runSearch();
      } else if (panel.classList.contains("open")) {
        closePanel();
      }
    } else if (typing) {
      return;
    } else if (event.key === "f") {
      fit();
    } else if (event.key === "l") {
      labelsButton.click();
    } else if (event.key === " ") {
      event.preventDefault();
      setPaused(!sim.paused);
    }
  });

  window.addEventListener("resize", resize);
  window.addEventListener("beforeunload", () => {
    ls.set("camx", camera.x);
    ls.set("camy", camera.y);
    ls.set("zoom", camera.zoom);
  });

  /* ----------------------------------------------------------------- boot */

  resize();
  applyFilters();
  schedule();

  const openFromHash = () => {
    const id = decodeURIComponent(location.hash.slice(1));
    if (!id || !byId.has(id) || id === selected?.id) return;
    openNode(id);
    focusNode(byId.get(id));
  };
  window.addEventListener("hashchange", openFromHash);
  openFromHash();

  if (ls.get("fitOnce", false) === false) {
    setTimeout(() => {
      fit();
      ls.set("fitOnce", true);
    }, 400);
  }
  updateHud();
})();

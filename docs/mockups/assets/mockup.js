/* Cam UI mockups: shared shell, procedural camera scenes and a small bar chart.
   Usage in a page:
     <body data-crumbs="Cameras / Front door" data-subtitle="Live · LAN · 1080p">
       <div id="tools">...view tools for the topbar...</div>
       <div id="page">...</div>
       <script src="assets/mockup.js"></script>
       <script> CU.ready(() => { CU.scene('#v1', 'porch') }) </script>
   data-bare skips the shell (flows such as sign in). data-fill makes the content
   area fill the window without scrolling (Wall, Camera). */
(function () {
  const $ = (s, r = document) => (typeof s === "string" ? r.querySelector(s) : s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  function rng(seed) {
    let s = seed >>> 0 || 1;
    return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  }

  // ---------- App icon: a camera lens mark in theme colours ----------
  function appIcon(size = 22) {
    return `<svg class="appicon" style="width:${size}px;height:${size}px" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="1" y="1" width="22" height="22" rx="7" fill="color-mix(in srgb, var(--fg) 10%, var(--bg))"/>
      <circle cx="12" cy="12" r="6.6" fill="none" stroke="color-mix(in srgb, var(--fg) 80%, var(--bg))" stroke-width="1.9"/>
      <circle cx="12" cy="12" r="2.9" fill="color-mix(in srgb, var(--fg) 80%, var(--bg))"/>
      <circle cx="13.2" cy="10.8" r="0.9" fill="color-mix(in srgb, var(--fg) 10%, var(--bg))"/>
      <circle cx="18.4" cy="5.6" r="1.1" fill="color-mix(in srgb, var(--fg) 80%, var(--bg))"/>
    </svg>`;
  }

  // ---------- Procedural camera scenes ----------
  // Invented, flat-shaded scenes drawn in a 1600 x 900 frame. opts:
  //   night: grayscale infrared look; time: timestamp text; seed; dim: 0..1 opacity
  //   stamp: false hides the timestamp.
  const SCENES = {
    porch(r) {
      return `
        <rect width="1600" height="900" fill="#8fa5b4"/>
        <rect y="260" width="1600" height="160" fill="#6c7f63"/>
        <path d="M0 330 Q400 300 800 320 T1600 310 V420 H0Z" fill="#59704f"/>
        <rect x="80" y="230" width="260" height="150" fill="#b9aa92"/><path d="M60 235 L210 150 L360 235Z" fill="#6d5a4c"/>
        <rect x="1180" y="240" width="300" height="140" fill="#a8a294"/><path d="M1160 245 L1330 165 L1500 245Z" fill="#5d5450"/>
        <rect y="380" width="1600" height="60" fill="#9a9790"/>
        <path d="M0 440 H1600 V900 H0Z" fill="#6f8a55"/>
        <path d="M620 440 L980 440 L1240 900 L360 900Z" fill="#b5ab9a"/>
        <path d="M640 520 H960 M600 600 H1000 M555 690 H1045 M500 790 H1100" stroke="#a39985" stroke-width="6"/>
        <path d="M0 640 Q120 560 260 620 Q330 700 250 900 H0Z" fill="#4f6b3d"/>
        <circle cx="1330" cy="700" r="95" fill="#4b6a3a"/><circle cx="1420" cy="640" r="80" fill="#557543"/>
        <rect x="1360" y="760" width="90" height="120" rx="10" fill="#8a5a3c"/>
        <rect x="0" y="0" width="140" height="900" fill="#e7ddd0" opacity="0.92"/>
        <rect x="140" y="0" width="22" height="900" fill="#c9bcab"/>
        <rect x="1490" y="0" width="110" height="900" fill="#d8cdbd"/>
        <rect x="190" y="760" width="120" height="70" rx="6" fill="#7b5b44"/><rect x="200" y="742" width="100" height="22" rx="4" fill="#9a7457"/>`;
    },
    driveway(r) {
      return `
        <rect width="1600" height="900" fill="#a9bccb"/>
        <rect y="300" width="1600" height="120" fill="#7d8f74"/>
        <rect x="120" y="190" width="420" height="200" fill="#c7beae"/><path d="M90 200 L330 90 L570 200Z" fill="#665a52"/>
        <rect x="190" y="270" width="70" height="60" fill="#8ea2b0"/><rect x="400" y="270" width="70" height="60" fill="#8ea2b0"/>
        <rect x="980" y="210" width="380" height="180" fill="#b3aa9b"/><path d="M950 220 L1170 120 L1390 220Z" fill="#594f4b"/>
        <circle cx="760" cy="270" r="90" fill="#62805a"/><circle cx="840" cy="300" r="70" fill="#6d8b62"/><rect x="785" y="320" width="18" height="80" fill="#5a4636"/>
        <rect y="400" width="1600" height="70" fill="#5f5f5c"/><path d="M0 435 H1600" stroke="#d9cf8f" stroke-width="5" stroke-dasharray="60 50"/>
        <rect y="470" width="1600" height="430" fill="#78925f"/>
        <path d="M520 470 L1080 470 L1500 900 L100 900Z" fill="#9b9891"/>
        <path d="M800 470 L800 900" stroke="#8c8981" stroke-width="5"/>
        <g transform="translate(560 560)">
          <path d="M20 150 L60 60 Q80 30 130 30 H350 Q400 30 420 60 L470 150 Z" fill="#3e566b"/>
          <rect x="0" y="140" width="490" height="110" rx="26" fill="#4a6780"/>
          <path d="M90 66 H380 L410 140 H70Z" fill="#9fb3c2" opacity="0.85"/>
          <rect x="30" y="170" width="70" height="26" rx="8" fill="#e8e3c8"/><rect x="390" y="170" width="70" height="26" rx="8" fill="#e8e3c8"/>
          <rect x="190" y="200" width="110" height="26" rx="4" fill="#d7d2c4"/>
          <rect x="40" y="240" width="80" height="44" rx="12" fill="#202326"/><rect x="370" y="240" width="80" height="44" rx="12" fill="#202326"/>
        </g>
        <rect x="1380" y="0" width="220" height="900" fill="#cfc3b2"/><rect x="1380" y="0" width="16" height="900" fill="#b4a794"/>`;
    },
    backyard(r) {
      let posts = "";
      for (let x = 0; x < 1600; x += 64) posts += `<rect x="${x}" y="300" width="56" height="230" fill="#8a6a4e"/>`;
      return `
        <rect width="1600" height="900" fill="#25303a"/>
        <circle cx="1280" cy="120" r="40" fill="#d8d3b8" opacity="0.5"/>
        <path d="M0 330 Q300 220 600 300 T1200 260 T1600 290 V520 H0Z" fill="#2f3d33"/>
        ${posts}<rect y="380" width="1600" height="10" fill="#6f553f"/>
        <rect y="520" width="1600" height="380" fill="#4b6b3d"/>
        <path d="M0 900 L0 760 Q400 720 760 760 T1600 740 V900Z" fill="#7d7a73"/>
        <rect x="200" y="200" width="40" height="360" fill="#4a3a2c"/>
        <circle cx="220" cy="190" r="140" fill="#355232"/><circle cx="130" cy="260" r="100" fill="#3d5c38"/><circle cx="320" cy="250" r="110" fill="#3a5735"/>
        <g transform="translate(1040 600)"><rect x="0" y="0" width="160" height="16" rx="4" fill="#cbc4b4"/><rect x="10" y="16" width="10" height="110" fill="#a49d8e"/><rect x="140" y="16" width="10" height="110" fill="#a49d8e"/>
          <rect x="-110" y="40" width="80" height="12" rx="3" fill="#bdb6a6"/><rect x="-110" y="-30" width="12" height="160" fill="#a49d8e"/><rect x="-42" y="52" width="10" height="70" fill="#a49d8e"/></g>
        <g transform="translate(640 560)"><rect x="0" y="0" width="150" height="90" rx="40" fill="#2c2c2c"/><rect x="62" y="90" width="12" height="120" fill="#3a3a3a"/><rect x="20" y="205" width="110" height="10" fill="#3a3a3a"/></g>`;
    },
    nursery(r) {
      let bars = "";
      for (let x = 330; x <= 1170; x += 56) bars += `<rect x="${x}" y="430" width="16" height="300" rx="6" fill="#efe9df"/>`;
      return `
        <rect width="1600" height="900" fill="#d7cbb8"/>
        <rect y="0" width="1600" height="560" fill="#c9d3cf"/>
        <rect x="1080" y="70" width="360" height="300" fill="#e9eef0"/><rect x="1080" y="70" width="360" height="300" fill="none" stroke="#f3efe8" stroke-width="18"/>
        <path d="M1258 70 V370 M1080 220 H1440" stroke="#f3efe8" stroke-width="12"/>
        <path d="M1040 50 Q1060 250 1030 420 H1100 Q1080 230 1100 50Z" fill="#b9a2a7"/><path d="M1420 50 Q1440 250 1410 420 H1480 Q1460 230 1480 50Z" fill="#b9a2a7"/>
        <rect y="560" width="1600" height="340" fill="#bca98f"/>
        <ellipse cx="760" cy="800" rx="520" ry="80" fill="#d9c9ad"/>
        <rect x="300" y="400" width="920" height="40" rx="14" fill="#f4efe6"/>
        ${bars}
        <rect x="300" y="720" width="920" height="40" rx="14" fill="#f4efe6"/>
        <rect x="300" y="400" width="30" height="420" rx="8" fill="#e9e2d6"/><rect x="1190" y="400" width="30" height="420" rx="8" fill="#e9e2d6"/>
        <rect x="350" y="600" width="820" height="120" rx="30" fill="#e8dce8" opacity="0.9"/>
        <path d="M760 0 V170" stroke="#9c8f7f" stroke-width="4"/>
        <path d="M640 170 H880" stroke="#9c8f7f" stroke-width="5"/>
        <circle cx="660" cy="230" r="26" fill="#e7b6a5"/><circle cx="760" cy="250" r="26" fill="#a9c6d9"/><circle cx="860" cy="230" r="26" fill="#d9cf8f"/>
        <path d="M660 170 V204 M760 170 V224 M860 170 V204" stroke="#9c8f7f" stroke-width="3"/>
        <rect x="80" y="440" width="150" height="300" rx="10" fill="#a88f74"/><rect x="95" y="460" width="120" height="80" rx="6" fill="#bea58a"/><rect x="95" y="560" width="120" height="80" rx="6" fill="#bea58a"/>`;
    },
    garage(r) {
      return `
        <rect width="1600" height="900" fill="#9a958c"/>
        <rect y="560" width="1600" height="340" fill="#7e7a73"/>
        <rect x="260" y="120" width="1080" height="440" fill="#c9c4b8"/>
        ${[0, 1, 2, 3, 4].map((i) => `<rect x="260" y="${120 + i * 88}" width="1080" height="6" fill="#b2ac9f"/>`).join("")}
        <rect x="60" y="200" width="160" height="360" fill="#6f6a62"/><rect x="70" y="220" width="140" height="10" fill="#8c867c"/><rect x="70" y="330" width="140" height="10" fill="#8c867c"/><rect x="70" y="440" width="140" height="10" fill="#8c867c"/>
        <rect x="90" y="250" width="40" height="78" fill="#a3553f"/><rect x="140" y="270" width="50" height="58" fill="#4f6b8a"/>
        <rect x="1380" y="380" width="160" height="180" rx="8" fill="#5a5650"/>
        <path d="M600 900 L700 600 H900 L1000 900Z" fill="#8b867e"/>`;
    },
    living(r) {
      return `
        <rect width="1600" height="900" fill="#cfc0a8"/>
        <rect y="600" width="1600" height="300" fill="#9b7f61"/>
        <rect x="120" y="120" width="380" height="300" fill="#b9c8d0"/><rect x="120" y="120" width="380" height="300" fill="none" stroke="#e8dfcf" stroke-width="16"/>
        <rect x="1000" y="220" width="420" height="250" rx="8" fill="#2a2a2a"/><rect x="1180" y="470" width="60" height="40" fill="#3a3a3a"/>
        <rect x="960" y="510" width="500" height="110" rx="8" fill="#7e6a55"/>
        <g transform="translate(250 470)"><rect x="0" y="60" width="620" height="170" rx="40" fill="#6b7f8c"/><rect x="0" y="0" width="620" height="120" rx="40" fill="#748997"/>
          <rect x="30" y="80" width="270" height="80" rx="24" fill="#8399a6"/><rect x="320" y="80" width="270" height="80" rx="24" fill="#8399a6"/></g>
        <rect x="70" y="350" width="10" height="330" fill="#5b4a3a"/><path d="M20 350 H130 L105 270 H45Z" fill="#e9dcc0"/>
        <ellipse cx="760" cy="800" rx="360" ry="60" fill="#b9a27f"/>`;
    },
  };

  function scene(target, kind, o = {}) {
    const host = $(target);
    if (!host) return;
    const r = rng(o.seed ?? kind.length * 7);
    const body = (SCENES[kind] || SCENES.driveway)(r);
    const id = "n" + Math.floor(r() * 1e9);
    const filter = o.night ? "grayscale(1) brightness(0.95) contrast(1.15)" : "saturate(0.92)";
    const time = o.time ?? "2026-12-04 19:42:07";
    const stamp = o.stamp === false ? "" :
      `<text x="1570" y="866" text-anchor="end" font-family="ui-monospace, Menlo, monospace" font-size="30" fill="#fff" opacity="0.86" style="paint-order:stroke" stroke="rgb(0 0 0 / 45%)" stroke-width="5">${time}</text>`;
    host.innerHTML = `<svg viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice" role="img" aria-label="${o.label ?? kind + " camera"}" style="width:100%;height:100%;filter:${filter};opacity:${o.dim ?? 1}">
      <defs><filter id="${id}"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncA type="table" tableValues="0 ${o.night ? 0.16 : 0.07}"/></feComponentTransfer></filter></defs>
      ${body}
      <rect width="1600" height="900" filter="url(#${id})"/>
      ${o.night ? `<rect width="1600" height="900" fill="#000" opacity="0.12"/>` : ""}
      ${stamp}
    </svg>`;
  }

  // ---------- Bar chart (Events header) ----------
  // CU.bars(target, { series:[{color, values}], labels:[start, mid, end], height })
  // Stacked bars, no gridlines or y labels (Mesh UI's header chart style).
  function bars(target, o) {
    const host = $(target);
    if (!host) return;
    const W = 960, H = o.height ?? 120, n = o.series[0].values.length;
    const totals = Array.from({ length: n }, (_, i) => o.series.reduce((a, s) => a + s.values[i], 0));
    const max = Math.max(...totals, 1);
    const bw = W / n, gap = bw * 0.3;
    let rects = "";
    for (let i = 0; i < n; i++) {
      let y = H;
      if (totals[i] === 0) { rects += `<rect x="${i * bw + gap / 2}" y="${H - 2}" width="${bw - gap}" height="2" fill="var(--border-2)"/>`; continue; }
      o.series.forEach((s) => {
        const h = (s.values[i] / max) * (H - 4);
        if (h <= 0) return;
        y -= h;
        rects += `<rect x="${i * bw + gap / 2}" y="${y}" width="${bw - gap}" height="${h}" fill="${s.color}"/>`;
      });
    }
    host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:${H}px" role="img" aria-label="${o.label ?? "Events per hour"}">${rects}</svg>
      <div class="row between xxxs muted" style="margin-top:6px">${(o.labels ?? []).map((l) => `<span>${l}</span>`).join("")}</div>`;
  }

  // ---------- Shell ----------
  function theme() {
    const params = new URLSearchParams(location.search);
    const t = params.get("theme") || localStorage.getItem("cu-theme") || "dark";
    document.documentElement.dataset.theme = t;
    if (params.get("theme") && window === window.top) localStorage.setItem("cu-theme", t);
    return t;
  }

  function shell() {
    const t = theme();
    const body = document.body;
    const page = $("#page");
    if (!page || body.dataset.bare !== undefined) return;

    const parts = (body.dataset.crumbs || "Cameras").split("/").map((c) => c.trim());
    const switcher = body.dataset.switcher !== undefined ? `<i data-lucide="chevron-down"></i>` : "";
    const crumbs = parts.map((c, i) => i === parts.length - 1
      ? `<h1>${c}${switcher}</h1>` : `<a class="c" href="01-wall.html">${c}</a><span class="sep">/</span>`).join("");
    const subtitle = body.dataset.subtitle ? `<span class="subtitle">${body.dataset.subtitle}</span>` : "";
    const tools = $("#tools") ? $("#tools").innerHTML : "";
    const demo = body.dataset.demo !== undefined ? `<span class="demo-badge">Demo</span>` : "";

    const app = document.createElement("div");
    app.className = "app";
    app.innerHTML = `
      <header class="topbar">
        <a class="brand" href="01-wall.html" title="Wall">${appIcon()}<span class="wordmark"><b>Cam</b> <span>UI</span></span></a>
        ${demo}
        <div class="navbtns"><button class="iconbtn" title="Go back (Alt+←)"><i data-lucide="arrow-left"></i></button><button class="iconbtn dis" title="Go forward (Alt+→)"><i data-lucide="arrow-right"></i></button></div>
        <div class="crumbs">${crumbs}${subtitle}</div>
        <div class="viewtools">${tools}</div>
        <div class="top-actions">
          <div class="search"><i data-lucide="search"></i><span>Search or run a command</span><span class="kbd">F1</span></div>
          <a class="iconbtn" href="03-events.html" title="Events (Ctrl+E)"><i data-lucide="bell"></i><span class="dotbadge"></span></a>
          <button class="iconbtn" title="Refresh (F5) · Updated 12s ago"><i data-lucide="refresh-cw"></i></button>
          <button class="iconbtn" id="cu-theme" title="Toggle theme"><i data-lucide="${t === "dark" ? "sun" : "moon"}"></i></button>
          <a class="iconbtn" href="04-settings.html" title="Settings (Ctrl+,)"><i data-lucide="settings"></i></a>
          <div class="winctl"><i data-lucide="minus"></i><i data-lucide="square"></i><i data-lucide="x"></i></div>
        </div>
      </header>
      <div class="content ${body.dataset.fill !== undefined ? "fill" : ""}"></div>`;
    $("#tools")?.remove();
    app.querySelector(".content").appendChild(page);
    const overlay = $("#overlay");
    body.prepend(app);
    if (overlay) body.appendChild(overlay);
    $("#cu-theme").addEventListener("click", () => {
      const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      localStorage.setItem("cu-theme", next);
      location.href = location.pathname;
    });
  }

  const readyFns = [];
  function ready(fn) { readyFns.push(fn); }

  function boot() {
    shell();
    if (document.body.dataset.bare !== undefined) theme();
    readyFns.forEach((f) => f());
    if (window.lucide) window.lucide.createIcons({ attrs: { "stroke-width": 1.9 } });
    document.documentElement.dataset.ready = "1";
  }

  const s = document.createElement("script");
  s.src = "https://unpkg.com/lucide@0.460.0/dist/umd/lucide.min.js";
  s.onload = () => (document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", boot) : boot());
  s.onerror = s.onload;
  document.head.appendChild(s);
  const f = document.createElement("link");
  f.rel = "stylesheet";
  f.href = "https://fonts.googleapis.com/css2?family=Inter:wght@400;450;500;550;600;650;700&display=swap";
  document.head.appendChild(f);

  window.CU = { ready, scene, bars, rng, appIcon, $, $$ };
})();

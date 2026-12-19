/* Cam UI website: the headline's arrival, the header's hairline, the app's
   clickable pages, and the download button that names the visitor's system. No third-party code. */
(function () {
  document.documentElement.classList.add("js");
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  // Headline words arrive one after another, quickly.
  $$("h1 .w").forEach(function (w, i) { w.style.setProperty("--n", i); });

  // Header: a hairline once the page moves.
  var top = $(".top");
  function onScroll() { top.classList.toggle("stuck", scrollY > 8); }
  addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  // Keep the old picture visible until both parts of the next one are ready.
  const app = $("#app"), body = $("#app-body"), theme = $("#app-theme");
  const back = $('[data-page="wall"]'), tiles = $(".hotspots");
  const cameras = $$(".hotspots button").map(button => button.dataset.page);
  let page = "wall", mode = "dark", request = 0;

  async function show(name, color = mode) {
    const id = ++request;
    const parts = ["head", "body"].map(part => {
      const img = new Image();
      img.src = "img/pages/" + name + "-" + color + "-" + part + ".webp";
      return img;
    });
    try {
      await Promise.all(parts.map(img => img.decode()));
    } catch {
      return;
    }
    if (id !== request) return;
    const target = $('[data-page="' + name + '"]');
    const camera = cameras.includes(name);
    const scroll = name === page ? body.scrollTop : 0;
    const oldPage = page;
    page = name;
    mode = color;
    $("#app-head").src = parts[0].src;
    $("#app-page").src = parts[1].src;
    $("#app-page").alt = name === "wall" ? "Four demo cameras on the Cam UI wall" : target.ariaLabel + " in Cam UI";
    body.ariaLabel = $("#app-page").alt;
    app.classList.toggle("light", color === "light");
    theme.ariaLabel = color === "dark" ? "Show the light theme" : "Show the dark theme";
    body.classList.toggle("scroll", name === "events" || name === "settings");
    body.scrollTop = scroll;
    tiles.hidden = name !== "wall";
    back.hidden = name === "wall";
    $("#prev").hidden = $("#next").hidden = !camera;
    $(".note text").textContent = tiles.hidden ? "Back to cameras" : "Click a camera";
    $(".note").classList.toggle("back", tiles.hidden);
    if (oldPage !== name) {
      if (name === "wall") $('[data-page="' + oldPage + '"]').focus({ preventScroll: true });
      else if (oldPage === "wall") back.focus({ preventScroll: true });
    }
  }
  $$("[data-page]").forEach(button => button.addEventListener("click", () => show(button.dataset.page)));
  $("#prev").addEventListener("click", () => show(cameras.at(cameras.indexOf(page) - 1)));
  $("#next").addEventListener("click", () => show(cameras[(cameras.indexOf(page) + 1) % cameras.length]));
  theme.addEventListener("click", () => show(page, mode === "dark" ? "light" : "dark"));
  app.addEventListener("keydown", event => {
    if (event.key === "Escape" && page !== "wall") show("wall");
  });

  // Download: name the visitor's system and lift its card. Phones and tablets get a note instead.
  var ua = navigator.userAgent;
  var mobile = /Android|iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  var os = mobile ? null : /Mac/.test(ua) ? "mac" : /Win/.test(ua) ? "win" : /Linux|X11/.test(ua) ? "linux" : null;
  var main = $("#dl-main"), card = os && $('.os[data-os="' + os + '"]');
  if (main && card) {
    card.classList.add("mine");
    main.href = card.querySelector(".button").href;
    main.querySelector("span").textContent = "Download for " + { linux: "Linux", win: "Windows", mac: "macOS" }[os];
  } else if (mobile) {
    $("#phone-note").hidden = false;
  }
})();

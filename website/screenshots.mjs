// Generate pnpm ui:shot inputs for the interactive preview. Demo data only.
const shots = [];
const clean = `document.querySelector('header [title^="Demo mode"]')?.remove();`;
const wall = `for (const camera of ["Living room","Garage","Shed"]) {
    const res = await window.cam.execute("app.cameras.set", { camera, hidden: true });
    if (!res.ok) throw Error("Cannot prepare demo wall");
  }
  location.hash = "#/";
  await new Promise(done => setTimeout(done, 300));
  document.querySelector('header [aria-label="Refresh"]').click();
  ${clean}`;
for (const theme of ["dark", "light"]) {
  const shot = (name, route, before = clean, height = 860) => shots.push({
    route, theme, themeFile: "none", themeId: theme === "dark" ? "builtin-gruvbox-hard" : undefined,
    scenario: "all_live", size: "1400x" + height, scale: 1.5, wait: 2100, before,
    out: name + "-" + theme + ".png",
  });
  shot("wall", "#/settings", wall);
  for (const [i, name] of ["front-door", "driveway", "backyard", "nursery"].entries()) {
    shot(name, "#/camera/wyze%3A02DE0000000" + (i + 1));
  }
  shot("events", "#/events", clean, 1650);
  shot("settings", "#/settings", clean, 2600);
}
console.log(JSON.stringify(shots));

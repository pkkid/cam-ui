// Executed inside the offscreen demo renderer by ui:shot.
const route = location.hash;
const find = s => document.querySelector(s);
const assert = (value, message) => { if (!value) throw new Error(message); };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms ?? 80));
const grid = () => find('[data-video-overlay] [role="group"]');
const cells = () => [...grid().children];
const count = () => cells().filter(cell => cell.ariaPressed === "true").length;
const button = label => [...document.querySelectorAll('[data-place="detection-zone"] button')].find(b => b.textContent.trim() === label);
const click = async label => { button(label).click(); await pause(); };
const press = key => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
const video = find("video[data-camera-video]");
const stream = video.srcObject, frames = video.getVideoPlaybackQuality().totalVideoFrames;
const read = async () => (await window.cam.execute("camera.settings.get", {camera: video.dataset.cameraVideo, group:"zone"})).result;
const original = await read();
const talk = find('[aria-label="Hold to talk"]');
assert(stream && frames && talk, "Expected live video with Talk");
let talkPressed = false;
talk.addEventListener("keydown", () => talkPressed = true);
find('[aria-label="Unmute"]').click();
const overview = () => {
  for (const name of ["motionDetection", "notifications"]) {
    const master = find('[aria-labelledby="control-' + name + '"]');
    assert(master?.ariaChecked === "true" && !master.disabled, "Missing confirmed overview switch " + name);
  }
  assert(find('[data-category="detection"]') && find('[data-category="zone"]'), "Missing detection destinations");
};
overview();
const link = find('[data-category="zone"]');
link.focus();
link.click();
await pause(240);
assert(cells().length === 91 && count() === 36, "Wrong zone");
assert(!find('[aria-labelledby="control-motionDetection"]'), "Overview switch duplicated in zone");
find('header [aria-label="Go back"]').click();
await pause();
assert(!grid() && document.activeElement === link, "Back did not restore zone link");
overview();
link.click();
await pause(240);
cells()[0].focus();
assert(!press("ArrowRight") && document.activeElement === cells()[1], "Arrow navigation");
assert(!press(" "), "Space escaped the editor");
await pause();
assert(count() === 37 && !talkPressed && talk.ariaPressed === "false", "Space or Talk");
await click("Undo");
await click("Clear");
assert(!count() && button("Save").disabled, "Allowed empty zone");
const pointer = (type, i) => {
  const r = cells()[i].getBoundingClientRect();
  cells()[i].dispatchEvent(new PointerEvent(type, { pointerId: 3, button: 0, buttons: type === "pointerup" ? 0 : 1, bubbles: true,
    cancelable: true, clientX: r.left + r.width/2, clientY: r.top + r.height/2 }));
};
const drag = async () => { pointer("pointerdown", 0); pointer("pointermove", 3); pointer("pointerup", 7); await pause(); };
await drag();
assert(count() === 8, "Gaps in stroke");
await click("Undo");
assert(!count(), "Undo was not per stroke");
await click("Select all");
await click("Erase");
await drag();
assert(count() === 83, "Erase missed cells");
button("Cancel").focus();
await click("Cancel");
assert(count() === 36 && document.activeElement === button("Cancel"), "Cancel or focus lost");
await click("Clear");
cells()[1].focus();
press(" ");
await pause();
await click("Save");
const dialogButton = label => [...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === label);
assert(dialogButton("Save zone"), "Coverage confirmation missing");
dialogButton("Cancel").click();
await pause(350);
assert(count() === 1 && (await read()).fields.mask.value === original.fields.mask.value, "Cancelled save wrote to camera");
press("]");
await pause(200);
assert(dialogButton("Discard changes"), "Camera switch ignored dirty draft");
dialogButton("Cancel").click();
await pause(350);
assert(location.hash === route && count() === 1, "Camera changed despite Cancel");
await click("Save");
dialogButton("Save zone").click();
await pause(400);
assert(count() === 1 && button("Save").disabled && (await read()).fields.mask.value[1] === "1", "Save was not verified");
assert(original.view === (await read()).view && !find('[data-slot="ptz-crosshair"]'), "Editor moved camera");
assert(stream === video.srcObject && video.getVideoPlaybackQuality().totalVideoFrames > frames && find('[aria-label="Mute"]'), "Playback or audio changed");
await click("Select all");
press("]");
await pause(240);
dialogButton("Discard changes").click();
await pause(700);
assert(location.hash !== route && !grid(), "Old grid on another camera");
find('[title^="Previous camera"]').click();
await pause(1700);
find('[data-category="zone"]').click();
await pause(300);
assert(count() === 1, "Discarded draft leaked");
await click("Clear");
for (let row = 3; row < 7; row++) {
  pointer("pointerdown", row * 13 + 3);
  pointer("pointerup", row * 13 + 8 + Math.floor(row / 2));
}
await pause();
assert(count() === 32, "Paint after switch");
await click("Undo");
assert(count() === 23, "Grouped multiple strokes together");
const live = find("video[data-camera-video]");
live.pause();
await pause();
assert(!grid() && button("Save").disabled && button("Clear").disabled, "Editing without video");
await live.play();
await pause(250);
assert(count() === 23, "Lost draft on playback interruption");
const state = await read();
const external = await window.cam.execute("camera.detection_zone.set", {
  camera: state.camera, enabled: false, mask: state.fields.mask.value,
  expected: { enabled: true, mask: state.fields.mask.value, view: state.view },
});
assert(external.ok, "External edit failed");
await click("Save");
if (dialogButton("Save zone")) dialogButton("Save zone").click();
await pause(400);
assert(button("Reload") && button("Save").disabled && !(await read()).fields.enabled.value, "Stale editor overwrote external change");
await click("Reload");
assert(!grid(), "Reload did not show disabled zone");
find('[aria-labelledby="use-zone"]').click();
await pause();
assert(count() === 1, "Off did not retain the saved selection");
await click("Clear");
for (let row = 3; row < 7; row++) {
  pointer("pointerdown", row * 13 + 3);
  pointer("pointerup", row * 13 + 8 + Math.floor(row / 2));
}
await pause();
assert(count() === 32, "Painting retained zone");

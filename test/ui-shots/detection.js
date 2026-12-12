// Run by ui:shot in the offscreen demo. Keep the same muted player across pages.
const find = selector => document.querySelector(selector);
const button = text => [...document.querySelectorAll("button")].find(el => el.textContent.trim() === text);
const check = (ok, message) => { if (!ok) throw new Error(message); };
const until = async (test, message) => {
  const deadline = Date.now() + 8000;
  // Give React a render before checking. The last drag value can still be on screen.
  do {
    await new Promise(resolve => setTimeout(resolve, 50));
    check(Date.now() < deadline, message);
  } while (!test());
};
const master = '[aria-labelledby="control-motionDetection"]';
const warning = '[aria-label="Motion warning"]';
const confirmed = (selector, value) => find(selector)?.ariaChecked === String(value) && !find(selector).hasAttribute("data-disabled");
const motion = value => confirmed(master, value) && document.querySelectorAll(master).length === 1;
const overview = find('[data-category="detection"]');
const video = find("video[data-camera-video]");
await until(() => video?.srcObject && video.getVideoPlaybackQuality().totalVideoFrames && motion(true), "Missing live demo or master");
const player = video.srcObject;
const frames = video.getVideoPlaybackQuality().totalVideoFrames;
check(video.muted && find('[aria-label="Unmute"]'), "Expected muted demo");
for (const id of ["detection", "zone", "rules", "storage", "image", "lights"]) {
  check(document.querySelectorAll(`[data-category="${id}"]`).length === 1, "Missing or duplicate destination " + id);
}
const read = async (group = "detection") => (await window.cam.execute("camera.settings.get", {
  camera: video.dataset.cameraVideo, group, fresh: true,
})).result.fields;

const recording = async () => JSON.stringify([await read("storage"), await read("image"), await read("rules")]);
const originalRecording = await recording();
const originalLights = await read("lights");

overview.focus();
overview.click();
await until(() => button("Detection zone") && motion(true), "Missing zone link or duplicate master");
const slider = find('[aria-label="Sound sensitivity"]');
check(slider.min === "5" && slider.step === "5" && slider.max === "95", "Wrong sound bounds");
for (const value of [40, 50]) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(slider, String(value));
  slider.dispatchEvent(new Event("input", { bubbles: true }));
  await new Promise(requestAnimationFrame);
}
check((await read()).soundSensitivity.value === 35, "Wrote before slider commit");
slider.dispatchEvent(new Event("change", { bubbles: true }));
await until(() => find('[aria-label="Sound sensitivity"]:enabled')?.value === "50" && confirmed(warning, false), "Slider commit failed");
check((await read()).soundSensitivity.value === 50, "Wrong sensitivity after commit");

find(warning).click();
await until(() => button("Enable"), "Missing warning confirmation");
button("Cancel").click();
await until(() => !find('[role="dialog"]') && confirmed(warning, false), "Warning did not cancel");
check(!(await read()).motionWarning.value, "Cancel armed the warning");
find(warning).click();
await until(() => button("Enable"), "Missing second confirmation");
button("Enable").click();
await until(() => !find('[role="dialog"]') && confirmed(warning, true), "Warning did not enable");
const choice = find('[aria-label="Warning sound"]');
choice.focus();
choice.click();
const tone = () => [...document.querySelectorAll('[role="option"]')].find(el => el.textContent.includes("Wyze tone"));
await until(tone, "Missing tone choice");
tone().click();
await until(() => find('[aria-label="Warning sound"]')?.textContent.includes("Wyze tone") && motion(true), "Tone selection failed");
check((await read()).warningSound.value === "tone" && video.muted, "Selection changed playback or failed to save");
find('[aria-label="Motion tagging"]').click();
await until(() => confirmed('[aria-label="Motion tagging"]', false), "Tagging did not change");

check(JSON.stringify(await read("lights")) === JSON.stringify(originalLights), "Detection changed lighting");
check(await recording() === originalRecording, "Detection changed recording settings");

find(master).click();
await until(() => button("Turn off motion detection"), "Missing motion confirmation");
button("Turn off motion detection").click();
await until(() => !find('[role="dialog"]') && motion(false), "Motion change failed");
const link = button("Detection zone");
link.focus();
link.click();
const grid = () => find('[data-video-overlay] [role="group"]');
await until(() => grid()?.children.length === 144 && button("Back to Detection"), "Zone page or Back missing");
check(!find(master) && find('[aria-labelledby="use-zone"]'), "Unexpected zone controls");
button("Back to Detection").click();
await until(() => !grid() && motion(false) && button("Detection zone"), "Back lost the confirmed motion state");
check(find('[aria-label="Warning sound"]')?.textContent.includes("Wyze tone"), "Back lost the tone");
button("Back to Camera settings").click();
await until(() => document.activeElement === overview && motion(false), "Overview lost focus or motion state");
find(master).click();
await until(() => motion(true), "Overview did not restore motion");
find('[data-category="rules"]').click();
await until(() => find('[data-slot="event-rules"]'), "Event recording is missing");
button("Back to Camera settings").click();
await until(() => motion(true), "Quick control missing after Event recording");
const detection = await read();
find('[data-category="lights"]').click();
const brightness = () => find('[aria-label="Brightness"]');
const output = '[aria-labelledby="control-spotlight"]';
await until(() => brightness()?.textContent.includes("High") && confirmed(output, false), "Unexpected lighting state");
brightness().click();
const low = () => [...document.querySelectorAll('[role="option"]')].find(el => el.textContent.trim() === "Low");
await until(low, "Missing Low brightness");
low().click();
await until(() => button("Save") && !button("Save").disabled, "Missing lighting Save");
button("Save").click();
await until(() => !button("Save") && brightness()?.textContent.includes("Low") && confirmed(output, false), "Lighting did not save");
const lights = await read("lights");
check(lights.brightness.value === "low" && lights.spotlight.value === false, "Policy change affected lamp output");
check(JSON.stringify(await read()) === JSON.stringify(detection), "Lighting changed detection");
check(await recording() === originalRecording && video.muted, "Recording or playback changed");
button("Back to Camera settings").click();
await until(() => motion(true), "Quick control missing after Lighting");
overview.click();
await until(() => motion(true) && button("Detection zone"), "Detail did not reflect overview");
check(video === find("video[data-camera-video]") && player === video.srcObject && video.muted
  && video.getVideoPlaybackQuality().totalVideoFrames > frames, "Player changed, unmuted or stalled");

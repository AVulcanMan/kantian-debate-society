import {
  formatRoundLabel,
  getTabroomRounds,
  getTabroomStatus,
  getTabroomSync,
  startTabroomPairing,
  summarizeTabroomRounds,
  syncProgress,
  triggerTabroomSync,
  TabroomApiError,
  unlinkTabroom,
} from "./tabroom-client.js";

const $ = (selector) => document.querySelector(selector);
const notice = (message) => { const element = $("#notice"); element.textContent = message; element.hidden = !message; };
const showError = async (response) => { let payload = {}; try { payload = await response.json(); } catch {} throw new Error(payload.error || `Request failed (${response.status})`); };
let tabroomPollTimer = null;
let tabroomRunId = null;
let tabroomLinkPollTimer = null;

function tabroomMessage(message, kind = "muted") {
  const target = $("#tabroom-message");
  if (!target) return;
  target.textContent = message;
  target.className = kind;
}

function renderTabroomProgress(run) {
  const progress = syncProgress(run);
  const bar = $("#tabroom-progress");
  const label = $("#tabroom-progress-label");
  if (!bar || !label) return;
  bar.value = progress.percent;
  label.textContent = progress.label;
  bar.parentElement.hidden = false;
  if (progress.terminal) {
    const detail = run?.errors?.length ? ` · ${run.errors.length} issue${run.errors.length === 1 ? "" : "s"}` : "";
    label.textContent = `${progress.label}${detail}`;
  }
}

function renderTabroomRounds(payload) {
  const rounds = Array.isArray(payload?.rounds) ? payload.rounds : [];
  const summary = summarizeTabroomRounds(rounds);
  const summaryTarget = $("#tabroom-summary");
  const target = $("#tabroom-rounds-list");
  if (!summaryTarget || !target) return;
  summaryTarget.textContent = rounds.length
    ? `${summary.total} rounds · ${summary.wins} wins · ${summary.losses} losses · ${summary.eliminations} elimination${summary.eliminations === 1 ? "" : "s"}`
    : "No synced rounds yet.";
  target.replaceChildren();
  if (!rounds.length) {
    target.innerHTML = '<p class="muted">Link Tabroom to sync rounds.</p>';
    return;
  }
  for (const round of rounds.slice(0, 20)) {
    const card = document.createElement("article");
    card.className = "card round-card";
    const heading = document.createElement("h3");
    heading.textContent = formatRoundLabel(round);
    const result = document.createElement("span");
    result.className = `round-result result-${round.result || "unknown"}`;
    result.textContent = round.result || "unknown";
    const meta = document.createElement("small");
    meta.textContent = [round.date, round.side, round.isElim ? "Elimination" : "Prelim", round.speakerPoints != null ? `SP ${round.speakerPoints}` : ""].filter(Boolean).join(" · ");
    card.append(heading, result, meta);
    target.append(card);
  }
  if (rounds.length > 20) {
    const more = document.createElement("p");
    more.className = "muted";
    more.textContent = `Showing 20 of ${rounds.length} rounds.`;
    target.append(more);
  }
}

function setTabroomControls(linked) {
  $("#tabroom-link-start").disabled = false;
  $("#tabroom-sync").disabled = !linked;
  $("#tabroom-unlink").disabled = !linked;
  $("#tabroom-status").textContent = linked ? "Linked" : "Not linked";
  $("#tabroom-status").className = `pill ${linked ? "pill-ok" : "pill-muted"}`;
}

async function loadTabroom() {
  const status = $("#tabroom-status");
  if (!status) return;
  status.textContent = "Checking…";
  try {
    const state = await getTabroomStatus();
    const linked = state.linked === true;
    setTabroomControls(linked);
    if (linked) renderTabroomRounds(await getTabroomRounds(100));
    else renderTabroomRounds({ rounds: [] });
    tabroomMessage(linked ? "Session encrypted." : "Link with the browser extension. KDS never receives your password.");
  } catch (error) {
    setTabroomControls(false);
    tabroomMessage(error instanceof TabroomApiError && error.status === 401 ? "Sign in through Cloudflare Access to manage Tabroom." : "Tabroom is temporarily unavailable. Try again shortly.", "muted");
  }
}

function watchForTabroomLink() {
  if (tabroomLinkPollTimer) clearInterval(tabroomLinkPollTimer);
  let attempts = 0;
  tabroomLinkPollTimer = setInterval(async () => {
    attempts += 1;
    try {
      const state = await getTabroomStatus();
      if (state.linked === true || attempts >= 48) {
        clearInterval(tabroomLinkPollTimer);
        tabroomLinkPollTimer = null;
      }
      if (state.linked === true) {
        await loadTabroom();
        tabroomMessage("Tabroom linked. Select Sync now.");
      }
    } catch {
      if (attempts >= 48) {
        clearInterval(tabroomLinkPollTimer);
        tabroomLinkPollTimer = null;
      }
    }
  }, 2500);
}

$("#tabroom-link-start")?.addEventListener("click", async () => {
  const button = $("#tabroom-link-start");
  button.disabled = true;
  tabroomMessage("Starting secure pairing…");
  try {
    const payload = await startTabroomPairing();
    $("#tabroom-challenge").textContent = payload.challenge || "Challenge issued";
    $("#tabroom-link-help").hidden = false;
    tabroomMessage("Open the KDS Tabroom Linker extension.");
    watchForTabroomLink();
  } catch (error) {
    button.disabled = false;
    tabroomMessage(error.message || "Could not start pairing.", "muted");
  }
});

$("#copy-tabroom-challenge")?.addEventListener("click", async () => {
  const challenge = $("#tabroom-challenge").textContent;
  try {
    await navigator.clipboard.writeText(challenge);
    tabroomMessage("Challenge copied. Expires in five minutes.");
  } catch {
    tabroomMessage("Select the challenge and copy it manually.", "muted");
  }
});

async function pollTabroomRun(runId) {
  tabroomRunId = runId;
  if (tabroomPollTimer) clearInterval(tabroomPollTimer);
  const check = async () => {
    try {
      const payload = await getTabroomSync(runId);
      const run = payload.run || payload;
      renderTabroomProgress(run);
      const progress = syncProgress(run);
      if (progress.terminal) {
        clearInterval(tabroomPollTimer);
        tabroomPollTimer = null;
        tabroomRunId = null;
        tabroomMessage(progress.status === "completed" ? "Tabroom sync complete." : "Tabroom sync finished with some issues.", progress.status === "completed" ? "muted" : "muted");
        await loadTabroom();
      }
    } catch (error) {
      clearInterval(tabroomPollTimer);
      tabroomPollTimer = null;
      tabroomRunId = null;
      tabroomMessage(error.message || "Could not read sync progress.", "muted");
    }
  };
  await check();
  if (tabroomRunId) tabroomPollTimer = setInterval(check, 2500);
}

$("#tabroom-sync")?.addEventListener("click", async () => {
  const button = $("#tabroom-sync");
  button.disabled = true;
    tabroomMessage("Starting sync…");
  try {
    const payload = await triggerTabroomSync();
    if (!payload.runId) throw new Error("Sync did not return a run id.");
    renderTabroomProgress(payload.run || { status: "queued", entriesDone: 0, totalEntries: 0 });
    await pollTabroomRun(payload.runId);
  } catch (error) {
    tabroomMessage(error.message || "Could not start sync.", "muted");
  } finally {
    button.disabled = false;
  }
});

$("#tabroom-unlink")?.addEventListener("click", async () => {
  if (!window.confirm("Unlink your Tabroom session from KDS?")) return;
  const button = $("#tabroom-unlink");
  button.disabled = true;
  try {
    await unlinkTabroom();
    if (tabroomLinkPollTimer) clearInterval(tabroomLinkPollTimer);
    tabroomLinkPollTimer = null;
    $("#tabroom-link-help").hidden = true;
    renderTabroomRounds({ rounds: [] });
    setTabroomControls(false);
    tabroomMessage("Tabroom unlinked.");
  } catch (error) {
    button.disabled = false;
    tabroomMessage(error.message || "Could not unlink Tabroom.", "muted");
  }
});

if (location.hash === '#tabroom') loadTabroom().catch(() => {});
window.addEventListener('hashchange', () => { if (location.hash === '#tabroom') loadTabroom().catch(() => {}); });

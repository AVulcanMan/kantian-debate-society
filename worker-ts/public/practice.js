/* Browser-only debate practice studio. Content and deterministic helpers live in
 * drill-data.js and drill-core.js so this surface can scale without AI calls. */

const ROOT = document.querySelector("#drills");
const STORE_KEY = "kds-practice-studio-v2";
const STORE_MAX_BYTES = 100_000;
const MAX_ATTEMPTS = 100;

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

const state = {
  core: {},
  drills: [],
  filtered: [],
  selectedId: null,
  session: null,
  storage: { attempts: [], progress: {} },
  circuit: [],
  timer: { interval: null, remaining: 0, running: false },
  audio: { recorder: null, stream: null, chunks: [], url: null, startedAt: 0 },
};

function cleanText(value, fallback = "") {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function arrayOf(value) {
  return Array.isArray(value) ? value : [];
}

function numberOr(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function externalUrl(value, moment = "") {
  try {
    const url = new URL(String(value || ""), window.location.href);
    if (!["http:", "https:"].includes(url.protocol)) return "";
    const match = String(moment).match(/^(?:(\d+):)?(\d+):(\d{2})/);
    if (match && /(^|\.)youtube\.com$/i.test(url.hostname)) {
      const seconds = Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
      url.searchParams.set("t", `${seconds}s`);
    }
    return url.href;
  } catch (_) { return ""; }
}

function wordsFromText(text) {
  const value = String(text || "").trim();
  if (!value) return 0;
  return (value.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) || value.match(/\S+/g) || []).length;
}

function countWords(text) {
  if (typeof state.core.countWords === "function") {
    try {
      const result = Number(state.core.countWords(String(text || "")));
      if (Number.isFinite(result) && result >= 0) return Math.floor(result);
    } catch (_) { /* use the same visible mechanical fallback if a helper misbehaves */ }
  }
  return wordsFromText(text);
}

function safeRead() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw || raw.length > STORE_MAX_BYTES * 2) return { attempts: [], progress: {} };
    const parsed = JSON.parse(raw);
    return {
      attempts: Array.isArray(parsed?.attempts) ? parsed.attempts.slice(0, MAX_ATTEMPTS) : [],
      progress: parsed?.progress && typeof parsed.progress === "object" ? parsed.progress : {},
    };
  } catch (_) {
    return { attempts: [], progress: {} };
  }
}

function safeWrite() {
  const bounded = {
    attempts: state.storage.attempts.slice(0, MAX_ATTEMPTS).map((attempt) => ({ ...attempt })),
    progress: state.storage.progress,
  };
  let encoded = "";
  try { encoded = JSON.stringify(bounded); } catch (_) { return false; }
  if (encoded.length > STORE_MAX_BYTES) {
    bounded.attempts = bounded.attempts.slice(0, 35);
    try { encoded = JSON.stringify(bounded); } catch (_) { return false; }
  }
  if (encoded.length > STORE_MAX_BYTES) {
    for (const attempt of bounded.attempts) delete attempt.notes;
    try { encoded = JSON.stringify(bounded); } catch (_) { return false; }
  }
  if (encoded.length > STORE_MAX_BYTES) return false;
  try { localStorage.setItem(STORE_KEY, encoded); return true; } catch (_) { return false; }
}

function moduleDrills(module) {
  const candidates = [module?.DRILLS, module?.drills, module?.DRILL_DATA, module?.default?.DRILLS, module?.default?.drills, module?.default];
  return candidates.find(Array.isArray) || [];
}

function normalizeScenario(raw, fallbackLabel = "Reusable scenario") {
  const source = raw && typeof raw === "object" ? raw : {};
  const provenance = source.source && typeof source.source === "object" ? source.source : {};
  return {
    id: cleanText(source.id, fallbackLabel.toLowerCase().replace(/[^a-z0-9]+/g, "-")),
    label: cleanText(source.label || source.title || source.name || source.id, fallbackLabel),
    setup: cleanText(source.setup || source.context || source.background, "A debater introduces the argument in a live round."),
    trigger: cleanText(source.trigger || source.event, "The opposing team presses for a precise answer."),
    opponentClaim: cleanText(source.opponentClaim || source.opponent_claim || source.claim || source.argument || source.task, "Their claim survives only if its hinge remains unanswered."),
    task: cleanText(source.task || source.assignment, "Answer the contested hinge as if this were the next speech."),
    constraints: arrayOf(source.constraints).map((value) => cleanText(value)).filter(Boolean).slice(0, 6),
    rubric: arrayOf(source.rubric).map((criterion, criterionIndex) => typeof criterion === "string"
      ? { id: `criterion-${criterionIndex + 1}`, label: criterion, description: "Did this move earn its place?" }
      : { id: cleanText(criterion?.id, `criterion-${criterionIndex + 1}`), label: cleanText(criterion?.label || criterion?.name, `Criterion ${criterionIndex + 1}`), description: cleanText(criterion?.description || criterion?.prompt, "Did this move earn its place?") }).slice(0, 5),
    coachNotes: arrayOf(source.coachNotes || source.coach_notes).map((value) => cleanText(value)).filter(Boolean).slice(0, 5),
    source: {
      label: cleanText(provenance.label),
      url: externalUrl(provenance.url, provenance.moment),
      moment: cleanText(provenance.moment),
      note: cleanText(provenance.note),
    },
  };
}

function normalizeDrill(raw, index) {
  const source = raw && typeof raw === "object" ? raw : {};
  const id = cleanText(source.id || source.slug, `drill-${index + 1}`);
  const rawScenarios = arrayOf(source.variants?.length ? source.variants : source.scenarios);
  const baseScenario = normalizeScenario(source.scenario || rawScenarios[0] || source, "Round scenario");
  const additionalScenarios = rawScenarios.slice(source.scenario || rawScenarios[0] ? 1 : 0).map((item, scenarioIndex) => normalizeScenario(item, `Scenario ${scenarioIndex + 2}`));
  const scenarios = [baseScenario, ...additionalScenarios];
  const rawStages = arrayOf(source.stages).length ? arrayOf(source.stages) : arrayOf(source.steps);
  const economyTargets = source.id === "word-economy-ladder" ? [50, 25, 15] : [];
  const stages = (rawStages.length ? rawStages : [source]).map((stage, stageIndex) => {
    const item = stage && typeof stage === "object" ? stage : {};
    const rubric = arrayOf(item.rubric || source.rubric).map((criterion, criterionIndex) => {
      if (typeof criterion === "string") return { id: `criterion-${criterionIndex + 1}`, label: criterion, description: "Did this move earn its place?" };
      return { id: cleanText(criterion?.id, `criterion-${criterionIndex + 1}`), label: cleanText(criterion?.label || criterion?.name, `Criterion ${criterionIndex + 1}`), description: cleanText(criterion?.description || criterion?.prompt, "Did this move earn its place?") };
    });
    return {
      id: cleanText(item.id, `${id}-stage-${stageIndex + 1}`),
      label: cleanText(item.label || item.title, `Stage ${stageIndex + 1}`),
      prompt: cleanText(item.prompt || item.task || item.instruction || (typeof stage === "string" ? stage : "") || source.instructions || source.prompt, "Answer the narrowest point of clash in one clean move."),
      wordLimit: numberOr(item.wordLimit ?? item.maxWords ?? source.wordLimit ?? economyTargets[stageIndex] ?? Number(String(stage).match(/(\d+)\s+words?/)?.[1]), 150),
      timeLimitSec: numberOr(item.timeLimitSec ?? item.timeLimit ?? source.timeLimitSec ?? Number(String(stage).match(/(\d+)[ -]seconds?/)?.[1]), 90),
      constraints: arrayOf(item.constraints || source.constraints).map((value) => cleanText(value)).filter(Boolean).slice(0, 6),
      successCriteria: arrayOf(item.successCriteria || item.success_criteria || source.successCriteria).map((value) => cleanText(value)).filter(Boolean).slice(0, 6),
      coachNote: cleanText(item.coachNote || item.coach_note || source.coachNote, "Read your answer aloud. Keep the claim, warrant, and consequence in the order your judge can flow."),
      rubric: rubric.length ? rubric.slice(0, 5) : [
        { id: "clash", label: "Clash", description: "Did I answer the specific hinge?" },
        { id: "economy", label: "Economy", description: "Could I remove words without losing the warrant?" },
        { id: "judge", label: "Judgeability", description: "Could a judge explain why this changes the round?" },
      ],
    };
  });
  const tags = arrayOf(source.skillTags || source.tags || source.skills).map((tag) => cleanText(tag)).filter(Boolean).slice(0, 8);
  return {
    id,
    title: cleanText(source.title || source.name, "Untitled drill"),
    category: cleanText(source.category || source.skill || source.type, "General technique"),
    skill: cleanText(source.skill || source.category, "General technique"),
    format: cleanText(Array.isArray(source.format) ? source.format.join(" / ") : source.format || source.formats?.join?.(" / "), "Open format"),
    formats: arrayOf(source.formats || source.format).flatMap((value) => Array.isArray(value) ? value : [value]).map((value) => cleanText(value)).filter(Boolean),
    difficulty: cleanText(source.difficulty || source.level, "Intermediate"),
    description: cleanText(source.description || source.summary || arrayOf(source.objectives)[0] || source.instructions, "Focused debate practice."),
    skillTags: [...tags, ...arrayOf(source.objectives).map((value) => cleanText(value)).filter(Boolean).slice(0, 2)],
    scenarios: scenarios.length ? scenarios : [baseScenario],
    stages,
    sourceNote: cleanText(source.sourceNote || source.source_note),
  };
}

function escapeKey(value) { return String(value).replace(/[^a-z0-9_-]/gi, "-"); }

function formatDate(dateValue) {
  try { return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(dateValue)); } catch (_) { return "recently"; }
}

function dayKey(value = Date.now()) {
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function hash(value) {
  let result = 2166136261;
  for (const character of String(value)) result = Math.imul(result ^ character.charCodeAt(0), 16777619);
  return result >>> 0;
}

function renderSelect(selector, values, emptyText) {
  const select = $(selector, ROOT);
  if (!select) return;
  const previous = select.value;
  select.replaceChildren(new Option(emptyText, ""));
  [...new Set(values.map((value) => cleanText(value)).filter(Boolean))].sort((a, b) => a.localeCompare(b)).forEach((value) => select.append(new Option(value, value)));
  select.value = previous;
}

function renderFilters() {
  renderSelect("#practice-category", state.drills.map((drill) => drill.category), "All categories");
  renderSelect("#practice-format", state.drills.flatMap((drill) => drill.formats), "All formats");
  renderSelect("#practice-difficulty", state.drills.map((drill) => drill.difficulty), "Any level");
}

function drillMatches(drill) {
  const query = cleanText($("#practice-query", ROOT)?.value).toLowerCase();
  const category = $("#practice-category", ROOT)?.value || "";
  const format = $("#practice-format", ROOT)?.value || "";
  const difficulty = $("#practice-difficulty", ROOT)?.value || "";
  const haystack = [drill.title, drill.description, drill.category, drill.format, drill.difficulty, ...drill.skillTags, ...drill.stages.map((stage) => stage.prompt)].join(" ").toLowerCase();
  return (!query || haystack.includes(query)) && (!category || drill.category === category) && (!format || drill.formats.includes(format)) && (!difficulty || drill.difficulty === difficulty);
}

function renderLibrary() {
  state.filtered = state.drills.filter(drillMatches);
  const list = $("#practice-drill-list", ROOT);
  const count = $("#practice-result-count", ROOT);
  if (!list) return;
  list.setAttribute("aria-busy", "false");
  list.replaceChildren();
  if (count) count.textContent = `${state.filtered.length} ${state.filtered.length === 1 ? "drill" : "drills"}`;
  if (!state.filtered.length) {
    const empty = document.createElement("p"); empty.className = "muted"; empty.textContent = "No matching drills."; list.append(empty); return;
  }
  for (const drill of state.filtered) {
    const card = document.createElement("article"); card.className = "practice-drill-card"; card.dataset.drillId = drill.id;
    if (state.selectedId === drill.id) card.classList.add("is-active");
    const label = document.createElement("span"); label.className = "practice-micro-label"; label.textContent = drill.category; card.append(label);
    const title = document.createElement("h4"); title.textContent = drill.title; card.append(title);
    const description = document.createElement("p"); description.textContent = drill.description; card.append(description);
    const meta = document.createElement("div"); meta.className = "practice-drill-meta";
    [drill.formats.join(" / ") || drill.format, drill.difficulty, `${drill.stages.length} ${drill.stages.length === 1 ? "stage" : "stages"}`].forEach((value) => { const item = document.createElement("span"); item.textContent = value; meta.append(item); }); card.append(meta);
    const actions = document.createElement("div"); actions.className = "practice-drill-actions";
    const open = document.createElement("button"); open.className = "button"; open.type = "button"; open.dataset.action = "open-drill"; open.dataset.drillId = drill.id; open.textContent = state.selectedId === drill.id ? "Restart drill" : "Open drill"; actions.append(open);
    card.append(actions); list.append(card);
  }
}

function dailyDrills() {
  if (!state.drills.length) return [];
  const start = hash(dayKey()) % state.drills.length;
  const result = [];
  for (let offset = 0; result.length < Math.min(3, state.drills.length); offset += 1) {
    const item = state.drills[(start + offset * 7) % state.drills.length];
    if (!result.some((drill) => drill.id === item.id)) result.push(item);
  }
  return result;
}

function hasDoneToday(drillId) {
  return state.storage.attempts.some((attempt) => attempt.drillId === drillId && dayKey(attempt.submittedAt) === dayKey());
}

function renderCircuit() {
  state.circuit = dailyDrills();
  const list = $("#practice-circuit-list", ROOT);
  if (!list) return;
  $("#practice-circuit-date", ROOT).textContent = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" }).format(new Date());
  list.replaceChildren();
  state.circuit.forEach((drill, index) => {
    const row = document.createElement("div"); row.className = "practice-circuit-item"; if (hasDoneToday(drill.id)) row.classList.add("is-done");
    const number = document.createElement("span"); number.className = "practice-circuit-number"; number.textContent = String(index + 1); row.append(number);
    const title = document.createElement("strong"); title.textContent = drill.title; row.append(title);
    const stateText = document.createElement("small"); stateText.textContent = hasDoneToday(drill.id) ? "done" : `${drill.stages.length} stage${drill.stages.length === 1 ? "" : "s"}`; row.append(stateText); list.append(row);
  });
}

function progressFor(drillId) {
  return state.storage.progress[drillId] || { count: 0, words: 0, selfScore: 0, dates: [] };
}

function updateProgress(attempt) {
  const current = progressFor(attempt.drillId);
  const dates = [...new Set([...(Array.isArray(current.dates) ? current.dates : []), dayKey(attempt.submittedAt)])].slice(-60);
  state.storage.progress[attempt.drillId] = { count: Number(current.count || 0) + 1, words: Number(current.words || 0) + Number(attempt.wordCount || 0), selfScore: Number(current.selfScore || 0) + Number(attempt.selfScore || 0), dates };
}

function streak() {
  const dates = new Set(state.storage.attempts.map((attempt) => dayKey(attempt.submittedAt)));
  let current = new Date(); let total = 0;
  while (dates.has(dayKey(current))) { total += 1; current.setDate(current.getDate() - 1); }
  return total;
}

function renderProgress() {
  const attempts = state.storage.attempts;
  $("#practice-metric-completed", ROOT).textContent = String(attempts.length);
  $("#practice-metric-streak", ROOT).textContent = String(streak());
  $("#practice-metric-average", ROOT).textContent = attempts.length ? String(Math.round(attempts.reduce((sum, attempt) => sum + Number(attempt.wordCount || 0), 0) / attempts.length)) : "—";
  $("#practice-saved-count", ROOT).textContent = `${attempts.length} rep${attempts.length === 1 ? "" : "s"}`;
  renderCircuit();
}

function renderHistory() {
  const list = $("#practice-history-list", ROOT); if (!list) return;
  list.replaceChildren();
  const attempts = state.storage.attempts.slice(0, 12);
  if (!attempts.length) { const empty = document.createElement("p"); empty.className = "muted"; empty.textContent = "No completed stages."; list.append(empty); return; }
  for (const attempt of attempts) {
    const row = document.createElement("div"); row.className = "practice-history-row";
    const detail = document.createElement("div"); const title = document.createElement("strong"); title.textContent = attempt.title || "Practice rep"; detail.append(title); const meta = document.createElement("small"); meta.textContent = `${attempt.stageLabel || "Stage"} · ${attempt.scenarioLabel || "scenario"} · ${formatDate(attempt.submittedAt)}`; detail.append(meta); row.append(detail);
    const stat = document.createElement("div"); stat.className = "practice-history-stat"; stat.textContent = `${attempt.wordCount || 0} words`; row.append(stat);
    const score = document.createElement("small"); score.textContent = attempt.selfScore ? `Self-review ${attempt.selfScore}/4` : "Self-review pending"; row.append(score); list.append(row);
  }
}

function formatClock(seconds) { return `${String(Math.max(0, Math.floor(seconds / 60))).padStart(2, "0")}:${String(Math.max(0, seconds % 60)).padStart(2, "0")}`; }

function clearTimer() { if (state.timer.interval) window.clearInterval(state.timer.interval); state.timer.interval = null; state.timer.running = false; }

function stopAudioStream() {
  if (state.audio.stream) state.audio.stream.getTracks().forEach((track) => track.stop());
  state.audio.stream = null;
}

function clearRecording() {
  if (state.audio.recorder?.state === "recording") state.audio.recorder.stop();
  stopAudioStream();
  if (state.audio.url) URL.revokeObjectURL(state.audio.url);
  state.audio = { recorder: null, stream: null, chunks: [], url: null, startedAt: 0 };
  const playback = $("#practice-recording-playback", ROOT);
  if (playback) { playback.pause(); playback.removeAttribute("src"); playback.hidden = true; }
  $("#practice-record-clear", ROOT)?.setAttribute("hidden", "");
  const recorder = $("#practice-recorder", ROOT); recorder?.classList.remove("is-recording");
  const toggle = $("#practice-record-toggle", ROOT); if (toggle) { toggle.textContent = "Record rep"; toggle.disabled = false; }
  const status = $("#practice-recorder-status", ROOT); if (status) status.textContent = "Audio stays in this tab.";
}

async function toggleRecording() {
  const status = $("#practice-recorder-status", ROOT);
  const toggle = $("#practice-record-toggle", ROOT);
  if (state.audio.recorder?.state === "recording") {
    toggle.disabled = true;
    state.audio.recorder.stop();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    if (status) status.textContent = "Audio recording is unavailable in this browser.";
    return;
  }
  clearRecording();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream);
    state.audio = { recorder, stream, chunks: [], url: null, startedAt: Date.now() };
    recorder.addEventListener("dataavailable", (event) => { if (event.data?.size) state.audio.chunks.push(event.data); });
    recorder.addEventListener("stop", () => {
      if (state.audio.recorder !== recorder) { stream.getTracks().forEach((track) => track.stop()); return; }
      const elapsed = Math.max(1, Math.round((Date.now() - state.audio.startedAt) / 1000));
      const blob = new Blob(state.audio.chunks, { type: recorder.mimeType || "audio/webm" });
      state.audio.url = URL.createObjectURL(blob);
      const playback = $("#practice-recording-playback", ROOT);
      if (playback) { playback.src = state.audio.url; playback.hidden = false; }
      stopAudioStream();
      $("#practice-recorder", ROOT)?.classList.remove("is-recording");
      if (toggle) { toggle.textContent = "Record again"; toggle.disabled = false; }
      const clear = $("#practice-record-clear", ROOT); if (clear) clear.hidden = false;
      if (status) status.textContent = `${elapsed}-second recording ready.`;
    }, { once: true });
    recorder.start();
    $("#practice-recorder", ROOT)?.classList.add("is-recording");
    if (toggle) toggle.textContent = "Stop recording";
    if (status) status.textContent = "Recording locally…";
  } catch (error) {
    stopAudioStream();
    if (status) status.textContent = error?.name === "NotAllowedError" ? "Microphone access denied." : "Recording unavailable.";
  }
}

function setTimer(seconds) { clearTimer(); state.timer.remaining = Math.max(0, Math.round(seconds)); renderTimer(); }

function renderTimer() {
  const timer = $("#practice-timer", ROOT); if (timer) timer.textContent = formatClock(state.timer.remaining);
  const toggle = $("#practice-timer-toggle", ROOT); if (toggle) toggle.textContent = state.timer.running ? "Pause timer" : state.timer.remaining ? "Start timer" : "Restart timer";
  if (timer) timer.setAttribute("aria-label", `${formatClock(state.timer.remaining)} remaining`);
}

function startTimer() {
  if (state.timer.running || !state.session) return;
  if (!state.timer.remaining) setTimer(state.session.drill.stages[state.session.stageIndex].timeLimitSec);
  state.timer.running = true; renderTimer();
  state.timer.interval = window.setInterval(() => {
    state.timer.remaining -= 1;
    if (state.timer.remaining <= 0) { state.timer.remaining = 0; clearTimer(); }
    renderTimer();
  }, 1000);
}

function currentScenario() { return state.session.drill.scenarios[state.session.variantIndex % state.session.drill.scenarios.length]; }

function renderWordCount(value = $("#practice-response", ROOT)?.value || "") {
  if (!state.session) return;
  const stage = state.session.drill.stages[state.session.stageIndex]; const count = countWords(value); const limit = stage.wordLimit;
  $("#practice-word-count", ROOT).textContent = `${count} word${count === 1 ? "" : "s"}`;
  $("#practice-word-target", ROOT).textContent = `${limit}-word target`;
  $("#practice-word-limit-label", ROOT).textContent = `Target ${limit} words · mechanical count`;
  const fill = $("#practice-word-meter-fill", ROOT); if (fill) { fill.style.width = `${Math.min(100, limit ? (count / limit) * 100 : 0)}%`; fill.classList.toggle("is-over", count > limit); }
  const response = $("#practice-response", ROOT); if (response) response.classList.toggle("is-over", count > limit);
}

function renderRubric(stage, attempt) {
  const list = $("#practice-rubric-list", ROOT); if (!list) return;
  list.replaceChildren();
  for (const criterion of stage.rubric) {
    const row = document.createElement("div"); row.className = "practice-rubric-row";
    const text = document.createElement("div"); const label = document.createElement("strong"); label.textContent = criterion.label; text.append(label); const description = document.createElement("small"); description.textContent = criterion.description; text.append(description); row.append(text);
    const scores = document.createElement("div"); scores.className = "practice-score"; scores.setAttribute("role", "radiogroup"); scores.setAttribute("aria-label", `${criterion.label} self-review`);
    for (let score = 1; score <= 4; score += 1) { const labelNode = document.createElement("label"); const input = document.createElement("input"); input.type = "radio"; input.name = `practice-score-${escapeKey(criterion.id)}`; input.value = String(score); if (attempt?.rubric?.[criterion.id] === score) input.checked = true; const visible = document.createElement("span"); visible.textContent = String(score); labelNode.append(input, visible); scores.append(labelNode); }
    row.append(scores); list.append(row);
  }
}

function renderSession() {
  const session = state.session; if (!session) return;
  const drill = session.drill; const stage = drill.stages[session.stageIndex]; const scenario = currentScenario(); const attempt = session.currentAttempt;
  const rubricStage = scenario.rubric.length ? { ...stage, rubric: scenario.rubric } : stage;
  $("#practice-session-heading", ROOT).textContent = drill.title;
  $("#practice-session-meta", ROOT).textContent = `${drill.category} · ${drill.format} · ${drill.difficulty}`;
  $("#practice-scenario-label", ROOT).textContent = scenario.label;
  $("#practice-scenario-setup", ROOT).textContent = `${scenario.setup} ${scenario.trigger}`;
  $("#practice-opponent-claim", ROOT).textContent = scenario.opponentClaim;
  $("#practice-scenario-task", ROOT).textContent = scenario.task;
  const source = $("#practice-source", ROOT);
  if (source) {
    source.replaceChildren();
    if (scenario.source.label && scenario.source.url) {
      source.append("Source-grounded: ");
      const link = document.createElement("a"); link.href = scenario.source.url; link.target = "_blank"; link.rel = "noopener noreferrer"; link.textContent = scenario.source.label; source.append(link);
      if (scenario.source.moment) source.append(` · ${scenario.source.moment}`);
      if (scenario.source.note) source.append(` — ${scenario.source.note}`);
      source.hidden = false;
    } else source.hidden = true;
  }
  $("#practice-stage-label", ROOT).textContent = stage.label;
  $("#practice-stage-count", ROOT).textContent = `${session.stageIndex + 1} / ${drill.stages.length}`;
  $("#practice-stage-fill", ROOT).style.width = `${((session.stageIndex + 1) / drill.stages.length) * 100}%`;
  $("#practice-stage-prompt", ROOT).textContent = stage.prompt;
  const constraints = $("#practice-stage-constraints", ROOT); constraints.replaceChildren();
  for (const value of [...scenario.constraints, ...stage.constraints, ...stage.successCriteria]) { const item = document.createElement("li"); item.textContent = value; constraints.append(item); }
  const response = $("#practice-response", ROOT); response.value = attempt?.response || ""; response.disabled = Boolean(attempt); renderWordCount();
  $("#practice-submit-stage", ROOT).hidden = Boolean(attempt); $("#practice-next-stage", ROOT).hidden = !attempt;
  $("#practice-next-stage", ROOT).disabled = false;
  $("#practice-next-stage", ROOT).textContent = session.stageIndex < drill.stages.length - 1 ? "Next stage" : (session.circuitQueue?.length ? "Next circuit drill" : "Finish rep");
  $("#practice-feedback", ROOT).hidden = !attempt;
  if (attempt) { $("#practice-attempt-stats", ROOT).textContent = `${attempt.wordCount} words · ${attempt.wordCount <= stage.wordLimit ? "within target" : `${attempt.wordCount - stage.wordLimit} over target`}`; $("#practice-coach-note", ROOT).textContent = [...scenario.coachNotes, stage.coachNote].filter(Boolean).join(" "); renderRubric(rubricStage, attempt); $("#practice-self-notes", ROOT).value = attempt.notes || ""; }
  setTimer(stage.timeLimitSec);
  const sessionRoot = $("#practice-session", ROOT); sessionRoot.hidden = false;
  sessionRoot.scrollIntoView({ behavior: "smooth", block: "start" });
}

function startDrill(drillId, options = {}) {
  const drill = state.drills.find((item) => item.id === drillId); if (!drill) return;
  clearRecording();
  state.selectedId = drill.id;
  state.session = { drill, variantIndex: Number(options.variantIndex || 0) % drill.scenarios.length, stageIndex: 0, currentAttempt: null, circuitQueue: options.circuitQueue || null, circuitCursor: options.circuitCursor || 0 };
  renderLibrary(); renderSession();
}

function saveAttempt() {
  if (!state.session || state.session.currentAttempt) return state.session?.currentAttempt;
  const stage = state.session.drill.stages[state.session.stageIndex]; const scenario = currentScenario(); const response = $("#practice-response", ROOT)?.value || "";
  const attempt = { id: typeof crypto?.randomUUID === "function" ? `attempt-${crypto.randomUUID()}` : `attempt-${Date.now()}`, drillId: state.session.drill.id, title: state.session.drill.title, stageId: stage.id, stageLabel: stage.label, scenarioLabel: scenario.label, variantIndex: state.session.variantIndex, response: response.slice(0, 5000), wordCount: countWords(response), wordLimit: stage.wordLimit, rubric: {}, selfScore: 0, notes: "", submittedAt: new Date().toISOString() };
  state.session.currentAttempt = attempt; state.storage.attempts.unshift(attempt); state.storage.attempts = state.storage.attempts.slice(0, MAX_ATTEMPTS); updateProgress(attempt); safeWrite(); renderProgress(); renderHistory(); return attempt;
}

function saveReview() {
  const attempt = state.session?.currentAttempt; if (!attempt) return;
  const stage = state.session.drill.stages[state.session.stageIndex]; const scenario = currentScenario(); const rubricStage = scenario.rubric.length ? { ...stage, rubric: scenario.rubric } : stage; const rubric = {};
  for (const criterion of rubricStage.rubric) { const choice = $(`input[name="practice-score-${escapeKey(criterion.id)}"]:checked`, ROOT); if (choice) rubric[criterion.id] = Number(choice.value); }
  const scores = Object.values(rubric).filter((value) => Number.isFinite(value)); const previousScore = Number(attempt.selfScore || 0); const nextScore = scores.length ? Math.round((scores.reduce((sum, value) => sum + value, 0) / scores.length) * 10) / 10 : 0;
  attempt.rubric = rubric; attempt.selfScore = nextScore; attempt.notes = ($( "#practice-self-notes", ROOT)?.value || "").trim().slice(0, 600);
  const progress = progressFor(attempt.drillId); progress.selfScore = Math.max(0, Number(progress.selfScore || 0) - previousScore + nextScore); state.storage.progress[attempt.drillId] = progress; safeWrite(); renderProgress(); renderHistory();
  const button = $("#practice-save-review", ROOT); if (button) { button.textContent = "Review saved"; window.setTimeout(() => { button.textContent = "Save review"; }, 1200); }
}

function advanceSession() {
  if (!state.session?.currentAttempt) return;
  const current = state.session;
  if (current.stageIndex < current.drill.stages.length - 1) { clearRecording(); current.stageIndex += 1; current.currentAttempt = null; renderSession(); return; }
  if (Array.isArray(current.circuitQueue) && current.circuitCursor + 1 < current.circuitQueue.length) { const nextCursor = current.circuitCursor + 1; startDrill(current.circuitQueue[nextCursor], { circuitQueue: current.circuitQueue, circuitCursor: nextCursor }); return; }
  const button = $("#practice-next-stage", ROOT); if (button) { button.textContent = "Rep complete"; button.disabled = true; }
}

function exportRecord() {
  const payload = JSON.stringify({ exportedAt: new Date().toISOString(), version: 2, attempts: state.storage.attempts, progress: state.storage.progress }, null, 2);
  const blob = new Blob([payload], { type: "application/json" }); const url = URL.createObjectURL(blob); const link = document.createElement("a"); link.href = url; link.download = `kds-practice-record-${dayKey()}.json`; document.body.append(link); link.click(); link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function clearRecord() {
  if (state.storage.attempts.length && !window.confirm("Clear this device’s practice history and scores?")) return;
  state.storage = { attempts: [], progress: {} }; try { localStorage.removeItem(STORE_KEY); } catch (_) {} renderProgress(); renderHistory(); renderLibrary();
}

function installEvents() {
  $("#practice-filters", ROOT)?.addEventListener("submit", (event) => event.preventDefault());
  ["#practice-query", "#practice-category", "#practice-format", "#practice-difficulty"].forEach((selector) => $(selector, ROOT)?.addEventListener("input", renderLibrary));
  $("#practice-clear-filters", ROOT)?.addEventListener("click", () => { $("#practice-query", ROOT).value = ""; ["#practice-category", "#practice-format", "#practice-difficulty"].forEach((selector) => { $(selector, ROOT).value = ""; }); renderLibrary(); });
  $("#practice-drill-list", ROOT)?.addEventListener("click", (event) => { const button = event.target.closest("[data-action='open-drill']"); if (button) startDrill(button.dataset.drillId); });
  $("#practice-start-circuit", ROOT)?.addEventListener("click", () => { if (state.circuit[0]) startDrill(state.circuit[0].id, { circuitQueue: state.circuit.map((drill) => drill.id), circuitCursor: 0 }); });
  $("#practice-close-session", ROOT)?.addEventListener("click", () => { clearTimer(); clearRecording(); state.session = null; state.selectedId = null; $("#practice-session", ROOT).hidden = true; renderLibrary(); });
  $("#practice-new-scenario", ROOT)?.addEventListener("click", () => { if (!state.session) return; clearRecording(); state.session.variantIndex = (state.session.variantIndex + 1) % state.session.drill.scenarios.length; state.session.currentAttempt = null; renderSession(); });
  $("#practice-response", ROOT)?.addEventListener("input", (event) => renderWordCount(event.target.value));
  $("#practice-stage-form", ROOT)?.addEventListener("submit", (event) => { event.preventDefault(); const value = $("#practice-response", ROOT)?.value.trim(); if (!value) { const stats = $("#practice-attempt-stats", ROOT); if (stats) stats.textContent = "Write a move before submitting."; return; } saveAttempt(); renderSession(); });
  $("#practice-next-stage", ROOT)?.addEventListener("click", advanceSession);
  $("#practice-save-review", ROOT)?.addEventListener("click", saveReview);
  $("#practice-timer-toggle", ROOT)?.addEventListener("click", () => { if (state.timer.running) { clearTimer(); renderTimer(); } else startTimer(); });
  $("#practice-timer-reset", ROOT)?.addEventListener("click", () => { if (state.session) setTimer(state.session.drill.stages[state.session.stageIndex].timeLimitSec); });
  $("#practice-record-toggle", ROOT)?.addEventListener("click", toggleRecording);
  $("#practice-record-clear", ROOT)?.addEventListener("click", clearRecording);
  $("#practice-export", ROOT)?.addEventListener("click", exportRecord);
  $("#practice-clear-data", ROOT)?.addEventListener("click", clearRecord);
}

async function loadModules() {
  const [dataResult, coreResult] = await Promise.allSettled([import("./drill-data.js"), import("./drill-core.js")]);
  if (dataResult.status === "rejected") throw new Error(`Practice content could not be loaded: ${dataResult.reason?.message || "drill-data.js failed"}`);
  if (coreResult.status === "fulfilled") state.core = coreResult.value || {};
  const raw = moduleDrills(dataResult.value);
  if (!raw.length) throw new Error("Practice content is empty. Add reusable scenarios to drill-data.js before opening this surface.");
  state.drills = raw.map(normalizeDrill);
}

async function boot() {
  if (!ROOT) return;
  state.storage = safeRead(); installEvents();
  try { await loadModules(); renderFilters(); renderLibrary(); renderProgress(); renderHistory(); }
  catch (error) { const message = $("#practice-data-error", ROOT); if (message) { message.hidden = false; message.textContent = error.message || "Practice content is temporarily unavailable."; } $("#practice-result-count", ROOT).textContent = "Unavailable"; $("#practice-drill-list", ROOT).setAttribute("aria-busy", "false"); }
}

boot();



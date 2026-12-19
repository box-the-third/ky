// KY (كي) — live English ⇄ Arabic translation prototype.
// Two engines:
//   basic  → MyMemory public API (free, no key, literal quality)
//   smart  → the KY server (Claude): tone, meaning, pronunciation, replies.
//            The server holds the API key; the app only sends the text + a random device id.

import { KY_SERVER_URL } from "./config.js";

const $ = (id) => document.getElementById(id);
const els = {
  input: $("input"), output: $("output"), inLang: $("inLang"), outLang: $("outLang"),
  paste: $("pasteBtn"), clear: $("clearBtn"), copy: $("copyBtn"), swap: $("swapBtn"),
  spinner: $("spinner"), error: $("error"), toast: $("toast"),
  styleRow: $("styleRow"), enginePill: $("enginePill"),
  insight: $("insight"), toneRow: $("toneRow"), tone: $("tone"), dialect: $("dialect"),
  translitRow: $("translitRow"), translit: $("translit"),
  backRow: $("backRow"), back: $("back"), backLabel: $("backLabel"),
  noteRow: $("noteRow"), note: $("note"),
  replies: $("replies"), replyList: $("replyList"),
  historyList: $("historyList"), histCount: $("histCount"), clearHistory: $("clearHistory"),
  settings: $("settings"), settingsBtn: $("settingsBtn"), serverNote: $("serverNote"),
  live: $("live"), saveSettings: $("saveSettings"),
  installHint: $("installHint"), hideHint: $("hideHint"),
};

// ---------- Settings (stored on device only) ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem("ky." + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("ky." + k, JSON.stringify(v)); } catch {} },
};
const settings = {
  engine: store.get("engine", KY_SERVER_URL ? "smart" : "basic"),
  live: store.get("live", true),
  style: store.get("style", "work"),
};

// ---------- Helpers ----------
const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g;
function detectLang(text) {
  const letters = text.replace(/[\s\d\p{P}\p{S}]/gu, "");
  if (!letters) return null;
  const ar = (text.match(ARABIC_RE) || []).length;
  return ar / letters.length > 0.3 ? "ar" : "en";
}

let toastTimer;
function toast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove("show"), 1600);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove();
  }
  if (navigator.vibrate) navigator.vibrate(15);
  toast("Copied ✓  تم النسخ");
}

function showError(msg) { els.error.textContent = msg; els.error.hidden = !msg; els.error.classList.remove("info"); }
function showNotice(msg) { els.error.textContent = msg; els.error.hidden = !msg; els.error.classList.add("info"); }

function autoGrow() {
  els.input.style.height = "auto";
  els.input.style.height = Math.max(120, els.input.scrollHeight) + "px";
}

// ---------- Engine: Basic (MyMemory) ----------
function chunk(text, max = 450) {
  const parts = text.match(/[^.!?؟\n]+[.!?؟\n]*/g) || [text];
  const out = []; let cur = "";
  for (const p of parts) {
    if ((cur + p).length > max && cur) { out.push(cur); cur = ""; }
    cur += p;
  }
  if (cur) out.push(cur);
  return out;
}

async function translateBasic(text, from, signal) {
  const to = from === "ar" ? "en" : "ar";
  const pieces = await Promise.all(chunk(text).map(async (piece) => {
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(piece)}&langpair=${from}|${to}`;
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error("Basic engine is busy. Try again in a moment.");
    const data = await res.json();
    if (data.responseStatus && Number(data.responseStatus) !== 200) {
      throw new Error(data.responseDetails || "Basic engine daily limit reached. Switch to Smart in Settings.");
    }
    return data.responseData?.translatedText ?? "";
  }));
  return { translation: pieces.join(" ").trim() };
}

// ---------- Engine: Smart (KY server) ----------
// A random id for this install, so the server can apply a fair daily limit.
// It says nothing about who the user is.
function deviceId() {
  let id = store.get("deviceId", "");
  if (!id) { id = crypto.randomUUID(); store.set("deviceId", id); }
  return id;
}

// When the free Smart quota runs out, the server says { fallback: "basic" }.
// We then use Basic for a while instead of asking the server on every keystroke.
let smartPausedUntil = 0;
const SMART_PAUSE_MS = 15 * 60_000;

async function translateSmart(text, from, signal) {
  if (!KY_SERVER_URL) throw new Error("Smart mode isn't set up in this build yet. Use Basic for now.");
  if (Date.now() < smartPausedUntil) return translateBasic(text, from, signal);
  let res;
  try {
    res = await fetch(KY_SERVER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, style: settings.style, device_id: deviceId() }),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new Error(navigator.onLine === false ? "You're offline. Connect to translate." : "Couldn't reach KY. Try again.");
  }
  let data = {};
  try { data = await res.json(); } catch { /* non-JSON error page */ }
  if (!res.ok) throw new Error(data.error || `KY server error (${res.status}). Try again.`);
  if (data.fallback === "basic") {
    smartPausedUntil = Date.now() + SMART_PAUSE_MS;
    showNotice(data.error || "Free Smart translations are used up for now. Showing Basic translation.");
    return translateBasic(text, from, signal);
  }
  if (typeof data.remaining === "number" && data.remaining <= 5) {
    toast(data.remaining === 0 ? "That was today's last Smart translation" : `${data.remaining} Smart translations left today`);
  }
  return data.result;
}

// ---------- Rendering ----------
let lastResult = null;

function setLangLabels(lang) {
  if (!lang) {
    els.inLang.textContent = "Type or paste";
    els.outLang.textContent = "Translation";
    els.styleRow.hidden = true;
    return;
  }
  els.inLang.textContent = lang === "ar" ? "Arabic · عربي" : "English";
  els.outLang.textContent = lang === "ar" ? "English" : "Arabic · عربي";
  els.styleRow.hidden = lang === "ar" || settings.engine !== "smart";
}

function renderEmpty() {
  els.output.innerHTML = '<p class="empty">Your translation appears here as you type.</p>';
  els.output.removeAttribute("dir");
  els.output.classList.remove("stale");
  els.copy.disabled = true;
  els.insight.hidden = true;
  els.replies.hidden = true;
  lastResult = null;
}

function renderResult(res, from) {
  lastResult = res;
  const outDir = from === "ar" ? "ltr" : "rtl";
  els.output.textContent = res.translation;
  els.output.setAttribute("dir", outDir);
  els.output.setAttribute("lang", from === "ar" ? "en" : "ar");
  els.output.classList.remove("stale");
  els.copy.disabled = !res.translation;

  const smart = "tone" in res;
  els.insight.hidden = !smart;
  if (smart) {
    els.toneRow.hidden = !res.tone;
    els.tone.textContent = res.tone || "";
    els.dialect.textContent = res.dialect ? "· " + res.dialect : "";
    els.translitRow.hidden = !res.transliteration;
    els.translit.textContent = res.transliteration || "";
    els.backRow.hidden = !res.back_translation;
    els.backLabel.textContent = from === "ar" ? "Literally" : "Says";
    els.back.textContent = res.back_translation || "";
    els.noteRow.hidden = !res.meaning_note;
    els.note.textContent = res.meaning_note || "";
  }

  const replies = smart ? (res.suggested_replies || []) : [];
  els.replies.hidden = replies.length === 0;
  els.replyList.replaceChildren(...replies.map((r) => {
    const b = document.createElement("button");
    b.className = "reply";
    b.innerHTML = '<span class="ar" lang="ar"></span><span class="en"></span>';
    b.querySelector(".ar").textContent = r.arabic;
    b.querySelector(".en").textContent = r.english;
    b.addEventListener("click", () => copyText(r.arabic));
    return b;
  }));
}

// ---------- Translate loop (debounced, cancellable) ----------
let debounceTimer, controller, lastKey = "";

function scheduleTranslate(immediate = false) {
  clearTimeout(debounceTimer);
  const text = els.input.value.trim();
  const lang = detectLang(text);
  setLangLabels(lang);
  if (!text || !lang) { controller?.abort(); els.spinner.hidden = true; showError(""); renderEmpty(); return; }
  if (!settings.live && !immediate) return;
  if (lastResult) els.output.classList.add("stale");
  const delay = immediate ? 0 : settings.engine === "smart" && Date.now() >= smartPausedUntil ? 1200 : 450;
  debounceTimer = setTimeout(() => runTranslate(text, lang), delay);
}

async function runTranslate(text, lang) {
  const key = `${settings.engine}|${settings.style}|${text}`;
  if (key === lastKey && lastResult) { els.output.classList.remove("stale"); return; }
  controller?.abort();
  controller = new AbortController();
  const { signal } = controller;
  els.spinner.hidden = false;
  if (Date.now() >= smartPausedUntil || settings.engine !== "smart") showError("");
  try {
    const res = settings.engine === "smart"
      ? await translateSmart(text, lang, signal)
      : await translateBasic(text, lang, signal);
    if (signal.aborted) return;
    lastKey = key;
    renderResult(res, lang);
    addHistory(text, res.translation, lang);
  } catch (err) {
    if (signal.aborted || err?.name === "AbortError") return;
    console.error(err);
    showError(err.message || "Something went wrong.");
    els.output.classList.remove("stale");
  } finally {
    if (!signal.aborted) els.spinner.hidden = true;
  }
}

// ---------- History ----------
let history = store.get("history", []);
let histTimer;
function addHistory(src, out, lang) {
  clearTimeout(histTimer);
  // Only save once the user pauses, so live typing doesn't flood history.
  histTimer = setTimeout(() => {
    history = history.filter((h) => h.src !== src);
    history.unshift({ src, out, lang, t: Date.now() });
    history = history.slice(0, 30);
    store.set("history", history);
    renderHistory();
  }, 2500);
}
function renderHistory() {
  els.histCount.textContent = history.length ? `(${history.length})` : "";
  els.historyList.replaceChildren(...history.map((h) => {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.innerHTML = '<span class="h-src"></span><span class="h-out"></span>';
    b.querySelector(".h-src").textContent = h.src;
    b.querySelector(".h-out").textContent = h.out;
    b.querySelector(".h-src").dir = "auto";
    b.querySelector(".h-out").dir = "auto";
    b.addEventListener("click", () => { els.input.value = h.src; autoGrow(); scheduleTranslate(true); window.scrollTo({ top: 0, behavior: "smooth" }); });
    li.appendChild(b);
    return li;
  }));
}

// ---------- Events ----------
els.input.addEventListener("input", () => { autoGrow(); scheduleTranslate(); });
els.input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); scheduleTranslate(true); }
});
els.input.addEventListener("blur", () => { if (!settings.live) scheduleTranslate(true); });

els.paste.addEventListener("click", async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (!text) { toast("Clipboard is empty"); return; }
    els.input.value = text;
    autoGrow();
    scheduleTranslate(true);
  } catch {
    els.input.focus();
    toast("Long-press the box and tap Paste");
  }
});

els.clear.addEventListener("click", () => {
  els.input.value = ""; autoGrow(); scheduleTranslate(); els.input.focus();
});

els.copy.addEventListener("click", () => { if (lastResult?.translation) copyText(lastResult.translation); });

els.swap.addEventListener("click", () => {
  if (!lastResult?.translation) return;
  els.input.value = lastResult.translation;
  autoGrow();
  scheduleTranslate(true);
});

els.styleRow.querySelectorAll("button[data-style]").forEach((btn) => {
  btn.addEventListener("click", () => {
    settings.style = btn.dataset.style;
    store.set("style", settings.style);
    syncStyleButtons();
    scheduleTranslate(true);
  });
});
function syncStyleButtons() {
  els.styleRow.querySelectorAll("button[data-style]").forEach((b) =>
    b.setAttribute("aria-checked", String(b.dataset.style === settings.style)));
}

els.clearHistory.addEventListener("click", () => { history = []; store.set("history", history); renderHistory(); });

// Settings sheet
function openSettings() {
  els.settings.querySelectorAll('input[name="engine"]').forEach((r) => (r.checked = r.value === settings.engine));
  els.live.checked = settings.live;
  els.serverNote.hidden = !!KY_SERVER_URL;
  els.settings.showModal();
}
els.settingsBtn.addEventListener("click", openSettings);
els.saveSettings.addEventListener("click", () => {
  settings.engine = els.settings.querySelector('input[name="engine"]:checked')?.value || "basic";
  settings.live = els.live.checked;
  for (const k of ["engine", "live"]) store.set(k, settings[k]);
  syncEnginePill();
  lastKey = "";
  scheduleTranslate(true);
  toast("Saved");
});
els.settings.addEventListener("click", (e) => { if (e.target === els.settings) els.settings.close(); });

function syncEnginePill() {
  const smart = settings.engine === "smart";
  els.enginePill.textContent = smart ? "Smart" : "Basic";
  els.enginePill.classList.toggle("smart", smart);
}

// Install hint for iPhone Safari (not already on the Home Screen)
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone;
if (isIOS && !standalone && !store.get("hintDismissed", false)) els.installHint.hidden = false;
els.hideHint.addEventListener("click", () => { els.installHint.hidden = true; store.set("hintDismissed", true); });

// Text shared into the app (Android share sheet / ?text= links)
const params = new URLSearchParams(location.search);
const shared = [params.get("text"), params.get("title"), params.get("url")].filter(Boolean).join(" ").trim();
if (shared) {
  els.input.value = shared;
  window.history.replaceState(null, "", location.pathname);
}

// Offline support
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

// Init
syncEnginePill();
syncStyleButtons();
renderHistory();
autoGrow();
if (els.input.value) scheduleTranslate(true);

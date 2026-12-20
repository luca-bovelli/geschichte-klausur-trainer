(() => {
  const isRemotePages =
    window.location.hostname.endsWith(".github.io") ||
    window.location.hostname.endsWith(".pages.dev");

  const isSafari = /^((?!chrome|android|crios|fxios|edg).)*safari/i.test(navigator.userAgent);
  const isApple = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);

  function lsGet(key) {
    try { return localStorage.getItem(key); } catch (_) { return null; }
  }
  function lsSet(key, val) {
    try { localStorage.setItem(key, val); } catch (_) {}
  }
  function lsRemove(key) {
    try { localStorage.removeItem(key); } catch (_) {}
  }

  function parseConnectionFromUrl() {
    const hash = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : "";
    const hashParams = new URLSearchParams(hash);
    const searchParams = new URLSearchParams(window.location.search);
    const api = hashParams.get("api") || searchParams.get("api");
    const key = hashParams.get("key") || searchParams.get("key");
    if (api) {
      lsSet("klausur_api_base", api.replace(/\/+$/, ""));
      lsRemove("klausur_api_manual");
    }
    if (key) {
      lsSet("klausur_api_key", key);
    }
    if (api || key) {
      const cleanUrl = window.location.pathname;
      window.history.replaceState(null, "", cleanUrl);
    }
  }

  parseConnectionFromUrl();

  const state = {
    apiBase: isRemotePages ? (lsGet("klausur_api_base") || "") : "",
    apiKey: lsGet("klausur_api_key") || "",
    backendOnline: false,
    connecting: true,
    info: null,
    exercises: [],
    selectedId: null,
    groupBy: "none", // OFF by default: strictly ordered by exam likelihood
    onlyOpen: false,
    hideChina: false,
    search: "",
    thoughtLevel: lsGet("klausur_thought_level") || "medium",
    inputMode: "audio",
    answerDrafts: {},
    grading: false,
    gradingStart: null,
    gradingTick: null,
    // Audio recorder state
    mediaRecorder: null,
    mediaStream: null,
    audioCtx: null,
    analyser: null,
    animFrame: null,
    audioChunks: [],
    recordedBlob: null,
    recordedMime: "audio/webm",
    recordedUrl: null,
    recStart: null,
    recTick: null,
    recElapsedSec: 0,
    isRecording: false,
    levels: [],
    smoothLevel: 0,
    lastLevelAt: 0,
    // Exam stopwatch
    watchRunning: false,
    watchSec: 0,
    watchTick: null,
    showHint: false,
    showPreviewEh: false,
  };

  const els = {
    body: document.body,
    sidebar: document.getElementById("sidebar"),
    drawerOverlay: document.getElementById("drawerOverlay"),
    mobileMenuBtn: document.getElementById("mobileMenuBtn"),
    sidebarCloseBtn: document.getElementById("sidebarCloseBtn"),
    exCountBadge: document.getElementById("exCountBadge"),
    progressBar: document.getElementById("progressBar"),
    progressStat: document.getElementById("progressStat"),
    groupSelect: document.getElementById("groupSelect"),
    searchInput: document.getElementById("searchInput"),
    onlyOpenBtn: document.getElementById("onlyOpenBtn"),
    hideChinaBtn: document.getElementById("hideChinaBtn"),
    exerciseList: document.getElementById("exerciseList"),
    topbarTitle: document.getElementById("topbarTitle"),
    lanBadge: document.getElementById("lanBadge"),
    lanDot: document.getElementById("lanDot"),
    lanLabel: document.getElementById("lanLabel"),
    thoughtSelect: document.getElementById("thoughtSelect"),
    resetThreadBtn: document.getElementById("resetThreadBtn"),
    dossierWrap: document.getElementById("dossierWrap"),
    lightbox: document.getElementById("lightbox"),
    lightboxStage: document.getElementById("lightboxStage"),
    lightboxImg: document.getElementById("lightboxImg"),
    lightboxCaption: document.getElementById("lightboxCaption"),
    lightboxClose: document.getElementById("lightboxClose"),
    connModal: document.getElementById("connModal"),
    connPanel: document.getElementById("connPanel"),
    connStatusLine: document.getElementById("connStatusLine"),
    connApiInput: document.getElementById("connApiInput"),
    connKeyInput: document.getElementById("connKeyInput"),
    connCancelBtn: document.getElementById("connCancelBtn"),
    connSaveBtn: document.getElementById("connSaveBtn"),
  };

  /* ------------------------------------------------------------------ */
  /* Networking                                                          */
  /* ------------------------------------------------------------------ */

  function apiUrl(path) {
    const base = state.apiBase ? state.apiBase.replace(/\/+$/, "") : "";
    return `${base}${path}`;
  }

  function mediaUrl(path) {
    if (!path) return "";
    if (/^https?:\/\//.test(path)) return path;
    const base = state.apiBase ? state.apiBase.replace(/\/+$/, "") : "";
    const url = `${base}${path}`;
    if (state.apiKey && (base || isRemotePages)) {
      const sep = url.includes("?") ? "&" : "?";
      return `${url}${sep}key=${encodeURIComponent(state.apiKey)}`;
    }
    return url;
  }

  function apiFetch(path, options = {}) {
    const headers = new Headers(options.headers || {});
    if (state.apiKey) {
      headers.set("X-API-Key", state.apiKey);
    }
    return fetch(apiUrl(path), { ...options, headers });
  }

  /* ------------------------------------------------------------------ */
  /* Helpers                                                             */
  /* ------------------------------------------------------------------ */

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function icon(name, cls = "ico") {
    return `<svg class="${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  }

  function formatMMSS(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function formatShort(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }

  function deNum(n, digits = 1) {
    return Number(n).toLocaleString("de-DE", { maximumFractionDigits: digits });
  }

  function likelihoodTier(pct) {
    if (pct >= 90) return "t1";
    if (pct >= 80) return "t2";
    if (pct >= 68) return "t3";
    return "t4";
  }

  function npClass(np) {
    if (np >= 11) return "good";
    if (np >= 6) return "mid";
    return "low";
  }

  const NOTE_BY_NP = ["6", "5−", "5", "5+", "4−", "4", "4+", "3−", "3", "3+", "2−", "2", "2+", "1−", "1", "1+"];
  function noteFor(np) {
    const i = Math.max(0, Math.min(15, Math.round(Number(np) || 0)));
    return NOTE_BY_NP[i];
  }

  const TYPE_SHORT = {
    karikatur: "Karikatur",
    schriftquelle: "Textquelle",
    statistik_karte: "Statistik/Karte",
    historiker: "Historikerurteil",
    konzept_rahmen: "Erklärungsmodell",
    urteil_vergleich: "Vergleich & Urteil",
  };

  function topicCode(ex) {
    const m = String(ex.topic_label || "").match(/^(\d\.\d(?:\s*[–-]\s*\d\.\d)?)/);
    return m ? m[1].replace(/\s+/g, "") : "Übergreifend";
  }

  function typeShort(ex) {
    return TYPE_SHORT[ex.type] || ex.type_label || "";
  }

  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#888";
  }

  function isNarrow() {
    return window.matchMedia("(max-width: 900px)").matches;
  }

  function canUseLiveMic() {
    return Boolean(
      window.isSecureContext &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === "function" &&
      typeof window.MediaRecorder !== "undefined"
    );
  }

  function clearRecordedAudio() {
    if (state.recordedUrl) {
      URL.revokeObjectURL(state.recordedUrl);
      state.recordedUrl = null;
    }
    state.recordedBlob = null;
    state.recElapsedSec = 0;
    state.levels = [];
  }

  function stopMediaTracks() {
    if (state.animFrame) {
      cancelAnimationFrame(state.animFrame);
      state.animFrame = null;
    }
    if (state.recTick) {
      clearInterval(state.recTick);
      state.recTick = null;
    }
    if (state.mediaStream) {
      state.mediaStream.getTracks().forEach((t) => t.stop());
      state.mediaStream = null;
    }
    if (state.audioCtx) {
      state.audioCtx.close().catch(() => {});
      state.audioCtx = null;
      state.analyser = null;
    }
    state.isRecording = false;
  }

  function resetWatch() {
    if (state.watchTick) {
      clearInterval(state.watchTick);
      state.watchTick = null;
    }
    state.watchRunning = false;
    state.watchSec = 0;
  }

  function getFilteredExercises() {
    const q = state.search.trim().toLowerCase();
    return state.exercises.filter((ex) => {
      if (state.onlyOpen && ex.attemptCount > 0) return false;
      if (state.hideChina && (ex.topic === "china_kontext" || ex.title.includes("[Kontext"))) {
        return false;
      }
      if (q) {
        const hay = `${ex.title} ${ex.topic_label} ${ex.type_label} ${ex.prompt} ${ex.likelihood_reason}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function sortByLikelihood(list) {
    return list.sort(
      (a, b) => (b.likelihood || 0) - (a.likelihood || 0) || String(a.id).localeCompare(String(b.id))
    );
  }

  /* ------------------------------------------------------------------ */
  /* Sidebar                                                             */
  /* ------------------------------------------------------------------ */

  function renderProgress() {
    const total = state.exercises.length;
    const done = state.exercises.filter((e) => e.attemptCount > 0);
    const pct = total ? Math.round((done.length / total) * 100) : 0;
    els.progressBar.style.width = `${pct}%`;
    let text = `${done.length} von ${total} bearbeitet`;
    if (done.length > 0) {
      const avg = done.reduce((acc, e) => acc + (e.bestNotenpunkte ?? 0), 0) / done.length;
      text += ` · Ø ${deNum(avg)} NP`;
    }
    els.progressStat.textContent = text;
    els.exCountBadge.textContent = `${total} Aufgaben`;
  }

  function renderSidebar({ revealActive = false } = {}) {
    const list = getFilteredExercises();
    if (!list.length) {
      els.exerciseList.innerHTML = `<div class="list-empty">Keine Aufgabe passt zu diesem Filter.</div>`;
      return;
    }

    const renderRow = (ex) => {
      const active = ex.id === state.selectedId ? " active" : "";
      const hasScore = ex.bestNotenpunkte !== null && ex.bestNotenpunkte !== undefined;
      const done = hasScore ? " done" : "";
      const scoreHtml = hasScore
        ? `<span class="ex-score ${npClass(ex.bestNotenpunkte)}" title="Beste Bewertung: ${ex.bestNotenpunkte} NP (Note ${noteFor(ex.bestNotenpunkte)})">${ex.bestNotenpunkte}</span>`
        : `<span></span>`;

      return `
        <button type="button" class="ex-row${active}${done}" data-ex-id="${esc(ex.id)}" title="${ex.likelihood} % Klausurwahrscheinlichkeit">
          <span class="ex-likely ${likelihoodTier(ex.likelihood)}">${ex.likelihood}</span>
          <span class="ex-body">
            <span class="ex-title">${esc(ex.title)}</span>
            <span class="ex-meta">${esc(topicCode(ex))} · ${esc(typeShort(ex))}</span>
          </span>
          ${scoreHtml}
        </button>
      `;
    };

    let html = "";
    if (state.groupBy === "none") {
      html = list.map(renderRow).join("");
    } else {
      const groups = new Map();
      const keyField = state.groupBy === "topic" ? "topic_label" : "type_label";
      for (const ex of list) {
        const g = ex[keyField];
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(ex);
      }
      const sortedGroups = [...groups.entries()].sort(
        (a, b) => (b[1][0]?.likelihood || 0) - (a[1][0]?.likelihood || 0)
      );
      for (const [label, items] of sortedGroups) {
        html += `<div class="group-header"><span>${esc(label)}</span><span>${items.length}</span></div>`;
        html += items.map(renderRow).join("");
      }
    }

    els.exerciseList.innerHTML = html;
    els.exerciseList.querySelectorAll(".ex-row").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectExercise(btn.dataset.exId);
        closeMobileDrawer();
        window.scrollTo({ top: 0 });
      });
    });

    if (revealActive) {
      const activeRow = els.exerciseList.querySelector(".ex-row.active");
      if (activeRow) activeRow.scrollIntoView({ block: "nearest" });
    }
  }

  function selectExercise(id) {
    if (state.isRecording) stopRecordingNow();
    stopMediaTracks();
    clearRecordedAudio();
    resetWatch();
    state.selectedId = id;
    state.showHint = false;
    state.showPreviewEh = false;
    renderSidebar({ revealActive: true });
    renderDossier();
  }

  /* ------------------------------------------------------------------ */
  /* Audio player                                                        */
  /* ------------------------------------------------------------------ */

  function playerHtml(src, fallbackSec = 0) {
    return `
      <div class="player" data-fallback="${Number(fallbackSec) || 0}">
        <audio preload="metadata" src="${esc(src)}"></audio>
        <button type="button" class="player-btn" aria-label="Abspielen">${icon("play")}</button>
        <input type="range" class="player-range" min="0" max="1000" step="1" value="0" aria-label="Wiedergabeposition" />
        <span class="player-time">0:00</span>
      </div>
    `;
  }

  function wirePlayers(root) {
    root.querySelectorAll(".player").forEach((p) => {
      const audio = p.querySelector("audio");
      const btn = p.querySelector(".player-btn");
      const range = p.querySelector(".player-range");
      const time = p.querySelector(".player-time");
      const fallback = Number(p.dataset.fallback) || 0;
      let seeking = false;

      const dur = () =>
        Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : fallback;

      const update = () => {
        const d = dur();
        const pos = d ? Math.min(1, audio.currentTime / d) : 0;
        if (!seeking) range.value = String(Math.round(pos * 1000));
        range.style.setProperty("--p", `${(Number(range.value) / 10).toFixed(1)}%`);
        time.textContent = d ? `${formatShort(audio.currentTime)} / ${formatShort(d)}` : formatShort(audio.currentTime);
      };

      const setIcon = () => {
        btn.innerHTML = audio.paused ? icon("play") : icon("pause");
        btn.setAttribute("aria-label", audio.paused ? "Abspielen" : "Pausieren");
      };

      btn.addEventListener("click", () => {
        if (audio.paused) {
          document.querySelectorAll(".player audio").forEach((a) => { if (a !== audio) a.pause(); });
          audio.play().catch(() => {});
        } else {
          audio.pause();
        }
      });
      range.addEventListener("input", () => {
        seeking = true;
        const d = dur();
        range.style.setProperty("--p", `${(Number(range.value) / 10).toFixed(1)}%`);
        if (d) {
          try { audio.currentTime = (Number(range.value) / 1000) * d; } catch (_) {}
        }
      });
      range.addEventListener("change", () => { seeking = false; update(); });
      ["loadedmetadata", "durationchange", "timeupdate"].forEach((evt) => audio.addEventListener(evt, update));
      audio.addEventListener("play", setIcon);
      audio.addEventListener("pause", setIcon);
      audio.addEventListener("ended", () => { setIcon(); update(); });
      update();
    });
  }

  /* ------------------------------------------------------------------ */
  /* Feedback report                                                     */
  /* ------------------------------------------------------------------ */

  function renderFeedbackHtml(attempt) {
    if (!attempt || !attempt.feedback) return "";
    const fb = attempt.feedback;
    const np = Number(fb.notenpunkte) || 0;
    const ringCls = npClass(np);
    const r = 54;
    const circ = 2 * Math.PI * r;
    const offset = circ * (1 - Math.max(0, Math.min(15, np)) / 15);
    const bePct = fb.punkte_max ? Math.max(0, Math.min(100, (fb.punkte_erreicht / fb.punkte_max) * 100)) : 0;
    const modeLabel = attempt.mode === "audio" ? "Mündliche Antwort" : "Schriftliche Antwort";
    const timeStr = new Date(attempt.timestamp).toLocaleString("de-DE", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });

    const resolvedAudio = attempt.audioUrl ? mediaUrl(attempt.audioUrl) : "";
    const heardBlock =
      attempt.mode === "audio" && (fb.transkript_zusammenfassung || resolvedAudio)
        ? `
          <div class="fb-section">
            <h4>Was Neon gehört hat</h4>
            <div class="heard">
              ${resolvedAudio ? playerHtml(resolvedAudio) : ""}
              ${fb.transkript_zusammenfassung ? `<p class="heard-text">${esc(fb.transkript_zusammenfassung)}</p>` : ""}
            </div>
          </div>
        `
        : "";

    const checks = fb.erwartungshorizont_check || [];
    const afbOrder = ["AFB I", "AFB II", "AFB III"];
    const afbTotals = afbOrder
      .map((afb) => {
        const items = checks.filter((c) => c.afb === afb);
        if (!items.length) return null;
        const got = items.reduce((a, c) => a + (Number(c.punkte) || 0), 0);
        const max = items.reduce((a, c) => a + (Number(c.max_punkte) || 0), 0);
        return { afb, got, max };
      })
      .filter(Boolean);

    const afbSummary = afbTotals.length
      ? `
        <div class="afb-summary">
          ${afbTotals
            .map(
              (t) => `
              <div class="afb-cell">
                <div class="afb-cell-top"><span>${esc(t.afb)}</span><b>${deNum(t.got)} / ${deNum(t.max)}</b></div>
                <div class="mini-bar"><span style="width:${t.max ? (t.got / t.max) * 100 : 0}%"></span></div>
              </div>
            `
            )
            .join("")}
        </div>
      `
      : "";

    const statusIcon = { erfuellt: "check", teilweise: "half", fehlt: "x" };
    const statusText = { erfuellt: "Erfüllt", teilweise: "Teilweise erfüllt", fehlt: "Fehlt" };

    const ehRows = checks
      .map(
        (c) => `
        <div class="eh-row ${esc(c.status)}">
          <span class="eh-mark" title="${statusText[c.status] || esc(c.status)}">${icon(statusIcon[c.status] || "half")}</span>
          <div>
            <div class="eh-title"><span class="afb">${esc(c.afb)}</span>${esc(c.kriterium)}</div>
            <p class="eh-comment">${esc(c.kommentar)}</p>
          </div>
          <div class="eh-points">${deNum(c.punkte)} <small>/ ${deNum(c.max_punkte)} BE</small></div>
        </div>
      `
      )
      .join("");

    const listBlock = (cls, title, arr) =>
      arr && arr.length
        ? `<div class="fb-list ${cls}"><h4>${title}</h4><ul>${arr.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`
        : "";

    return `
      <section class="sheet feedback-card" id="feedbackSection" aria-label="Bewertung">
        <div class="grade-hero">
          <div class="grade-ring ${ringCls}">
            <svg viewBox="0 0 128 128" aria-hidden="true">
              <circle class="track" cx="64" cy="64" r="${r}" fill="none" stroke-width="9" />
              <circle class="arc" cx="64" cy="64" r="${r}" fill="none" stroke-width="9"
                stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}" />
            </svg>
            <div class="grade-center">
              <span class="grade-np">${np}</span>
              <span class="grade-np-sub">von 15 NP</span>
            </div>
          </div>
          <div>
            <div class="grade-note">
              <strong>Note ${noteFor(np)}</strong>
              <span>${deNum(fb.punkte_erreicht)} von ${deNum(fb.punkte_max)} BE</span>
            </div>
            <div class="be-bar"><span style="width:${bePct.toFixed(1)}%"></span></div>
            <p class="grade-kurzfazit">${esc(fb.kurzfazit)}</p>
            <div class="grade-meta">${esc(modeLabel)}, ${esc(timeStr)}</div>
          </div>
        </div>

        ${heardBlock}

        <div class="fb-section">
          <h4>Erwartungshorizont</h4>
          ${afbSummary}
          <div class="eh-list">${ehRows}</div>
        </div>

        <div class="fb-section fb-lists">
          ${listBlock("good", "Stärken", fb.staerken)}
          ${listBlock("gaps", "Lücken und Fehler", fb.luecken_und_fehler)}
          ${listBlock("tips", "So formulierst du es in der Klausur", fb.formulierungstipps_klausur)}
        </div>

        ${
          fb.musterantwort_kurz
            ? `
          <details class="disclosure muster">
            <summary>${icon("list")}Musterantwort${icon("chev-d", "ico chev")}</summary>
            <div class="muster-body">${esc(fb.musterantwort_kurz)}</div>
          </details>`
            : ""
        }

        <div class="feedback-actions">
          <button type="button" class="quiet-btn" id="retryBtn">Nochmal versuchen</button>
          <button type="button" class="primary-btn" id="nextExerciseBtn">Nächste Aufgabe</button>
        </div>
      </section>
    `;
  }

  /* ------------------------------------------------------------------ */
  /* Main exercise view                                                  */
  /* ------------------------------------------------------------------ */

  function renderDossier() {
    const ex = state.exercises.find((e) => e.id === state.selectedId);
    if (!ex) {
      els.topbarTitle.textContent = "";
      els.dossierWrap.innerHTML = `<div class="sheet sheet-empty">${
        state.connecting ? "Aufgaben werden geladen…" : "Wähle links eine Aufgabe aus."
      }</div>`;
      return;
    }
    els.topbarTitle.textContent = ex.title;

    const liveMicOk = canUseLiveMic();
    const draft = state.answerDrafts[ex.id] || "";
    const wordCount = draft.trim() ? draft.trim().split(/\s+/).length : 0;

    const mediaHtml =
      ex.media && ex.media.length
        ? state.backendOnline || !isRemotePages
          ? `
            <div class="media-gallery${ex.media.length === 2 ? " two" : ""}">
              ${ex.media
                .map((src) => {
                  const full = mediaUrl(src);
                  return `
                    <figure class="media-frame">
                      <button type="button" class="media-button" data-zoom-src="${esc(full)}" data-caption="${esc(ex.media_caption || "")}" aria-label="Quelle vergrößern">
                        <img src="${esc(full)}" alt="${esc(ex.media_caption || ex.title)}" loading="lazy" />
                        <span class="media-zoom">${icon("zoom")}</span>
                      </button>
                      ${ex.media.length === 1 && ex.media_caption ? `<figcaption>${esc(ex.media_caption)}</figcaption>` : ""}
                    </figure>
                  `;
                })
                .join("")}
            </div>
            ${ex.media.length > 1 && ex.media_caption ? `<p class="media-note">${esc(ex.media_caption)}</p>` : ""}
          `
          : `
            <div class="notice" style="margin-top:24px;">
              <span>Das Quellenbild (${esc(ex.media_caption || "Material")}) liegt auf deinem PC und erscheint, sobald das Backend verbunden ist.</span>
              <button type="button" class="link-btn" data-open-conn>Verbinden</button>
            </div>
          `
        : "";

    const sourceHtml = ex.source_text
      ? `
        <div class="source-excerpt">
          <div class="source-title">${esc(ex.source_title || "Material")}</div>
          <div class="source-body">${esc(ex.source_text)}</div>
        </div>
      `
      : "";

    const hintHtml = ex.teacher_hint
      ? `
        <details class="disclosure" id="hintDetails"${state.showHint ? " open" : ""}>
          <summary>${icon("bulb")}Methoden-Hinweis${icon("chev-d", "ico chev")}</summary>
          <div class="disclosure-body">${esc(ex.teacher_hint)}</div>
        </details>
      `
      : "";

    const ehItems = ex.erwartungshorizont || [];
    const previewEhHtml = ehItems.length
      ? `
        <details class="disclosure" id="ehDetails"${state.showPreviewEh ? " open" : ""}>
          <summary>${icon("list")}Erwartungshorizont<span class="sum-note">Lernmodus · ${ex.max_punkte} BE</span>${icon("chev-d", "ico chev")}</summary>
          <div class="disclosure-body eh-preview">
            ${ehItems
              .map(
                (item) => `
                <div class="eh-preview-item">
                  <span class="afb">${esc(item.afb)}</span>
                  <div>
                    <strong>${esc(item.kriterium)}</strong> <span style="color:var(--ink-3)">(${item.max_punkte} BE)</span>
                    <p>${esc(item.details)}</p>
                  </div>
                </div>
              `
              )
              .join("")}
          </div>
        </details>
      `
      : "";

    const offlineNotice = !state.backendOnline
      ? `
        <div class="notice" style="margin-bottom:20px;">
          <span>Neon ist nicht verbunden. Du kannst die Aufgabe trotzdem bearbeiten und den Erwartungshorizont ansehen, aber noch nicht korrigieren lassen.</span>
          <button type="button" class="link-btn" data-open-conn>Verbinden</button>
        </div>
      `
      : "";

    let recLabel = "Tippe zum Aufnehmen";
    if (!liveMicOk) recLabel = "Live-Mikrofon braucht HTTPS";
    else if (state.isRecording) recLabel = "Aufnahme läuft";
    else if (state.recordedBlob) recLabel = "Aufnahme bereit";

    const audioSection = `
      <div class="recorder">
        <button type="button" class="rec-btn${state.isRecording ? " recording" : ""}" id="recToggleBtn"
          aria-label="${state.isRecording ? "Aufnahme stoppen" : state.recordedBlob ? "Neu aufnehmen" : "Aufnahme starten"}"
          title="${state.isRecording ? "Aufnahme stoppen" : state.recordedBlob ? "Neu aufnehmen" : "Aufnahme starten"}"
          ${!liveMicOk || state.grading ? "disabled" : ""}>
          <span class="rec-core"></span>
        </button>
        <div class="rec-main">
          <div class="rec-status">
            <span class="rec-timer${state.isRecording ? " live" : ""}" id="recTimer">${formatMMSS(state.recElapsedSec)}</span>
            <span class="rec-label">${recLabel}</span>
          </div>
          <canvas class="waveform-canvas" id="waveformCanvas" aria-hidden="true"></canvas>
        </div>
      </div>
      ${
        state.recordedUrl
          ? `
        <div class="rec-after">
          ${playerHtml(state.recordedUrl, state.recElapsedSec)}
          <button type="button" class="quiet-btn small-btn" id="clearAudioBtn">Verwerfen</button>
        </div>`
          : ""
      }
      <div class="rec-foot">
        <span>Erkläre deine Antwort frei, Neon hört die Aufnahme selbst an.</span>
        <label class="link-btn file-pick">
          ${icon("upload")}Audiodatei wählen
          <input type="file" id="audioFileInput" accept="audio/*" capture="microphone" />
        </label>
      </div>
    `;

    const modKey = isApple ? "⌘" : "Strg";
    const textSection = `
      <textarea class="answer-textarea" id="answerTextarea" placeholder="Deine Klausurantwort. Achte auf den Operator, Fachbegriffe und bei Urteilen auf beide Seiten.">${esc(draft)}</textarea>
      <div class="text-foot">
        <span id="wordCountLabel">${wordCount} Wörter</span>
        <span><kbd>${modKey}</kbd> + <kbd>Enter</kbd> sendet</span>
      </div>
    `;

    const hasAnswer = state.inputMode === "audio" ? Boolean(state.recordedBlob) : Boolean(draft.trim());
    const submitDisabled = !hasAnswer || state.grading || state.isRecording || !state.backendOnline;

    els.dossierWrap.innerHTML = `
      <article class="sheet">
        <div class="ex-head-meta">
          <span class="likely-strong">${ex.likelihood} % Klausurwahrscheinlichkeit</span>
          <span>${esc(ex.topic_label)}</span>
          <span>${esc(ex.type_label)}</span>
          <span>${ex.max_punkte} BE, ca. ${ex.estimated_min} Min.</span>
        </div>

        <h2 class="dossier-title">${esc(ex.title)}</h2>
        ${ex.likelihood_reason ? `<p class="why-line">${esc(ex.likelihood_reason)}</p>` : ""}

        <div class="prompt-box">${esc(ex.prompt)}</div>

        ${mediaHtml}
        ${sourceHtml}

        ${hintHtml || previewEhHtml ? `<div class="disclosures">${hintHtml}${previewEhHtml}</div>` : ""}
      </article>

      <section class="sheet" aria-label="Deine Antwort">
        ${offlineNotice}
        <div class="studio-head">
          <h3>Deine Antwort</h3>
          <div class="studio-tools">
            <div class="segmented" role="tablist" aria-label="Antwortform">
              <button type="button" role="tab" class="mode-tab${state.inputMode === "audio" ? " active" : ""}" data-mode="audio" aria-selected="${state.inputMode === "audio"}">${icon("mic")}Sprechen</button>
              <button type="button" role="tab" class="mode-tab${state.inputMode === "text" ? " active" : ""}" data-mode="text" aria-selected="${state.inputMode === "text"}">${icon("pen")}Schreiben</button>
            </div>
            <button type="button" class="watch${state.watchRunning ? " running" : ""}" id="watchToggleBtn" title="Klausur-Stoppuhr starten oder pausieren">
              ${icon(state.watchRunning ? "pause" : "stopwatch")}<span id="watchDisplay">${formatMMSS(state.watchSec)}</span>
            </button>
          </div>
        </div>

        <div class="studio-body">
          ${state.inputMode === "audio" ? audioSection : textSection}
        </div>

        <div class="submit-bar">
          <span class="submit-note">Bewertet nach Erwartungshorizont, ${ex.max_punkte} BE</span>
          <button type="button" class="primary-btn" id="submitBtn" ${submitDisabled ? "disabled" : ""}>
            ${state.grading ? "Neon korrigiert…" : "Korrigieren lassen"}
          </button>
        </div>

        <div class="grading-banner${state.grading ? "" : " hidden"}" id="gradingBanner" role="status">
          <div class="spinner"></div>
          <div style="flex:1;min-width:0;">
            <div class="grading-title">
              ${state.inputMode === "audio" ? "Neon hört deine Aufnahme an und prüft den Erwartungshorizont" : "Neon prüft deine Antwort am Erwartungshorizont"}
            </div>
            <div class="grading-sub" id="gradingElapsed">Vergangene Zeit: ${formatMMSS(state.gradingStart ? (Date.now() - state.gradingStart) / 1000 : 0)}</div>
            <div class="grading-bar"><span></span></div>
          </div>
        </div>

        <div class="error-banner hidden" id="errorBanner" role="alert"></div>
      </section>

      ${renderFeedbackHtml(ex.latestAttempt)}
    `;

    wireDossierEvents(ex);
    wirePlayers(els.dossierWrap);
    if (state.isRecording) startWaveformLoop();
    else drawIdleWaveform();
  }

  function wireDossierEvents(ex) {
    els.dossierWrap.querySelectorAll(".media-button").forEach((btn) => {
      btn.addEventListener("click", () => openLightbox(btn.dataset.zoomSrc, btn.dataset.caption));
    });

    els.dossierWrap.querySelectorAll("[data-open-conn]").forEach((btn) => {
      btn.addEventListener("click", openConnModal);
    });

    document.getElementById("hintDetails")?.addEventListener("toggle", (e) => {
      state.showHint = e.currentTarget.open;
    });
    document.getElementById("ehDetails")?.addEventListener("toggle", (e) => {
      state.showPreviewEh = e.currentTarget.open;
    });

    els.dossierWrap.querySelectorAll(".mode-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        if (tab.dataset.mode === state.inputMode) return;
        if (state.isRecording) stopRecordingNow();
        state.inputMode = tab.dataset.mode;
        renderDossier();
        if (state.inputMode === "text") document.getElementById("answerTextarea")?.focus({ preventScroll: true });
      });
    });

    document.getElementById("watchToggleBtn")?.addEventListener("click", (e) => {
      const btn = e.currentTarget;
      if (state.watchRunning) {
        clearInterval(state.watchTick);
        state.watchTick = null;
        state.watchRunning = false;
      } else {
        state.watchRunning = true;
        state.watchTick = setInterval(() => {
          state.watchSec += 1;
          const el = document.getElementById("watchDisplay");
          if (el) el.textContent = formatMMSS(state.watchSec);
        }, 1000);
      }
      btn.classList.toggle("running", state.watchRunning);
      btn.innerHTML = `${icon(state.watchRunning ? "pause" : "stopwatch")}<span id="watchDisplay">${formatMMSS(state.watchSec)}</span>`;
    });

    const ta = document.getElementById("answerTextarea");
    if (ta) {
      ta.addEventListener("input", () => {
        state.answerDrafts[ex.id] = ta.value;
        const wc = ta.value.trim() ? ta.value.trim().split(/\s+/).length : 0;
        const wEl = document.getElementById("wordCountLabel");
        if (wEl) wEl.textContent = `${wc} ${wc === 1 ? "Wort" : "Wörter"}`;
        const sb = document.getElementById("submitBtn");
        if (sb && !state.grading && state.backendOnline) sb.disabled = !ta.value.trim();
      });
      ta.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          if (ta.value.trim() && !state.grading && state.backendOnline) submitAnswer(ex);
        }
      });
    }

    document.getElementById("recToggleBtn")?.addEventListener("click", () => {
      if (state.isRecording) stopRecordingNow();
      else startRecording();
    });

    document.getElementById("audioFileInput")?.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      clearRecordedAudio();
      state.recordedBlob = file;
      let mime = file.type;
      if (!mime) {
        const name = (file.name || "").toLowerCase();
        if (/\.(m4a|mp4|aac)$/.test(name)) mime = "audio/mp4";
        else if (/\.ogg$/.test(name)) mime = "audio/ogg";
        else if (/\.wav$/.test(name)) mime = "audio/wav";
        else if (/\.mp3$/.test(name)) mime = "audio/mpeg";
      }
      state.recordedMime = mime || "audio/webm";
      state.recordedUrl = URL.createObjectURL(file);
      renderDossier();
    });

    document.getElementById("clearAudioBtn")?.addEventListener("click", () => {
      clearRecordedAudio();
      renderDossier();
    });

    document.getElementById("submitBtn")?.addEventListener("click", () => {
      submitAnswer(ex);
    });

    document.getElementById("retryBtn")?.addEventListener("click", () => {
      clearRecordedAudio();
      state.answerDrafts[ex.id] = "";
      window.scrollTo({ top: 0, behavior: "smooth" });
      renderDossier();
    });

    document.getElementById("nextExerciseBtn")?.addEventListener("click", () => {
      const list = getFilteredExercises();
      const idx = list.findIndex((item) => item.id === ex.id);
      const next = list[idx + 1] || list[0];
      if (next) {
        selectExercise(next.id);
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* Waveform                                                            */
  /* ------------------------------------------------------------------ */

  const BAR_W = 3;
  const BAR_STEP = 6;

  function prepCanvas(canvas) {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return null;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const W = Math.round(w * dpr);
    const H = Math.round(h * dpr);
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }

  function drawBar(ctx, x, h, v, color) {
    const bh = Math.max(BAR_W, v * (h - 4));
    const y = (h - bh) / 2;
    ctx.fillStyle = color;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, BAR_W, bh, BAR_W / 2);
    else ctx.rect(x, y, BAR_W, bh);
    ctx.fill();
  }

  function drawIdleWaveform() {
    const canvas = document.getElementById("waveformCanvas");
    if (!canvas) return;
    const c = prepCanvas(canvas);
    if (!c) return;
    const { ctx, w, h } = c;
    const n = Math.floor(w / BAR_STEP);
    const dot = cssVar("--rule-strong");

    if (state.recordedBlob && state.levels.length) {
      // Overview of the finished recording
      const color = cssVar("--ink-2");
      const src = state.levels;
      for (let i = 0; i < n; i++) {
        const a = Math.floor((i / n) * src.length);
        const b = Math.max(a + 1, Math.floor(((i + 1) / n) * src.length));
        let m = 0;
        for (let j = a; j < b && j < src.length; j++) m = Math.max(m, src[j]);
        drawBar(ctx, i * BAR_STEP, h, m, color);
      }
      return;
    }
    const color = state.recordedBlob ? cssVar("--ink-3") : dot;
    for (let i = 0; i < n; i++) drawBar(ctx, i * BAR_STEP, h, 0, color);
  }

  function startWaveformLoop() {
    if (state.animFrame) cancelAnimationFrame(state.animFrame);
    const data = state.analyser ? new Uint8Array(state.analyser.fftSize) : null;
    const red = cssVar("--red");
    const dot = cssVar("--rule-strong");

    const renderFrame = (now) => {
      if (!state.isRecording) return;
      state.animFrame = requestAnimationFrame(renderFrame);

      let level = 0;
      if (state.analyser && data) {
        state.analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / data.length);
        level = Math.min(1, Math.pow(rms * 5, 0.85));
      }
      state.smoothLevel = Math.max(level, state.smoothLevel * 0.86);

      if (!state.lastLevelAt || now - state.lastLevelAt > 70) {
        state.levels.push(state.smoothLevel);
        state.lastLevelAt = now;
      }

      const btn = document.getElementById("recToggleBtn");
      if (btn) btn.style.setProperty("--level", state.smoothLevel.toFixed(3));

      const canvas = document.getElementById("waveformCanvas");
      if (!canvas) return;
      const c = prepCanvas(canvas);
      if (!c) return;
      const { ctx, w, h } = c;
      const n = Math.floor(w / BAR_STEP);
      const recent = state.levels.slice(-n);
      const pad = n - recent.length;
      for (let i = 0; i < n; i++) {
        if (i < pad) drawBar(ctx, i * BAR_STEP, h, 0, dot);
        else drawBar(ctx, i * BAR_STEP, h, recent[i - pad], red);
      }
    };
    state.animFrame = requestAnimationFrame(renderFrame);
  }

  /* ------------------------------------------------------------------ */
  /* Recording                                                           */
  /* ------------------------------------------------------------------ */

  async function startRecording() {
    const errEl = document.getElementById("errorBanner");
    if (errEl) errEl.classList.add("hidden");

    try {
      clearRecordedAudio();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      state.mediaStream = stream;

      // Safari / iPadOS records AAC in an MP4 container — prefer it there.
      const preferred = isSafari
        ? ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/webm"]
        : ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
      let mime = "";
      for (const m of preferred) {
        if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) {
          mime = m;
          break;
        }
      }
      state.audioChunks = [];
      const mr = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      state.mediaRecorder = mr;
      state.recordedMime = mr.mimeType || mime || (isSafari ? "audio/mp4" : "audio/webm");
      const recordingFor = state.selectedId;

      mr.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) state.audioChunks.push(ev.data);
      };

      mr.onstop = () => {
        // Exercise changed while recording: discard instead of attaching it elsewhere.
        if (state.selectedId !== recordingFor) {
          state.audioChunks = [];
          stopMediaTracks();
          return;
        }
        const type = state.audioChunks[0]?.type || state.recordedMime;
        if (type) state.recordedMime = type;
        const blob = new Blob(state.audioChunks, { type: state.recordedMime });
        state.recordedBlob = blob;
        state.recordedUrl = URL.createObjectURL(blob);
        stopMediaTracks();
        renderDossier();
      };

      const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
      if (AudioContextCtor) {
        try {
          state.audioCtx = new AudioContextCtor();
          if (state.audioCtx.state === "suspended") await state.audioCtx.resume().catch(() => {});
          const source = state.audioCtx.createMediaStreamSource(stream);
          state.analyser = state.audioCtx.createAnalyser();
          state.analyser.fftSize = 1024;
          source.connect(state.analyser);
        } catch (_) {
          state.analyser = null;
        }
      }

      mr.start(500);
      state.isRecording = true;
      state.recStart = Date.now();
      state.recElapsedSec = 0;
      state.levels = [];
      state.smoothLevel = 0;
      state.lastLevelAt = 0;

      renderDossier();

      state.recTick = setInterval(() => {
        state.recElapsedSec = Math.floor((Date.now() - state.recStart) / 1000);
        const tEl = document.getElementById("recTimer");
        if (tEl) tEl.textContent = formatMMSS(state.recElapsedSec);
      }, 250);
    } catch (err) {
      stopMediaTracks();
      renderDossier();
      const afterErr = document.getElementById("errorBanner");
      if (afterErr) {
        afterErr.textContent = `Mikrofon konnte nicht gestartet werden: ${err.message || err}. Erlaube den Mikrofonzugriff in den Browser-Einstellungen oder wähle eine Audiodatei.`;
        afterErr.classList.remove("hidden");
      }
    }
  }

  function stopRecordingNow() {
    if (state.recStart) state.recElapsedSec = Math.floor((Date.now() - state.recStart) / 1000);
    if (state.mediaRecorder && state.mediaRecorder.state !== "inactive") {
      state.mediaRecorder.stop();
    } else {
      stopMediaTracks();
      renderDossier();
    }
  }

  /* ------------------------------------------------------------------ */
  /* Grading                                                             */
  /* ------------------------------------------------------------------ */

  async function submitAnswer(ex) {
    if (state.grading || !state.backendOnline) return;
    const errEl = document.getElementById("errorBanner");
    if (errEl) errEl.classList.add("hidden");

    const fd = new FormData();
    fd.append("exercise_id", ex.id);
    fd.append("thought_level", state.thoughtLevel);

    if (state.inputMode === "audio") {
      if (!state.recordedBlob) return;
      const ext = state.recordedMime.includes("mp4")
        ? "m4a"
        : state.recordedMime.includes("ogg")
        ? "ogg"
        : state.recordedMime.includes("wav")
        ? "wav"
        : state.recordedMime.includes("mpeg")
        ? "mp3"
        : "webm";
      fd.append("audio", state.recordedBlob, `antwort_${ex.id}.${ext}`);
      fd.append("answer_text", state.answerDrafts[ex.id] || "");
    } else {
      const txt = (state.answerDrafts[ex.id] || "").trim();
      if (!txt) return;
      fd.append("answer_text", txt);
    }

    state.grading = true;
    state.gradingStart = Date.now();
    renderDossier();
    document.getElementById("gradingBanner")?.scrollIntoView({ behavior: "smooth", block: "nearest" });

    state.gradingTick = setInterval(() => {
      const sec = Math.floor((Date.now() - state.gradingStart) / 1000);
      const el = document.getElementById("gradingElapsed");
      if (el) el.textContent = `Vergangene Zeit: ${formatMMSS(sec)}`;
    }, 500);

    try {
      const resp = await apiFetch("/api/grade", { method: "POST", body: fd });
      let data = {};
      try { data = await resp.json(); } catch (_) {}
      if (!resp.ok) {
        throw new Error(data.detail || `Server-Fehler (${resp.status})`);
      }

      const target = state.exercises.find((e) => e.id === ex.id);
      if (target) {
        target.attemptCount = (target.attemptCount || 0) + 1;
        target.latestAttempt = data;
        const np = data.feedback?.notenpunkte ?? 0;
        target.bestNotenpunkte =
          target.bestNotenpunkte === null || target.bestNotenpunkte === undefined
            ? np
            : Math.max(target.bestNotenpunkte, np);
      }

      state.grading = false;
      clearInterval(state.gradingTick);
      state.gradingTick = null;
      renderProgress();
      renderSidebar();
      if (state.selectedId === ex.id) {
        renderDossier();
        setTimeout(() => {
          document.getElementById("feedbackSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
        }, 60);
      } else {
        renderDossier();
      }
    } catch (err) {
      state.grading = false;
      clearInterval(state.gradingTick);
      state.gradingTick = null;
      renderDossier();
      const afterErr = document.getElementById("errorBanner");
      if (afterErr) {
        afterErr.textContent = `Korrektur fehlgeschlagen: ${err.message || err}`;
        afterErr.classList.remove("hidden");
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Sidebar collapse / drawer                                           */
  /* ------------------------------------------------------------------ */

  function closeMobileDrawer() {
    els.sidebar.classList.remove("open");
    els.drawerOverlay.classList.remove("open");
  }

  function toggleSidebar() {
    if (isNarrow()) {
      const open = !els.sidebar.classList.contains("open");
      els.sidebar.classList.toggle("open", open);
      els.drawerOverlay.classList.toggle("open", open);
    } else {
      const collapsed = !els.body.classList.contains("sidebar-collapsed");
      els.body.classList.toggle("sidebar-collapsed", collapsed);
      lsSet("klausur_sidebar_collapsed", collapsed ? "1" : "0");
      setTimeout(drawIdleWaveformIfIdle, 340);
    }
  }

  function drawIdleWaveformIfIdle() {
    if (!state.isRecording) drawIdleWaveform();
  }

  /* ------------------------------------------------------------------ */
  /* Lightbox                                                            */
  /* ------------------------------------------------------------------ */

  function openLightbox(src, caption) {
    els.lightbox.classList.remove("zoomed");
    els.lightboxImg.src = src;
    els.lightboxCaption.textContent = caption || "";
    els.lightbox.classList.add("open");
    els.body.style.overflow = "hidden";
  }

  function closeLightbox() {
    els.lightbox.classList.remove("open", "zoomed");
    els.body.style.overflow = "";
  }

  /* ------------------------------------------------------------------ */
  /* Connection / settings                                               */
  /* ------------------------------------------------------------------ */

  function renderConnectionStatus() {
    let s = "online";
    let label = "Verbunden";
    if (state.connecting) {
      s = "connecting";
      label = "Verbinde…";
    } else if (!state.backendOnline) {
      s = "offline";
      label = "Lernmodus";
    }
    els.lanBadge.dataset.state = s;
    els.lanLabel.textContent = label;
    els.resetThreadBtn.disabled = !state.backendOnline;
  }

  function openConnModal() {
    els.connApiInput.value = state.apiBase;
    els.connKeyInput.value = state.apiKey;
    els.thoughtSelect.value = state.thoughtLevel;
    if (state.connecting) {
      els.connStatusLine.textContent = "Verbindung wird geprüft…";
    } else if (state.backendOnline) {
      const where = state.apiBase ? state.apiBase.replace(/^https?:\/\//, "") : "diesem Server";
      els.connStatusLine.textContent = `Verbunden mit ${where}. Korrekturen sind verfügbar.`;
    } else {
      els.connStatusLine.textContent =
        "Nicht verbunden. Aufgaben und Erwartungshorizonte funktionieren, Korrekturen und Quellenbilder brauchen die Verbindung.";
    }
    els.connModal.classList.add("open");
  }

  function closeConnModal() {
    els.connModal.classList.remove("open");
  }

  function wireGlobalEvents() {
    if (lsGet("klausur_sidebar_collapsed") === "1") els.body.classList.add("sidebar-collapsed");

    els.mobileMenuBtn.addEventListener("click", toggleSidebar);
    els.sidebarCloseBtn.addEventListener("click", () => {
      if (isNarrow()) closeMobileDrawer();
      else toggleSidebar();
    });
    els.drawerOverlay.addEventListener("click", closeMobileDrawer);

    els.lightboxClose.addEventListener("click", closeLightbox);
    els.lightbox.addEventListener("click", (e) => {
      if (e.target === els.lightboxImg) return;
      closeLightbox();
    });
    els.lightboxImg.addEventListener("click", (e) => {
      const img = els.lightboxImg;
      const rect = img.getBoundingClientRect();
      const rx = (e.clientX - rect.left) / rect.width;
      const ry = (e.clientY - rect.top) / rect.height;
      const zoomed = els.lightbox.classList.toggle("zoomed");
      if (zoomed) {
        requestAnimationFrame(() => {
          const stage = els.lightboxStage;
          stage.scrollLeft = rx * img.scrollWidth - stage.clientWidth / 2 + img.offsetLeft;
          stage.scrollTop = ry * img.scrollHeight - stage.clientHeight / 2 + img.offsetTop;
        });
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeLightbox();
        closeConnModal();
        closeMobileDrawer();
      }
    });

    window.addEventListener(
      "scroll",
      () => els.body.classList.toggle("scrolled", window.scrollY > 120),
      { passive: true }
    );

    let resizeT = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeT);
      resizeT = setTimeout(() => {
        if (!isNarrow()) closeMobileDrawer();
        drawIdleWaveformIfIdle();
      }, 120);
    });

    els.lanBadge.addEventListener("click", openConnModal);
    els.connModal.addEventListener("click", closeConnModal);
    els.connPanel.addEventListener("click", (e) => e.stopPropagation());
    els.connCancelBtn.addEventListener("click", closeConnModal);
    els.connSaveBtn.addEventListener("click", () => {
      state.apiBase = els.connApiInput.value.trim().replace(/\/+$/, "");
      state.apiKey = els.connKeyInput.value.trim();
      lsSet("klausur_api_base", state.apiBase);
      lsSet("klausur_api_key", state.apiKey);
      if (state.apiBase) lsSet("klausur_api_manual", "1");
      else lsRemove("klausur_api_manual");
      closeConnModal();
      loadAppData();
    });

    els.groupSelect.value = state.groupBy;
    els.groupSelect.addEventListener("change", () => {
      state.groupBy = els.groupSelect.value;
      renderSidebar();
    });

    els.searchInput.addEventListener("input", () => {
      state.search = els.searchInput.value;
      renderSidebar();
    });

    els.onlyOpenBtn.addEventListener("click", () => {
      state.onlyOpen = !state.onlyOpen;
      els.onlyOpenBtn.classList.toggle("active", state.onlyOpen);
      els.onlyOpenBtn.setAttribute("aria-pressed", String(state.onlyOpen));
      renderSidebar();
    });

    els.hideChinaBtn.addEventListener("click", () => {
      state.hideChina = !state.hideChina;
      els.hideChinaBtn.classList.toggle("active", state.hideChina);
      els.hideChinaBtn.setAttribute("aria-pressed", String(state.hideChina));
      renderSidebar();
    });

    els.thoughtSelect.value = state.thoughtLevel;
    els.thoughtSelect.addEventListener("change", () => {
      state.thoughtLevel = els.thoughtSelect.value;
      lsSet("klausur_thought_level", state.thoughtLevel);
    });

    els.resetThreadBtn.addEventListener("click", async () => {
      if (!state.backendOnline) return;
      els.resetThreadBtn.disabled = true;
      try {
        const resp = await apiFetch("/api/session/reset", { method: "POST" });
        els.resetThreadBtn.textContent = resp.ok ? "Thread zurückgesetzt" : "Fehlgeschlagen";
      } catch (_) {
        els.resetThreadBtn.textContent = "Fehlgeschlagen";
      }
      setTimeout(() => {
        els.resetThreadBtn.textContent = "Neuer Neon-Thread";
        els.resetThreadBtn.disabled = !state.backendOnline;
      }, 1800);
    });
  }

  async function loadAppData() {
    state.connecting = true;
    renderConnectionStatus();

    // On GitHub Pages, always check ./config.json so a refreshed tunnel URL updates automatically
    if (isRemotePages) {
      try {
        const cfgResp = await fetch("./config.json?t=" + Date.now(), { cache: "no-store" });
        if (cfgResp.ok) {
          const cfg = await cfgResp.json();
          if (cfg.apiBase && !lsGet("klausur_api_manual")) {
            state.apiBase = cfg.apiBase.replace(/\/+$/, "");
            lsSet("klausur_api_base", state.apiBase);
          }
        }
      } catch (_) {}
    }

    let connected = false;
    if (!isRemotePages || state.apiBase) {
      try {
        const [infoResp, exResp] = await Promise.all([
          apiFetch("/api/info"),
          apiFetch("/api/exercises"),
        ]);
        if (infoResp.ok && exResp.ok) {
          state.info = await infoResp.json();
          const exData = await exResp.json();
          state.exercises = sortByLikelihood(exData.exercises || []);
          connected = true;
        }
      } catch (_) {}
    }

    state.backendOnline = connected;
    if (!connected) {
      try {
        const staticResp = await fetch("./exercises.json?t=" + Date.now());
        if (staticResp.ok) {
          const arr = await staticResp.json();
          state.exercises = sortByLikelihood(
            arr.map((e) => ({
              ...e,
              attemptCount: 0,
              bestNotenpunkte: null,
              latestAttempt: null,
            }))
          );
        }
      } catch (err) {
        console.error("Failed loading exercises.json", err);
      }
    }

    state.connecting = false;
    renderConnectionStatus();
    renderProgress();
    if ((!state.selectedId || !state.exercises.some((e) => e.id === state.selectedId)) && state.exercises.length) {
      state.selectedId = state.exercises[0].id;
    }
    renderSidebar();
    renderDossier();
  }

  wireGlobalEvents();
  loadAppData();
})();

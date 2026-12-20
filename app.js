(() => {
  const isRemotePages =
    window.location.hostname.endsWith(".github.io") ||
    window.location.hostname.endsWith(".pages.dev");

  function parseConnectionFromUrl() {
    const hash = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : "";
    const hashParams = new URLSearchParams(hash);
    const searchParams = new URLSearchParams(window.location.search);
    const api = hashParams.get("api") || searchParams.get("api");
    const key = hashParams.get("key") || searchParams.get("key");
    if (api) {
      localStorage.setItem("klausur_api_base", api.replace(/\/+$/, ""));
      localStorage.removeItem("klausur_api_manual");
    }
    if (key) {
      localStorage.setItem("klausur_api_key", key);
    }
    if (api || key) {
      const cleanUrl = window.location.pathname;
      window.history.replaceState(null, "", cleanUrl);
    }
  }

  parseConnectionFromUrl();

  const state = {
    apiBase: isRemotePages ? (localStorage.getItem("klausur_api_base") || "") : "",
    apiKey: localStorage.getItem("klausur_api_key") || "",
    backendOnline: false,
    info: null,
    exercises: [],
    selectedId: null,
    groupBy: "none", // OFF by default: strictly ordered by exam likelihood
    onlyOpen: false,
    hideChina: false,
    search: "",
    thoughtLevel: localStorage.getItem("klausur_thought_level") || "medium",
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
    // Exam stopwatch
    watchRunning: false,
    watchSec: 0,
    watchTick: null,
    showHint: false,
    showPreviewEh: false,
  };

  const els = {
    sidebar: document.getElementById("sidebar"),
    drawerOverlay: document.getElementById("drawerOverlay"),
    mobileMenuBtn: document.getElementById("mobileMenuBtn"),
    exCountBadge: document.getElementById("exCountBadge"),
    progressBar: document.getElementById("progressBar"),
    progressStat: document.getElementById("progressStat"),
    groupControl: document.getElementById("groupControl"),
    groupModeHint: document.getElementById("groupModeHint"),
    searchInput: document.getElementById("searchInput"),
    onlyOpenBtn: document.getElementById("onlyOpenBtn"),
    hideChinaBtn: document.getElementById("hideChinaBtn"),
    exerciseList: document.getElementById("exerciseList"),
    lanBadge: document.getElementById("lanBadge"),
    lanDot: document.getElementById("lanDot"),
    lanLabel: document.getElementById("lanLabel"),
    thoughtSelect: document.getElementById("thoughtSelect"),
    resetThreadBtn: document.getElementById("resetThreadBtn"),
    dossierWrap: document.getElementById("dossierWrap"),
    lightbox: document.getElementById("lightbox"),
    lightboxImg: document.getElementById("lightboxImg"),
    connModal: document.getElementById("connModal"),
    connApiInput: document.getElementById("connApiInput"),
    connKeyInput: document.getElementById("connKeyInput"),
    connCancelBtn: document.getElementById("connCancelBtn"),
    connSaveBtn: document.getElementById("connSaveBtn"),
  };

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

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatMMSS(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function likelihoodTierClass(pct) {
    if (pct >= 90) return "likelihood-tier-1";
    if (pct >= 80) return "likelihood-tier-2";
    if (pct >= 68) return "likelihood-tier-3";
    return "likelihood-tier-4";
  }

  function npClass(np) {
    if (np >= 11) return "good";
    if (np >= 6) return "mid";
    return "low";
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

  function renderProgress() {
    const total = state.exercises.length;
    const done = state.exercises.filter((e) => e.attemptCount > 0);
    const pct = total ? Math.round((done.length / total) * 100) : 0;
    els.progressBar.style.width = `${pct}%`;
    const avg =
      done.length > 0
        ? (done.reduce((acc, e) => acc + (e.bestNotenpunkte ?? 0), 0) / done.length).toFixed(1)
        : "–";
    els.progressStat.textContent = `${done.length}/${total} · Ø ${avg} NP`;
    els.exCountBadge.textContent = `${total} Aufgaben`;
  }

  function renderSidebar() {
    const list = getFilteredExercises();
    if (!list.length) {
      els.exerciseList.innerHTML = `<div style="padding:20px;text-align:center;color:var(--ink-soft);font-size:13px;">Keine Aufgaben passen zu deinem Filter.</div>`;
      return;
    }

    const renderCard = (ex) => {
      const active = ex.id === state.selectedId ? " active" : "";
      const tier = likelihoodTierClass(ex.likelihood);
      const scoreHtml =
        ex.bestNotenpunkte !== null && ex.bestNotenpunkte !== undefined
          ? `<span class="score-pill ${npClass(ex.bestNotenpunkte)}">${ex.bestNotenpunkte} NP</span>`
          : `<span style="font-family:var(--font-mono);font-size:10.5px;color:var(--ink-soft);">${ex.max_punkte} BE</span>`;

      return `
        <button type="button" class="ex-card${active}" data-ex-id="${esc(ex.id)}">
          <div class="ex-card-top">
            <span class="likelihood-pill ${tier}">${ex.likelihood}% Wahrscheinlichkeit</span>
            ${scoreHtml}
          </div>
          <div class="ex-card-title">${esc(ex.title)}</div>
          <div class="ex-card-meta">
            <span class="meta-tag">${esc(ex.type_label)}</span>
            <span class="meta-tag">${esc(ex.topic_label)}</span>
          </div>
        </button>
      `;
    };

    let html = "";
    if (state.groupBy === "none") {
      html = list.map(renderCard).join("");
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
        html += items.map(renderCard).join("");
      }
    }

    els.exerciseList.innerHTML = html;
    els.exerciseList.querySelectorAll(".ex-card").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectExercise(btn.dataset.exId);
        closeMobileDrawer();
      });
    });
  }

  function selectExercise(id) {
    if (state.isRecording) stopRecordingNow();
    stopMediaTracks();
    clearRecordedAudio();
    resetWatch();
    state.selectedId = id;
    state.showHint = false;
    state.showPreviewEh = false;
    renderSidebar();
    renderDossier();
  }

  function renderFeedbackHtml(attempt, ex) {
    if (!attempt || !attempt.feedback) return "";
    const fb = attempt.feedback;
    const stampCls = npClass(fb.notenpunkte);
    const modeLabel = attempt.mode === "audio" ? "Audio-Antwort (Neon Direkt-Hören)" : "Schriftliche Antwort";
    const timeStr = new Date(attempt.timestamp).toLocaleTimeString("de-DE", {
      hour: "2-digit",
      minute: "2-digit",
    });

    const resolvedAudio = attempt.audioUrl ? mediaUrl(attempt.audioUrl) : "";
    const transcriptBlock =
      attempt.mode === "audio" && (fb.transkript_zusammenfassung || resolvedAudio)
        ? `
          <div class="transcript-box">
            <div class="source-excerpt-title">Was Neon in deiner Audio-Aufnahme gehört hat</div>
            ${
              resolvedAudio
                ? `<audio controls src="${esc(resolvedAudio)}" style="width:100%;height:34px;margin-bottom:8px;"></audio>`
                : ""
            }
            <div style="font-size:13.5px;line-height:1.55;color:var(--ink);">${esc(fb.transkript_zusammenfassung)}</div>
          </div>
        `
        : "";

    const statusText = {
      erfuellt: "Erfüllt",
      teilweise: "Teilweise",
      fehlt: "Fehlt",
    };

    const ehRows = (fb.erwartungshorizont_check || [])
      .map(
        (c) => `
        <div class="eh-row ${esc(c.status)}">
          <div class="eh-row-top">
            <div class="eh-row-title">
              <span class="afb-tag">${esc(c.afb)}</span>
              <span>${esc(c.kriterium)}</span>
            </div>
            <div style="display:flex;align-items:center;gap:8px;">
              <span style="font-family:var(--font-mono);font-size:12px;font-weight:700;">${c.punkte} / ${c.max_punkte} BE</span>
              <span class="status-pill ${esc(c.status)}">${statusText[c.status] || esc(c.status)}</span>
            </div>
          </div>
          <p class="eh-row-comment">${esc(c.kommentar)}</p>
        </div>
      `
      )
      .join("");

    const listItems = (arr) =>
      (arr && arr.length ? arr : ["–"]).map((x) => `<li>${esc(x)}</li>`).join("");

    return `
      <section class="dossier-card feedback-card" id="feedbackSection">
        <div class="grade-hero">
          <div class="grade-stamp ${stampCls}">
            <span class="grade-np">${fb.notenpunkte}</span>
            <span class="grade-np-sub">von 15 NP</span>
          </div>
          <div class="grade-summary">
            <div class="grade-be-line">${fb.punkte_erreicht} / ${fb.punkte_max} BE · ${esc(modeLabel)} · ${esc(timeStr)} Uhr</div>
            <p class="grade-kurzfazit">${esc(fb.kurzfazit)}</p>
          </div>
        </div>

        ${transcriptBlock}

        <div class="section-heading">Abgleich mit dem Erwartungshorizont</div>
        <div class="eh-list">${ehRows}</div>

        <div class="feedback-grid">
          <div class="fb-panel good">
            <h4>Stärken</h4>
            <ul>${listItems(fb.staerken)}</ul>
          </div>
          <div class="fb-panel gaps">
            <h4>Lücken &amp; sachliche Fehler</h4>
            <ul>${listItems(fb.luecken_und_fehler)}</ul>
          </div>
          <div class="fb-panel tips">
            <h4>Klausur-Formulierungstipps</h4>
            <ul>${listItems(fb.formulierungstipps_klausur)}</ul>
          </div>
        </div>

        <details class="muster-details">
          <summary>Kompakte Musterantwort einblenden</summary>
          <div class="muster-body">${esc(fb.musterantwort_kurz)}</div>
        </details>

        <div class="submit-bar">
          <button type="button" class="ghost-btn" id="retryBtn">Nochmal versuchen</button>
          <button type="button" class="primary-btn" id="nextExerciseBtn">Nächste Aufgabe →</button>
        </div>
      </section>
    `;
  }

  function renderDossier() {
    const ex = state.exercises.find((e) => e.id === state.selectedId);
    if (!ex) {
      els.dossierWrap.innerHTML = `<div class="dossier-card">Wähle links eine Aufgabe aus.</div>`;
      return;
    }

    const tier = likelihoodTierClass(ex.likelihood);
    const liveMicOk = canUseLiveMic();
    const draft = state.answerDrafts[ex.id] || "";
    const wordCount = draft.trim() ? draft.trim().split(/\s+/).length : 0;

    const mediaHtml =
      ex.media && ex.media.length
        ? state.backendOnline || !isRemotePages
          ? `
            <div class="media-gallery">
              ${ex.media
                .map((src) => {
                  const full = mediaUrl(src);
                  return `
                    <div class="media-frame" data-zoom-src="${esc(full)}">
                      <img src="${esc(full)}" alt="${esc(ex.media_caption || ex.title)}" loading="lazy" />
                      <div class="media-caption">Klicken zum Vergrößern · ${esc(ex.media_caption || "")}</div>
                    </div>
                  `;
                })
                .join("")}
            </div>
          `
          : `
            <div class="insecure-warning" style="margin-top:16px;">
              <strong>Quellenbild lokal auf deinem PC gespeichert:</strong> Verbinde das Backend (oben links auf Status klicken), um das originale Buch-Material (${esc(ex.media_caption)}) anzuzeigen.
            </div>
          `
        : "";

    const sourceHtml = ex.source_text
      ? `
        <div class="source-excerpt">
          <div class="source-excerpt-title">${esc(ex.source_title || "Material / Quelle")}</div>
          <div class="source-excerpt-body">${esc(ex.source_text)}</div>
        </div>
      `
      : "";

    const hintHtml = state.showHint && ex.teacher_hint
      ? `<div class="hint-box"><strong>Fokus / Methoden-Hinweis:</strong> ${esc(ex.teacher_hint)}</div>`
      : "";

    const previewEhHtml = state.showPreviewEh
      ? `
        <div class="preview-eh-box">
          <strong>Vordefinierter Erwartungshorizont (${ex.max_punkte} BE):</strong>
          ${ex.erwartungshorizont
            .map(
              (item) => `
              <div class="preview-eh-item">
                <span class="afb-tag">${esc(item.afb)}</span>
                <strong>${esc(item.kriterium)} (${item.max_punkte} BE):</strong>
                ${esc(item.details)}
              </div>
            `
            )
            .join("")}
        </div>
      `
      : "";

    const offlineNotice =
      !state.backendOnline
        ? `
          <div class="insecure-warning" style="margin-bottom:14px;">
            <strong>T3 Neon Backend aktuell nicht verbunden.</strong>
            Du kannst alle 30 Aufgaben und Erwartungshorizonte im Lernmodus ansehen — für die Live-Korrektur klicke oben links auf den Verbindungs-Status oder öffne den vollständigen Link mit Tunnel-URL.
          </div>
        `
        : "";

    const audioPreviewHtml = state.recordedUrl
      ? `
        <div class="audio-preview-row">
          <audio controls src="${esc(state.recordedUrl)}"></audio>
          <button type="button" class="ghost-btn" id="clearAudioBtn">Aufnahme verwerfen</button>
        </div>
      `
      : "";

    const audioSection = `
      <div class="audio-studio">
        <div class="recorder-row">
          <button type="button" class="rec-btn${state.isRecording ? " recording" : ""}" id="recToggleBtn" ${!liveMicOk || state.grading ? "disabled" : ""}>
            <span class="rec-dot"></span>
            <span>${state.isRecording ? "Aufnahme stoppen" : state.recordedBlob ? "Neu aufnehmen" : "Aufnahme starten"}</span>
          </button>
          <span class="rec-timer" id="recTimer">${formatMMSS(state.recElapsedSec)}</span>
          <label class="upload-fallback-label" title="System-Mikrofon oder Audio-Datei auswählen">
            <span>🎙️ Audio-Datei / System-Mikro</span>
            <input type="file" id="audioFileInput" accept="audio/*" capture="microphone" />
          </label>
        </div>
        <canvas class="waveform-canvas" id="waveformCanvas" width="760" height="68"></canvas>
        ${audioPreviewHtml}
        <div style="font-size:12px;color:var(--ink-muted);">
          Deine vollständige Audio-Aufnahme wird als MP3 direkt an <strong>T3 Neon (gemini-4-neon)</strong> geschickt — ohne Zwischen-Transkription, Neon hört deine Antwort selbst an.
        </div>
      </div>
    `;

    const textSection = `
      <div>
        <textarea class="answer-textarea" id="answerTextarea" placeholder="Schreibe hier deine Klausurantwort (Stichpunkte oder ausformuliert — achte auf Operatoren, Fachbegriffe und bei Beurteilungen auf beide Seiten)…">${esc(draft)}</textarea>
        <div style="margin-top:6px;display:flex;justify-content:space-between;font-family:var(--font-mono);font-size:11px;color:var(--ink-soft);">
          <span id="wordCountLabel">${wordCount} Wörter</span>
          <span>Tipp: Strg + Enter zum Absenden</span>
        </div>
      </div>
    `;

    const hasAnswer = state.inputMode === "audio" ? Boolean(state.recordedBlob) : Boolean(draft.trim());

    els.dossierWrap.innerHTML = `
      <article class="dossier-card">
        <div class="dossier-meta-row">
          <span class="likelihood-pill ${tier}">${ex.likelihood}% Klausur-Wahrscheinlichkeit</span>
          <span class="meta-tag">${esc(ex.topic_label)}</span>
          <span class="meta-tag">${esc(ex.type_label)}</span>
          <span class="meta-tag">${ex.max_punkte} BE · ca. ${ex.estimated_min} Min.</span>
        </div>

        <h2 class="dossier-title">${esc(ex.title)}</h2>
        <p class="likelihood-note"><strong>Warum relevant:</strong> ${esc(ex.likelihood_reason)}</p>

        <div class="prompt-box">
          <div class="prompt-label">Aufgabenstellung</div>
          <div>${esc(ex.prompt)}</div>
        </div>

        ${mediaHtml}
        ${sourceHtml}

        <div class="hint-row">
          <button type="button" class="ghost-btn" id="toggleHintBtn">${state.showHint ? "Hinweis ausblenden" : "💡 Methoden-Hinweis anzeigen"}</button>
          <button type="button" class="ghost-btn" id="toggleEhBtn">${state.showPreviewEh ? "Erwartungshorizont verbergen" : "📋 Erwartungshorizont (Lernmodus)"}</button>
        </div>
        ${hintHtml}
        ${previewEhHtml}
      </article>

      <section class="dossier-card">
        ${offlineNotice}
        <div class="answer-header">
          <div class="mode-tabs">
            <button type="button" class="mode-tab${state.inputMode === "audio" ? " active" : ""}" data-mode="audio">🎙️ Mündlich erklären (Audio)</button>
            <button type="button" class="mode-tab${state.inputMode === "text" ? " active" : ""}" data-mode="text">✍️ Schriftlich antworten</button>
          </div>

          <div class="timer-box">
            <span>Klausur-Stoppuhr: <strong id="watchDisplay">${formatMMSS(state.watchSec)}</strong></span>
            <button type="button" class="ghost-btn" id="watchToggleBtn">${state.watchRunning ? "Pause" : "Start"}</button>
          </div>
        </div>

        ${state.inputMode === "audio" ? audioSection : textSection}

        <div class="submit-bar">
          <span style="font-size:12.5px;color:var(--ink-muted);">
            Bewertung durch <strong>T3 Neon</strong> gegen den vordefinierten Q13-Erwartungshorizont (${ex.max_punkte} BE)
          </span>
          <button type="button" class="primary-btn" id="submitBtn" ${!hasAnswer || state.grading || state.isRecording || !state.backendOnline ? "disabled" : ""}>
            <span>${state.grading ? "Neon korrigiert…" : "An Neon senden & korrigieren"}</span>
          </button>
        </div>

        <div class="grading-banner${state.grading ? "" : " hidden"}" id="gradingBanner">
          <div class="spinner"></div>
          <div>
            <div style="font-weight:700;font-size:14px;color:var(--prussian);">
              ${state.inputMode === "audio" ? "Neon hört deine Audio-Aufnahme an und prüft den Erwartungshorizont…" : "Neon prüft deine Antwort anhand des Erwartungshorizonts…"}
            </div>
            <div style="font-family:var(--font-mono);font-size:11.5px;color:var(--ink-muted);margin-top:2px;" id="gradingElapsed">Vergangene Zeit: 00:00</div>
          </div>
        </div>

        <div class="error-banner hidden" id="errorBanner"></div>
      </section>

      ${renderFeedbackHtml(ex.latestAttempt, ex)}
    `;

    wireDossierEvents(ex);
    drawIdleWaveform();
  }

  function wireDossierEvents(ex) {
    els.dossierWrap.querySelectorAll(".media-frame").forEach((frame) => {
      frame.addEventListener("click", () => {
        els.lightboxImg.src = frame.dataset.zoomSrc;
        els.lightbox.classList.add("open");
      });
    });

    document.getElementById("toggleHintBtn")?.addEventListener("click", () => {
      state.showHint = !state.showHint;
      renderDossier();
    });

    document.getElementById("toggleEhBtn")?.addEventListener("click", () => {
      state.showPreviewEh = !state.showPreviewEh;
      renderDossier();
    });

    els.dossierWrap.querySelectorAll(".mode-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        if (state.isRecording) stopRecordingNow();
        state.inputMode = tab.dataset.mode;
        renderDossier();
      });
    });

    document.getElementById("watchToggleBtn")?.addEventListener("click", () => {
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
      renderDossier();
    });

    const ta = document.getElementById("answerTextarea");
    if (ta) {
      ta.addEventListener("input", () => {
        state.answerDrafts[ex.id] = ta.value;
        const wc = ta.value.trim() ? ta.value.trim().split(/\s+/).length : 0;
        const wEl = document.getElementById("wordCountLabel");
        if (wEl) wEl.textContent = `${wc} Wörter`;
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
      state.recordedMime = file.type || "audio/webm";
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

  function drawIdleWaveform() {
    const canvas = document.getElementById("waveformCanvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = "#d9d0be";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    if (state.recordedBlob && !state.isRecording) {
      ctx.fillStyle = "#1c6b48";
      ctx.font = '600 13px "JetBrains Mono", monospace';
      ctx.textAlign = "center";
      ctx.fillText("✓ Audio-Aufnahme bereit zum Absenden an Neon", w / 2, h / 2 + 4);
    } else if (!state.isRecording) {
      ctx.fillStyle = "#7b808c";
      ctx.font = '500 12.5px "JetBrains Mono", monospace';
      ctx.textAlign = "center";
      ctx.fillText("Bereit · Klicke auf „Aufnahme starten“ und erkläre deine Antwort frei", w / 2, h / 2 + 4);
    }
  }

  function drawLiveWaveform() {
    const canvas = document.getElementById("waveformCanvas");
    if (!canvas || !state.analyser || !state.isRecording) return;
    const ctx = canvas.getContext("2d");
    const bufferLen = state.analyser.frequencyBinCount;
    const data = new Uint8Array(bufferLen);

    const renderFrame = () => {
      if (!state.isRecording || !state.analyser) return;
      state.animFrame = requestAnimationFrame(renderFrame);
      state.analyser.getByteTimeDomainData(data);

      const w = canvas.width;
      const h = canvas.height;
      ctx.fillStyle = "#fffdf9";
      ctx.fillRect(0, 0, w, h);

      ctx.strokeStyle = "#e9e2d3";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, h / 2);
      ctx.lineTo(w, h / 2);
      ctx.stroke();

      ctx.lineWidth = 2.4;
      ctx.strokeStyle = "#b3261e";
      ctx.beginPath();
      const sliceWidth = w / bufferLen;
      let x = 0;
      for (let i = 0; i < bufferLen; i++) {
        const v = data[i] / 128.0;
        const y = (v * h) / 2;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
        x += sliceWidth;
      }
      ctx.lineTo(w, h / 2);
      ctx.stroke();
    };
    renderFrame();
  }

  async function startRecording() {
    const errEl = document.getElementById("errorBanner");
    if (errEl) errEl.classList.add("hidden");

    try {
      clearRecordedAudio();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      state.mediaStream = stream;

      const preferred = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/mp4",
        "audio/ogg;codecs=opus",
      ];
      let mime = "";
      for (const m of preferred) {
        if (MediaRecorder.isTypeSupported(m)) {
          mime = m;
          break;
        }
      }
      state.recordedMime = mime || "audio/webm";
      state.audioChunks = [];
      const mr = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      state.mediaRecorder = mr;

      mr.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) state.audioChunks.push(ev.data);
      };

      mr.onstop = () => {
        const blob = new Blob(state.audioChunks, { type: state.recordedMime });
        state.recordedBlob = blob;
        state.recordedUrl = URL.createObjectURL(blob);
        stopMediaTracks();
        renderDossier();
      };

      const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
      if (AudioContextCtor) {
        state.audioCtx = new AudioContextCtor();
        const source = state.audioCtx.createMediaStreamSource(stream);
        state.analyser = state.audioCtx.createAnalyser();
        state.analyser.fftSize = 1024;
        source.connect(state.analyser);
      }

      mr.start(250);
      state.isRecording = true;
      state.recStart = Date.now();
      state.recElapsedSec = 0;

      renderDossier();
      drawLiveWaveform();

      state.recTick = setInterval(() => {
        state.recElapsedSec = Math.floor((Date.now() - state.recStart) / 1000);
        const tEl = document.getElementById("recTimer");
        if (tEl) tEl.textContent = formatMMSS(state.recElapsedSec);
      }, 250);
    } catch (err) {
      stopMediaTracks();
      if (errEl) {
        errEl.textContent = `Mikrofon konnte nicht gestartet werden: ${err.message || err}`;
        errEl.classList.remove("hidden");
      }
    }
  }

  function stopRecordingNow() {
    if (state.mediaRecorder && state.mediaRecorder.state !== "inactive") {
      state.mediaRecorder.stop();
    } else {
      stopMediaTracks();
      renderDossier();
    }
  }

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

    state.gradingTick = setInterval(() => {
      const sec = Math.floor((Date.now() - state.gradingStart) / 1000);
      const el = document.getElementById("gradingElapsed");
      if (el) el.textContent = `Vergangene Zeit: ${formatMMSS(sec)}`;
    }, 500);

    try {
      const resp = await apiFetch("/api/grade", { method: "POST", body: fd });
      const data = await resp.json();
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
      renderDossier();

      setTimeout(() => {
        document.getElementById("feedbackSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 60);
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

  function closeMobileDrawer() {
    els.sidebar.classList.remove("open");
    els.drawerOverlay.classList.remove("open");
  }

  function openConnModal() {
    els.connApiInput.value = state.apiBase;
    els.connKeyInput.value = state.apiKey;
    els.connModal.classList.add("open");
  }

  function wireGlobalEvents() {
    els.mobileMenuBtn.addEventListener("click", () => {
      els.sidebar.classList.toggle("open");
      els.drawerOverlay.classList.toggle("open");
    });
    els.drawerOverlay.addEventListener("click", closeMobileDrawer);

    els.lightbox.addEventListener("click", () => {
      els.lightbox.classList.remove("open");
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        els.lightbox.classList.remove("open");
        els.connModal.classList.remove("open");
      }
    });

    els.lanBadge.addEventListener("click", openConnModal);
    els.connModal.addEventListener("click", () => els.connModal.classList.remove("open"));
    els.connCancelBtn.addEventListener("click", () => els.connModal.classList.remove("open"));
    els.connSaveBtn.addEventListener("click", () => {
      state.apiBase = els.connApiInput.value.trim().replace(/\/+$/, "");
      state.apiKey = els.connKeyInput.value.trim();
      localStorage.setItem("klausur_api_base", state.apiBase);
      localStorage.setItem("klausur_api_key", state.apiKey);
      if (state.apiBase) localStorage.setItem("klausur_api_manual", "1");
      else localStorage.removeItem("klausur_api_manual");
      els.connModal.classList.remove("open");
      loadAppData();
    });

    els.groupControl.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.groupBy = btn.dataset.group;
        els.groupControl.querySelectorAll("button").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const labels = {
          none: "Standard: Wahrscheinlichkeit",
          topic: "Gruppiert nach Thema",
          type: "Gruppiert nach Aufgabentyp",
        };
        els.groupModeHint.textContent = labels[state.groupBy];
        renderSidebar();
      });
    });

    els.searchInput.addEventListener("input", () => {
      state.search = els.searchInput.value;
      renderSidebar();
    });

    els.onlyOpenBtn.addEventListener("click", () => {
      state.onlyOpen = !state.onlyOpen;
      els.onlyOpenBtn.classList.toggle("active", state.onlyOpen);
      renderSidebar();
    });

    els.hideChinaBtn.addEventListener("click", () => {
      state.hideChina = !state.hideChina;
      els.hideChinaBtn.classList.toggle("active", state.hideChina);
      renderSidebar();
    });

    els.thoughtSelect.value = state.thoughtLevel;
    els.thoughtSelect.addEventListener("change", () => {
      state.thoughtLevel = els.thoughtSelect.value;
      localStorage.setItem("klausur_thought_level", state.thoughtLevel);
    });

    els.resetThreadBtn.addEventListener("click", async () => {
      if (!state.backendOnline) return;
      await apiFetch("/api/session/reset", { method: "POST" });
      els.resetThreadBtn.textContent = "✓ Thread zurückgesetzt";
      setTimeout(() => {
        els.resetThreadBtn.textContent = "Neuer Neon-Thread";
      }, 1800);
    });
  }

  async function loadAppData() {
    // On GitHub Pages, always check ./config.json so a refreshed tunnel URL updates automatically
    if (isRemotePages) {
      try {
        const cfgResp = await fetch("./config.json?t=" + Date.now(), { cache: "no-store" });
        if (cfgResp.ok) {
          const cfg = await cfgResp.json();
          if (cfg.apiBase && !localStorage.getItem("klausur_api_manual")) {
            state.apiBase = cfg.apiBase.replace(/\/+$/, "");
            localStorage.setItem("klausur_api_base", state.apiBase);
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
          state.exercises = exData.exercises || [];
          connected = true;
        }
      } catch (_) {}
    }

    state.backendOnline = connected;
    if (connected) {
      els.lanDot.style.background = "var(--forest)";
      els.lanLabel.textContent = "Verbunden · T3 Neon";
    } else {
      els.lanDot.style.background = "var(--crimson)";
      els.lanLabel.textContent = "Backend offline (Lernmodus)";
      try {
        const staticResp = await fetch("./exercises.json?t=" + Date.now());
        if (staticResp.ok) {
          const arr = await staticResp.json();
          state.exercises = arr.map((e) => ({
            ...e,
            attemptCount: 0,
            bestNotenpunkte: null,
            latestAttempt: null,
          }));
        }
      } catch (err) {
        console.error("Failed loading exercises.json", err);
      }
    }

    renderProgress();
    if (!state.selectedId && state.exercises.length) {
      state.selectedId = state.exercises[0].id;
    }
    renderSidebar();
    renderDossier();
  }

  wireGlobalEvents();
  loadAppData();
})();

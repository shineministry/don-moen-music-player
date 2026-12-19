(() => {
  "use strict";

  // Declare playback before media starts so iOS uses its lock-screen audio session.
  try {
    if (navigator.audioSession) navigator.audioSession.type = "playback";
  } catch { /* Older browsers use their default media session. */ }

  const FADE = 1.25;
  const HOUR = 60 * 60 * 1000;
  const PROGRESS_KEY = "dmp:hymn-progress:v1";
  const seconds = stamp => stamp.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  const collections = [
    {
      title: "An Evening Of Hope With Don Moen",
      video: "COTxChxsRWs",
      recording: "Don Moen Live Concert",
      hymns: [
        ["Our Father", "0:00", "6:59"],
        ["Who Is The King", "7:12", "11:45"],
        ["O Sing For Joy", "11:46", "15:50"],
        ["River Of Love", "15:51", "20:23"],
        ["Two Hands, One Heart", "20:24", "24:30"],
        ["Glory To The Lord", "24:31", "28:40"],
        ["I Will Sing", "55:56", "59:55"]
      ]
    },
    {
      title: "Don Moen Best Morning Worship Songs 2026 Playlist",
      video: "1ybTiOVDhLQ",
      recording: "Don Moen Best Morning Worship Songs 2026 Playlist - Gospel Songs",
      hymns: [
        ["Thank You Lord", "0:00", "5:40"],
        ["I Offer My Life", "8:50", "13:10"],
        ["God Will Make A Way", "13:11", "17:21"],
        ["Our Father (Modern)", "17:22", "22:52"],
        ["Give Thanks", "32:02", "36:02"],
        ["Still / Be Still And Know", "36:03", "43:09"],
        ["I Will Sing (Modern)", "48:03", "52:05"],
        ["Hallelujah To The Lamb", "52:06", "56:19"],
        ["Be It Unto Me", "56:20", "1:00:46"],
        ["God Is Good All The Time", "1:00:47", "1:06:46"],
        ["Heal Me, O Lord", "1:06:47", "1:09:47"],
        ["Here We Are", "1:14:30", "1:19:19"],
        ["Deeper In Love", "1:19:20", "1:23:45"],
        ["I Just Want To Be Where You Are", "1:23:46", "1:27:08"],
        ["This Is Your House", "1:27:09", "1:31:22"],
        ["Great Is Your Mercy", "1:31:23", "1:36:29"],
        ["A Hungry Heart", "1:36:30", "1:41:28"],
        ["He Never Sleeps", "1:41:29", "1:45:37"],
        ["Mi Corazón", "1:45:38", "1:50:46"],
        ["Return To Me", "1:50:46", "1:57:42"],
        ["For All You’ve Done", "1:57:43", "2:01:40"]
      ]
    },
    {
      title: "Don Moen Nonstop Praise And Worship Playlist",
      video: "Kp-XfPtsReI",
      recording: "Don Moen Nonstop Praise and Worship Playlist DonMoenTV",
      hymns: [
        ["Arise", "1:11:40", "1:17:19"],
        ["O Sing For Joy (Modern)", "1:28:29", "1:32:06"]
      ]
    }
  ];
  const byId = id => document.getElementById(id);
  const cover = collection => "assets/covers/" + collection.video + ".jpg";
  const normalize = value => String(value || "").toLowerCase().replace(/\.mp3$/, "")
    .replace(/\(youtube\)/g, "").replace(/[^a-z0-9]+/g, " ").trim();

  const hymns = collections.flatMap(collection =>
    collection.hymns.map(([title, start, end]) => ({
      title, collection, start: seconds(start), end: seconds(end)
    }))
  );
  const play = byId("play");
  const transport = byId("transport");
  const next = byId("next");
  const shuffle = byId("shuffle");
  const restart = byId("restart");
  const sliders = [byId("seek"), byId("detail-seek")];
  const playerDialog = byId("now-playing");
  const nowArt = byId("now-art");
  const status = byId("status");
  const nowCover = byId("now-cover");
  // iOS can suspend Web Audio when the screen locks. Keep one activated
  // native media element throughout the queue, including source changes.
  const nativeMobile = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  function createDeck() {
    const audio = new Audio();
    audio.crossOrigin = "anonymous";
    audio.preload = "auto";
    audio.volume = 0.5;
    const canFade = audio.volume === 0.5;
    audio.volume = 1;
    return { audio, canFade, hymn: null, gain: null, url: "", direct: false, failed: false };
  }
  const decks = nativeMobile ? [createDeck()] : [createDeck(), createDeck()];
  const hallButtons = [byId("hall"), byId("detail-hall")];
  const hallMode = window.ConcertHall;
  let hallEnabled = Boolean(hallMode?.AudioContext && hallMode.enabled());
  let context;
  let hall;
  let active;
  let standby = decks[0];
  let order = [];
  let upcoming = [];
  let shuffledAt = 0;
  let timer;
  let paused = true;
  let request = 0;
  let starting = false;
  let startTimer;
  let startedAt = 0;
  let retriedPause = false;
  let scrubbing = null;
  let clipsReady = false;
  let resumePoint;
  let savedAt = 0;

  const hymnKey = hymn => hymn.collection.video + ":" + hymn.start;

  function saveHymnProgress(force = false) {
    if (!active || active.audio.seeking || active.audio.readyState < 1) return;
    const now = Date.now();
    if (!force && now - savedAt < 3000) return;
    const elapsed = active.audio.currentTime - active.start;
    const duration = endAt(active) - active.start;
    if (!Number.isFinite(elapsed) || duration <= 0) return;
    const position = elapsed >= duration - 0.1 ? 0 : Math.max(0, elapsed);
    try {
      localStorage.setItem(PROGRESS_KEY, JSON.stringify({
        hymn: hymnKey(active.hymn),
        position,
        upcoming: upcoming.map(hymnKey),
        shuffledAt
      }));
      savedAt = now;
    } catch { /* Playback is still available when browser storage is disabled. */ }
  }

  function readResumePoint() {
    try {
      const saved = JSON.parse(localStorage.getItem(PROGRESS_KEY));
      const available = new Map(order.map(hymn => [hymnKey(hymn), hymn]));
      const hymn = available.get(saved?.hymn);
      if (!hymn || !Number.isFinite(saved.position) || saved.position < 0 ||
          saved.position >= hymn.end - hymn.start) return null;
      const queue = Array.isArray(saved.upcoming)
        ? [...new Set(saved.upcoming)].map(key => available.get(key)).filter(item => item && item !== hymn)
        : [];
      const shuffleTime = Number(saved.shuffledAt);
      return {
        hymn, position: saved.position, upcoming: queue,
        shuffledAt: shuffleTime > 0 && shuffleTime <= Date.now() ? shuffleTime : 0
      };
    } catch { return null; }
  }

  function resumeHymn(fromStart = false) {
    const { hymn, position, upcoming: queue, shuffledAt: previousShuffle } = resumePoint;
    unlockAudio();
    upcoming = queue;
    order = [hymn, ...queue, ...order.filter(item => item !== hymn && !queue.includes(item))];
    if (previousShuffle && Date.now() - previousShuffle < HOUR) {
      shuffledAt = previousShuffle;
      scheduleShuffle();
    } else {
      shuffleUpcoming(hymn);
    }
    loadHymn(hymn, undefined, fromStart ? 0 : position);
  }

  function renderCollections() {
    for (const collection of collections) {
      const section = document.createElement("section");
      section.className = "collection";
      section.innerHTML = `
        <div class="collection-heading">
          <img alt="" width="76" height="76" src="${cover(collection)}">
          <div><h2>${collection.title}</h2><div class="collection-meta">${collection.hymns.length} hymns</div></div>
        </div>
        <ul class="hymn-list"></ul>`;
      const list = section.querySelector("ul");
      for (const hymn of hymns.filter(item => item.collection === collection)) {
        const duration = hymn.end - hymn.start;
        const li = document.createElement("li");
        const button = document.createElement("button");
        button.className = "hymn";
        button.type = "button";
        button.disabled = true;
        button.innerHTML = `<span>${hymn.title}</span>
          <span class="duration">${Math.floor(duration / 60)}:${String(duration % 60).padStart(2, "0")}</span>`;
        hymn.button = button;
        button.addEventListener("click", () => selectHymn(hymn));

        const art = document.createElement("button");
        art.className = "art-button";
        art.type = "button";
        art.disabled = true;
        art.setAttribute("aria-label", "Open Now Playing for " + hymn.title);
        art.innerHTML = `<img alt="" width="38" height="38" loading="lazy" src="${cover(collection)}">`;
        art.addEventListener("click", () => {
          if (active?.hymn !== hymn) selectHymn(hymn);
          playerDialog.showModal();
        });
        hymn.art = art;
        li.append(art, button);
        list.append(li);
      }
      byId("collections").append(section);
    }
  }

  function selectHymn(hymn) {
    unlockAudio();
    shuffleUpcoming(hymn);
    loadHymn(hymn);
  }

  function clock(seconds) {
    const whole = Math.floor(seconds);
    return Math.floor(whole / 60) + ":" + String(whole % 60).padStart(2, "0");
  }

  function setStatus(message) {
    status.textContent = message;
    byId("detail-status").textContent = message === active?.hymn.collection.title ? "" : message;
  }

  function renderSeek(position = 0) {
    const hymn = active?.hymn;
    const duration = hymn ? Math.max(0, endAt(active) - active.start) : 0;
    const preview = scrubbing ? Number(scrubbing.value) : position;
    const elapsed = Math.max(0, Math.min(duration, preview));
    for (const slider of sliders) {
      slider.disabled = !duration;
      slider.max = String(Math.ceil(duration) || 1);
      if (slider !== scrubbing) slider.value = String(Math.round(elapsed));
      slider.setAttribute("aria-valuetext", clock(elapsed) + " of " + clock(duration));
    }
    byId("elapsed").textContent = clock(elapsed);
    byId("length").textContent = clock(duration);
  }

  function seekWithinHymn(position) {
    if (!active || !Number.isFinite(position)) return;
    const start = active.start;
    const target = Math.max(start, Math.min(endAt(active) - 0.1, start + position));
    seekAudio(active, target);
    renderSeek(target - start);
    syncMediaPosition(target - start);
    saveHymnProgress(true);
  }

  function unlockAudio() {
    if (nativeMobile && !hallEnabled) return;
    if (!context && hallMode?.AudioContext) {
      context = new hallMode.AudioContext();
      hall = hallMode.create(context);
      hall.setEnabled(hallEnabled);
      for (const deck of decks) {
        deck.gain = context.createGain();
        deck.gain.gain.value = deck.clipped ? 1 : 0;
        context.createMediaElementSource(deck.audio).connect(deck.gain).connect(hall.input);
      }
    }
    if (context?.state !== "running") context?.resume().catch(() => {});
  }

  function renderHallButtons() {
    for (const button of hallButtons) {
      button.disabled = !hallMode?.AudioContext;
      button.setAttribute("aria-pressed", String(hallEnabled));
    }
  }

  function toggleHall() {
    hallEnabled = !hallEnabled;
    hallMode.remember(hallEnabled);
    renderHallButtons();
    if (nativeMobile && !hallEnabled && context) {
      // A media element connected to Web Audio stays routed there, even
      // after disconnecting its source node. Restore a native element.
      const previous = active;
      const position = previous ? previous.audio.currentTime - previous.start : 0;
      const wasPlaying = previous && !paused;
      previous?.audio.pause();
      const nativeDeck = createDeck();
      decks[0] = nativeDeck;
      bindDeck(nativeDeck);
      active = previous ? nativeDeck : undefined;
      standby = nativeDeck;
      context.close().catch(() => {});
      context = hall = undefined;
      if (previous) {
        prepare(nativeDeck, previous.hymn, previous.direct);
        seekAudio(nativeDeck, Math.max(nativeDeck.start,
          Math.min(endAt(nativeDeck) - 0.1, nativeDeck.start + position)));
        if (wasPlaying) startAudio(nativeDeck);
        else renderPlayer();
      }
    } else {
      unlockAudio();
      hall?.setEnabled(hallEnabled);
      tick();
    }
  }

  function renderPlayer() {
    const hymn = active?.hymn;
    for (const item of hymns) {
      if (item === hymn) item.button.setAttribute("aria-current", "true");
      else item.button.removeAttribute("aria-current");
    }
    byId("now-title").textContent = hymn?.title || "Hymn Player";
    if (hymn) {
      nowCover.src = cover(hymn.collection);
      nowArt.hidden = false;
      byId("detail-cover").src = nowCover.src;
      byId("detail-title").textContent = hymn.title;
      byId("detail-collection").textContent = "Don Moen · " + hymn.collection.title;
    }
    play.textContent = paused ? (hymn ? "Resume" : "Play Collection") : "Pause";
    transport.textContent = paused ? "Play" : "Pause";
    next.disabled = !hymn;
    byId("detail-play").textContent = transport.textContent;
    byId("detail-next").disabled = !hymn;
    if ("mediaSession" in navigator && hymn) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: hymn.title,
        artist: "Don Moen",
        album: hymn.collection.title,
        artwork: [{ src: new URL(cover(hymn.collection), document.baseURI).href, sizes: "512x512", type: "image/jpeg" }]
      });
      navigator.mediaSession.playbackState = paused ? "paused" : "playing";
      syncMediaPosition();
    }
  }

  function syncMediaPosition(elapsed) {
    const session = navigator.mediaSession;
    if (!active || typeof session?.setPositionState !== "function") return;
    const { audio } = active;
    const duration = endAt(active) - active.start;
    if (!Number.isFinite(duration) || duration <= 0) return;
    const position = elapsed ?? audio.currentTime - active.start;
    session.setPositionState({
      duration,
      position: Math.max(0, Math.min(duration, position)),
      playbackRate: audio.playbackRate || 1
    });
  }

  function seekRelative(offset) {
    if (active) seekWithinHymn(active.audio.currentTime - active.start + offset);
  }

  function setGain(deck, level, target, duration) {
    if (deck.clipped) return; // Native clips already contain both fades.
    if (!deck.gain) {
      if (deck.canFade) deck.audio.volume = level;
      return;
    }
    const now = context.currentTime;
    const gain = deck.gain.gain;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(level, now);
    if (duration > 0) gain.linearRampToValueAtTime(target, now + duration);
  }

  function endAt(deck) {
    const length = deck.audio.duration;
    return Number.isFinite(length) ? Math.min(length, deck.end) : deck.end;
  }

  function tick() {
    if (paused || starting || !active) return;
    const { audio } = active;
    const elapsed = audio.currentTime - active.start;
    const remaining = endAt(active) - audio.currentTime;
    if (!audio.seeking && audio.readyState >= 1 && (remaining <= 0.012 || audio.ended)) {
      advance();
      return;
    }
    renderSeek(elapsed);
    if (active.clipped) return;
    if (audio.seeking || audio.paused || audio.readyState < 3 || elapsed < 0) {
      setGain(active, 0);
    } else if (remaining <= FADE) {
      setGain(active, remaining / FADE, 0, remaining);
    } else if (elapsed < FADE) {
      setGain(active, elapsed / FADE, 1, FADE - elapsed);
    } else {
      setGain(active, 1);
      // Schedule the complete fade even if a background tab throttles JS timers.
      if (active.gain) {
        const end = context.currentTime + remaining;
        active.gain.gain.setValueAtTime(1, end - FADE);
        active.gain.gain.linearRampToValueAtTime(0, end);
      }
    }
  }

  function prepare(deck, hymn, direct = false) {
    const { audio } = deck;
    deck.hymn = hymn;
    const clipped = !direct && clipsReady && hymn.collection.canClip && !hymn.useRecording;
    const url = clipped ? "hymn-audio/" + hymn.collection.video + "/" + hymn.start : hymn.collection.url;
    deck.start = clipped ? 0 : hymn.start;
    deck.end = clipped ? hymn.end - hymn.start : hymn.end;
    deck.clipped = clipped;
    if (deck.gain && clipped) {
      deck.gain.gain.cancelScheduledValues(context.currentTime);
      deck.gain.gain.value = 1;
    }
    if (deck.url !== url || deck.direct !== direct || deck.failed || audio.error) {
      deck.url = url;
      deck.direct = direct;
      const source = new URL(deck.url, document.baseURI);
      if (direct) source.searchParams.set("dmp-retry", "1");
      audio.src = source.href;
    }
    deck.failed = false;
    seekAudio(deck, deck.start);
  }

  function seekAudio(deck, position) {
    if (deck.audio.readyState < 1) {
      deck.pendingSeek = position;
      return;
    }
    deck.pendingSeek = undefined;
    if (Math.abs(deck.audio.currentTime - position) > 0.01) deck.audio.currentTime = position;
  }

  function stopStarting() {
    clearTimeout(startTimer);
    starting = false;
  }

  function pausePlayback(message = "Paused", failed = false) {
    if (!active) return;
    ++request;
    stopStarting();
    paused = true;
    active.failed = failed;
    setGain(active, 0);
    active.audio.pause();
    setStatus(message);
    renderPlayer();
    saveHymnProgress(true);
  }

  function prepareNext() {
    const nextHymn = upcoming[0];
    if (active && standby !== active && nextHymn) prepare(standby, nextHymn);
  }

  function audioFailure(deck, id, error, previous) {
    if (id !== request || active !== deck) return;
    stopStarting();
    if (previous && previous !== deck && error?.name === "NotAllowedError") {
      // Some mobile browsers grant autoplay permission per element.
      loadHymn(deck.hymn, previous);
      return;
    }
    setGain(deck, 0);
    const blocked = error?.name === "NotAllowedError";
    if (!blocked && deck.clipped) {
      const elapsed = Math.max(0, deck.pendingSeek ?? deck.audio.currentTime);
      deck.hymn.useRecording = true;
      prepare(deck, deck.hymn);
      seekAudio(deck, Math.min(endAt(deck) - 0.1, deck.start + elapsed));
      startAudio(deck, previous);
      return;
    }
    if (!blocked && !deck.direct && navigator.serviceWorker?.controller && navigator.onLine) {
      const position = Math.max(deck.start, deck.pendingSeek ?? deck.audio.currentTime);
      prepare(deck, deck.hymn, true);
      seekAudio(deck, position);
      startAudio(deck, previous);
      return;
    }
    pausePlayback(blocked ? "Tap Play to continue." :
      "This recording could not play. Tap Play to retry.", !blocked);
  }

  function startAudio(deck, previous, retriedAbort = false) {
    stopStarting();
    const id = ++request;
    starting = true;
    paused = false;
    setStatus("Loading hymn…");
    renderPlayer();
    startTimer = setTimeout(() => audioFailure(deck, id, null, previous), 12000);
    deck.audio.play().catch(error => {
      if (id !== request || deck !== active) return;
      if (error?.name === "AbortError" && !retriedAbort) {
        startAudio(deck, previous, true);
        return;
      }
      audioFailure(deck, id, error, previous);
    });
  }

  function loadHymn(hymn, reuse, position = 0) {
    const previous = active;
    const deck = reuse || standby;
    stopStarting();
    retriedPause = false;
    if (previous) {
      setGain(previous, 0);
      // Keeping the element playing across a seek avoids losing its
      // background playback permission between consecutive hymns.
      if (previous !== deck || !nativeMobile) previous.audio.pause();
    }
    if (deck.hymn !== hymn || reuse || deck.failed || deck.audio.error ||
        Math.abs(deck.audio.currentTime - deck.start) > 0.05) {
      prepare(deck, hymn);
    }
    if (position > 0) {
      seekAudio(deck, Math.min(endAt(deck) - 0.1, deck.start + position));
    }
    active = deck;
    resumePoint = null;
    restart.hidden = true;
    savedAt = 0;
    standby = nativeMobile ? active : decks.find(item => item !== active);
    if (!shuffledAt) {
      shuffledAt = Date.now();
      scheduleShuffle();
    }
    scrubbing = null;
    renderSeek();
    startAudio(deck, reuse || previous === deck ? undefined : previous);
    prepareNext();
  }

  function advance() {
    if (!active) return;
    if (Date.now() - shuffledAt >= HOUR) reshuffle();
    if (!upcoming.length) upcoming = order.filter(hymn => hymn !== active.hymn);
    const hymn = upcoming.shift();
    if (hymn) loadHymn(hymn);
  }

  function toggle() {
    unlockAudio();
    if (!active) {
      if (resumePoint) {
        resumeHymn();
        return;
      }
      upcoming = order.slice();
      loadHymn(upcoming.shift());
    } else if (paused || (active.audio.paused && !starting)) {
      if (active.failed || active.audio.error) {
        const elapsed = Math.max(0, (active.pendingSeek ?? active.audio.currentTime) - active.start);
        prepare(active, active.hymn);
        if (elapsed) seekAudio(active, Math.min(endAt(active) - 0.1, active.start + elapsed));
      }
      startAudio(active);
    } else {
      pausePlayback();
    }
  }

  function scheduleShuffle() {
    clearTimeout(timer);
    timer = setTimeout(reshuffle, Math.max(0, shuffledAt + HOUR - Date.now()));
  }

  function shuffleUpcoming(current) {
    const previous = upcoming.slice();
    const pool = hymns.filter(hymn => hymn.collection.url && hymn !== current);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    if (pool.length > 1 && pool.length === previous.length && pool.every((hymn, i) => hymn === previous[i])) {
      pool.push(pool.shift());
    }
    order = current ? [current, ...pool] : pool.slice();
    upcoming = pool;
  }

  function reshuffle() {
    shuffleUpcoming(active?.hymn);
    shuffledAt = Date.now();
    scheduleShuffle();
    prepareNext();
  }

  function bindDeck(deck) {
    deck.audio.addEventListener("timeupdate", () => {
      if (deck !== active) return;
      tick();
      syncMediaPosition();
      saveHymnProgress();
    });
    for (const event of ["loadedmetadata", "seeked", "ratechange"]) {
      deck.audio.addEventListener(event, () => {
        if (event === "loadedmetadata" && deck.pendingSeek !== undefined) {
          seekAudio(deck, Math.max(deck.start, Math.min(endAt(deck) - 0.1, deck.pendingSeek)));
        }
        if (deck !== active) return;
        syncMediaPosition();
        if (event === "seeked") saveHymnProgress(true);
      });
    }
    deck.audio.addEventListener("ended", () => {
      if (deck === active && !paused && deck.audio.ended) advance();
    });
    deck.audio.addEventListener("pause", () => {
      if (deck === active && !paused && !starting && deck.audio.paused &&
          !deck.audio.ended && !deck.audio.error) {
        if (!document.hidden && !retriedPause && Date.now() - startedAt < 3000) {
          retriedPause = true;
          startAudio(deck);
        } else {
          pausePlayback();
        }
      }
    });
    deck.audio.addEventListener("playing", () => {
      if (deck !== active || paused || deck.audio.paused) return;
      stopStarting();
      startedAt = Date.now();
      if (deck.pendingSeek !== undefined || deck.audio.currentTime < deck.start) {
        seekAudio(deck, deck.pendingSeek ?? deck.start);
      }
      setStatus(deck.hymn.collection.title);
      tick();
      saveHymnProgress(true);
    });
    for (const event of ["seeking", "waiting"]) {
      deck.audio.addEventListener(event, () => { if (deck === active) setGain(deck, 0); });
    }
    deck.audio.addEventListener("error", () => {
      if (deck === active && !paused && deck.audio.error) audioFailure(deck, request, deck.audio.error);
    });
  }

  decks.forEach(bindDeck);
  renderHallButtons();
  hallButtons.forEach(button => button.addEventListener("click", toggleHall));
  renderCollections();
  play.addEventListener("click", toggle);
  restart.addEventListener("click", () => { if (resumePoint) resumeHymn(true); });
  transport.addEventListener("click", toggle);
  next.addEventListener("click", () => { unlockAudio(); advance(); });
  function shuffleNow() {
    reshuffle();
    if (!active) {
      resumePoint = null;
      toggle();
    } else {
      setStatus("Upcoming Hymns Shuffled");
      saveHymnProgress(true);
    }
  }

  shuffle.addEventListener("click", shuffleNow);
  byId("detail-shuffle").addEventListener("click", shuffleNow);
  byId("detail-play").addEventListener("click", toggle);
  byId("detail-next").addEventListener("click", () => { unlockAudio(); advance(); });
  nowArt.addEventListener("click", () => playerDialog.showModal());
  for (const slider of sliders) {
    slider.addEventListener("input", () => {
      scrubbing = slider;
      renderSeek();
    });
    slider.addEventListener("change", () => {
      scrubbing = null;
      seekWithinHymn(Number(slider.value));
    });
    slider.addEventListener("blur", () => {
      if (scrubbing !== slider) return;
      scrubbing = null;
      if (active) renderSeek(active.audio.currentTime - active.start);
    });
  }
  window.addEventListener("pagehide", () => saveHymnProgress(true));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) saveHymnProgress(true);
    if (!document.hidden && shuffledAt && Date.now() - shuffledAt >= HOUR) reshuffle();
    tick();
  });
  setInterval(tick, 50);

  if ("mediaSession" in navigator) {
    for (const [action, handler] of [
      ["play", () => { if (active && (paused || (active.audio.paused && !starting))) toggle(); }],
      ["pause", () => { if (!paused) pausePlayback(); }],
      ["nexttrack", advance],
      ["seekto", ({ seekTime }) => seekWithinHymn(seekTime)],
      ["seekbackward", ({ seekOffset }) => seekRelative(-(seekOffset ?? 10))],
      ["seekforward", ({ seekOffset }) => seekRelative(seekOffset ?? 10)]
    ]) {
      try { navigator.mediaSession.setActionHandler(action, handler); } catch { /* optional platform control */ }
    }
  }

  const offlineStatus = byId("offline-status");
  const offlineRetry = byId("offline-retry");
  const serviceWorker = navigator.serviceWorker;
  const builtInSources = {
    COTxChxsRWs: "Don Moen Live Concert.mp3",
    "1ybTiOVDhLQ": "Don Moen Best Morning Worship Songs 2026 Playlist - Gospel Songs.mp3",
    "Kp-XfPtsReI": "Don Moen Nonstop Praise and Worship Playlist - DonMoenTV (youtube).mp3"
  };
  let cacheUrls = [];
  let cacheRunning = false;
  let cacheReady = false;
  let cacheTimer;

  function setOfflineStatus(message, retry = false) {
    offlineStatus.textContent = message;
    offlineRetry.hidden = !retry;
  }

  function cacheWatchdog() {
    clearTimeout(cacheTimer);
    cacheTimer = setTimeout(() => {
      cacheRunning = false;
      setOfflineStatus("Offline download paused.", navigator.onLine);
    }, 90000);
  }

  function syncOffline() {
    const controller = serviceWorker?.controller;
    if (!controller || !cacheUrls.length || cacheRunning || cacheReady) return;
    if (!navigator.onLine) {
      controller.postMessage({ type: "CACHE_STATUS", urls: cacheUrls });
      return;
    }
    cacheRunning = true;
    setOfflineStatus("Saving recordings for offline playback…");
    cacheWatchdog();
    controller.postMessage({ type: "CACHE_ALL", urls: cacheUrls });
  }

  function reportCached(count) {
    cacheReady = count === collections.length;
    setOfflineStatus(cacheReady ? "All 30 hymns are ready offline." :
      count + " of " + collections.length + " recordings saved for offline playback.",
      !cacheReady && navigator.onLine);
  }

  if (serviceWorker && /^https?:$/.test(location.protocol)) {
    serviceWorker.addEventListener("message", ({ data }) => {
      if (!data || !cacheUrls.length) return;
      if (data.type === "CACHE_STATUS") {
        reportCached(data.cached.filter(url => cacheUrls.includes(url)).length);
      } else if (data.type === "CACHE_PROGRESS" && cacheRunning) {
        cacheWatchdog();
        const mb = data.bytes ? " · " + Math.floor(data.bytes / 1e6) + " MB" : "";
        setOfflineStatus("Saving recordings offline " + data.done + "/" + data.total + mb + "…");
      } else if (data.type === "CACHE_DONE") {
        clearTimeout(cacheTimer);
        cacheRunning = false;
        reportCached(data.done);
      }
    });
    serviceWorker.addEventListener("controllerchange", () => {
      clearTimeout(cacheTimer);
      cacheRunning = false;
      cacheReady = false;
      checkClips();
      syncOffline();
    });
    serviceWorker.register("sw.js").then(() => {
      checkClips();
      syncOffline();
    }).catch(() => setOfflineStatus("Offline saving is unavailable in this browser."));
  }

  offlineRetry.addEventListener("click", syncOffline);
  window.addEventListener("online", syncOffline);
  window.addEventListener("offline", () => {
    clearTimeout(cacheTimer);
    cacheRunning = cacheReady = false;
    syncOffline();
  });

  async function checkClips() {
    if (!nativeMobile || !serviceWorker?.controller) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    try {
      const result = await fetch("hymn-audio/ready", { cache: "no-store", signal: controller.signal });
      clipsReady = result.headers.get("X-Hymn-Clips") === "1";
    } catch { /* The full recording remains a fallback. */ }
    finally { clearTimeout(timeout); }
  }

  async function loadRecordings() {
    const api = Store.config.api;
    if (api && api === window.PLAYER_CONFIG?.API_BASE) {
      for (const collection of collections) {
        collection.url = api + "/api/songs/" + encodeURIComponent(builtInSources[collection.video]);
        collection.canClip = true;
      }
    } else {
      const saved = Store.loadLocal()?.songs || [];
      let timeout;
      const remote = api ? await Promise.race([
        Store.pullLibrary().catch(() => null),
        new Promise(resolve => { timeout = setTimeout(() => resolve(null), 6000); })
      ]).finally(() => clearTimeout(timeout)) : null;
      const recordings = [...(remote?.songs || []), ...saved];
      for (const collection of collections) {
        const aliases = [normalize(collection.recording), normalize(collection.title)];
        const recording = recordings.find(song => song.source !== "local" &&
          (aliases.includes(normalize(song.title)) || aliases.includes(normalize(song.id)) ||
            [song.title, song.id, song.url].some(value => String(value || "").includes(collection.video))));
        if (recording?.source === "url") collection.url = recording.url;
        else if (recording && api) collection.url = api + "/api/songs/" + encodeURIComponent(recording.id);
      }
    }
    order = hymns.filter(hymn => hymn.collection.url);
    for (const hymn of order) hymn.button.disabled = hymn.art.disabled = false;
    play.disabled = transport.disabled = shuffle.disabled = !order.length;
    cacheUrls = collections.map(collection => collection.url).filter(Boolean);
    const missing = collections.length - cacheUrls.length;
    resumePoint = readResumePoint();
    if (resumePoint) {
      play.textContent = transport.textContent = "Resume";
      restart.hidden = false;
      status.textContent = resumePoint.hymn.title + " · Saved at " + clock(resumePoint.position);
    } else {
      status.textContent = missing ? missing + " of 3 recordings unavailable." : "30 Hymns Ready";
    }
    checkClips();
    if (serviceWorker) syncOffline();
    else setOfflineStatus("Offline saving is unavailable in this browser.");
  }
  loadRecordings().catch(() => { status.textContent = "Could not load the recordings. Reload to try again."; });
})();

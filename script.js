(() => {
  "use strict";

  const API_URL = "https://itunes.apple.com/search";
  const COUNTRY = "AU";
  const ROUND_MAX_SCORE = 10000;
  const WRONG_GUESS_COST = 550;
  const UNLOCK_ACTION_COST = 55;
  const UNLOCK_SECOND_COST = 180;
  const PREVIEW_SECONDS = 30;
  const AUTOCOMPLETE_DELAY = 300;
  const CACHE_AGE = 5 * 60 * 1000;
  const API_CALLS_PER_MINUTE = 18;

  const GENRE_DIRECTORY_API = "https://api.github.com/repos/ajxiye/tunespy/contents/genres?ref=main";
  const GENRE_DIRECTORY_RAW = "https://raw.githubusercontent.com/ajxiye/tunespy/main/genres/";
  const FALLBACK_GENRE_INDEX = GENRE_DIRECTORY_RAW + "genres.json";

  const DIFFICULTIES = {
    easy: { hint: "Starts at the beginning. No tricks, just ears.", minStart: 0, maxStart: 0, maxUnlock: 30 },
    medium: { hint: "A little shuffle. The clip can start a few seconds in.", minStart: 1, maxStart: 6, maxUnlock: 30 },
    hard: { hint: "A random moment from the first half. Listen for the details.", minStart: 4, maxStart: 13, maxUnlock: 30 },
    expert: { hint: "A deeper cut from the preview. Your ears are doing the work.", minStart: 8, maxStart: 20, maxUnlock: 30 },
    brutal: { hint: "A late random moment, with a strict 5-second audio limit.", minStart: 12, maxStart: 25, maxUnlock: 5 }
  };

  const state = {
    genre: "all",
    genreCatalog: [],
    genreLoadPromise: null,
    difficulty: "easy",
    roundCount: 5,
    popularFirst: true,
    chartRanks: new Map(),
    chartSavedAt: 0,
    songs: [],
    backupSongs: [],
    starting: false,
    roundIndex: 0,
    totalScore: 0,
    correctCount: 0,
    streak: 0,
    longestStreak: 0,
    runResults: [],
    recentTrackIds: [],
    round: null,
    playing: false,
    playTimer: null,
    playFrame: null,
    playToken: 0,
    autoTimer: null,
    autoController: null,
    autoRequestId: 0,
    suggestions: [],
    activeSuggestion: -1,
    selectedSuggestion: null,
    cache: new Map(),
    apiCalls: [],
    jsonpId: 0
  };

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => Array.from(document.querySelectorAll(selector));

  const el = {
    home: $("#home-view"),
    game: $("#game-view"),
    finish: $("#finish-view"),
    start: $("#start-run"),
    retry: $("#retry-run"),
    skip: $("#skip-track"),
    setupStatus: $("#setup-status"),
    artist: $("#artist-filter"),
    genreOptions: $("#genre-options"),
    genreSummary: $("#genre-summary"),
    hitsOnly: $("#hits-only"),
    popularFirst: $("#popular-first"),
    roundCountOptions: $("#round-count-options"),
    roundCountHint: $("#round-count-hint"),
    homeRoundCount: $("#home-round-count"),
    currentStreak: $("#current-streak"),
    personalBest: $("#personal-best"),
    longestStreak: $("#longest-streak"),
    shareRun: $("#share-run"),
    runReview: $("#run-review"),
    artistHint: $("#artist-hint"),
    difficultyHint: $("#difficulty-hint"),
    audio: $("#preview-audio"),
    play: $("#play-button"),
    clipLength: $("#clip-length"),
    timeline: $("#audio-timeline"),
    timelineFill: $("#timeline-unlocked"),
    playhead: $("#timeline-playhead"),
    timelineStart: $("#timeline-start"),
    unlockNote: $("#unlock-note"),
    unlockButtons: $$("[data-unlock]"),
    unlockMore: $("#unlock-one-more"),
    guessForm: $("#guess-form"),
    guessInput: $("#guess-input"),
    guessSubmit: $("#guess-submit"),
    suggestions: $("#suggestion-list"),
    feedback: $("#guess-feedback"),
    wrongWrap: $("#wrong-guesses-wrap"),
    wrong: $("#wrong-guesses"),
    roundScore: $("#round-score"),
    totalScore: $("#total-score"),
    roundNumber: $("#round-number"),
    difficultyDisplay: $("#difficulty-display"),
    roundProgress: $("#round-progress"),
    result: $("#result-panel"),
    resultArt: $("#result-art-wrap"),
    resultKicker: $("#result-kicker"),
    resultTitle: $("#result-title"),
    resultArtist: $("#result-artist"),
    resultScore: $("#result-round-score"),
    itunes: $("#itunes-link"),
    next: $("#next-round"),
    finalScore: $("#final-score"),
    correctCount: $("#correct-count"),
    difficultyResult: $("#difficulty-result"),
    screenReader: $("#screen-reader-status")
  };

  function normalize(value) {
    return String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/&/g, " and ")
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .replace(/\s+/g, " ");
  }

  function safeUrl(value) {
    if (typeof value !== "string" || !value.trim()) return "";
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" && url.protocol !== "http:") return "";
      url.protocol = "https:";
      return url.href;
    } catch {
      return "";
    }
  }

  function filterSongs(items) {
    if (!Array.isArray(items)) return [];
    const seen = new Set();
    return items
      .filter((item) =>
        item &&
        typeof item.trackName === "string" && item.trackName.trim() &&
        typeof item.artistName === "string" && item.artistName.trim() &&
        typeof item.previewUrl === "string" && item.previewUrl.trim()
      )
      .map((item) => ({
        trackId: item.trackId || null,
        trackName: item.trackName.trim(),
        artistName: item.artistName.trim(),
        previewUrl: safeUrl(item.previewUrl),
        artworkUrl: safeUrl(item.artworkUrl100 || item.artworkUrl60 || ""),
        trackViewUrl: safeUrl(item.trackViewUrl || item.collectionViewUrl || ""),
        primaryGenreName: item.primaryGenreName || ""
      }))
      .filter((song) => {
        if (!song.previewUrl) return false;
        const key = song.trackId ? "id:" + song.trackId : normalize(song.trackName) + "|" + normalize(song.artistName);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }

  function delay(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        reject(new DOMException("Search cancelled", "AbortError"));
        return;
      }
      const timer = window.setTimeout(() => {
        if (signal) signal.removeEventListener("abort", abort);
        resolve();
      }, ms);
      function abort() {
        window.clearTimeout(timer);
        reject(new DOMException("Search cancelled", "AbortError"));
      }
      if (signal) signal.addEventListener("abort", abort, { once: true });
    });
  }

  async function waitForApiSlot(signal) {
    const startedAt = Date.now();
    while (true) {
      if (signal && signal.aborted) throw new DOMException("Search cancelled", "AbortError");
      const now = Date.now();
      state.apiCalls = state.apiCalls.filter((time) => now - time < 60000);
      if (state.apiCalls.length < API_CALLS_PER_MINUTE) {
        state.apiCalls.push(now);
        return;
      }
      if (now - startedAt > 10000) {
        throw new Error("Too many searches in a short time. Wait a moment, then try again.");
      }
      await delay(500, signal);
    }
  }

  function jsonpRequest(url, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        reject(new DOMException("Search cancelled", "AbortError"));
        return;
      }

      const callbackName = "__tunespyCallback" + (++state.jsonpId);
      const script = document.createElement("script");
      const requestUrl = new URL(url);
      let finished = false;

      function cleanup() {
        if (finished) return;
        finished = true;
        window.clearTimeout(timeoutId);
        script.remove();
        delete window[callbackName];
        if (signal) signal.removeEventListener("abort", onAbort);
      }

      function onAbort() {
        cleanup();
        reject(new DOMException("Search cancelled", "AbortError"));
      }

      window[callbackName] = (payload) => {
        cleanup();
        resolve(payload);
      };
      requestUrl.searchParams.set("callback", callbackName);
      script.src = requestUrl.href;
      script.async = true;
      script.onerror = () => {
        cleanup();
        reject(new Error("The music catalogue could not be reached."));
      };
      const timeoutId = window.setTimeout(() => {
        cleanup();
        reject(new Error("The music catalogue took too long to respond."));
      }, 6500);
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      document.head.appendChild(script);
    });
  }

  async function fetchWithTimeout(url, signal) {
    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = window.setTimeout(() => { timedOut = true; controller.abort(); }, 6500);
    const onAbort = () => controller.abort();
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    try {
      const response = await fetch(url, {
        method: "GET", mode: "cors", credentials: "omit", cache: "no-store",
        signal: controller.signal
      });
      if (!response.ok) throw new Error("Catalogue request failed (" + response.status + ").");
      return await response.json();
    } catch (error) {
      if (signal && signal.aborted) throw new DOMException("Search cancelled", "AbortError");
      if (timedOut) throw new Error("The catalogue request timed out.");
      throw error;
    } finally {
      window.clearTimeout(timeoutId);
      if (signal) signal.removeEventListener("abort", onAbort);
    }
  }

  async function searchITunes(term, limit, signal, artistOnly) {
    const query = String(term || "").trim();
    if (!query) return [];
    const cacheKey = normalize(query) + "|" + limit + "|" + COUNTRY;
    const cached = state.cache.get(cacheKey);
    if (cached && Date.now() - cached.savedAt < CACHE_AGE) return cached.songs;
    await waitForApiSlot(signal);
    const params = new URLSearchParams({
      term: query, media: "music", entity: "song", limit: String(limit),
      country: COUNTRY, explicit: "No"
    });
    if (artistOnly) params.set("attribute","artistTerm");
    const requestUrl = API_URL + "?" + params.toString();
    let payload;
    let firstError;
    try {
      payload = await jsonpRequest(requestUrl, signal);
    } catch (error) {
      if (signal && signal.aborted) throw error;
      firstError = error;
      try {
        payload = await fetchWithTimeout(requestUrl, signal);
      } catch (fallbackError) {
        if (signal && signal.aborted) throw fallbackError;
        throw new Error("Music search failed. Check your connection and try again. " +
          (fallbackError.message || firstError.message || ""));
      }
    }
    const songs = filterSongs(payload && payload.results);
    state.cache.set(cacheKey, { songs, savedAt: Date.now() });
    return songs;
  }

  function shuffle(items) {
    const copy = items.slice();
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function chartEntryId(entry) {
    const numericId = String(entry && entry.id || "").trim();
    if (/^\d+$/.test(numericId)) return numericId;

    const candidates = [entry && entry.url, entry && entry.id].filter(Boolean);
    // Prefer the track-specific ?i= value; the final path segment can be an album ID.
    for (const candidate of candidates) {
      try {
        const parsed = new URL(String(candidate), window.location.href);
        const queryId = parsed.searchParams.get("i");
        if (queryId && /^\d+$/.test(queryId)) return queryId;
      } catch { /* try the next representation */ }
    }
    for (const candidate of candidates) {
      try {
        const parsed = new URL(String(candidate), window.location.href);
        const pathIds = parsed.pathname.match(/\d+/g);
        if (pathIds && pathIds.length) return pathIds[pathIds.length - 1];
      } catch { /* a bare ID is handled below */ }
      const raw = String(candidate).trim();
      if (/^\d+$/.test(raw)) return raw;
    }
    return "";
  }

    async function getChartFeed() {
    if (state.chartRanks.size && Date.now() - state.chartSavedAt < 15 * 60 * 1000) {
      return state.chartRanks;
    }
    const response = await fetchWithTimeout(
      "https://rss.applemarketingtools.com/api/v2/au/music/most-played/100/songs.json"
    );
    const entries = response && response.feed && response.feed.results;
    if (!Array.isArray(entries) || !entries.length) throw new Error("Apple's Australian chart is unavailable.");
    const ranks = new Map();
    entries.forEach((entry,index) => {
      const id=chartEntryId(entry);
      const name=entry.name || entry.trackName || "";
      const artist=entry.artistName || "";
      const rank=index+1;
      if(id) ranks.set("id:"+id,rank);
      if(name&&artist) ranks.set("name:"+normalize(name)+"|"+normalize(artist),rank);
    });
    state.chartRanks=ranks;
    state.chartSavedAt=Date.now();
    return ranks;
  }

  async function getChartSongs() {
    const ranks = await getChartFeed();
    const ids = Array.from(ranks.keys()).filter((key)=>key.startsWith("id:")).map((key)=>key.slice(3));
    if (!ids.length) throw new Error("Apple's Australian chart did not return song IDs.");
    const params = new URLSearchParams({ id: ids.join(","), entity: "song", country: COUNTRY });
    const payload = await jsonpRequest("https://itunes.apple.com/lookup?" + params.toString());
    return filterSongs(payload && payload.results).sort((a,b) => {
      const rankA=ranks.get("id:"+a.trackId) || ranks.get("name:"+normalize(a.trackName)+"|"+normalize(a.artistName)) || 999;
      const rankB=ranks.get("id:"+b.trackId) || ranks.get("name:"+normalize(b.trackName)+"|"+normalize(b.artistName)) || 999;
      return rankA-rankB;
    });
  }

    function titleFromGenreFile(filename) {
    const base = filename.replace(/\.txt$/i, "").replace(/[_]+/g, "-").trim();
    const key = normalize(base);
    if (key === "r and b") return "R&B";
    return base.split("-").filter(Boolean).map((part) =>
      part.charAt(0).toUpperCase() + part.slice(1)
    ).join("-");
  }

  function parseArtistText(text) {
    return uniqueArtists(String(text || "")
      .replace(/^\uFEFF/, "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#") && !line.startsWith("//")));
  }

  async function fetchTextWithTimeout(url, timeoutMs) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), timeoutMs || 7000);
    try {
      const response = await fetch(url, { mode: "cors", cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error("Could not load " + url);
      return await response.text();
    } finally {
      window.clearTimeout(timeout);
    }
  }

  async function readGenreFile(filename, downloadUrl) {
    if (!/^[a-z0-9._&() -]+\.txt$/i.test(filename) || /^readme\.txt$/i.test(filename)) return null;
    const safeName = filename.split("/").pop();
    const url = downloadUrl || (GENRE_DIRECTORY_RAW + encodeURIComponent(safeName));
    const text = await fetchTextWithTimeout(url, 7000);
    const artists = parseArtistText(text);
    if (!artists.length) return null;
    return {
      id: safeName.replace(/\.txt$/i, "").toLowerCase(),
      filename: safeName,
      name: titleFromGenreFile(safeName),
      artists
    };
  }

  async function loadGenreCatalog() {
    el.genreSummary.textContent = "Loading artist lists from the genres folder...";
    let files = [];
    let directoryError = null;

    try {
      const listing = await fetchWithTimeout(GENRE_DIRECTORY_API);
      if (!Array.isArray(listing)) throw new Error("GitHub returned an unexpected folder listing.");
      files = listing
        .filter((item) => item && item.type === "file" && /\.txt$/i.test(item.name || "") && !/^readme\.txt$/i.test(item.name))
        .map((item) => ({ name: item.name, url: item.download_url }));
    } catch (error) {
      directoryError = error;
      try {
        const index = await fetchWithTimeout(FALLBACK_GENRE_INDEX);
        files = (Array.isArray(index.files) ? index.files : [])
          .map((name) => ({ name: String(name), url: null }));
      } catch (fallbackError) {
        throw new Error("Couldn't load the genres folder. Check the repository connection and reload.");
      }
    }

    const loaded = await Promise.all(files.map(async (file) => {
      try { return await readGenreFile(file.name, file.url); }
      catch (error) { console.warn("Skipped genre file " + file.name, error); return null; }
    }));
    state.genreCatalog = loaded.filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));

    renderGenreButtons();
    updateSelectionDisplay();

    const totalArtists = uniqueArtists(state.genreCatalog.flatMap((genre) => genre.artists)).length;
    el.genreSummary.textContent = state.genreCatalog.length
      ? state.genreCatalog.length + " genre lists · " + totalArtists + " unique artists · edit the files to change your music pool"
      : "No artist lists found. Add a .txt file inside genres/.";
    if (directoryError) {
      console.warn("Using genres.json fallback because the GitHub folder listing was unavailable.", directoryError);
    }
  }

  function renderGenreButtons() {
    el.genreOptions.replaceChildren();
    const allButton = document.createElement("button");
    allButton.type = "button";
    allButton.className = "genre-chip";
    allButton.dataset.genre = "all";
    allButton.setAttribute("aria-pressed", "false");
    allButton.textContent = "All";
    allButton.title = "Combine artists from every genre file";
    el.genreOptions.appendChild(allButton);

    state.genreCatalog.forEach((genre) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "genre-chip";
      button.dataset.genre = genre.id;
      button.setAttribute("aria-pressed", "false");
      button.setAttribute("aria-label", genre.name + ", " + genre.artists.length + " artists");
      button.title = genre.artists.length + " artists in " + genre.filename;
      const name = document.createElement("span");
      name.textContent = genre.name;
      const count = document.createElement("span");
      count.className = "genre-count";
      count.textContent = String(genre.artists.length);
      button.append(name, count);
      el.genreOptions.appendChild(button);
    });
  }

    function uniqueArtists(items) {
    const seen = new Set();
    const result = [];
    items.forEach((artist) => {
      const clean = String(artist || "").trim();
      const key = normalize(clean);
      if (!key || seen.has(key)) return;
      seen.add(key);
      result.push(clean);
    });
    return result;
  }

  function getSelectedGenreArtists() {
    if (state.genre === "all") return uniqueArtists(state.genreCatalog.flatMap((genre) => genre.artists));
    const selected = state.genreCatalog.find((genre) => genre.id === state.genre);
    return selected ? selected.artists.slice() : [];
  }

  function recentKey(song) {
    return song.trackId ? String(song.trackId) : normalize(song.trackName)+"|"+normalize(song.artistName);
  }

  function readRecentTracks() {
    try {
      const stored=JSON.parse(localStorage.getItem("tunespy:recent-tracks") || "[]");
      return Array.isArray(stored) ? stored.map(String) : [];
    } catch { return []; }
  }

  function rememberRecentTracks(songs) {
    const current=songs.map(recentKey);
    const next=Array.from(new Set(current.concat(state.recentTrackIds))).slice(0,60);
    state.recentTrackIds=next;
    try { localStorage.setItem("tunespy:recent-tracks",JSON.stringify(next)); } catch { /* storage can be unavailable */ }
  }

  function getPersonalBestKey() {
    return "tunespy:best:"+state.difficulty+":"+state.genre+":"+state.roundCount;
  }

  function getPersonalBest() {
    try {
      const value=Number(localStorage.getItem(getPersonalBestKey()) || 0);
      return Number.isFinite(value) ? value : 0;
    } catch { return 0; }
  }

  function savePersonalBest() {
    const previous=getPersonalBest();
    const best=Math.max(previous,state.totalScore);
    try { localStorage.setItem(getPersonalBestKey(),String(best)); } catch { /* best score remains session-only */ }
    return best;
  }

  function updateStreakDisplay() {
    if (el.currentStreak) el.currentStreak.textContent=String(state.streak);
  }

  function weightedPopularOrder(songs, ranks) {
    const ranked=songs.map((song) => {
      const byId=ranks.get("id:"+song.trackId);
      const byName=ranks.get("name:"+normalize(song.trackName)+"|"+normalize(song.artistName));
      const chartRank=byId || byName || 0;
      const searchRank=Number(song.searchRank || 0);
      const popularityScore=chartRank ? (12000-chartRank*80) : Math.max(100,1800-searchRank*24);
      return {...song,chartRank,searchRank,popularityScore};
    }).sort((a,b)=>b.popularityScore-a.popularityScore);

    const selected=[];
    const remaining=ranked.slice();
    while(selected.length<state.roundCount && remaining.length) {
      const windowSize=Math.min(remaining.length,Math.max(20,state.roundCount*6));
      const candidates=remaining.slice(0,windowSize);
      const weights=candidates.map((song,index)=>1/Math.pow(index+1,0.85));
      const total=weights.reduce((sum,value)=>sum+value,0);
      let cursor=Math.random()*total;
      let chosenIndex=0;
      for(let i=0;i<weights.length;i++) {
        cursor-=weights[i];
        if(cursor<=0) { chosenIndex=i; break; }
      }
      selected.push(...remaining.splice(chosenIndex,1));
    }
    return selected.concat(shuffle(remaining));
  }

  async function getRunSongs() {
    const typedArtist=el.artist.value.trim();
    const artistPool=typedArtist ? [typedArtist] : getSelectedGenreArtists();
    if(!artistPool.length) throw new Error("This genre has no artists yet. Add artists to its .txt file.");

    if(el.hitsOnly && el.hitsOnly.checked) {
      el.setupStatus.textContent="checking the australian top 100...";
      const chartTracks=await getChartSongs();
      const selectedNames=new Set(artistPool.map(normalize));
      const filtered=chartTracks.filter(song=>selectedNames.has(normalize(song.artistName)));
      if(filtered.length<state.roundCount) {
        throw new Error("Only "+filtered.length+" playable chart tracks match. Try a shorter run or turn off Hits only.");
      }
      return filtered;
    }

    const targets=typedArtist ? [typedArtist] : shuffle(uniqueArtists(artistPool)).slice(0,Math.min(10,artistPool.length));
    const foundTracks=new Map();
    const failedArtists=[];
    const popularPromise=state.popularFirst ? getChartFeed().catch(error=>{console.warn("Chart ranking unavailable; using catalogue order.",error);return new Map();}) : Promise.resolve(new Map());
    let nextTarget=0;
    let enoughTracks=false;

    async function worker() {
      while(nextTarget<targets.length && !enoughTracks) {
        const index=nextTarget++;
        const artist=targets[index];
        el.setupStatus.textContent="searching "+(index+1)+" of "+targets.length+" artists...";
        try {
          const results=await searchITunes(artist,60,null,true);
          results.forEach((song,searchIndex)=>{
            if(!artistCreditMatches(song.artistName,artist)) return;
            const key=song.trackId ? "id:"+song.trackId : recentKey(song);
            if(!foundTracks.has(key)) foundTracks.set(key,{...song,searchRank:searchIndex});
          });
        } catch(error) {
          if(error&&error.name==="AbortError") throw error;
          failedArtists.push(artist);
        }
        if(foundTracks.size>=Math.max(24,state.roundCount*4)) enoughTracks=true;
      }
    }

    await Promise.all(Array.from({length:Math.min(4,targets.length)},()=>worker()));
    const ranks=await popularPromise;
    let pool=Array.from(foundTracks.values());
    if(pool.length<state.roundCount) {
      if(typedArtist) throw new Error("Couldn't find enough playable previews credited to "+typedArtist+". Try another spelling.");
      if(failedArtists.length===targets.length) throw new Error("Artist searches failed. Check your connection and try again.");
      throw new Error("Only "+pool.length+" playable previews were found. Add more artists or choose a different genre.");
    }

    const unseen=pool.filter(song=>!state.recentTrackIds.includes(recentKey(song)));
    if(unseen.length>=state.roundCount) pool=unseen;
    if(state.popularFirst) pool=weightedPopularOrder(pool,ranks);
    else pool=shuffle(pool);
    return pool;
  }

    function formatNumber(value) {
    return Math.max(0, Math.round(value)).toLocaleString("en-AU");
  }

  function formatTime(seconds) {
    const safe = Math.max(0, seconds);
    const minutes = Math.floor(safe / 60);
    const whole = Math.floor(safe % 60);
    const tenths = Math.floor((safe % 1) * 10);
    return minutes + ":" + String(whole).padStart(2, "0") + "." + tenths;
  }

  function updateTotalScore() {
    el.totalScore.textContent = formatNumber(state.totalScore);
  }

  function updateRoundScore() {
    if (!state.round) return;
    el.roundScore.textContent = formatNumber(state.round.score);
  }

  function updatePlayhead() {
    if (!state.round) return;
    const position = state.playing && Number.isFinite(el.audio.currentTime)
      ? el.audio.currentTime
      : state.round.startOffset;
    const percent = Math.max(0, Math.min(100, (position / PREVIEW_SECONDS) * 100));
    el.playhead.style.left = percent + "%";
    el.playhead.classList.toggle("is-visible", state.playing);
  }

  function updateUnlockButtons() {
    if (!state.round) return;
    el.unlockButtons.forEach((button) => {
      const target = Number(button.dataset.unlock);
      button.disabled = state.round.answered ||
        target <= state.round.unlockedSeconds + 0.001 ||
        target > state.round.maxUnlock + 0.001;
    });
    el.unlockMore.disabled = state.round.answered ||
      state.round.unlockedSeconds >= state.round.maxUnlock - 0.001;
    if (el.skip) el.skip.disabled = state.round.answered;
  }

  function updateProgressBar() {
    if (!state.round) return;
    const round = state.round;
    const startPercent = (round.startOffset / PREVIEW_SECONDS) * 100;
    const widthPercent = (round.unlockedSeconds / PREVIEW_SECONDS) * 100;
    el.timelineFill.style.left = Math.min(99.7, startPercent) + "%";
    el.timelineFill.style.width = Math.max(0.45, Math.min(widthPercent, 100 - startPercent)) + "%";
    el.timelineStart.textContent = formatTime(round.startOffset);
    el.clipLength.textContent = round.unlockedSeconds.toFixed(2) + "s unlocked";
    el.timeline.setAttribute("aria-label",
      round.unlockedSeconds.toFixed(2) + " seconds unlocked, starting at " +
      round.startOffset.toFixed(1) + " seconds into the preview");
    updateUnlockButtons();
  }

  function setFeedback(message, tone) {
    el.feedback.textContent = message;
    el.feedback.classList.toggle("is-wrong", tone === "wrong");
    el.feedback.classList.toggle("is-right", tone === "right");
  }

  function setSuggestionsVisible(visible) {
    el.suggestions.hidden = !visible;
    el.guessInput.setAttribute("aria-expanded", visible ? "true" : "false");
    if (!visible) {
      el.guessInput.setAttribute("aria-activedescendant", "");
      state.activeSuggestion = -1;
    }
  }

  function renderSuggestions(items, query) {
    state.suggestions = items.slice(0, 10);
    state.activeSuggestion = -1;
    el.suggestions.replaceChildren();

    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "suggestion-empty";
      empty.textContent = query ? "No playable matches. Try another spelling." : "Type to search songs.";
      el.suggestions.appendChild(empty);
      setSuggestionsVisible(true);
      return;
    }

    items.slice(0, 10).forEach((song, index) => {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "suggestion-option";
      option.id = "tunespy-suggestion-" + index;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "false");

      const art = document.createElement("span");
      art.className = "suggestion-art";
      if (song.artworkUrl) {
        const image = document.createElement("img");
        image.src = song.artworkUrl;
        image.alt = "";
        image.loading = "lazy";
        art.appendChild(image);
      } else {
        art.textContent = "♫";
      }

      const copy = document.createElement("span");
      copy.className = "suggestion-copy";
      const title = document.createElement("span");
      title.className = "suggestion-track";
      title.textContent = song.trackName;
      const artist = document.createElement("span");
      artist.className = "suggestion-artist";
      artist.textContent = song.artistName;
      copy.append(title, artist);
      option.append(art, copy);
      option.addEventListener("mousedown", (event) => event.preventDefault());
      option.addEventListener("click", () => submitGuess(song.trackName, song));
      el.suggestions.appendChild(option);
    });
    setSuggestionsVisible(true);
  }

  function setActiveSuggestion(index) {
    if (!state.suggestions.length) return;
    const total = state.suggestions.length;
    state.activeSuggestion = (index + total) % total;
    $$(".suggestion-option").forEach((option, optionIndex) => {
      const active = optionIndex === state.activeSuggestion;
      option.setAttribute("aria-selected", active ? "true" : "false");
      if (active) {
        el.guessInput.setAttribute("aria-activedescendant", option.id);
        option.scrollIntoView({ block: "nearest" });
      }
    });
  }

  function scheduleAutocomplete() {
    window.clearTimeout(state.autoTimer);
    if (state.autoController) state.autoController.abort();
    state.autoRequestId += 1;
    state.selectedSuggestion = null;

    const query = el.guessInput.value.trim();
    if (query.length < 2 || !state.round || state.round.answered) {
      setSuggestionsVisible(false);
      el.suggestions.replaceChildren();
      return;
    }

    const requestId = state.autoRequestId;
    state.autoTimer = window.setTimeout(async () => {
      const controller = new AbortController();
      state.autoController = controller;
      try {
        const songs = await searchITunes(query, 10, controller.signal);
        if (controller.signal.aborted || requestId !== state.autoRequestId) return;
        renderSuggestions(songs, query);
      } catch (error) {
        if (error && error.name === "AbortError") return;
        if (requestId === state.autoRequestId) renderSuggestions([], query);
      }
    }, AUTOCOMPLETE_DELAY);
  }

  function chooseStartOffset(duration) {
    const settings = DIFFICULTIES[state.difficulty];
    const latest = Math.max(0, duration - 0.2);
    if (settings.maxStart === 0) return 0;
    const maximum = Math.min(settings.maxStart, latest);
    return Math.min(maximum, settings.minStart + Math.random() * (maximum - settings.minStart));
  }

  function waitForMetadata(audio, timeoutMs) {
    return new Promise((resolve) => {
      if (audio.readyState >= 1 && Number.isFinite(audio.duration)) {
        resolve(true);
        return;
      }
      let settled = false;
      const finish = (success) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeoutId);
        audio.removeEventListener("loadedmetadata", onReady);
        audio.removeEventListener("error", onError);
        resolve(success);
      };
      const onReady = () => finish(true);
      const onError = () => finish(false);
      const timeoutId = window.setTimeout(() => finish(false), timeoutMs || 12000);
      audio.addEventListener("loadedmetadata", onReady, { once: true });
      audio.addEventListener("error", onError, { once: true });
      audio.load();
    });
  }

  async function startRun() {
    if (state.starting) return;
    state.starting = true;
    el.start.disabled = true;
    if (el.retry) el.retry.hidden = true;
    el.start.querySelector("span").textContent = "finding tracks...";
    el.setupStatus.textContent = "connecting to the music catalogue...";
    el.setupStatus.classList.remove("is-error");
    try {
      if (state.genreLoadPromise) await state.genreLoadPromise;
      if (!state.genreCatalog.length) throw new Error("No genre files loaded. Check the genres folder in GitHub.");
      const found = await getRunSongs();
      state.songs = found.slice(0, state.roundCount);
      state.backupSongs = found.slice(state.roundCount);
      rememberRecentTracks(state.songs);
      state.roundIndex = 0;
      state.totalScore = 0;
      state.correctCount = 0;
      state.streak = 0;
      state.longestStreak = 0;
      state.runResults = [];
      state.round = null;
      updateStreakDisplay();
      updateTotalScore();
      el.home.hidden = true;
      el.finish.hidden = true;
      el.game.hidden = false;
      el.difficultyDisplay.textContent = state.difficulty;
      await loadRound(0);
    } catch (error) {
      el.setupStatus.textContent = error && error.message ? error.message : "Music search failed. Check your connection and try again.";
      el.setupStatus.classList.add("is-error");
      if (el.retry) el.retry.hidden = false;
      console.error("tunespy start failed:", error);
    } finally {
      state.starting = false;
      el.start.disabled = false;
      el.start.querySelector("span").textContent = "start a run";
    }
  }

  async function loadRound(index) {
    stopPlayback(true);
    state.roundIndex = index;
    const song = state.songs[index];
    if (!song) { finishRun(); return; }
    state.round = {
      song, startOffset: 0, unlockedSeconds: 0.1, maxUnlock: 30,
      score: ROUND_MAX_SCORE, wrongGuesses: [], answered: false, hintUsed: false, earnedScore: 0
    };
    el.roundNumber.textContent = "round " + (index + 1);
    const totalLabel=$("#round-total");
    if(totalLabel) totalLabel.textContent=String(state.roundCount);
    renderRoundProgress();
    $(".player-title").textContent = "unknown track";
    $(".player-subtitle").textContent = "the answer is hiding in the audio";
    el.guessInput.value = "";
    if(el.artistHint) {
      el.artistHint.disabled=false;
      el.artistHint.textContent="artist hint −400";
    }
    el.guessInput.disabled = false;
    el.guessSubmit.disabled = false;
    el.guessForm.hidden = false;
    el.result.hidden = true;
    el.wrongWrap.hidden = true;
    el.wrong.replaceChildren();
    if (el.skip) el.skip.disabled = false;
    el.unlockNote.textContent = state.difficulty === "brutal"
      ? "Brutal mode caps the unlocked audio at 5 seconds. Every unlock costs points."
      : "Every extra second costs a few points. Save your ears and your score.";
    setFeedback("loading the preview...", "normal");
    setSuggestionsVisible(false);
    el.guessInput.setAttribute("aria-activedescendant", "");
    el.audio.pause();
    el.audio.removeAttribute("src");
    el.audio.load();
    el.audio.src = song.previewUrl;
    el.audio.preload = "auto";
    el.play.disabled = true;
    el.play.classList.remove("is-playing");
    el.play.setAttribute("aria-label", "Play unlocked audio slice");
    const loaded = await waitForMetadata(el.audio);
    if (!loaded) {
      if (state.backupSongs && state.backupSongs.length) {
        state.songs[index] = state.backupSongs.shift();
        await loadRound(index);
        return;
      }
      setFeedback("This preview could not load. Reveal the answer and continue.", "wrong");
      el.play.disabled = true;
      revealAnswer(false, true);
      return;
    }
    const actualDuration = Number.isFinite(el.audio.duration) && el.audio.duration > 0
      ? Math.min(PREVIEW_SECONDS, el.audio.duration) : PREVIEW_SECONDS;
    const startOffset = chooseStartOffset(actualDuration);
    const settings = DIFFICULTIES[state.difficulty];
    const available = Math.max(0.1, actualDuration - startOffset);
    state.round.startOffset = startOffset;
    state.round.maxUnlock = Math.max(0.1, Math.min(settings.maxUnlock, available));
    state.round.unlockedSeconds = Math.min(0.1, state.round.maxUnlock);
    try { el.audio.currentTime = startOffset; } catch { /* browser completes the seek on play */ }
    updateRoundScore();
    updateProgressBar();
    updateTotalScore();
    setFeedback("start with what you heard. you can do this.", "normal");
    el.play.disabled = false;
    el.guessInput.focus({ preventScroll: true });
  }

  function stopPlayback(resetToStart) {
    state.playToken += 1;
    window.clearTimeout(state.playTimer);
    if (state.playFrame !== null) cancelAnimationFrame(state.playFrame);
    state.playTimer = null;
    state.playFrame = null;
    el.audio.pause();
    state.playing = false;
    el.play.classList.remove("is-playing");
    el.play.setAttribute("aria-label", "Play unlocked audio slice");
    if (resetToStart && state.round && Number.isFinite(el.audio.duration)) {
      try { el.audio.currentTime = state.round.startOffset; } catch { /* metadata can reset during source changes */ }
    }
    updatePlayhead();
  }

  async function togglePlayback() {
    const round = state.round;
    if (!round || round.answered || el.play.disabled) return;
    if (state.playing) {
      stopPlayback(true);
      return;
    }

    stopPlayback(false);
    const token = state.playToken;
    const start = round.startOffset;
    const end = Math.min(start + round.unlockedSeconds, start + round.maxUnlock);
    try {
      el.audio.currentTime = start;
      await el.audio.play();
      if (token !== state.playToken || !state.round || state.round.answered) return;

      state.playing = true;
      el.play.classList.add("is-playing");
      el.play.setAttribute("aria-label", "Pause audio slice");
      updatePlayhead();

      const stopAtCutoff = () => {
        if (token !== state.playToken) return;
        stopPlayback(true);
        el.screenReader.textContent = "Audio slice finished.";
      };

      const watch = () => {
        if (token !== state.playToken || !state.playing) return;
        updatePlayhead();
        if (el.audio.currentTime >= end - 0.003 || el.audio.ended) {
          stopAtCutoff();
          return;
        }
        state.playFrame = requestAnimationFrame(watch);
      };

      const remainingMs = Math.max(0, (end - el.audio.currentTime) * 1000);
      state.playTimer = window.setTimeout(stopAtCutoff, remainingMs);
      state.playFrame = requestAnimationFrame(watch);
    } catch {
      stopPlayback(true);
      setFeedback("couldn't play that preview. try another round.", "wrong");
      revealAnswer(false, true);
    }
  }

  function unlockTo(targetSeconds) {
    const round = state.round;
    if (!round || round.answered) return;
    const target = Math.min(round.maxUnlock, Math.max(round.unlockedSeconds, targetSeconds));
    const extra = target - round.unlockedSeconds;
    if (extra <= 0.001) return;

    stopPlayback(true);
    const penalty = Math.ceil(extra * UNLOCK_SECOND_COST + UNLOCK_ACTION_COST);
    round.score = Math.max(0, round.score - penalty);
    round.unlockedSeconds = target;
    updateRoundScore();
    updateProgressBar();
    setFeedback("unlocked " + target.toFixed(2) + " seconds. −" + formatNumber(penalty) + " points.", "normal");
  }

  function renderWrongGuess(guess) {
    const pill = document.createElement("span");
    pill.className = "wrong-pill";
    pill.textContent = guess;
    el.wrong.appendChild(pill);
    el.wrongWrap.hidden = false;
  }

  function isCorrectGuess(guessText, selectedSong, answer) {
    if (selectedSong) {
      return normalize(selectedSong.trackName) === normalize(answer.trackName) &&
        normalize(selectedSong.artistName) === normalize(answer.artistName);
    }
    const guess = normalize(guessText);
    const title = normalize(answer.trackName);
    const artist = normalize(answer.artistName);
    return guess === title ||
      guess === normalize(answer.trackName + " " + answer.artistName) ||
      guess === normalize(answer.trackName + " by " + answer.artistName) ||
      guess === normalize(answer.artistName + " " + answer.trackName);
  }

  function submitGuess(guessText, selectedSong) {
    const round = state.round;
    const cleanGuess = String(guessText || "").trim();
    if (!round || round.answered || !cleanGuess) return;

    if (state.autoController) state.autoController.abort();
    window.clearTimeout(state.autoTimer);
    setSuggestionsVisible(false);
    el.guessInput.value = cleanGuess;

    if (isCorrectGuess(cleanGuess, selectedSong, round.song)) {
      stopPlayback(true);
      state.correctCount += 1;
      state.streak += 1;
      state.longestStreak = Math.max(state.longestStreak,state.streak);
      const streakBonus=Math.min(1500,Math.max(0,state.streak-1)*250);
      round.earnedScore=Math.max(0,round.score+streakBonus);
      state.totalScore += round.earnedScore;
      updateTotalScore();
      updateStreakDisplay();
      revealAnswer(true, false);
      return;
    }

    const key = normalize(cleanGuess);
    if (round.wrongGuesses.some((item) => normalize(item) === key)) {
      setFeedback("you've already tried that one. have another listen?", "wrong");
      return;
    }
    round.wrongGuesses.push(cleanGuess);
    round.score = Math.max(0, round.score - WRONG_GUESS_COST);
    updateRoundScore();
    renderWrongGuess(cleanGuess);
    setFeedback("not that one. −" + formatNumber(WRONG_GUESS_COST) + " points. give it another listen.", "wrong");
    el.guessInput.select();
  }

  function revealAnswer(wasCorrect, previewFailed) {
    const round = state.round;
    if (!round || round.answered) return;
    round.answered = true;
    if(!wasCorrect) {
      state.streak=0;
      updateStreakDisplay();
    }
    if(!round.earnedScore) round.earnedScore=wasCorrect ? round.score : 0;
    state.runResults.push({song:round.song,correct:wasCorrect,score:round.earnedScore||0});
    stopPlayback(true);
    setSuggestionsVisible(false);
    el.guessForm.hidden = true;
    el.guessInput.disabled = true;
    el.guessSubmit.disabled = true;
    updateUnlockButtons();

    el.result.hidden = false;
    el.resultKicker.textContent = previewFailed ? "preview unavailable" : (wasCorrect ? "that's the one" : "the track was");
    el.resultTitle.textContent = round.song.trackName;
    el.resultArtist.textContent = round.song.artistName;
    const streakBonus=wasCorrect ? Math.max(0,(round.earnedScore||0)-round.score) : 0;
    el.resultScore.textContent = wasCorrect
      ? "+" + formatNumber(round.earnedScore) + " points" + (streakBonus ? " · includes "+formatNumber(streakBonus)+" streak bonus" : "")
      : "+0 points";
    el.itunes.href = round.song.trackViewUrl || "https://www.apple.com/itunes/";
    el.itunes.textContent = "open in iTunes Store ↗";
    el.resultArt.replaceChildren();

    if (round.song.artworkUrl) {
      const image = document.createElement("img");
      image.src = round.song.artworkUrl;
      image.alt = "Artwork for " + round.song.trackName;
      image.loading = "lazy";
      el.resultArt.appendChild(image);
    } else {
      el.resultArt.textContent = "♫";
    }

    el.next.innerHTML = state.roundIndex === state.roundCount - 1
      ? "see your results <span aria-hidden='true'>↗</span>"
      : "next round <span aria-hidden='true'>↗</span>";

    if (wasCorrect) {
      setFeedback("correct. nice catch.", "right");
      el.screenReader.textContent = "Correct. " + round.song.trackName + " by " + round.song.artistName +
        ". You scored " + formatNumber(round.score) + " points.";
    } else {
      setFeedback(previewFailed ? "this preview was unavailable." : "answer: " + round.song.trackName + " by " + round.song.artistName + ".", "normal");
      el.screenReader.textContent = "The track was " + round.song.trackName + " by " + round.song.artistName + ".";
    }
  }

  async function advanceRound() {
    if (state.roundIndex >= state.roundCount - 1) {
      finishRun();
      return;
    }
    await loadRound(state.roundIndex + 1);
  }

  function renderRoundProgress() {
    el.roundProgress.replaceChildren();
    for(let index=0;index<state.roundCount;index++) {
      const bar=document.createElement("span");
      if(index<state.roundIndex) bar.classList.add("is-done");
      if(index===state.roundIndex) bar.classList.add("is-current");
      el.roundProgress.appendChild(bar);
    }
    el.roundProgress.setAttribute("aria-label","Round "+(state.roundIndex+1)+" of "+state.roundCount);
  }

  function revealArtistHint() {
    const round=state.round;
    if(!round||round.answered||round.hintUsed) return;
    round.hintUsed=true;
    round.score=Math.max(0,round.score-400);
    $(".player-subtitle").textContent="artist: "+round.song.artistName;
    if(el.artistHint) {
      el.artistHint.disabled=true;
      el.artistHint.textContent="artist revealed";
    }
    updateRoundScore();
    setFeedback("Artist revealed. −400 points. Now find the track.", "normal");
  }

  function renderRunReview() {
    if(!el.runReview) return;
    el.runReview.replaceChildren();
    state.runResults.forEach((entry,index)=>{
      const row=document.createElement("div");
      row.className="review-row";
      const number=document.createElement("span");
      number.className="review-number";
      number.textContent=String(index+1).padStart(2,"0");
      const copy=document.createElement("div");
      copy.className="review-copy";
      const title=document.createElement("strong");
      title.textContent=entry.song.trackName;
      const artist=document.createElement("span");
      artist.textContent=entry.song.artistName;
      copy.append(title,artist);
      const score=document.createElement("span");
      score.className=entry.correct?"review-score":"review-score is-missed";
      score.textContent=entry.correct?"+"+formatNumber(entry.score):"missed";
      row.append(number,copy,score);
      if(entry.song.trackViewUrl) {
        row.tabIndex=0;
        row.setAttribute("role","link");
        row.setAttribute("aria-label","Open "+entry.song.trackName+" in the iTunes Store");
        row.addEventListener("click",()=>window.open(entry.song.trackViewUrl,"_blank","noopener"));
        row.addEventListener("keydown",(event)=>{if(event.key==="Enter"||event.key===" "){event.preventDefault();window.open(entry.song.trackViewUrl,"_blank","noopener");}});
      }
      el.runReview.appendChild(row);
    });
  }

  async function shareRun() {
    const textValue="tunespy · "+state.correctCount+"/"+state.roundCount+" tracks guessed · "+formatNumber(state.totalScore)+" points · "+state.difficulty+" mode";
    try {
      if(navigator.share) await navigator.share({title:"my tunespy run",text:textValue,url:location.href});
      else if(navigator.clipboard&&navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(textValue+"\n"+location.href);
        el.shareRun.textContent="copied to clipboard ✓";
      } else {
        el.shareRun.textContent=textValue;
      }
    } catch(error) {
      if(error&&error.name!=="AbortError") {
        el.shareRun.textContent="couldn't share";
      }
    }
  }

  function updateRoundCountSelection() {
    $$("[data-round-count]").forEach(button=>{
      const selected=Number(button.dataset.roundCount)===state.roundCount;
      button.classList.toggle("is-selected",selected);
      button.setAttribute("aria-pressed",selected?"true":"false");
    });
    if(el.roundCountHint) el.roundCountHint.textContent=state.roundCount+" songs · up to "+formatNumber(state.roundCount*ROUND_MAX_SCORE)+" base points";
    if(el.homeRoundCount) el.homeRoundCount.textContent=String(state.roundCount);
  }

    function finishRun() {
    stopPlayback(true);
    el.game.hidden = true;
    el.home.hidden = true;
    el.finish.hidden = false;
    if(el.shareRun) el.shareRun.textContent="share result ↗";
    el.finalScore.textContent = formatNumber(state.totalScore);
    el.correctCount.textContent = state.correctCount + "/" + state.roundCount;
    el.difficultyResult.textContent = state.difficulty;
    const best=savePersonalBest();
    if(el.personalBest) el.personalBest.textContent=formatNumber(best);
    if(el.longestStreak) el.longestStreak.textContent=String(state.longestStreak);
    const maximum=state.roundCount*ROUND_MAX_SCORE+Array.from({length:state.roundCount},(_,index)=>Math.min(1500,Math.max(0,index)*250)).reduce((sum,value)=>sum+value,0);
    const maxLabel=$("#final-score-max");
    if(maxLabel) maxLabel.textContent="out of "+formatNumber(maximum);
    renderRunReview();
  }

  function goHome() {
    stopPlayback(true);
    if (state.autoController) state.autoController.abort();
    el.game.hidden = true;
    el.finish.hidden = true;
    el.home.hidden = false;
    el.audio.pause();
    el.audio.removeAttribute("src");
    el.audio.load();
    el.setupStatus.textContent = "ready when you are";
    el.setupStatus.classList.remove("is-error");
    if (el.retry) el.retry.hidden = true;
    el.start.focus({ preventScroll: true });
  }

  function updateSelectionDisplay() {
    $$("[data-genre]").forEach((button) => {
      const selected = button.dataset.genre === state.genre;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", selected ? "true" : "false");
    });
    $$("[data-difficulty]").forEach((button) => {
      const selected = button.dataset.difficulty === state.difficulty;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", selected ? "true" : "false");
    });
    el.difficultyHint.textContent = DIFFICULTIES[state.difficulty].hint;
  }

    function buildWaveform() {
    const heights = [7, 11, 16, 9, 20, 13, 8, 17, 22, 12, 7, 15, 19, 10, 22, 14, 8, 18, 12, 20, 9, 15, 22, 11, 7, 17, 13, 20, 9, 15, 22, 11, 18, 8, 14, 20, 10, 16, 7, 13, 19, 11, 16, 8];
    const waveform = $("#waveform");
    heights.forEach((height) => {
      const bar = document.createElement("span");
      bar.style.setProperty("--bar-height", height + "px");
      waveform.appendChild(bar);
    });
  }

  function bindEvents() {
    if(el.roundCountOptions) {
      el.roundCountOptions.addEventListener("click",(event)=>{
        const button=event.target.closest("[data-round-count]");
        if(!button) return;
        state.roundCount=Number(button.dataset.roundCount);
        updateRoundCountSelection();
      });
    }
    if(el.popularFirst) {
      el.popularFirst.addEventListener("change",()=>{
        state.popularFirst=el.popularFirst.checked;
      });
    }
    if(el.artistHint) el.artistHint.addEventListener("click",revealArtistHint);
    if(el.shareRun) el.shareRun.addEventListener("click",shareRun);

    el.genreOptions.addEventListener("click", (event) => {
      const button = event.target.closest("[data-genre]");
      if (!button) return;
      state.genre = button.dataset.genre;
      updateSelectionDisplay();
      const selected = state.genreCatalog.find((genre) => genre.id === state.genre);
      el.genreSummary.textContent = state.genre === "all"
        ? "A mix of artists from every genre file."
        : selected
          ? selected.artists.length + " artists loaded from " + selected.filename + "."
          : "No artists loaded for this genre yet.";
    });

    $$("[data-difficulty]").forEach((button) => {
      button.addEventListener("click", () => {
        state.difficulty = button.dataset.difficulty;
        updateSelectionDisplay();
      });
    });

    if (el.hitsOnly) {
      el.hitsOnly.addEventListener("change", () => {
        el.setupStatus.textContent = el.hitsOnly.checked
          ? "only tracks from the australian top 100"
          : "five random tracks, one run";
        el.setupStatus.classList.remove("is-error");
      });
    }

    el.start.addEventListener("click", startRun);
    if (el.retry) el.retry.addEventListener("click", startRun);
    if (el.skip) el.skip.addEventListener("click", () => revealAnswer(false, false));
    $("#back-home").addEventListener("click", goHome);
    $("#home-link").addEventListener("click", (event) => {
      event.preventDefault();
      goHome();
    });
    el.play.addEventListener("click", togglePlayback);

    el.unlockButtons.forEach((button) => {
      button.addEventListener("click", () => unlockTo(Number(button.dataset.unlock)));
    });
    el.unlockMore.addEventListener("click", () => {
      if (state.round) unlockTo(state.round.unlockedSeconds + 1);
    });

    el.guessInput.addEventListener("input", scheduleAutocomplete);
    el.guessInput.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown" && !el.suggestions.hidden) {
        event.preventDefault();
        setActiveSuggestion(state.activeSuggestion + 1);
      } else if (event.key === "ArrowUp" && !el.suggestions.hidden) {
        event.preventDefault();
        setActiveSuggestion(state.activeSuggestion < 0 ? state.suggestions.length - 1 : state.activeSuggestion - 1);
      } else if (event.key === "Enter" && !el.suggestions.hidden && state.activeSuggestion >= 0) {
        event.preventDefault();
        const song = state.suggestions[state.activeSuggestion];
        if (song) submitGuess(song.trackName, song);
      } else if (event.key === "Escape") {
        setSuggestionsVisible(false);
      }
    });
    el.guessForm.addEventListener("submit", (event) => {
      event.preventDefault();
      submitGuess(el.guessInput.value, state.selectedSuggestion);
    });
    el.guessInput.addEventListener("blur", () => {
      window.setTimeout(() => setSuggestionsVisible(false), 120);
    });

    el.next.addEventListener("click", advanceRound);
    $("#play-again").addEventListener("click", () => {
      el.finish.hidden = true;
      el.home.hidden = false;
      startRun();
    });
    $("#finish-home").addEventListener("click", goHome);
    document.addEventListener("keydown",(event)=>{
      if(el.game.hidden||!state.round||state.round.answered||event.repeat) return;
      const target=event.target;
      if(target&&(/INPUT|TEXTAREA|SELECT|BUTTON|A/.test(target.tagName)||target.isContentEditable)) return;
      if(event.code==="Space") { event.preventDefault(); togglePlayback(); return; }
      const unlockMap={"1":0.1,"2":0.5,"3":1,"4":3};
      if(Object.prototype.hasOwnProperty.call(unlockMap,event.key)) unlockTo(unlockMap[event.key]);
    });

    el.audio.addEventListener("timeupdate", () => {
      if (state.playing && state.round) {
        const cutoff = state.round.startOffset + state.round.unlockedSeconds;
        if (el.audio.currentTime >= cutoff - 0.003) stopPlayback(true);
        else updatePlayhead();
      }
    });
    el.audio.addEventListener("ended", () => stopPlayback(true));
  }

  buildWaveform();
  bindEvents();
  state.recentTrackIds=readRecentTracks();
  if(el.popularFirst) state.popularFirst=el.popularFirst.checked;
  updateRoundCountSelection();
  updateStreakDisplay();
  state.genreLoadPromise = loadGenreCatalog().catch((error) => {
    console.error("tunespy genre loader failed:", error);
    el.genreOptions.replaceChildren();
    const notice = document.createElement("span");
    notice.className = "genre-loading";
    notice.textContent = "Couldn't load genre files. Try reloading the page.";
    el.genreOptions.appendChild(notice);
    el.genreSummary.textContent = error.message;
  });
})();
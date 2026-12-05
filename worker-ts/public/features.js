/* Dependency-free workflows for the Library, Caselist, and Drills panels.
 * All upstream text is rendered with textContent. Library state is kept in
 * this page and the optional shortlist is deliberately device-local. */
(function () {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const safeJson = async (response) => {
    let data = {};
    try { data = await response.json(); } catch (_) {}
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    return data;
  };

  const message = (target, value, className = "muted") => {
    if (!target) return;
    target.replaceChildren();
    const p = document.createElement("p");
    p.className = className;
    p.textContent = value;
    target.append(p);
  };

  const meta = (value) => {
    const small = document.createElement("small");
    small.textContent = value;
    return small;
  };

  const safeExternalHref = (value) => {
    try {
      const url = new URL(String(value || ""), window.location.href);
      return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
    } catch (_) { return ""; }
  };

  const LIBRARY_STORAGE_KEY = "kds-library-shortlist-v1";
  const libraryState = {
    kind: "resolution",
    limit: 20,
    offset: 0,
    hasMore: false,
    items: [],
    controller: null,
    requestId: 0,
    debounceTimer: null,
    clientPromise: null,
  };

  function getLibraryKind() {
    return $("input[name='library-kind']:checked")?.value || "all";
  }

  function getLibraryFilters(kind = getLibraryKind()) {
    return {
      format: $("#library-topic-type")?.value.trim() || "",
      year: $("#library-year")?.value.trim() || "",
      category: $("#library-category")?.value.trim() || "",
      type: $("#library-resolution-type")?.value.trim() || "",
      season: $("#library-season")?.value.trim() || "",
      tournament: $("#library-tournament")?.value.trim() || "",
      region: $("#library-region")?.value.trim() || "",
    };
  }

  function updateLibraryFilterVisibility() {
    const kind = getLibraryKind();
    const resolutions = $("#library-resolution-filters");
    const topics = $("#library-topic-filters");
    if (resolutions) {
      resolutions.hidden = false;
      resolutions.setAttribute("aria-hidden", "false");
    }
    if (topics) {
      topics.hidden = false;
      topics.setAttribute("aria-hidden", "false");
    }
  }

  function libraryItemKey(item) {
    if (item?.motionKey) return item.motionKey;
    const id = item?.id == null ? String(item?.text || "") : String(item.id);
    return `${item?.kind || "resolution"}:${id}`;
  }

  function normalizeLibraryItem(item, kind) {
    return {
      ...item,
      id: item?.id == null ? String(item?.text || "") : item.id,
      text: String(item?.text || "Untitled record"),
      kind: item?.kind === "topic" || kind === "topic" ? "topic" : "resolution",
    };
  }

  function readShortlist() {
    try {
      const parsed = JSON.parse(localStorage.getItem(LIBRARY_STORAGE_KEY) || "[]");
      return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item.text === "string") : [];
    } catch (_) {
      return [];
    }
  }

  function writeShortlist(items) {
    try { localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(items.slice(0, 40))); } catch (_) {}
  }

  function isSaved(item) {
    return readShortlist().some((saved) => libraryItemKey(saved) === libraryItemKey(item));
  }

  function setLibraryStatus(value, className = "muted") {
    const target = $("#library-status");
    if (!target) return;
    target.className = `library-status ${className}`;
    target.textContent = value;
  }

  async function copyText(value) {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return;
    }
    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.append(textarea);
    textarea.select();
    const copied = document.execCommand("copy");
    textarea.remove();
    if (!copied) throw new Error("Copy is unavailable in this browser.");
  }

  function generationKindFor(item) {
    if (item.kind === "resolution") return "round_set";
    const type = String(item.format || item.type || "").toLowerCase().replace(/[–—-]/g, " ").replace(/\s+/g, " ").trim();
    if (["ld", "lincoln douglas"].includes(type)) return "ld_framework";
    if (["pf", "public forum"].includes(type)) return "pf_brief";
    return "motion";
  }

  function useInPrep(item) {
    const theme = $("#theme");
    const kind = $("#kind");
    const motionPrompt = item.text + (item.infoslide ? '\n\nInfo slide:\n' + item.infoslide : '');
    if (theme) {
      theme.value = motionPrompt;
      theme.dispatchEvent(new Event("input", { bubbles: true }));
      if (item.kind === "resolution") theme.dataset.libraryFormat = "parli";
      else if (item.format || item.type) theme.dataset.libraryFormat = String(item.format || item.type).trim().toLowerCase();
      else delete theme.dataset.libraryFormat;
    }
    const generationTheme = $("#gen-theme");
    if (generationTheme) {
      generationTheme.value = motionPrompt;
      generationTheme.dispatchEvent(new Event("input", { bubbles: true }));
    }
    if (kind) {
      const targetKind = generationKindFor(item);
      if (Array.from(kind.options).some((option) => option.value === targetKind)) kind.value = targetKind;
      kind.dispatchEvent(new Event("change", { bubbles: true }));
    }
    setLibraryStatus("Motion added to the prep room. Build your prep notes there.", "library-status-success");
    const focusPrep = () => {
      if (!theme) return;
      theme.focus({ preventScroll: true });
      theme.scrollIntoView({ behavior: "smooth", block: "center" });
    };
    if (window.location.hash !== "#resources") {
      window.addEventListener("hashchange", focusPrep, { once: true });
      window.location.hash = "#resources";
    } else focusPrep();
  }

  function toggleSaved(item) {
    const saved = readShortlist();
    const key = libraryItemKey(item);
    const index = saved.findIndex((candidate) => libraryItemKey(candidate) === key);
    if (index >= 0) {
      saved.splice(index, 1);
      setLibraryStatus("Removed from your device shortlist.");
    } else {
      saved.unshift(normalizeLibraryItem(item, item.kind));
      setLibraryStatus("Saved to your device shortlist.", "library-status-success");
    }
    writeShortlist(saved);
    renderSavedShortlist();
    renderLibraryItems();
  }

  function sourceNode(value, name) {
    const wrapper = document.createElement("div");
    wrapper.className = "library-provenance";
    const label = document.createElement("strong");
    label.textContent = "Source";
    wrapper.append(label);
    if (!value) {
      wrapper.append(document.createTextNode(" Record provenance not supplied"));
      return wrapper;
    }
    const source = String(value);
    if (/^https?:\/\//i.test(source)) {
      const link = document.createElement("a");
      link.href = source;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = name || new URL(source).hostname;
      wrapper.append(document.createTextNode(" "), link);
    } else {
      wrapper.append(document.createTextNode(` ${source}`));
    }
    return wrapper;
  }

  function renderLibraryCard(item, options = {}) {
    const card = document.createElement("article");
    card.className = "card library-card";
    card.dataset.libraryKey = libraryItemKey(item);

    const label = document.createElement("p");
    label.className = "library-card-label";
    label.textContent = item.format || (item.kind === "topic" ? "Debate motion" : "US Parliamentary");
    card.append(label);

    const title = document.createElement("h3");
    title.textContent = item.text;
    card.append(title);

    const details = [
      item.type ? `Type: ${item.type}` : "",
      item.year ? `Year: ${item.year}` : "",
      item.season ? `Season: ${item.season}` : "",
      item.tournament || "",
      item.round || "",
      item.region || "",
    ].filter(Boolean);
    if (details.length) card.append(meta(details.join(" · ")));
    if (item.infoslide) {
      const info = document.createElement('details');
      const summary = document.createElement('summary'); summary.textContent = 'Info slide';
      const text = document.createElement('p'); text.textContent = item.infoslide; text.style.whiteSpace = 'pre-wrap';
      info.append(summary, text); card.append(info);
    }
    if (item.categories?.length) card.append(meta(item.categories.join(' · ')));
    if (item.occurrences?.length > 1) {
      const provenance = document.createElement('details');
      const summary = document.createElement('summary'); summary.textContent = `${item.occurrences.length} source occurrences`;
      provenance.append(summary);
      for (const occurrence of item.occurrences) {
        const entry = document.createElement('p'); entry.textContent = [occurrence.source_name, occurrence.format, occurrence.tournament, occurrence.round, occurrence.year].filter(Boolean).join(' · ');
        if (occurrence.infoslide && occurrence.infoslide !== item.infoslide) { const info = document.createElement('p'); info.textContent = occurrence.infoslide; info.style.whiteSpace='pre-wrap'; entry.append(info); }
        entry.append(sourceNode(occurrence.source_url, occurrence.source_name)); provenance.append(entry);
      }
      card.append(provenance);
    }
    card.append(sourceNode(item.source, item.sourceName));
    if (item.originalUrl && /^https?:\/\//i.test(item.originalUrl)) {
      const origin = document.createElement('a'); origin.href = item.originalUrl;
      origin.textContent = 'Original tournament / publisher'; origin.target = '_blank'; origin.rel = 'noopener noreferrer'; card.append(origin);
    }
    if (item.confidence) card.append(meta(`Confidence: ${item.confidence}`));

    const actions = document.createElement("div");
    actions.className = "library-card-actions";
    const copy = document.createElement("button");
    copy.className = "button quiet";
    copy.type = "button";
    copy.textContent = "Copy";
    copy.addEventListener("click", async () => {
      copy.disabled = true;
      try {
        await copyText(item.text + (item.infoslide ? '\n\nInfo slide:\n' + item.infoslide : ''));
        copy.textContent = "Copied";
        setLibraryStatus("Motion copied to your clipboard.", "library-status-success");
      } catch (error) {
        setLibraryStatus(error.message || "Could not copy this motion.", "library-status-error");
      } finally {
        window.setTimeout(() => { copy.disabled = false; copy.textContent = "Copy"; }, 1200);
      }
    });
    actions.append(copy);

    const use = document.createElement("button");
    use.className = "button secondary";
    use.type = "button";
    use.textContent = item.kind === "topic" ? "Use as prep theme" : "Use in prep";
    use.addEventListener("click", () => useInPrep(item));
    actions.append(use);

    const save = document.createElement("button");
    save.className = "button quiet";
    save.type = "button";
    const saved = isSaved(item);
    save.textContent = saved ? "Saved" : "Save";
    save.setAttribute("aria-pressed", String(saved));
    save.addEventListener("click", () => toggleSaved(item));
    actions.append(save);
    card.append(actions);
    return card;
  }

  function sortLibraryItems(items) {
    // The API applies the selected stable sort before pagination. Keeping the
    // page order here is essential when older or alphabetical pages are loaded.
    return items;
  }

  function renderLibraryItems() {
    const target = $("#library-results");
    if (!target) return;
    target.replaceChildren();
    const items = sortLibraryItems(libraryState.items);
    if (!items.length) {
      message(target, "No matches. Shorten the search or clear a filter.");
      target.setAttribute("aria-busy", "false");
      return;
    }
    for (const item of items) target.append(renderLibraryCard(item));
    target.setAttribute("aria-busy", "false");
  }

  function renderSavedShortlist() {
    const target = $("#library-saved-results");
    if (!target) return;
    target.replaceChildren();
    const saved = readShortlist();
    const clear = $("#library-clear-saved");
    if (clear) clear.disabled = !saved.length;
    if (!saved.length) {
      message(target, "No saved motions yet.");
      return;
    }
    for (const item of saved) target.append(renderLibraryCard(item, { savedOnly: true }));
  }

  function libraryOptions(offset) {
    const kind = libraryState.kind;
    const options = {
      q: $("#library-query")?.value.trim() || "",
      kind,
      limit: libraryState.limit,
      offset,
      sort: $("#library-sort")?.value || "newest",
      facets: true,
    };
    const filters = getLibraryFilters(kind);
    for (const [key, value] of Object.entries(filters)) if (value) options[key] = value;
    return options;
  }

  async function getLibrarySearch() {
    if (!libraryState.clientPromise) {
      libraryState.clientPromise = import("/library-search.js")
        .then(({ createLibrarySearch }) => createLibrarySearch())
        .catch((error) => {
          libraryState.clientPromise = null;
          throw error;
        });
    }
    return libraryState.clientPromise;
  }

  function setFacetOptions(selector, values, emptyLabel) {
    const field = $(selector);
    if (!field || !Array.isArray(values)) return;
    const previous = field.value;
    field.replaceChildren();
    const empty = document.createElement("option");
    empty.value = "";
    empty.textContent = emptyLabel;
    field.append(empty);
    const unique = Array.from(new Set(values.map((value) => String(value).trim()).filter(Boolean)));
    if (previous && !unique.includes(previous)) unique.unshift(previous);
    for (const value of unique) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = value;
      field.append(option);
    }
    field.value = previous;
  }

  function applyLibraryFacets(facets, kind) {
    if (!facets || typeof facets !== "object") return;
      setFacetOptions("#library-resolution-type", facets.type, "Any type");
      setFacetOptions("#library-season", facets.season, "Any season");
      setFacetOptions("#library-tournament", facets.tournament, "Any tournament");
      setFacetOptions("#library-region", facets.region, "Any region");
      setFacetOptions("#library-topic-type", facets.format, "All formats");
      setFacetOptions("#library-year", facets.year, "Any year");
      setFacetOptions("#library-category", facets.category, "Any topic");
  }

  async function searchLibrary({ append = false } = {}) {
    const target = $("#library-results");
    if (!target) return;
    if (libraryState.controller) libraryState.controller.abort();
    const controller = new AbortController();
    libraryState.controller = controller;
    const requestId = ++libraryState.requestId;
    const kind = getLibraryKind();
    const previousItems = libraryState.items.slice();
    if (!append) {
      libraryState.kind = kind;
      libraryState.offset = 0;
      libraryState.items = [];
      libraryState.hasMore = false;
      target.setAttribute("aria-busy", "true");
      message(target, "Loading motions…");
    } else {
      setLibraryStatus("Loading more…");
    }
    const offset = append ? libraryState.offset : 0;
    const loadMore = $("#library-load-more");
    if (loadMore) loadMore.disabled = true;
    try {
      const client = await getLibrarySearch();
      const data = await client.search(libraryOptions(offset), { signal: controller.signal });
      if (requestId !== libraryState.requestId) return;
      applyLibraryFacets(data.facets, kind);
      const rawItems = Array.isArray(data.results) ? data.results : Array.isArray(data.items) ? data.items : [];
      const pageItems = rawItems.map((item) => normalizeLibraryItem(item, kind));
      const seen = new Set((append ? libraryState.items : []).map(libraryItemKey));
      const uniqueItems = pageItems.filter((item) => {
        const key = libraryItemKey(item);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      libraryState.items = append ? libraryState.items.concat(uniqueItems) : uniqueItems;
      libraryState.offset = offset + pageItems.length;
      const total = Number(data.total);
      libraryState.hasMore = typeof data.hasMore === "boolean"
        ? data.hasMore
        : data.nextOffset != null
          ? Number(data.nextOffset) > libraryState.offset
          : Number.isFinite(total)
            ? libraryState.offset < total
            : pageItems.length >= libraryState.limit;
      renderLibraryItems();
      if (!libraryState.items.length) setLibraryStatus("No matches. Shorten the search or clear a filter.");
      else setLibraryStatus(`${libraryState.items.length.toLocaleString()} of ${Number(data.total).toLocaleString()} motions. ${libraryState.hasMore ? "More available." : "End of results."}`);
      if (loadMore) loadMore.textContent = "Load more records";
    } catch (error) {
      if (error.name === "AbortError" || requestId !== libraryState.requestId) return;
      if (append && previousItems.length) {
        libraryState.items = previousItems;
        libraryState.hasMore = true;
        renderLibraryItems();
        setLibraryStatus("Could not load more. Current results remain.", "library-status-error");
        if (loadMore) loadMore.textContent = "Retry";
      } else {
        target.setAttribute("aria-busy", "false");
        message(target, error.message || "The library is temporarily unavailable.", "library-status-error");
        setLibraryStatus("Library unavailable. Try again.", "library-status-error");
        libraryState.hasMore = false;
      }
    } finally {
      if (requestId === libraryState.requestId) {
        libraryState.controller = null;
        if (loadMore) {
          loadMore.disabled = false;
          loadMore.hidden = !libraryState.hasMore;
        }
      }
    }
  }

  function scheduleLibrarySearch() {
    if (libraryState.debounceTimer) window.clearTimeout(libraryState.debounceTimer);
    libraryState.debounceTimer = window.setTimeout(() => searchLibrary(), 220);
  }

  function setupLibrary() {
    const form = $("#library-form");
    if (!form) return;
    updateLibraryFilterVisibility();
    renderSavedShortlist();
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (libraryState.debounceTimer) window.clearTimeout(libraryState.debounceTimer);
      searchLibrary();
    });
    $("#library-query")?.addEventListener("input", scheduleLibrarySearch);
    $$('input[name="library-kind"]').forEach((input) => input.addEventListener("change", () => {
      libraryState.kind = input.value;
      updateLibraryFilterVisibility();
      searchLibrary();
    }));
    ["#library-resolution-type", "#library-season", "#library-tournament", "#library-region", "#library-topic-type", "#library-year", "#library-category"]
      .forEach((selector) => $(selector)?.addEventListener("change", searchLibrary));
    $("#library-sort")?.addEventListener("change", searchLibrary);
    $("#library-clear")?.addEventListener("click", () => {
      $("#library-query").value = "";
      ["#library-resolution-type", "#library-season", "#library-tournament", "#library-region", "#library-topic-type", "#library-year", "#library-category"]
        .forEach((selector) => { const field = $(selector); if (field) field.value = ""; });
      $("#library-sort").value = "newest";
      searchLibrary();
    });
    $("#library-load-more")?.addEventListener("click", () => searchLibrary({ append: true }));
    $("#library-clear-saved")?.addEventListener("click", () => {
      writeShortlist([]);
      renderSavedShortlist();
      renderLibraryItems();
      setLibraryStatus("Shortlist cleared.");
    });
    $("#library-npdl-shortcut")?.addEventListener("click", () => {
      const resolution = $("input[name='library-kind'][value='resolution']");
      if (resolution) resolution.checked = true;
      updateLibraryFilterVisibility();
      $("#library-query").value = "NPDL";
      ["#library-resolution-type", "#library-season", "#library-tournament", "#library-region", "#library-topic-type", "#library-year", "#library-category"]
        .forEach((selector) => { const field = $(selector); if (field) field.value = ""; });
      $("#library-sort").value = "newest";
      searchLibrary();
    });
    if (window.location.hash === "#library") searchLibrary();
    window.addEventListener("hashchange", () => {
      if (window.location.hash === "#library") searchLibrary();
      else if (libraryState.controller) libraryState.controller.abort();
    });
  }

  function renderCaselist(target, data) {
    target.replaceChildren();
    for (const item of data.results || []) {
      const card = document.createElement("article"); card.className = "card";
      const safeUrl = safeExternalHref(item.url);
      const title = document.createElement(safeUrl ? "a" : "h3"); title.textContent = item.title || "Untitled case";
      if (safeUrl) { title.href = safeUrl; title.target = "_blank"; title.rel = "noopener noreferrer"; }
      const detail = [item.team, item.school, item.side, item.format, item.round].filter(Boolean).join(" · ");
      card.append(title, meta(detail || item.id)); target.append(card);
    }
    if (!target.children.length) message(target, "No matching disclosed cases.");
  }

  async function setupCaselist() {
    const form = $("#caselist-form");
    if (!form) return;
    const query = $("#caselist-query");
    const year = $("#caselist-year");
    const organization = $("#caselist-organization");
    const category = $("#caselist-category");
    const publicLink = $("#evidence-open-kut");
    const plan = $("#evidence-query-plan p");
    for (let value = new Date().getFullYear(); value >= 2013; value -= 1) year?.append(new Option(String(value), String(value)));
    let helpers;
    try { helpers = await import("/evidence-search.js"); } catch (_) { helpers = null; }
    const values = () => ({ q: query?.value || "", year: year?.value || "", organization: organization?.value || "", category: category?.value || "" });
    const updatePlan = () => {
      if (helpers && publicLink) publicLink.href = helpers.buildKutCardsUrl(values());
      if (helpers && plan) plan.textContent = helpers.evidenceQueryAdvice(values());
    };
    [query, year, organization, category].filter(Boolean).forEach((field) => field.addEventListener("input", updatePlan));
    updatePlan();
    form.addEventListener("submit", async (event) => {
      event.preventDefault(); const target = $("#caselist-results"); message(target, "Searching OpenCaseList…");
      const text = query.value.trim();
      if (!text) { message(target, "Enter an argument, author, tag, or phrase.", "library-status-error"); return; }
      try { renderCaselist(target, await safeJson(await fetch(`/api/caselist/search?q=${encodeURIComponent(text)}&limit=25`, { credentials: "same-origin" })));
      } catch (error) {
        message(target, `${error.message || "Connected search unavailable."} Use the public archive above.`, "library-status-error");
      }
    });
  }

  function setupDrills() {
    const form = $("#drill-form");
    if (!form) return;
    form.addEventListener("submit", async (event) => {
      event.preventDefault(); const target = $("#drill-results"); target.textContent = "Building drill…";
      const argument = { claim: $("#drill-claim").value.trim(), warrant: $("#drill-warrant").value.trim(), impact: $("#drill-impact").value.trim() };
      try { const data = await safeJson(await fetch("/api/drills/refutation", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ argument }) })); target.textContent = JSON.stringify(data.result, null, 2); }
      catch (error) { target.textContent = error.message || "The drill could not be built."; }
    });
  }

  function setupNavigation() {
    const links = $$(".masthead nav a[href^='#']");
    const sections = $$("main > section");
    if (!links.length || !sections.length) return;
    const routeMembers = {
      home: ["home"],
      library: ["library"],
      resources: ["resources", "history", "evidence"],
      history: ["resources", "history", "evidence"],
      evidence: ["resources", "history", "evidence"],
      caselist: ["caselist"],
      theory: ["theory"],
      drills: ["drills"],
      tabroom: ["tabroom"],
    };
    const routeFor = (hash) => {
      const candidate = String(hash || "").replace(/^#/, "");
      return Object.prototype.hasOwnProperty.call(routeMembers, candidate) ? candidate : "drills";
    };
    const update = (focus = false) => {
      const requested = routeFor(window.location.hash);
      const visible = new Set(routeMembers[requested]);
      for (const section of sections) {
        const isVisible = visible.has(section.id);
        section.hidden = !isVisible;
        section.setAttribute("aria-hidden", String(!isVisible));
      }
      for (const link of links) {
        const linkRoute = routeFor(link.getAttribute("href"));
        const selected = linkRoute === requested || (requested === "history" && linkRoute === "resources") || (requested === "evidence" && linkRoute === "resources");
        link.classList.toggle("is-active", selected);
        if (selected) link.setAttribute("aria-current", "page"); else link.removeAttribute("aria-current");
      }
      if (focus) {
        const focusId = requested === "history" || requested === "evidence" ? requested : requested === "resources" ? "resources" : requested;
        const heading = $(`#${focusId} h1, #${focusId} h2, #${focusId} h3`);
        if (heading) {
          heading.tabIndex = -1;
          window.requestAnimationFrame(() => heading.focus({ preventScroll: true }));
        }
      }
    };
    window.addEventListener("hashchange", () => update(true));
    update(false);
  }

  setupLibrary();
  setupCaselist();
  setupDrills();
  setupNavigation();
}());

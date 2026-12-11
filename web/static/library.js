(() => {
  const $ = (id) => document.getElementById(id);
  // Which album catalogue answered, shown beside each search result.
  const CATALOGUE_LABELS = { itunes: "Apple", deezer: "Deezer", musicbrainz: "MusicBrainz", spotify: "Spotify" };

  const els = {
    crumbs: $("lib-crumbs"),
    summary: $("lib-summary"),
    list: $("lib-list"),
    pager: $("lib-pager"),
    search: $("lib-search"),
    btnSearchClear: $("btn-lib-search-clear"),
    btnNew: $("btn-lib-new"),
    btnCollapse: $("btn-lib-collapse"),
    btnRefresh: $("btn-lib-refresh"),
    btnSort: $("btn-lib-sort"),
    btnEditSelected: $("btn-lib-edit-selected"),
    btnClearSelected: $("btn-lib-clear-selected"),
    btnSelectAll: $("btn-lib-select-all"),
    modal: $("meta-modal"),
    cover: $("meta-cover"),
    coverFile: $("meta-cover-file"),
    coverUrl: $("meta-cover-url"),
    title: $("meta-track-title"),
    titleField: $("meta-title-field"),
    artists: $("meta-artists"),
    albumArtist: $("meta-album-artist"),
    album: $("meta-album"),
    trackNo: $("meta-track-no"),
    filename: $("meta-filename"),
    bulkHint: $("meta-bulk-hint"),
    seqWrap: $("meta-seq-wrap"),
    numberSeq: $("meta-number-seq"),
    compilation: $("meta-compilation"),
    compilationLabel: $("meta-compilation-label"),
    metaTitle: $("meta-title"),
    btnClose: $("btn-meta-close"),
    btnSave: $("btn-meta-save"),
    btnRename: $("btn-meta-rename"),
    btnDelete: $("btn-meta-delete"),
    btnCoverClear: $("btn-meta-cover-clear"),
    btnCoverSearch: $("btn-meta-cover-search"),
    coverSearchStatus: $("meta-cover-search-status"),
    coverSearchResults: $("meta-cover-search-results"),
    btnReplaceToggle: $("btn-meta-replace-toggle"),
    replacePanel: $("meta-replace-panel"),
    replaceUrl: $("meta-replace-url"),
    btnReplaceGo: $("btn-meta-replace-go"),
    replaceStatus: $("meta-replace-status"),
    nameModal: $("name-modal"),
    nameTitle: $("name-modal-title"),
    nameDetail: $("name-modal-detail"),
    nameLabel: $("name-modal-label"),
    nameInput: $("name-modal-input"),
    btnNameCancel: $("btn-name-cancel"),
    btnNameConfirm: $("btn-name-confirm"),
    btnDeleteSelected: $("btn-lib-delete-selected"),
    folderBar: $("lib-folderbar"),
    folderName: $("lib-folder-name"),
    folderSub: $("lib-folder-sub"),
    btnFolderAdd: $("btn-folder-add"),
    btnFolderCompare: $("btn-folder-compare"),
    compareModal: $("compare-modal"),
    compareFolder: $("compare-folder"),
    compareAlbum: $("compare-album"),
    compareBody: $("compare-body"),
    comparePicker: $("compare-picker"),
    compareQ: $("compare-q"),
    compareResults: $("compare-results"),
    compareStatus: $("compare-status"),
    btnCompareClose: $("btn-compare-close"),
    btnCompareSearch: $("btn-compare-search"),
    addTrackModal: $("add-track-modal"),
    addTrackAlbum: $("add-track-album"),
    addTrackUrl: $("add-track-url"),
    addTrackTitleInput: $("add-track-title-input"),
    addTrackArtist: $("add-track-artist"),
    addTrackNumber: $("add-track-number"),
    addTrackStatus: $("add-track-status"),
    btnAddTrackClose: $("btn-add-track-close"),
    btnAddTrackGo: $("btn-add-track-go"),
  };

  if (!els.list) return;

  const LIB_ICON = {
    folder:
      '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2 4.6c0-.7.58-1.3 1.3-1.3h2.75l1.1 1.3h5.55c.72 0 1.3.58 1.3 1.3v5.7c0 .72-.58 1.3-1.3 1.3H3.3c-.72 0-1.3-.58-1.3-1.3V4.6Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
    file:
      '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="5.1" cy="12" r="1.9" stroke="currentColor" stroke-width="1.3"/><path d="M7 12V3.6L12.4 2.4v7.3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    disc:
      '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="5.6" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="8" r="1.7" stroke="currentColor" stroke-width="1.3"/></svg>',
  };

  // ---- Paging -------------------------------------------------------------------
  // The tree is paged (artists at the root, or search results) so a large
  // library doesn't render as one endless list; folders opened inside a page
  // show "Show more" when they hold more than a page of their own.
  const PAGE_SIZES = [20, 50, 100, 0]; // 0 = everything
  let pageSize = 20;
  try {
    // Number(null) is 0, which would read a never-saved setting as "show all".
    const raw = localStorage.getItem("md-lib-pagesize");
    if (raw !== null && PAGE_SIZES.includes(Number(raw))) pageSize = Number(raw);
  } catch (_) { /* storage blocked: keep the default */ }
  let pageIndex = 0;
  const shown = new Map(); // folder path -> how many of its children are showing
  const visibleLimit = (path) => shown.get(path) ?? (pageSize || Infinity);

  let rootPath = "";
  let libPath = "";
  let selectedPath = "";
  let bulkPaths = [];
  let editMode = "single"; // single | bulk
  // Bulk edits keep tags the user did not touch, so the checkbox needs to
  // distinguish "left alone" from "deliberately unchecked".
  let compilationTouched = false;
  let coverObjectUrl = null;
  const expanded = new Set();
  const selected = new Set();
  const cache = new Map();
  let nameResolver = null;
  let searchQuery = "";
  let searchTimer = null;
  let searchSeq = 0;

  function escapeHtml(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function splitPath(path) {
    if (!path) return [];
    return path.replace(/\\/g, "/").split("/").filter(Boolean);
  }

  function joinUnderRoot(parts) {
    if (!rootPath) return parts.join("/");
    const rootNorm = rootPath.replace(/[/\\]+$/, "");
    const sep = rootPath.includes("\\") ? "\\" : "/";
    if (!parts.length) return rootNorm;
    return `${rootNorm}${sep}${parts.join(sep)}`;
  }

  function relativeParts(path) {
    if (!path || !rootPath) return splitPath(path);
    const a = path.replace(/\\/g, "/").replace(/\/+$/, "");
    const b = rootPath.replace(/\\/g, "/").replace(/\/+$/, "");
    if (a === b) return [];
    if (a.toLowerCase().startsWith(`${b.toLowerCase()}/`)) {
      return a.slice(b.length + 1).split("/").filter(Boolean);
    }
    return splitPath(path);
  }

  function setCoverSrc(url) {
    if (coverObjectUrl) {
      URL.revokeObjectURL(coverObjectUrl);
      coverObjectUrl = null;
    }
    els.cover.src = url || "";
    els.cover.style.visibility = url ? "visible" : "hidden";
  }

  function setMetaCoverSearchStatus(message, { error = false } = {}) {
    const el = els.coverSearchStatus;
    if (!el) return;
    if (!message) {
      el.textContent = "";
      el.classList.add("hidden");
      el.classList.remove("is-error");
      return;
    }
    el.textContent = message;
    el.classList.toggle("is-error", !!error);
    el.classList.remove("hidden");
  }

  function clearMetaCoverSearch() {
    if (els.coverSearchResults) {
      els.coverSearchResults.innerHTML = "";
      els.coverSearchResults.classList.add("hidden");
    }
    setMetaCoverSearchStatus("");
  }

  function metaCoverSearchQuery() {
    const artist = (els.artists?.value || "").trim();
    const album = (els.album?.value || "").trim();
    const title = (els.title?.value || "").trim();
    return [artist, album || title].filter(Boolean).join(" ").trim();
  }

  async function applyMetaCoverHit(hit) {
    if (!hit?.artwork_url) return;
    if (hit.album && els.album && !els.album.value.trim()) {
      els.album.value = hit.album;
    }
    if (hit.artist && els.albumArtist && !els.albumArtist.value.trim()) {
      els.albumArtist.value = hit.artist;
    }
    if (els.artists && !els.artists.value.trim() && hit.artist) {
      els.artists.value = hit.artist;
    }
    bulkCoverFile = null;
    els.coverUrl.value = hit.artwork_url;
    setCoverSrc(hit.artwork_url);
    setMetaCoverSearchStatus(`Cover set · ${hit.album || hit.title}`);
  }

  async function runMetaCoverSearch() {
    const q = metaCoverSearchQuery();
    if (q.length < 2) {
      setMetaCoverSearchStatus("Fill artist and album (or title) first.", { error: true });
      return;
    }
    if (els.btnCoverSearch) els.btnCoverSearch.disabled = true;
    setMetaCoverSearchStatus("Searching…");
    try {
      const res = await fetch(
        `/api/download/cover/search?q=${encodeURIComponent(q)}&entity=all&limit=10`
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        clearMetaCoverSearch();
        setMetaCoverSearchStatus(data.detail || "Search failed", { error: true });
        return;
      }
      const results = data.results || [];
      if (!results.length) {
        if (els.coverSearchResults) {
          els.coverSearchResults.innerHTML = "";
          els.coverSearchResults.classList.add("hidden");
        }
        setMetaCoverSearchStatus("No matches.", { error: true });
        return;
      }
      setMetaCoverSearchStatus(
        `${results.length} result${results.length === 1 ? "" : "s"} — pick one`
      );
      const list = els.coverSearchResults;
      if (!list) return;
      list.innerHTML = "";
      for (const hit of results) {
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "cover-hit";
        const kindLabel = hit.kind === "song" ? "Single" : "Album";
        const bits = [hit.artist, hit.year, kindLabel].filter(Boolean);
        const art = String(hit.artwork_url || "").replaceAll('"', "&quot;");
        btn.innerHTML = `
          <img class="cover-hit-art" alt="" loading="lazy" src="${art}" />
          <span class="cover-hit-body">
            <span class="cover-hit-title">${escapeHtml(hit.album || hit.title || "")}</span>
            <span class="cover-hit-meta">${escapeHtml(bits.join(" · "))}</span>
          </span>
        `;
        btn.addEventListener("click", () => applyMetaCoverHit(hit));
        li.appendChild(btn);
        list.appendChild(li);
      }
      list.classList.remove("hidden");
    } catch (err) {
      clearMetaCoverSearch();
      setMetaCoverSearchStatus(err.message || "Search failed", { error: true });
    } finally {
      if (els.btnCoverSearch) els.btnCoverSearch.disabled = false;
    }
  }

  function askName({ title, label, detail = "", value = "", confirmLabel = "Save" }) {
    return new Promise((resolve) => {
      if (nameResolver) nameResolver(null);
      nameResolver = resolve;
      els.nameTitle.textContent = title;
      els.nameLabel.textContent = label;
      els.nameDetail.textContent = detail || "";
      els.nameDetail.style.display = detail ? "" : "none";
      els.nameInput.value = value || "";
      els.btnNameConfirm.textContent = confirmLabel;
      els.nameModal.classList.remove("hidden");
      requestAnimationFrame(() => {
        els.nameInput.focus();
        els.nameInput.select();
      });
    });
  }

  function closeNameModal(result) {
    els.nameModal.classList.add("hidden");
    const resolve = nameResolver;
    nameResolver = null;
    if (resolve) resolve(result);
  }

  window.mdAskName = askName;

  async function fetchListing(path) {
    const key = path || "";
    if (cache.has(key)) return cache.get(key);
    const qs = path ? `?path=${encodeURIComponent(path)}` : "";
    const res = await fetch(`/api/library${qs}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || "Could not open library");
    cache.set(key, data);
    return data;
  }

  function invalidate(path) {
    if (path == null) {
      cache.clear();
      return;
    }
    cache.delete(path);
    const prefix = path.replace(/\\/g, "/");
    for (const key of [...cache.keys()]) {
      const norm = key.replace(/\\/g, "/");
      if (norm === prefix || norm.startsWith(`${prefix}/`)) cache.delete(key);
    }
  }

  function updateSelectionUi() {
    const count = selected.size;
    const visible = els.list?.querySelectorAll("[data-select]")?.length || 0;
    if (els.btnEditSelected) {
      els.btnEditSelected.disabled = count < 1;
      els.btnEditSelected.textContent =
        count > 1 ? `Edit ${count} selected` : count === 1 ? "Edit selected" : "Edit selected";
    }
    if (els.btnClearSelected) els.btnClearSelected.disabled = count < 1;
    if (els.btnDeleteSelected) {
      els.btnDeleteSelected.disabled = count < 1;
      els.btnDeleteSelected.textContent = count > 0 ? `Delete ${count} selected` : "Delete selected";
    }
    if (els.btnSelectAll) {
      els.btnSelectAll.disabled = visible < 1;
      els.btnSelectAll.textContent =
        visible > 0 && count >= visible ? "Deselect all" : "Select all";
    }
  }

  function selectAllVisible() {
    const inputs = [...(els.list?.querySelectorAll("[data-select]") || [])];
    if (!inputs.length) return;
    const allSelected = inputs.every((input) =>
      selected.has(input.getAttribute("data-select")),
    );
    if (allSelected) {
      inputs.forEach((input) => {
        const path = input.getAttribute("data-select");
        selected.delete(path);
        input.checked = false;
        input.closest(".lib-item")?.classList.remove("is-selected");
      });
    } else {
      inputs.forEach((input) => {
        const path = input.getAttribute("data-select");
        selected.add(path);
        input.checked = true;
        input.closest(".lib-item")?.classList.add("is-selected");
      });
    }
    updateSelectionUi();
  }

  function renderCrumbs() {
    const parts = relativeParts(libPath);
    const items = [`<button type="button" class="lib-crumb" data-crumb="">Library</button>`];
    parts.forEach((part, index) => {
      const target = joinUnderRoot(parts.slice(0, index + 1));
      items.push('<span class="lib-crumb-sep" aria-hidden="true">/</span>');
      items.push(
        `<button type="button" class="lib-crumb" data-crumb="${escapeHtml(target)}">${escapeHtml(part)}</button>`,
      );
    });
    els.crumbs.innerHTML = items.join("");
    els.crumbs.querySelectorAll("[data-crumb]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.getAttribute("data-crumb");
        openFolder(target || null);
      });
    });
  }

  async function openFolder(path) {
    try {
      if (searchQuery) clearSearch({ keepFocus: false });
      const data = await fetchListing(path);
      rootPath = data.root || rootPath;
      if ((data.path || "") !== libPath) pageIndex = 0;
      libPath = data.path || "";
      await render();
    } catch (err) {
      els.list.innerHTML = `<p class="track-empty">${escapeHtml(err.message || "Error")}</p>`;
    }
  }

  function clearSearch({ keepFocus = true } = {}) {
    searchQuery = "";
    if (els.search) els.search.value = "";
    if (els.btnSearchClear) els.btnSearchClear.disabled = true;
    if (keepFocus) els.search?.focus();
  }

  async function fetchSearch(query) {
    const qs = new URLSearchParams({ q: query, limit: "200" });
    const res = await fetch(`/api/library/search?${qs}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || "Search failed");
    return data;
  }

  async function renderSearch(query) {
    renderCrumbs();
    if (els.folderBar) els.folderBar.hidden = true;
    const seq = ++searchSeq;
    els.summary.textContent = "Searching…";
    els.list.innerHTML = '<p class="track-empty">Searching library…</p>';
    updateSelectionUi();
    try {
      const data = await fetchSearch(query);
      if (seq !== searchSeq || searchQuery.trim() !== query) return;
      rootPath = data.root || rootPath;
      const folders = data.folders || [];
      const files = data.files || [];
      const total = folders.length + files.length;
      els.summary.textContent = data.truncated
        ? `${total} results (capped)`
        : `${total} result${total === 1 ? "" : "s"}`;

      if (!total) {
        els.list.innerHTML =
          '<p class="track-empty">No matches. Try another title, artist, or album.</p>';
        renderPager(0);
        updateSelectionUi();
        return;
      }

      const entries = [
        ...folders.map((folder) => renderSearchFolder(folder)),
        ...files.map((file) => renderSearchFile(file)),
      ];
      const { from, to } = pageRange(entries.length);
      els.list.innerHTML = entries.slice(from, to).join("");
      bindTreeEvents(els.list);
      renderPager(entries.length);
      updateSelectionUi();
    } catch (err) {
      if (seq !== searchSeq) return;
      els.list.innerHTML = `<p class="track-empty">${escapeHtml(err.message || "Error")}</p>`;
      els.summary.textContent = "Search failed";
      renderPager(0);
    }
  }

  function renderSearchFolder(folder) {
    const rel = folder.rel || folder.name;
    return `
      <div class="lib-node lib-search-hit" role="treeitem" style="--d:0">
        <div class="lib-item is-folder">
          <span class="lib-twist" aria-hidden="true"></span>
          <div class="lib-body" data-enter="${escapeHtml(folder.path)}" role="button" tabindex="0">
            <span class="lib-badge folder">${LIB_ICON.folder}<span class="sr-only">Folder</span></span>
            <div class="lib-copy">
              <div class="lib-name">${escapeHtml(folder.name)}</div>
              <div class="lib-sub">${escapeHtml(rel)}</div>
            </div>
          </div>
          <div class="lib-actions">
            <button class="lib-btn primary" type="button" data-enter="${escapeHtml(folder.path)}">Open</button>
          </div>
        </div>
      </div>`;
  }

  function renderSearchFile(file) {
    const meta = [file.artists, file.album].filter(Boolean).join(" · ");
    const rel = file.rel || file.name;
    const sub = [meta, rel].filter(Boolean).join(" · ");
    const checked = selected.has(file.path) ? " checked" : "";
    return `
      <div class="lib-node lib-search-hit" role="treeitem" style="--d:0">
        <div class="lib-item is-file${checked ? " is-selected" : ""}">
          <label class="lib-check">
            <input type="checkbox" data-select="${escapeHtml(file.path)}"${checked} />
          </label>
          <div class="lib-body" data-edit="${escapeHtml(file.path)}" role="button" tabindex="0">
            <span class="lib-badge file">${LIB_ICON.file}<span class="sr-only">MP3</span></span>
            <div class="lib-copy">
              <div class="lib-name">${escapeHtml(file.title || file.name)}</div>
              <div class="lib-sub">${escapeHtml(sub)}</div>
            </div>
          </div>
          <div class="lib-actions">
            <button class="lib-btn primary" type="button" data-edit="${escapeHtml(file.path)}">Edit</button>
            <button class="lib-btn" type="button" data-rename="${escapeHtml(file.path)}">Rename</button>
            <button class="lib-btn danger" type="button" data-delete="${escapeHtml(file.path)}">Delete</button>
          </div>
        </div>
      </div>`;
  }

  async function render() {
    const q = searchQuery.trim();
    if (q) {
      if (els.btnSearchClear) els.btnSearchClear.disabled = false;
      await renderSearch(q);
      return;
    }
    if (els.btnSearchClear) els.btnSearchClear.disabled = true;
    renderCrumbs();
    try {
      if (!cache.has(libPath || "")) els.list.innerHTML = skeletonRows(6);
      const data = await fetchListing(libPath || null);
      rootPath = data.root || rootPath;
      libPath = data.path || libPath;
      const folders = data.folders || [];
      const files = sortFiles(data.files);
      els.summary.textContent = `${folders.length} folders · ${files.length} tracks`;
      renderFolderBar(folders.length, files.length);

      const entries = [
        ...folders.map((folder) => ({ folder })),
        ...files.map((file) => ({ file })),
      ];
      if (!entries.length) {
        els.list.innerHTML = '<p class="track-empty">This folder is empty.</p>';
        renderPager(0);
        updateSelectionUi();
        return;
      }

      const { from, to } = pageRange(entries.length);
      const html = [];
      let lastLetter = "";
      for (const entry of entries.slice(from, to)) {
        if (entry.file) {
          html.push(renderFile(entry.file, 0));
          continue;
        }
        const letter = initialOf(entry.folder.name);
        if (letter !== lastLetter) {
          html.push(`<div class="lib-letter" aria-hidden="true">${escapeHtml(letter)}</div>`);
          lastLetter = letter;
        }
        html.push(await renderFolder(entry.folder, 0));
      }
      els.list.innerHTML = html.join("");
      bindTreeEvents(els.list);
      renderPager(entries.length);
      updateSelectionUi();
    } catch (err) {
      els.list.innerHTML = `<p class="track-empty">${escapeHtml(err.message || "Error")}</p>`;
      renderPager(0);
    }
  }

  // ---- Paging + row helpers ---------------------------------------------------------

  function pageRange(total) {
    const size = pageSize || total || 1;
    const pages = Math.max(1, Math.ceil(total / size));
    pageIndex = Math.min(Math.max(pageIndex, 0), pages - 1);
    const from = pageIndex * size;
    return { from, to: Math.min(total, from + size), pages, size };
  }

  // Page numbers to show: first, last, and a window around the current page.
  function pageWindow(pages, current) {
    const keep = new Set([0, pages - 1, current - 1, current, current + 1]);
    const out = [];
    let prev = -1;
    for (const n of [...keep].filter((n) => n >= 0 && n < pages).sort((a, b) => a - b)) {
      // An ellipsis for a single skipped page would hide more than it saves.
      if (prev !== -1 && n - prev === 2) out.push(prev + 1);
      else if (prev !== -1 && n - prev > 2) out.push("gap");
      out.push(n);
      prev = n;
    }
    return out;
  }

  function renderPager(total) {
    const el = els.pager;
    if (!el) return;
    // A library that fits on the smallest page needs no pager at all.
    if (total <= PAGE_SIZES[0]) {
      el.hidden = true;
      el.innerHTML = "";
      return;
    }
    const { from, to, pages } = pageRange(total);
    const label = (size) => (size ? `${size} per page` : "Show all");
    const nav =
      pages > 1
        ? `<div class="lib-pager-nav" role="navigation" aria-label="Library pages">
            <button type="button" class="lib-page" data-page="${pageIndex - 1}" aria-label="Previous page"${pageIndex === 0 ? " disabled" : ""}>‹</button>
            ${pageWindow(pages, pageIndex)
              .map((n) =>
                n === "gap"
                  ? '<span class="lib-page-gap" aria-hidden="true">…</span>'
                  : `<button type="button" class="lib-page${n === pageIndex ? " is-current" : ""}" data-page="${n}"${n === pageIndex ? ' aria-current="page"' : ""}>${n + 1}</button>`,
              )
              .join("")}
            <button type="button" class="lib-page" data-page="${pageIndex + 1}" aria-label="Next page"${pageIndex >= pages - 1 ? " disabled" : ""}>›</button>
          </div>`
        : "";
    el.innerHTML = `
      <span class="lib-pager-info">${pages > 1 ? `${from + 1}–${to} of ${total}` : `All ${total}`}</span>
      ${nav}
      <label class="lib-pager-size">
        <span class="sr-only">Items per page</span>
        <select data-page-size>${PAGE_SIZES.map(
          (size) => `<option value="${size}"${size === pageSize ? " selected" : ""}>${label(size)}</option>`,
        ).join("")}</select>
      </label>`;
    el.hidden = false;
  }

  function goToPage(next) {
    pageIndex = next;
    render().then(() => {
      document.querySelector(".library-panel")?.scrollIntoView({ block: "start", behavior: "smooth" });
    });
  }

  els.pager?.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-page]");
    if (!btn || btn.disabled) return;
    goToPage(Number(btn.getAttribute("data-page")));
  });

  els.pager?.addEventListener("change", (ev) => {
    const select = ev.target.closest("[data-page-size]");
    if (!select) return;
    pageSize = Number(select.value);
    try { localStorage.setItem("md-lib-pagesize", String(pageSize)); } catch (_) { /* ignore */ }
    pageIndex = 0;
    shown.clear();
    render();
  });

  const initialOf = (name) => {
    const ch = String(name || "").trim().charAt(0).toUpperCase();
    return /[A-Z]/.test(ch) ? ch : /[0-9]/.test(ch) ? "#" : ch || "#";
  };

  // A stable hue per name, so each artist keeps the same avatar color.
  function hueFor(name) {
    let h = 0;
    for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) % 360;
    return h;
  }

  function fmtSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function skeletonRows(count, depth = 0) {
    return `<div class="lib-skeleton" aria-hidden="true" style="--d:${depth}">${"<i></i>".repeat(count)}</div>`;
  }

  // Artist -> album -> songs is the library's shape, so depth says what a folder is.
  function folderKind(depth) {
    return depth === 0 ? "artist" : depth === 1 ? "album" : "folder";
  }

  function folderSub(depth, listing) {
    const kind = folderKind(depth);
    if (!listing) return kind === "artist" ? "Artist" : kind === "album" ? "Album" : "Folder";
    const folders = (listing.folders || []).length;
    const songs = (listing.files || []).length;
    const parts = [];
    if (folders) parts.push(`${folders} ${kind === "artist" ? "album" : "folder"}${folders === 1 ? "" : "s"}`);
    if (songs) parts.push(`${songs} song${songs === 1 ? "" : "s"}`);
    return parts.join(" · ") || "Empty";
  }

  // One level of a folder's contents, capped: long folders get a "Show more" row.
  async function renderChildren(path, depth, listing) {
    const entries = [
      ...(listing.folders || []).map((folder) => ({ folder })),
      ...sortFiles(listing.files).map((file) => ({ file })),
    ];
    if (!entries.length) return `<div class="lib-empty" style="--d:${depth + 1}">Empty folder</div>`;
    const limit = visibleLimit(path);
    const bits = [];
    for (const entry of entries.slice(0, limit)) {
      bits.push(entry.folder ? await renderFolder(entry.folder, depth + 1) : renderFile(entry.file, depth + 1));
    }
    if (entries.length > limit) {
      const left = entries.length - limit;
      const step = Math.min(pageSize || left, left);
      bits.push(
        `<button type="button" class="lib-more" data-more="${escapeHtml(path)}" style="--d:${depth + 1}">Show ${step} more<span>${left} left</span></button>`,
      );
    }
    return bits.join("");
  }

  async function showMore(path, button) {
    const node = button.closest(".lib-node");
    const childrenEl = node?.querySelector(":scope > .lib-children");
    if (!node || !childrenEl) return;
    const depth = Number(node.style.getPropertyValue("--d")) || 0;
    shown.set(path, visibleLimit(path) + (pageSize || Infinity));
    const listing = await fetchListing(path);
    childrenEl.innerHTML = await renderChildren(path, depth, listing);
    bindTreeEvents(childrenEl);
  }

  async function renderFolder(folder, depth) {
    const open = expanded.has(folder.path);
    let childrenHtml = "";
    let listing = cache.get(folder.path) || null;
    if (open) {
      try {
        listing = await fetchListing(folder.path);
        childrenHtml = `<div class="lib-children">${await renderChildren(folder.path, depth, listing)}</div>`;
      } catch (err) {
        childrenHtml = `<div class="lib-empty" style="--d:${depth + 1}">${escapeHtml(err.message)}</div>`;
      }
    }

    const kind = folderKind(depth);
    // Artists get a colored initial, albums a disc, anything deeper a folder.
    const badge =
      kind === "artist"
        ? `<span class="lib-badge avatar" style="--h:${hueFor(folder.name)}" aria-hidden="true">${escapeHtml(initialOf(folder.name))}</span>`
        : `<span class="lib-badge folder ${kind}">${kind === "album" ? LIB_ICON.disc : LIB_ICON.folder}<span class="sr-only">Folder</span></span>`;

    return `
      <div class="lib-node" role="treeitem" aria-expanded="${open}" style="--d:${depth}">
        <div class="lib-item is-folder is-${kind}">
          <button class="lib-twist" type="button" data-toggle="${escapeHtml(folder.path)}" aria-label="${open ? "Collapse" : "Expand"}">
            <span class="lib-chevron ${open ? "is-open" : ""}"></span>
          </button>
          <div class="lib-body" data-enter="${escapeHtml(folder.path)}" role="button" tabindex="0">
            ${badge}
            <div class="lib-copy">
              <div class="lib-name">${escapeHtml(folder.name)}</div>
              <div class="lib-sub">${escapeHtml(folderSub(depth, listing))}</div>
            </div>
          </div>
          <div class="lib-actions">
            <button class="lib-btn" type="button" data-add-track="${escapeHtml(folder.path)}">Add song</button>
            <button class="lib-btn" type="button" data-rename="${escapeHtml(folder.path)}">Rename</button>
            <button class="lib-btn danger" type="button" data-delete="${escapeHtml(folder.path)}">Delete</button>
          </div>
        </div>
        ${childrenHtml}
      </div>`;
  }

  let sortMode = "track";
  try {
    if (localStorage.getItem("md-lib-sort") === "name") sortMode = "name";
  } catch (_) { /* storage blocked: keep the default */ }

  // Songs without a track number sink below numbered ones, name order within.
  function sortFiles(files) {
    const list = [...(files || [])];
    const byName = (a, b) =>
      String(a.title || a.name).localeCompare(String(b.title || b.name), undefined, {
        numeric: true,
        sensitivity: "base",
      });
    if (sortMode === "name") return list.sort(byName);
    return list.sort((a, b) => {
      const an = a.track_number ?? Infinity;
      const bn = b.track_number ?? Infinity;
      return an === bn ? byName(a, b) : an - bn;
    });
  }

  function updateSortButton() {
    if (els.btnSort) els.btnSort.textContent = `Sort: ${sortMode === "track" ? "Track #" : "Name"}`;
  }

  function renderFile(file, depth) {
    const sub = [file.artists, file.album].filter(Boolean).join(" · ") || file.name;
    const num = file.track_number != null ? String(file.track_number).padStart(2, "0") : "";
    const checked = selected.has(file.path) ? " checked" : "";
    return `
      <div class="lib-node" role="treeitem" style="--d:${depth}">
        <div class="lib-item is-file${checked ? " is-selected" : ""}">
          <label class="lib-check">
            <input type="checkbox" data-select="${escapeHtml(file.path)}"${checked} />
          </label>
          <div class="lib-body" data-edit="${escapeHtml(file.path)}" role="button" tabindex="0">
            <span class="lib-badge file${num ? " has-num" : ""}">${num ? escapeHtml(num) : LIB_ICON.file}<span class="sr-only">${num ? `Track ${num}` : "MP3"}</span></span>
            <div class="lib-copy">
              <div class="lib-name">${escapeHtml(file.title || file.name)}</div>
              <div class="lib-sub">${escapeHtml(sub)}</div>
            </div>
            ${file.size ? `<span class="lib-size">${fmtSize(file.size)}</span>` : ""}
          </div>
          <div class="lib-actions">
            <button class="lib-btn primary" type="button" data-edit="${escapeHtml(file.path)}">Edit</button>
            <button class="lib-btn" type="button" data-rename="${escapeHtml(file.path)}">Rename</button>
            <button class="lib-btn danger" type="button" data-delete="${escapeHtml(file.path)}">Delete</button>
          </div>
        </div>
      </div>`;
  }

  // Expanding/collapsing a folder used to re-render the whole tree from the
  // root down — every already-open sibling got rebuilt too, just to touch
  // one node. This patches only the toggled node's own children in place,
  // so opening a folder costs one (often cached) fetch and one small DOM
  // update instead of a full-tree rebuild.
  async function toggleFolder(path, node) {
    const item = node.querySelector(":scope > .lib-item");
    const twist = item?.querySelector("[data-toggle]");
    const chevron = twist?.querySelector(".lib-chevron");
    const depth = Number(node.style.getPropertyValue("--d")) || 0;
    let childrenEl = node.querySelector(":scope > .lib-children");

    if (expanded.has(path)) {
      expanded.delete(path);
      twist?.setAttribute("aria-label", "Expand");
      chevron?.classList.remove("is-open");
      node.setAttribute("aria-expanded", "false");
      childrenEl?.remove();
      return;
    }

    expanded.add(path);
    twist?.setAttribute("aria-label", "Collapse");
    chevron?.classList.add("is-open");
    node.setAttribute("aria-expanded", "true");

    if (!childrenEl) {
      childrenEl = document.createElement("div");
      childrenEl.className = "lib-children";
      node.appendChild(childrenEl);
    }
    childrenEl.innerHTML = skeletonRows(3, depth + 1);

    try {
      const data = await fetchListing(path);
      childrenEl.innerHTML = await renderChildren(path, depth, data);
      bindTreeEvents(childrenEl);
      const sub = item?.querySelector(".lib-sub");
      if (sub) sub.textContent = folderSub(depth, data);
    } catch (err) {
      childrenEl.innerHTML = `<div class="lib-empty" style="--d:${depth + 1}">${escapeHtml(err.message || "Error")}</div>`;
    }
  }

  function bindActivate(el, handler) {
    el.addEventListener("click", (ev) => {
      ev.stopPropagation();
      handler();
    });
    el.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        ev.stopPropagation();
        handler();
      }
    });
  }

  function bindTreeEvents(root) {
    root.querySelectorAll("[data-toggle]").forEach((btn) => {
      btn.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        const path = btn.getAttribute("data-toggle");
        const node = btn.closest(".lib-node");
        if (node) await toggleFolder(path, node);
      });
    });
    root.querySelectorAll("[data-more]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        btn.disabled = true;
        showMore(btn.getAttribute("data-more"), btn).catch(() => { btn.disabled = false; });
      });
    });
    root.querySelectorAll("[data-enter]").forEach((el) => {
      bindActivate(el, () => openFolder(el.getAttribute("data-enter")));
    });
    root.querySelectorAll("[data-edit]").forEach((el) => {
      bindActivate(el, () => openEditor(el.getAttribute("data-edit")));
    });
    root.querySelectorAll("[data-add-track]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openAddTrack(btn.getAttribute("data-add-track"));
      });
    });
    root.querySelectorAll("[data-rename]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        renameEntry(btn.getAttribute("data-rename"));
      });
    });
    root.querySelectorAll("[data-delete]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        deleteEntry(btn.getAttribute("data-delete"));
      });
    });
    root.querySelectorAll("[data-select]").forEach((input) => {
      input.addEventListener("click", (ev) => ev.stopPropagation());
      input.addEventListener("change", () => {
        const path = input.getAttribute("data-select");
        if (input.checked) selected.add(path);
        else selected.delete(path);
        const item = input.closest(".lib-item");
        if (item) item.classList.toggle("is-selected", input.checked);
        updateSelectionUi();
      });
    });
  }

  async function refresh() {
    invalidate(null);
    if (searchQuery.trim()) {
      await render();
      return;
    }
    await openFolder(libPath || null);
  }

  // ---- Keep the view in step with changes made outside this page ------------------------
  // Albums deleted or dropped into the library by hand (Explorer, another device)
  // never pass through this page, so the listings it cached go stale. Re-check the
  // open folder (and any expanded ones) when the page regains attention, when the
  // Library tab opens, and periodically while it is on screen.

  const SYNC_INTERVAL_MS = 20000;
  let syncing = false;
  let lastSyncAt = 0;

  function listingSignature(data) {
    return JSON.stringify([
      (data.folders || []).map((f) => f.path),
      (data.files || []).map((f) => [
        f.path, f.size, f.title, f.artists, f.album, f.track_number, f.has_cover,
      ]),
    ]);
  }

  async function fetchFresh(path) {
    const qs = path ? `?path=${encodeURIComponent(path)}` : "";
    const res = await fetch(`/api/library${qs}`, { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  // Selections and expanded folders that no longer exist would otherwise linger
  // (and "Delete selected" would count ghosts).
  function pruneGone(goneKeys) {
    const norm = (p) => p.replace(/\\/g, "/");
    const gone = goneKeys.filter(Boolean).map(norm);
    const isGone = (path) => {
      const n = norm(path);
      return gone.some((g) => n === g || n.startsWith(`${g}/`));
    };
    for (const path of [...selected]) if (isGone(path)) selected.delete(path);
    for (const path of [...expanded]) if (isGone(path)) expanded.delete(path);
    // Entries that vanished from a folder that still exists.
    for (const [key, listing] of cache.entries()) {
      const present = new Set([
        ...(listing.files || []).map((f) => norm(f.path)),
        ...(listing.folders || []).map((f) => norm(f.path)),
      ]);
      const base = norm(listing.path || key);
      for (const set of [selected, expanded]) {
        for (const path of [...set]) {
          const n = norm(path);
          if (n.slice(0, n.lastIndexOf("/")) === base && !present.has(n)) set.delete(path);
        }
      }
    }
  }

  async function syncLibrary({ force = false } = {}) {
    if (syncing) return;
    if (!force && (document.hidden || document.documentElement.dataset.view !== "library")) return;
    if (searchQuery.trim()) return; // search results have no folder to compare
    syncing = true;
    lastSyncAt = Date.now();
    try {
      const keys = [libPath || "", ...[...expanded].filter((p) => cache.has(p))];
      const goneKeys = [];
      let changed = false;
      for (const key of keys) {
        const { ok, status, data } = await fetchFresh(key || null);
        if (!ok) {
          if (status === 404) {
            goneKeys.push(key);
            changed = true;
          }
          continue; // a transient error (share busy) isn't a change
        }
        const before = cache.get(key);
        if (!before || listingSignature(before) !== listingSignature(data)) {
          cache.set(key, data);
          changed = true;
        }
      }
      if (!changed) return;

      for (const key of goneKeys) if (key) invalidate(key);
      pruneGone(goneKeys);

      if (libPath && goneKeys.includes(libPath)) {
        // The folder being viewed was deleted: fall back to the nearest one that exists.
        const parts = relativeParts(libPath);
        for (let n = parts.length - 1; n >= 1; n -= 1) {
          const target = joinUnderRoot(parts.slice(0, n));
          const probe = await fetchFresh(target);
          if (probe.ok) {
            cache.set(target, probe.data);
            await openFolder(target);
            return;
          }
        }
        await openFolder(null);
        return;
      }
      await render();
    } catch (_) {
      /* offline or server restarting: try again next time */
    } finally {
      syncing = false;
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) syncLibrary();
  });
  window.addEventListener("focus", () => syncLibrary());
  setInterval(() => {
    if (Date.now() - lastSyncAt >= SYNC_INTERVAL_MS - 500) syncLibrary();
  }, SYNC_INTERVAL_MS);
  // Opening the Library tab brings it up to date straight away.
  new MutationObserver(() => {
    if (document.documentElement.dataset.view === "library") syncLibrary();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-view"] });

  async function renameEntry(path) {
    const current = path.split(/[/\\]/).pop();
    const next = await askName({
      title: "Rename",
      label: "New name",
      detail: current,
      value: current,
      confirmLabel: "Rename",
    });
    if (!next || !next.trim() || next.trim() === current) return;
    const res = await fetch("/api/library/rename", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, new_name: next.trim() }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert(data.detail || "Rename failed");
      return;
    }
    if (selectedPath === path) selectedPath = data.path;
    if (selected.has(path)) {
      selected.delete(path);
      selected.add(data.path);
    }
    if (expanded.has(path)) {
      expanded.delete(path);
      expanded.add(data.path);
    }
    bulkPaths = bulkPaths.map((p) => (p === path ? data.path : p));
    await refresh();
  }

  async function deleteEntry(path) {
    const name = path.split(/[/\\]/).pop();
    if (!window.confirm(`Delete "${name}"? This cannot be undone.`)) return;
    const res = await fetch("/api/library/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert(data.detail || "Delete failed");
      return;
    }
    if (selectedPath === path) closeEditor();
    selected.delete(path);
    expanded.delete(path);
    await refresh();
  }

  async function deleteSelected() {
    const paths = [...selected];
    if (!paths.length) return;
    const baseName = (p) => p.split(/[/\\]/).pop();
    const names = paths.slice(0, 5).map((p) => `\u2022 ${baseName(p)}`);
    const more = paths.length > names.length ? `\n\u2026and ${paths.length - names.length} more` : "";
    const noun = paths.length === 1 ? "this item" : `these ${paths.length} items`;
    if (!window.confirm(`Delete ${noun}? This cannot be undone.\n\n${names.join("\n")}${more}`)) return;

    const busy = [els.btnDeleteSelected, els.btnEditSelected, els.btnClearSelected, els.btnSelectAll];
    busy.forEach((btn) => { if (btn) btn.disabled = true; });
    if (els.btnDeleteSelected) els.btnDeleteSelected.textContent = "Deleting\u2026";
    try {
      const res = await fetch("/api/library/delete-many", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paths }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(typeof data.detail === "string" ? data.detail : "Delete failed");
        return;
      }
      for (const path of data.deleted || []) {
        selected.delete(path);
        expanded.delete(path);
        if (selectedPath === path) closeEditor();
      }
      if (data.failed?.length) {
        const first = data.failed
          .slice(0, 3)
          .map((f) => `${baseName(f.path)}: ${f.detail}`)
          .join("\n");
        alert(`Deleted ${(data.deleted || []).length}, but ${data.failed.length} could not be deleted:\n${first}`);
      }
    } catch (err) {
      alert(err.message || "Delete failed");
    } finally {
      await refresh();
      updateSelectionUi();
    }
  }

  async function createFolder() {
    const name = await askName({
      title: "New folder",
      label: "Folder name",
      value: "",
      confirmLabel: "Create",
    });
    if (!name || !name.trim()) return;
    const res = await fetch("/api/library/mkdir", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parent: libPath, name: name.trim() }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert(data.detail || "Could not create folder");
      return;
    }
    await refresh();
  }

  // ---- Inside an album folder: add songs and compare against the full album ---------

  function renderFolderBar(folderCount, fileCount) {
    const bar = els.folderBar;
    if (!bar) return;
    const parts = relativeParts(libPath);
    // Artist/Album is the library layout; a folder that holds songs counts too.
    const looksLikeAlbum = parts.length >= 2 || fileCount > 0;
    bar.hidden = !(parts.length >= 1 && looksLikeAlbum);
    if (bar.hidden) return;
    if (els.folderName) els.folderName.textContent = parts[parts.length - 1];
    if (els.folderSub) {
      els.folderSub.textContent = `${fileCount} song${fileCount === 1 ? "" : "s"}`;
    }
  }

  let compareFolderPath = null;
  let compareCollectionId = "";
  let compareSeq = 0;

  function setCompareStatus(message, { error = false } = {}) {
    const el = els.compareStatus;
    if (!el) return;
    if (!message) {
      el.textContent = "";
      el.classList.add("hidden");
      el.classList.remove("is-error");
      return;
    }
    el.textContent = message;
    el.classList.toggle("is-error", !!error);
    el.classList.remove("hidden");
  }

  function fmtDuration(ms) {
    if (!ms) return "";
    const total = Math.round(ms / 1000);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  }

  async function openCompare(path, { collectionId = "" } = {}) {
    compareFolderPath = path;
    compareCollectionId = collectionId;
    const name = path.split(/[/\\]/).pop();
    if (els.compareFolder) els.compareFolder.textContent = name;
    if (els.compareResults) {
      els.compareResults.innerHTML = "";
      els.compareResults.classList.add("hidden");
    }
    if (els.comparePicker) els.comparePicker.open = false;
    if (els.compareAlbum) els.compareAlbum.innerHTML = "";
    if (els.compareBody) els.compareBody.innerHTML = skeletonRows(5);
    setCompareStatus("");
    els.compareModal?.classList.remove("hidden");
    await loadCompare();
  }

  function closeCompare() {
    els.compareModal?.classList.add("hidden");
    compareFolderPath = null;
    compareSeq++;
  }

  async function loadCompare() {
    const path = compareFolderPath;
    if (!path) return;
    const seq = ++compareSeq;
    try {
      const res = await fetch("/api/library/compare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ album_path: path, collection_id: compareCollectionId }),
      });
      const data = await res.json().catch(() => ({}));
      if (seq !== compareSeq) return;
      if (!res.ok) throw new Error(data.detail || "Could not compare this folder");
      renderCompare(data);
    } catch (err) {
      if (seq !== compareSeq) return;
      if (els.compareBody) els.compareBody.innerHTML = "";
      setCompareStatus(err.message || "Could not compare this folder", { error: true });
    }
  }

  function renderCompare(data) {
    const album = data.album;
    if (!album) {
      els.compareAlbum.innerHTML = "";
      const g = data.guess || {};
      els.compareBody.innerHTML = `<p class="track-empty">Couldn't find “${escapeHtml(g.album || "this album")}”${
        g.artist ? ` by ${escapeHtml(g.artist)}` : ""
      } in the catalogue. Search for it below.</p>`;
      if (els.comparePicker) els.comparePicker.open = true;
      if (els.compareQ && !els.compareQ.value) els.compareQ.value = [g.artist, g.album].filter(Boolean).join(" ");
      return;
    }

    const s = data.summary;
    const bits = [album.artist, album.year && String(album.year), `${album.track_count} tracks`].filter(Boolean);
    const art = String(album.artwork_url || "").replaceAll('"', "&quot;");
    els.compareAlbum.innerHTML = `
      ${art ? `<img class="compare-art" alt="" src="${art}" />` : ""}
      <div class="compare-album-copy">
        <div class="compare-album-name">${escapeHtml(album.name)}</div>
        <div class="compare-album-sub">${escapeHtml(bits.join(" · "))}</div>
        <div class="compare-chips">
          <span class="compare-chip ok">${s.have} of ${s.total} on disk</span>
          ${s.missing ? `<span class="compare-chip warn">${s.missing} missing</span>` : '<span class="compare-chip ok">Complete</span>'}
          ${s.extra ? `<span class="compare-chip">${s.extra} not on album</span>` : ""}
        </div>
      </div>`;

    const rows = data.rows
      .map((r) => {
        const dur = fmtDuration(r.duration_ms);
        if (r.state === "have") {
          const differs = r.number_differs
            ? `<span class="compare-flag" title="This file is tagged track ${escapeHtml(String(r.file.track_number))}">tagged #${escapeHtml(String(r.file.track_number))}</span>`
            : "";
          return `
            <li class="compare-row is-have">
              <span class="compare-no">${r.number}</span>
              <span class="compare-mark ok" aria-label="Have">✓</span>
              <span class="compare-copy">
                <span class="compare-title">${escapeHtml(r.title)}</span>
                <span class="compare-sub">${escapeHtml(r.file.name)}</span>
              </span>
              ${differs}
              <span class="compare-dur">${escapeHtml(dur)}</span>
            </li>`;
        }
        return `
          <li class="compare-row is-missing">
            <span class="compare-no">${r.number}</span>
            <span class="compare-mark" aria-label="Missing">–</span>
            <span class="compare-copy">
              <span class="compare-title">${escapeHtml(r.title)}</span>
              <span class="compare-sub">Missing${r.artist ? ` · ${escapeHtml(r.artist)}` : ""}</span>
            </span>
            <span class="compare-dur">${escapeHtml(dur)}</span>
            <button class="lib-btn primary" type="button" data-compare-add="${r.number}">Add</button>
          </li>`;
      })
      .join("");

    const extras = data.extras.length
      ? `<h3 class="compare-extra-head">Not on this album</h3>
         <ul class="compare-list">${data.extras
           .map(
             (f) => `<li class="compare-row is-extra">
               <span class="compare-copy">
                 <span class="compare-title">${escapeHtml(f.title)}</span>
                 <span class="compare-sub">${escapeHtml(f.name)}</span>
               </span></li>`,
           )
           .join("")}</ul>`
      : "";

    els.compareBody.innerHTML = `<ul class="compare-list">${rows}</ul>${extras}`;
    els.compareBody.querySelectorAll("[data-compare-add]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const row = data.rows.find((r) => String(r.number) === btn.getAttribute("data-compare-add"));
        if (!row || !compareFolderPath) return;
        const folder = compareFolderPath;
        openAddTrack(
          folder,
          { title: row.title, artist: row.artist, number: row.number },
          // Reopen the comparison so the new song shows up as "have".
          () => openCompare(folder, { collectionId: compareCollectionId || String(album.id || "") }),
        );
      });
    });
  }

  async function searchCompareAlbum() {
    const q = (els.compareQ?.value || "").trim();
    if (q.length < 2) {
      setCompareStatus("Type at least 2 characters to search.", { error: true });
      return;
    }
    setCompareStatus("Searching albums…");
    try {
      const res = await fetch(`/api/album/search?q=${encodeURIComponent(q)}&limit=8`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || "Album search failed");
      const list = els.compareResults;
      list.innerHTML = "";
      for (const hit of data.results || []) {
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "cover-hit";
        const bits = [hit.artist, hit.year && String(hit.year)].filter(Boolean);
        if (hit.track_count) bits.push(`${hit.track_count} tracks`);
        if (hit.source) bits.push(CATALOGUE_LABELS[hit.source] || hit.source);
        const art = String(hit.artwork_url || "").replaceAll('"', "&quot;");
        btn.innerHTML = `
          <img class="cover-hit-art" alt="" loading="lazy" src="${art}" />
          <span class="cover-hit-body">
            <span class="cover-hit-title">${escapeHtml(hit.name)}</span>
            <span class="cover-hit-meta">${escapeHtml(bits.join(" · "))}</span>
          </span>`;
        btn.querySelector("img")?.addEventListener("error", (e) => {
          e.target.style.visibility = "hidden";
        });
        btn.addEventListener("click", async () => {
          list.classList.add("hidden");
          if (els.comparePicker) els.comparePicker.open = false;
          setCompareStatus("");
          compareCollectionId = String(hit.id);
          if (els.compareBody) els.compareBody.innerHTML = skeletonRows(5);
          await loadCompare();
        });
        li.appendChild(btn);
        list.appendChild(li);
      }
      list.classList.toggle("hidden", !(data.results || []).length);
      setCompareStatus((data.results || []).length ? "" : "No albums found.");
    } catch (err) {
      setCompareStatus(err.message || String(err), { error: true });
    }
  }

  let addTrackPath = null;

  function setAddTrackStatus(message, { error = false } = {}) {
    const el = els.addTrackStatus;
    if (!el) return;
    if (!message) {
      el.textContent = "";
      el.classList.add("hidden");
      el.classList.remove("is-error");
      return;
    }
    el.textContent = message;
    el.classList.toggle("is-error", !!error);
    el.classList.remove("hidden");
  }

  let addTrackDone = null;

  // `preset` prefills the form (used by Compare's per-song Add); `onDone` runs
  // after the song is saved.
  function openAddTrack(path, preset = {}, onDone = null) {
    addTrackPath = path;
    addTrackDone = onDone;
    const name = path.split(/[/\\]/).pop();
    if (els.addTrackAlbum) els.addTrackAlbum.textContent = name;
    if (els.addTrackUrl) els.addTrackUrl.value = "";
    if (els.addTrackTitleInput) els.addTrackTitleInput.value = preset.title || "";
    if (els.addTrackArtist) els.addTrackArtist.value = preset.artist || "";
    if (els.addTrackNumber) els.addTrackNumber.value = preset.number ? String(preset.number) : "";
    setAddTrackStatus("");
    els.addTrackModal?.classList.remove("hidden");
    requestAnimationFrame(() => els.addTrackUrl?.focus());
  }

  function closeAddTrackModal() {
    els.addTrackModal?.classList.add("hidden");
    addTrackPath = null;
    addTrackDone = null;
  }

  async function submitAddTrack() {
    if (!addTrackPath) return;
    const url = (els.addTrackUrl?.value || "").trim();
    const title = (els.addTrackTitleInput?.value || "").trim();
    if (!url) {
      setAddTrackStatus("Paste a YouTube video URL first.", { error: true });
      return;
    }
    if (!title) {
      setAddTrackStatus("Give the song a title.", { error: true });
      return;
    }
    const artist = (els.addTrackArtist?.value || "").trim();
    const trackNumRaw = (els.addTrackNumber?.value || "").trim();
    const trackNumber = trackNumRaw ? Number(trackNumRaw) : null;

    const busy = [els.btnAddTrackGo, els.btnAddTrackClose];
    busy.forEach((btn) => { if (btn) btn.disabled = true; });
    setAddTrackStatus("Downloading and tagging to match the album… this can take a minute.");
    try {
      const res = await fetch("/api/library/track/add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          album_path: addTrackPath,
          youtube_url: url,
          title,
          artist,
          track_number: trackNumber,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAddTrackStatus(data.detail || "Could not add that song", { error: true });
        return;
      }
      const savedPath = addTrackPath;
      const done = addTrackDone;
      invalidate(savedPath);
      expanded.add(savedPath);
      closeAddTrackModal();
      await refresh();
      if (done) await done();
    } catch (err) {
      setAddTrackStatus(err.message || "Could not add that song", { error: true });
    } finally {
      busy.forEach((btn) => { if (btn) btn.disabled = false; });
    }
  }

  function setReplaceStatus(message, { error = false } = {}) {
    const el = els.replaceStatus;
    if (!el) return;
    if (!message) {
      el.textContent = "";
      el.classList.add("hidden");
      el.classList.remove("is-error");
      return;
    }
    el.textContent = message;
    el.classList.toggle("is-error", !!error);
    el.classList.remove("hidden");
  }

  function closeReplacePanel() {
    els.replacePanel?.classList.add("hidden");
    if (els.replaceUrl) els.replaceUrl.value = "";
    setReplaceStatus("");
  }

  function setEditorMode(mode, count) {
    editMode = mode;
    const bulk = mode === "bulk";
    els.bulkHint?.classList.toggle("hidden", !bulk);
    els.seqWrap?.classList.toggle("hidden", !bulk);
    els.titleField?.classList.toggle("hidden", bulk);
    els.btnRename?.classList.toggle("hidden", bulk);
    els.btnDelete?.classList.toggle("hidden", bulk);
    // Replacing audio only makes sense for one file at a time.
    els.btnReplaceToggle?.classList.toggle("hidden", bulk);
    closeReplacePanel();
    if (els.metaTitle) {
      els.metaTitle.textContent = bulk ? `Edit ${count} tracks` : "Edit track";
    }
    if (els.btnSave) {
      els.btnSave.textContent = bulk ? `Apply to ${count}` : "Save";
    }
    if (els.artists) {
      els.artists.placeholder = bulk ? "Leave blank to keep" : "";
    }
    if (els.albumArtist) {
      els.albumArtist.placeholder = bulk ? "Leave blank to keep" : "";
    }
    if (els.album) {
      els.album.placeholder = bulk ? "Leave blank to keep" : "";
    }
    if (els.trackNo) {
      els.trackNo.placeholder = bulk ? "Same # for all, or use order" : "";
      els.trackNo.disabled = false;
    }
    if (els.numberSeq) els.numberSeq.checked = false;
    if (els.compilationLabel) {
      els.compilationLabel.textContent = bulk
        ? "Various artists compilation (leave alone to keep)"
        : "Various artists compilation";
    }
    compilationTouched = false;
  }

  async function openEditor(path) {
    const res = await fetch(`/api/library/meta?path=${encodeURIComponent(path)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert(data.detail || "Could not read tags");
      return;
    }
    bulkPaths = [];
    setEditorMode("single", 1);
    selectedPath = data.path;
    els.title.value = data.title || "";
    els.artists.value = data.artists || "";
    if (els.albumArtist) els.albumArtist.value = data.album_artist || "";
    els.album.value = data.album || "";
    els.trackNo.value = data.track_number || "";
    if (els.compilation) els.compilation.checked = !!data.compilation;
    els.coverUrl.value = "";
    els.filename.textContent = data.name || "";
    if (data.has_cover) {
      setCoverSrc(`/api/library/cover?path=${encodeURIComponent(data.path)}&t=${Date.now()}`);
    } else {
      setCoverSrc("");
    }
    clearMetaCoverSearch();
    els.modal.classList.remove("hidden");
  }

  function openBulkEditor() {
    const paths = [...selected];
    if (!paths.length) return;
    bulkPaths = paths;
    selectedPath = "";
    setEditorMode("bulk", paths.length);
    els.title.value = "";
    els.artists.value = "";
    if (els.albumArtist) els.albumArtist.value = "";
    els.album.value = "";
    els.trackNo.value = "";
    if (els.compilation) els.compilation.checked = false;
    els.coverUrl.value = "";
    bulkCoverFile = null;
    els.filename.textContent = `${paths.length} files selected`;
    setCoverSrc("");
    clearMetaCoverSearch();
    els.modal.classList.remove("hidden");
  }

  function closeEditor() {
    els.modal.classList.add("hidden");
    selectedPath = "";
    bulkPaths = [];
    bulkCoverFile = null;
    editMode = "single";
    setCoverSrc("");
    clearMetaCoverSearch();
    closeReplacePanel();
  }

  // In multi-edit an image is only staged when chosen; Apply writes it to every
  // selected song along with the other fields.
  let bulkCoverFile = null;

  function stageBulkCover(file) {
    if (!file) return;
    if (!String(file.type || "").startsWith("image/")) {
      setMetaCoverSearchStatus("That file isn't an image.", { error: true });
      return;
    }
    bulkCoverFile = file;
    els.coverUrl.value = "";
    setCoverSrc("");
    coverObjectUrl = URL.createObjectURL(file);
    els.cover.src = coverObjectUrl;
    els.cover.style.visibility = "visible";
    clearMetaCoverSearch();
    setMetaCoverSearchStatus(`Cover ready · press Apply to set it on ${bulkPaths.length} songs`);
  }

  function unstageBulkCover() {
    bulkCoverFile = null;
    setCoverSrc("");
  }

  async function saveTags() {
    if (editMode === "bulk") {
      await saveBulkTags();
      return;
    }
    if (!selectedPath) return;
    const body = {
      path: selectedPath,
      title: els.title.value,
      artists: els.artists.value,
      album_artist: els.albumArtist?.value || "",
      album: els.album.value,
      track_number: els.trackNo.value,
      compilation: !!els.compilation?.checked,
      cover_url: els.coverUrl.value.trim() || null,
      remove_cover: false,
    };
    const res = await fetch("/api/library/meta", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert(data.detail || "Save failed");
      return;
    }
    closeEditor();
    await refresh();
  }

  async function saveBulkTags() {
    if (!bulkPaths.length) return;
    const sequential = !!els.numberSeq?.checked;
    const body = {
      paths: bulkPaths,
      title: null,
      artists: els.artists.value.trim() || null,
      album_artist: els.albumArtist?.value.trim() || null,
      album: els.album.value.trim() || null,
      track_number: sequential ? null : els.trackNo.value.trim() || null,
      number_sequentially: sequential,
      compilation: compilationTouched ? !!els.compilation?.checked : null,
      cover_url: els.coverUrl.value.trim() || null,
      remove_cover: false,
    };
    if (
      !body.artists &&
      !body.album_artist &&
      !body.album &&
      !body.track_number &&
      !body.number_sequentially &&
      body.compilation === null &&
      !body.cover_url &&
      !bulkCoverFile
    ) {
      alert("Enter at least one field to apply, or choose a cover image.");
      return;
    }
    const coverFile = bulkCoverFile;
    const needsMeta = !!(
      body.artists ||
      body.album_artist ||
      body.album ||
      body.track_number ||
      body.number_sequentially ||
      body.compilation !== null ||
      body.cover_url
    );
    const label = els.btnSave.textContent;
    els.btnSave.disabled = true;
    els.btnSave.textContent = "Applying…";
    const problems = [];
    try {
      if (needsMeta) {
        const res = await fetch("/api/library/meta/bulk", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          alert(data.detail || "Bulk save failed");
          return;
        }
        if (data.errors?.length) problems.push(...data.errors);
      }
      if (coverFile) {
        const form = new FormData();
        form.append("paths", JSON.stringify(bulkPaths));
        form.append("file", coverFile, coverFile.name || "cover.jpg");
        const res = await fetch("/api/library/cover/bulk", { method: "POST", body: form });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          alert(
            `${needsMeta ? "The other changes were saved, but the cover was not set: " : ""}${
              typeof data.detail === "string" ? data.detail : "Cover upload failed"
            }`,
          );
          if (needsMeta) {
            bulkCoverFile = null;
            closeEditor();
            await refresh();
          }
          return;
        }
        if (data.errors?.length) problems.push(...data.errors);
      }
      if (problems.length) {
        alert(`Some songs could not be updated:\n${problems.slice(0, 5).join("\n")}`);
      }
      els.coverUrl.value = "";
      closeEditor();
      await refresh();
    } finally {
      els.btnSave.disabled = false;
      els.btnSave.textContent = label;
    }
  }

  async function clearCover() {
    if (editMode === "bulk") {
      if (!bulkPaths.length) return;
      if (bulkCoverFile) {
        // Just take back the image that was chosen but not applied yet.
        unstageBulkCover();
        setMetaCoverSearchStatus("");
        return;
      }
      if (!window.confirm(`Remove cover art from ${bulkPaths.length} files?`)) return;
      const res = await fetch("/api/library/meta/bulk", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paths: bulkPaths,
          remove_cover: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.detail || "Could not remove cover");
        return;
      }
      setCoverSrc("");
      await refresh();
      return;
    }
    if (!selectedPath) return;
    if (!window.confirm("Remove embedded cover art?")) return;
    const res = await fetch("/api/library/meta", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: selectedPath,
        title: els.title.value,
        artists: els.artists.value,
        album_artist: els.albumArtist?.value || "",
        album: els.album.value,
        track_number: els.trackNo.value,
        compilation: !!els.compilation?.checked,
        remove_cover: true,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert(data.detail || "Could not remove cover");
      return;
    }
    setCoverSrc("");
    await refresh();
  }

  async function uploadCover(file) {
    if (!file) return;
    if (editMode === "bulk") {
      if (!bulkPaths.length) return;
      stageBulkCover(file);
      return;
    }
    if (!selectedPath) return;
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(
      `/api/library/cover?path=${encodeURIComponent(selectedPath)}`,
      { method: "POST", body: form },
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      alert(data.detail || "Cover upload failed");
      return;
    }
    setCoverSrc(`/api/library/cover?path=${encodeURIComponent(selectedPath)}&t=${Date.now()}`);
    await refresh();
  }

  async function replaceAudio() {
    if (editMode === "bulk" || !selectedPath) return;
    const url = (els.replaceUrl?.value || "").trim();
    if (!url) {
      setReplaceStatus("Paste a YouTube video URL first.", { error: true });
      return;
    }
    const busy = [els.btnReplaceGo, els.btnSave, els.btnRename, els.btnDelete];
    busy.forEach((btn) => { if (btn) btn.disabled = true; });
    setReplaceStatus("Downloading and swapping the audio… this can take a minute.");
    try {
      const res = await fetch("/api/library/replace", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: selectedPath, youtube_url: url }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setReplaceStatus(data.detail || "Could not replace audio", { error: true });
        return;
      }
      setReplaceStatus("Done — audio replaced, tags kept.");
      if (els.replaceUrl) els.replaceUrl.value = "";
      setCoverSrc(
        data.has_cover
          ? `/api/library/cover?path=${encodeURIComponent(selectedPath)}&t=${Date.now()}`
          : "",
      );
      await refresh();
    } catch (err) {
      setReplaceStatus(err.message || "Could not replace audio", { error: true });
    } finally {
      busy.forEach((btn) => { if (btn) btn.disabled = false; });
    }
  }

  function scheduleSearch(value) {
    if (value.trim() !== searchQuery.trim()) pageIndex = 0;
    searchQuery = value;
    if (els.btnSearchClear) els.btnSearchClear.disabled = !value.trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      render().catch(() => {});
    }, value.trim() ? 280 : 0);
  }

  els.search?.addEventListener("input", () => {
    scheduleSearch(els.search.value || "");
  });
  els.search?.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      clearSearch();
      render().catch(() => {});
    }
  });
  els.btnSearchClear?.addEventListener("click", () => {
    clearSearch();
    render().catch(() => {});
  });

  els.btnNew.addEventListener("click", createFolder);
  els.btnCollapse.addEventListener("click", async () => {
    expanded.clear();
    await render();
  });
  els.btnRefresh.addEventListener("click", refresh);
  els.btnEditSelected?.addEventListener("click", openBulkEditor);
  els.btnSelectAll?.addEventListener("click", selectAllVisible);
  els.btnClearSelected?.addEventListener("click", () => {
    selected.clear();
    render();
  });
  function bindBackdropClose(modal, onClose) {
    if (!modal) return;
    // Only close when press + release both hit the scrim — not when the user
    // starts a text selection inside the dialog and drags onto the backdrop.
    let pressedOnBackdrop = false;
    modal.addEventListener("pointerdown", (ev) => {
      pressedOnBackdrop = ev.target === modal;
    });
    modal.addEventListener("click", (ev) => {
      if (pressedOnBackdrop && ev.target === modal) onClose();
      pressedOnBackdrop = false;
    });
  }

  els.btnClose.addEventListener("click", closeEditor);
  bindBackdropClose(els.modal, closeEditor);
  els.btnSave.addEventListener("click", saveTags);
  els.btnRename.addEventListener("click", () => {
    if (selectedPath) {
      renameEntry(selectedPath).then(() => {
        if (selectedPath) openEditor(selectedPath);
      });
    }
  });
  els.btnDelete.addEventListener("click", () => {
    if (selectedPath) deleteEntry(selectedPath);
  });
  els.btnCoverClear.addEventListener("click", clearCover);
  els.btnCoverSearch?.addEventListener("click", () => {
    runMetaCoverSearch();
  });
  els.coverUrl?.addEventListener("input", () => {
    // A typed URL replaces an image that was chosen but not applied yet.
    if (bulkCoverFile && els.coverUrl.value.trim()) {
      bulkCoverFile = null;
      setCoverSrc("");
      setMetaCoverSearchStatus("");
    }
  });
  els.coverFile.addEventListener("change", () => {
    const file = els.coverFile.files && els.coverFile.files[0];
    uploadCover(file);
    els.coverFile.value = "";
  });
  els.numberSeq?.addEventListener("change", () => {
    if (els.trackNo) els.trackNo.disabled = !!els.numberSeq.checked;
  });
  els.compilation?.addEventListener("change", () => {
    compilationTouched = true;
  });
  els.btnReplaceToggle?.addEventListener("click", () => {
    const isHidden = els.replacePanel?.classList.contains("hidden");
    if (isHidden) {
      els.replacePanel?.classList.remove("hidden");
      els.replaceUrl?.focus();
    } else {
      closeReplacePanel();
    }
  });
  els.btnReplaceGo?.addEventListener("click", () => {
    replaceAudio();
  });
  els.replaceUrl?.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      replaceAudio();
    }
  });

  els.btnNameCancel?.addEventListener("click", () => closeNameModal(null));
  els.btnNameConfirm?.addEventListener("click", () => {
    closeNameModal(els.nameInput.value);
  });
  bindBackdropClose(els.nameModal, () => closeNameModal(null));
  els.nameInput?.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      closeNameModal(els.nameInput.value);
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      closeNameModal(null);
    }
  });

  updateSortButton();
  els.btnSort?.addEventListener("click", async () => {
    sortMode = sortMode === "track" ? "name" : "track";
    try { localStorage.setItem("md-lib-sort", sortMode); } catch (_) { /* ignore */ }
    updateSortButton();
    await render();
  });

  els.btnDeleteSelected?.addEventListener("click", () => deleteSelected());
  els.btnFolderAdd?.addEventListener("click", () => {
    if (libPath) openAddTrack(libPath);
  });
  els.btnFolderCompare?.addEventListener("click", () => {
    if (libPath) openCompare(libPath);
  });
  els.btnCompareClose?.addEventListener("click", () => closeCompare());
  els.btnCompareSearch?.addEventListener("click", () => searchCompareAlbum());
  bindBackdropClose(els.compareModal, () => closeCompare());
  els.compareQ?.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      searchCompareAlbum();
    }
  });

  els.btnAddTrackClose?.addEventListener("click", () => closeAddTrackModal());
  els.btnAddTrackGo?.addEventListener("click", () => submitAddTrack());
  bindBackdropClose(els.addTrackModal, () => closeAddTrackModal());
  [els.addTrackUrl, els.addTrackTitleInput, els.addTrackArtist, els.addTrackNumber].forEach((input) => {
    input?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        submitAddTrack();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        closeAddTrackModal();
      }
    });
  });

  openFolder(null);
})();

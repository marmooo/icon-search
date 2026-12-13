import { Offcanvas } from "https://cdn.jsdelivr.net/npm/bootstrap@5.3.8/+esm";
import autocompleter from "https://cdn.jsdelivr.net/npm/autocompleter@10.1.0/+esm";

/**
 * Adapted for set-based icon-db format:
 *
 *   collections.json
 *   tags.json                 # ["apple", "home", ...] autocomplete
 *   tags/{tag}.txt            # one ref per line: set/style#byteFrom-byteTo (HTTP Range)
 *   json/{set}/{style}.json   # [ [svg, "tags"], ... ]
 */

function toggleDarkMode() {
  const html = document.documentElement;
  const isDark = localStorage.getItem("darkMode") == 1;
  const isFiltered = html.getAttribute("data-filter") === "true";
  if (isDark && isFiltered) {
    html.setAttribute("data-filter", "false");
    return;
  }
  const nextDark = !isDark;
  localStorage.setItem("darkMode", nextDark ? 1 : 0);
  html.setAttribute("data-bs-theme", nextDark ? "dark" : "light");
  if (nextDark) {
    html.setAttribute("data-filter", "true");
  }
}

function initSuggest(input, tags, callback) {
  return autocompleter({
    input: input,
    fetch: function (text, update) {
      const suggestions = tags.filter((tag) => tag.startsWith(text));
      update(suggestions);
    },
    render: function (item) {
      const itemElement = document.createElement("div");
      itemElement.textContent = item;
      return itemElement;
    },
    onSelect: function (item) {
      input.value = item;
      callback();
    },
    minLength: 1,
  });
}

/** setId "bootstrap-icons" -> display name "Bootstrap Icons" */
function setIdFromName(name) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function initCollections() {
  return fetch(`${iconDB}/collections.json`)
    .then((response) => response.json())
    .then((json) => {
      json.forEach((iconSet) => {
        const name = iconSet.name;
        collections.set(name, iconSet);
        setIdToName.set(setIdFromName(name), name);
        delete iconSet.name;
      });
      setCollectionsPanel();
    });
}

/** Sanitize tag for URL path (must match build/index.js tagToFilename). */
function tagToFilename(tag) {
  if (/^[a-z0-9][a-z0-9._+-]*$/i.test(tag)) return tag;
  return encodeURIComponent(tag);
}

/** Autocomplete list only — small. */
function initSearchTags() {
  return fetch(`${iconDB}/tags.json`)
    .then((response) => response.json())
    .then((tags) => {
      // Suggest @set-id for whole-set browse (not stored in tags/*.txt)
      const setTags = [...setsMetaById.keys()].map((id) => "@" + id);
      const all = [...new Set([...tags, ...setTags])].sort((a, b) =>
        a.localeCompare(b)
      );
      searchTags = new Set(all);
      const searchText = document.getElementById("searchText");
      if (searchSuggest) searchSuggest.destroy();
      searchSuggest = initSuggest(searchText, all, searchIcons);
    });
}

/** Fetch per-tag index on demand. Cached in tagRefCache. Plain text, one ref per line. */
async function loadTagRefs(tag) {
  if (tagRefCache.has(tag)) return tagRefCache.get(tag);

  // Hot: tags/{tag}.txt
  const url = `${iconDB}/tags/${tagToFilename(tag)}.txt`;
  const response = await fetch(url);
  if (response.ok) {
    const text = await response.text();
    const refs = text.split("\n").map((l) => l.trim()).filter(Boolean);
    tagRefCache.set(tag, refs);
    return refs;
  }

  // Cold: @rare-map → @rare.N.json
  const part = rareMap.get(tag);
  if (part) {
    const pack = await loadRarePack(part);
    const refs = pack[tag] || [];
    tagRefCache.set(tag, refs);
    return refs;
  }

  console.warn("no tag index for", tag);
  tagRefCache.set(tag, []);
  return [];
}

function showIconDetails(selectedImg) {
  const img = new Image(128, 128);
  img.setAttribute("decoding", "async");
  img.src = selectedImg.src;
  const selectedIconParent = document.getElementById("selectedIcon");
  selectedIconParent.firstElementChild.replaceWith(img);
}

function showIconSetDetails(iconTags, iconSetName) {
  const iconSet = collections.get(iconSetName);
  document.getElementById("iconTags").textContent = iconTags;
  document.getElementById("name").textContent = iconSetName;
  if (iconSet) {
    document.getElementById("name").href = iconSet.homepage || "#";
    document.getElementById("license").textContent = iconSet.license || "";
    document.getElementById("license").href = iconSet.licenseUrl || "#";
    document.getElementById("author").textContent = iconSet.author || "";
  } else {
    document.getElementById("name").href = "#";
    document.getElementById("license").textContent = "";
    document.getElementById("license").href = "#";
    document.getElementById("author").textContent = "";
  }
}

function initIconTemplate(previewSize) {
  const img = new Image(previewSize, previewSize);
  img.className = "btn p-0";
  img.setAttribute("alt", "");
  img.setAttribute("role", "button");
  img.setAttribute("decoding", "async");
  img.setAttribute("data-bs-toggle", "offcanvas");
  img.setAttribute("data-bs-target", "#details");
  img.setAttribute("aria-controls", "details");
  return img;
}

function getPreviewIcon(icon, pos) {
  const img = iconTemplate.cloneNode();
  const [svgText, iconTags, iconSetName] = icon;
  img.onclick = () => {
    selectedIconPos = Number(img.dataset.pos);
    showIconSetDetails(iconTags, iconSetName);
    showIconDetails(img);
  };
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svgText);
  img.dataset.pos = pos;
  return img;
}

function drawIcons(icons) {
  const prevLength = searchResults.length;
  searchResults.push(...icons);
  if (pagingFrom <= prevLength + icons.length && prevLength < pagingTo) {
    const from = pagingFrom < prevLength ? prevLength : pagingFrom;
    const target = pagingTo <= 0
      ? searchResults.slice(from)
      : searchResults.slice(from, pagingTo);
    target.forEach((_icon, i) => {
      const pos = from + i;
      const icon = searchResults[pos];
      const svg = getPreviewIcon(icon, pos);
      pendingSVGs.push(svg);
    });
    if (pendingSVGs.length) {
      requestAnimationFrame(flushSVGs);
    }
  }
}

function flushSVGs() {
  if (!pendingSVGs.length) return;
  const chunkSize = 20;
  const frag = document.createDocumentFragment();
  let count = 0;
  while (pendingSVGs.length && count < chunkSize) {
    frag.appendChild(pendingSVGs.shift());
    count++;
  }
  document.getElementById("result").firstElementChild.appendChild(frag);
  if (pendingSVGs.length) {
    requestAnimationFrame(flushSVGs);
  }
}

function redrawIcons(from, to) {
  const loading = document.getElementById("loading");
  loading.classList.remove("d-none");
  const result = document.getElementById("result");
  const newDiv = document.createElement("div");
  result.replaceChild(newDiv, result.firstElementChild);
  const filterText = document.getElementById("filterText").value;
  pendingSVGs.length = 0;
  if (filterText !== "") {
    let count = 0;
    for (let i = 0; i < searchResults.length; i++) {
      const tags = searchResults[i][1];
      if (!tags.includes(filterText)) continue;
      count += 1;
      if (from <= count && count <= to) {
        const svg = getPreviewIcon(searchResults[i], i);
        pendingSVGs.push(svg);
      }
      if (to <= count) break;
    }
  } else {
    const target = searchResults.slice(from, to);
    target.forEach((icon, i) => {
      const pos = from + i;
      const svg = getPreviewIcon(icon, pos);
      pendingSVGs.push(svg);
    });
  }
  if (pendingSVGs.length) {
    requestAnimationFrame(flushSVGs);
  }
  loading.classList.add("d-none");
}

function disablePagination(obj, query) {
  obj.href = `?q=${query}&from=${pagingFrom}&to=${pagingTo}`;
  obj.parentNode.classList.add("disabled");
  obj.setAttribute("tabindex", -1);
  obj.setAttribute("aria-disabled", true);
  obj.onclick = (event) => {
    event.preventDefault();
  };
}

function enablePagination(obj, query, getIndexFunc) {
  const [from, to] = getIndexFunc();
  obj.href = `?q=${query}&from=${from}&to=${to}`;
  obj.parentNode.classList.remove("disabled");
  obj.removeAttribute("tabindex");
  obj.removeAttribute("aria-disabled");
  obj.onclick = (event) => {
    event.preventDefault();
    [pagingFrom, pagingTo] = getIndexFunc();
    redrawIcons(pagingFrom, pagingTo);
    setPagination(query);
  };
}

function getPrevIndex() {
  if (pagingFrom - pagingSize < 0) {
    return [0, pagingSize];
  } else {
    return [pagingFrom - pagingSize, pagingTo - pagingSize];
  }
}

function getNextIndex() {
  if (searchResults.length < pagingTo) {
    return [0, pagingSize];
  } else {
    return [pagingFrom + pagingSize, pagingTo + pagingSize];
  }
}

function setPagination(query) {
  const url = `?q=${query}&from=${pagingFrom}&to=${pagingTo}`;
  history.replaceState(null, null, url);
  const prev = document.getElementById("prevIcons");
  const next = document.getElementById("nextIcons");
  if (pagingFrom - pagingSize < 0) {
    disablePagination(prev, query);
  } else {
    enablePagination(prev, query, getPrevIndex);
  }
  if (searchResults.length < pagingTo) {
    disablePagination(next, query);
  } else {
    enablePagination(next, query, getNextIndex);
  }
}

function initFilterTags() {
  filterTags = new Set();
  searchResults.forEach((icon) => {
    const tags = icon[1].split(",");
    tags.forEach((tag) => {
      filterTags.add(tag);
    });
  });
  const filterText = document.getElementById("filterText");
  if (filterSuggest) filterSuggest.destroy();
  filterSuggest = initSuggest(filterText, [...filterTags], filterResults);
}

/** Parse "bootstrap-icons/outline#12-12" */
function parseRef(ref) {
  const m = ref.match(/^([^/]+)\/([^#]+)#(\d+)-(\d+)$/);
  if (!m) return null;
  return {
    set: m[1],
    style: m[2],
    from: Number(m[3]),
    to: Number(m[4]),
  };
}

/**
 * Parse a byte-range response body into icon rows [[svg, tags], ...].
 * Body is one or more top-level JSON array elements (no outer [ ]).
 */
function parseRangeChunk(text) {
  const t = text.trim().replace(/,\s*$/, "");
  if (!t) return [];
  try {
    const v = JSON.parse(t);
    // single row: ["<svg>","tags"]
    if (Array.isArray(v) && typeof v[0] === "string") return [v];
    // array of rows
    if (Array.isArray(v) && Array.isArray(v[0])) return v;
    return [v];
  } catch (_) {
    // multiple consecutive elements: [...],[...]
    try {
      return JSON.parse("[" + t + "]");
    } catch (e) {
      console.warn("parseRangeChunk failed", e, t.slice(0, 120));
      return [];
    }
  }
}

async function fetchRangeIcons(set, style, from, to) {
  const url = `${iconDB}/json/${set}/${style}.json`;

  async function bodyBytes(res) {
    return new Uint8Array(await res.arrayBuffer());
  }

  // Prefer Range when the host supports it
  let response = await fetch(url, {
    headers: { Range: `bytes=${from}-${to}` },
  });

  if (response.status === 206) {
    const buf = await bodyBytes(response);
    return parseRangeChunk(new TextDecoder("utf-8").decode(buf));
  }

  // Full file fallback (Range ignored or rejected)
  if (response.status !== 200) {
    response = await fetch(url);
  }
  if (!response.ok) {
    console.warn("fetch failed", url, response.status);
    return [];
  }
  const buf = await bodyBytes(response);
  if (from < 0 || to >= buf.length || from > to) {
    console.warn(
      "byte range out of bounds",
      url,
      from,
      to,
      "len",
      buf.length,
    );
    return [];
  }
  const slice = buf.subarray(from, to + 1);
  return parseRangeChunk(new TextDecoder("utf-8").decode(slice));
}

/**
 * Resolve refs for a tag into icon tuples: [svg, tagsString, displaySetName]
 * Ref: set/style#byteFrom-byteTo
 */
async function resolveRefs(refs) {
  const icons = [];
  for (const ref of refs) {
    const p = parseRef(ref);
    if (!p) {
      console.warn("bad ref", ref);
      continue;
    }
    const displayName = setIdToName.get(p.set) || p.set;
    let rows = [];
    try {
      rows = await fetchRangeIcons(p.set, p.style, p.from, p.to);
    } catch (e) {
      console.warn("range parse failed", ref, e);
      continue;
    }
    for (const row of rows) {
      if (!row || !row[0]) continue;
      icons.push([row[0], row[1] || "", displayName]);
    }
  }
  return icons;
}

/** Load sets.json — lists style / style.N parts and icon counts per set. */
function initSetsMeta() {
  return fetch(`${iconDB}/sets.json`)
    .then((response) => {
      if (!response.ok) return [];
      return response.json();
    })
    .then((arr) => {
      if (!Array.isArray(arr)) return;
      for (const entry of arr) {
        if (entry && entry.set) setsMetaById.set(entry.set, entry);
      }
    })
    .catch((e) => console.warn("sets.json not loaded", e));
}

/**
 * Resolve style file names for a set (e.g. ["color.1","color.2"] or ["outline"]).
 * Prefer sets.json; fall back to probing is not done (needs meta after index).
 */

/** @rare-map.json: { tag: N } → tags/@rare.N.json */
function initRareMap() {
  return fetch(`${iconDB}/tags/@rare-map.json`)
    .then((response) => {
      if (!response.ok) return {};
      return response.json();
    })
    .then((obj) => {
      if (!obj || typeof obj !== "object") return;
      for (const [tag, n] of Object.entries(obj)) {
        rareMap.set(tag, Number(n));
      }
    })
    .catch((e) => console.warn("@rare-map.json not loaded", e));
}

async function loadRarePack(part) {
  if (rarePackCache.has(part)) return rarePackCache.get(part);
  const url = `${iconDB}/tags/@rare.${part}.json`;
  const response = await fetch(url);
  if (!response.ok) {
    console.warn("failed to load rare pack", url, response.status);
    rarePackCache.set(part, {});
    return {};
  }
  const obj = await response.json();
  rarePackCache.set(part, obj);
  return obj;
}

function stylePartsForSet(setId) {
  const meta = setsMetaById.get(setId);
  if (!meta || !meta.styles) return [];
  // natural order: color.1, color.2, ... then outline, filled, ...
  return Object.keys(meta.styles).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" })
  );
}

/**
 * Full-file load of one style/part JSON.
 * No Range header → CDN/gzip can apply; one request per part (≤10MB).
 */
async function loadFullStyleFile(set, style) {
  const url = `${iconDB}/json/${set}/${style}.json`;
  const response = await fetch(url); // full GET, not Range
  if (!response.ok) {
    console.warn("failed to load", url, response.status);
    return [];
  }
  const rows = await response.json();
  return Array.isArray(rows) ? rows : [];
}

function isSetQuery(tag) {
  return typeof tag === "string" && tag.startsWith("@") && tag.length > 1;
}

function setIdFromQuery(tag) {
  return tag.slice(1);
}

/**
 * Browse whole set: load each part fully, draw as each part arrives
 * (same idea as original streaming — show icons before all parts finish).
 * Uses sets.json for color.1 … color.N; never Range.
 */
async function fetchSetIconsProgressive(setId) {
  const displayName = setIdToName.get(setId) || setId;
  const parts = stylePartsForSet(setId);
  if (!parts.length) {
    console.warn("no styles in sets.json for", setId);
    return;
  }
  for (const style of parts) {
    const rows = await loadFullStyleFile(setId, style);
    if (!rows.length) continue;
    const batch = [];
    for (const row of rows) {
      if (!row) continue;
      batch.push([row[0], row[1] || "", displayName]);
    }
    // Append + paint current page as soon as this part is ready
    drawIcons(batch);
    // Let the browser paint between parts
    await new Promise((r) => requestAnimationFrame(r));
  }
}

async function fetchIcons(tag) {
  try {
    if (isSetQuery(tag)) {
      await fetchSetIconsProgressive(setIdFromQuery(tag));
    } else {
      const refs = await loadTagRefs(tag);
      const icons = await resolveRefs(refs);
      drawIcons(icons);
    }
  } catch (e) {
    console.error(e);
  } finally {
    document.getElementById("loading").classList.add("d-none");
    document.getElementById("pagination").classList.remove("d-none");
    setPagination(tag);
    initFilterTags();
  }
}

function clearSearchCache(tag) {
  document.getElementById("filterText").value = "";
  pagingFrom = 0;
  pagingTo = pagingSize;
  searchResults = [];
  prevSearchText = tag;
}

function searchIcons() {
  const obj = document.getElementById("searchText");
  const tag = obj.value;
  if (prevSearchText == tag) return;
  clearSearchCache(tag);
  obj.blur();
  obj.focus();

  document.getElementById("loading").classList.remove("d-none");
  document.getElementById("pagination").classList.add("d-none");
  const knownSet = isSetQuery(tag) && setsMetaById.has(setIdFromQuery(tag));
  if (!searchTags.has(tag) && !knownSet) {
    document.getElementById("noTags").classList.remove("invisible");
    document.getElementById("loading").classList.add("d-none");
    return;
  }
  document.getElementById("noTags").classList.add("invisible");

  const result = document.getElementById("result");
  const div = document.createElement("div");
  result.replaceChild(div, result.firstElementChild);
  fetchIcons(tag);
}

function filterIcons(tag) {
  const query = document.getElementById("searchText").value;
  pagingFrom = 0;
  pagingTo = pagingSize;
  const url = `?q=${query}&from=0&to=${pagingSize}`;
  history.replaceState(null, null, url);
  let count = 0;
  for (let i = 0; i < searchResults.length; i++) {
    const tags = searchResults[i][1];
    if (!tags.includes(tag)) continue;
    const icon = searchResults[i];
    const svg = getPreviewIcon(icon, i);
    pendingSVGs.push(svg);
    count += 1;
    if (pagingSize <= count) break;
  }
  if (pendingSVGs.length) {
    requestAnimationFrame(flushSVGs);
  }
}

function filterResults() {
  const result = document.getElementById("result");
  const div = document.createElement("div");
  result.replaceChild(div, result.firstElementChild);
  const obj = document.getElementById("filterText");
  obj.blur();
  obj.focus();
  filterIcons(obj.value);
}

function sleep(msec) {
  return new Promise((resolve) => setTimeout(resolve, msec));
}

function getOriginalSVG() {
  return searchResults[selectedIconPos][0];
}

async function copyToClipboard() {
  const obj = document.getElementById("clipboard");
  const svg = getOriginalSVG();
  await navigator.clipboard.writeText(svg);
  obj.textContent = "✅ copied!";
  await sleep(2000);
  obj.textContent = "Copy to clipboard";
}

function downloadSVG() {
  const fileName = "icon.svg";
  const svg = getOriginalSVG();
  const a = document.createElement("a");
  a.href = "data:text/plain;charset=utf-8," + encodeURIComponent(svg);
  a.download = fileName;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

function setCollectionsPanel() {
  const arr = Array.from(collections);
  setRecentlyCollections(arr);
  setCollectionsTable(arr);
}

function setRecentlyCollections(arr) {
  let html = `<table class="table table-sm table-striped"><tbody>`;
  arr.reverse().slice(0, 3).forEach(([name, iconSet]) => {
    html += `
      <tr>
        <td><a href="${iconSet.homepage}">${name}</a></td>
        <td><a class="ps-1" href="${iconSet.licenseUrl}">${iconSet.license}</a></td>
      </tr>
    `;
  });
  html += "</tbody></table>";
  document.getElementById("recentlyCollections").innerHTML = html;
}

function setCollectionsTable(arr) {
  let html = `<table class="table table-sm table-striped"><tbody>`;
  arr.sort().forEach(([name, iconSet]) => {
    html += `
      <tr>
        <td><a href="${iconSet.homepage}">${name}</a></td>
        <td><a class="ps-1" href="${iconSet.licenseUrl}">${iconSet.license}</a></td>
      </tr>
    `;
  });
  html += "</tbody></table>";
  document.getElementById("collectionsTable").innerHTML = html;
}

// --- config ---
// Point iconDB at your set-based icon database root
// (must serve collections.json, tags.json, tags/{tag}.txt, json/{set}/{style}.json)
const iconDB = "https://icon-db.pages.dev";

const searchParams = new Proxy(new URLSearchParams(location.search), {
  get: (params, prop) => params.get(prop),
});

/** @type {Map<string, object>} displayName -> meta */
const collections = new Map();
/** @type {Map<string, string>} setId -> displayName */
const setIdToName = new Map();
/** @type {Map<string, { set: string, styles: Record<string, number>, order: number|null }>} setId -> meta from sets.json */
const setsMetaById = new Map();
/** @type {Map<string, number>} rare tag -> @rare.N part */
const rareMap = new Map();
/** @type {Map<number, Record<string, string[]>>} */
const rarePackCache = new Map();
/** @type {Map<string, string[]>} tag -> refs (on-demand cache) */
const tagRefCache = new Map();
/** @type {Set<string>} */
let searchTags = new Set();
/** @type {Set<string>} */
let filterTags = new Set();
/** @type {Array<[string, string, string]>} [svg, tags, setName] */
let searchResults = [];
let pagingFrom = 0;
let pagingTo = 300;
let pagingSize = 300;
let previewSize = 32;
let prevSearchText = "";
let selectedIconPos;
let searchSuggest;
let filterSuggest;
const pendingSVGs = [];
const iconTemplate = initIconTemplate(previewSize);
if (searchParams.from) pagingFrom = parseInt(searchParams.from);
if (searchParams.to) pagingTo = parseInt(searchParams.to);
new Offcanvas(document.getElementById("details"));

Promise.all([
  initCollections(),
  initSetsMeta(),
  initRareMap(),
]).then(() => initSearchTags()).then(() => {
  const tag = searchParams.q;
  if (tag) {
    document.getElementById("searchText").value = tag;
    searchIcons();
  }
});

document.getElementById("toggleDarkMode").onclick = toggleDarkMode;
document.getElementById("search").onclick = searchIcons;
document.getElementById("filter").onclick = filterResults;
document.getElementById("filterText").addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  const value = event.target.value;
  const resultDiv = document.getElementById("result").firstElementChild;
  const newDiv = document.createElement("div");
  resultDiv.parentNode.replaceChild(newDiv, resultDiv);
  pendingSVGs.length = 0;
  if (value === "") {
    searchResults.slice(0, pagingSize).forEach((icon, pos) => {
      const svg = getPreviewIcon(icon, pos);
      pendingSVGs.push(svg);
    });
  } else {
    filterIcons(value);
  }
  if (pendingSVGs.length) {
    requestAnimationFrame(flushSVGs);
  }
});
document.getElementById("download").onclick = downloadSVG;
document.getElementById("clipboard").onclick = copyToClipboard;
document.getElementById("pagingSize").onchange = (event) => {
  pagingSize = parseInt(event.target.value);
  pagingTo = pagingFrom + pagingSize;
  const query = document.getElementById("searchText").value;
  if (query) {
    const url = `?q=${query}&from=${pagingFrom}&to=${pagingTo}`;
    history.replaceState(null, null, url);
    redrawIcons(pagingFrom, pagingTo);
    setPagination(query);
  }
};
document.getElementById("previewSize").onchange = (event) => {
  previewSize = event.target.value.split("x")[0];
  iconTemplate.setAttribute("width", previewSize);
  iconTemplate.setAttribute("height", previewSize);
  const result = document.getElementById("result");
  for (const svg of result.firstElementChild.children) {
    svg.setAttribute("width", previewSize);
    svg.setAttribute("height", previewSize);
  }
};

document.getElementById("searchText").addEventListener("keydown", (event) => {
  if (event.key === "Enter") searchIcons();
});

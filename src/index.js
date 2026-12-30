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

function isDarkTheme() {
  return document.documentElement.getAttribute("data-bs-theme") === "dark";
}

function toggleDarkMode() {
  const nextDark = !isDarkTheme();
  localStorage.setItem("darkMode", nextDark ? 1 : 0);
  document.documentElement.setAttribute(
    "data-bs-theme",
    nextDark ? "dark" : "light",
  );
  // Mono icons are currentColor in the DB; re-render so the preview
  // color follows the theme (see themedSvg).
  if (searchResults.length) redrawIcons(pagingFrom, pagingTo);
}

/**
 * Preview SVG for the current theme. Icons are <img> data URIs, where
 * currentColor does not inherit the page color (it defaults to black),
 * so substitute white in dark mode. Multi-color icons have no
 * currentColor paint and are shown as-is; copy/download keep the
 * original currentColor SVG.
 */
function themedSvg(svgText) {
  return isDarkTheme() ? svgText.replace(/currentColor/gi, "#fff") : svgText;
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
  // Both DBs; a missing emoji DB (before migration) is fine.
  return Promise.all(iconDBs.map((db) =>
    fetch(`${db}/collections.json`)
      .then((response) => response.ok ? response.json() : [])
      .catch(() => [])
  )).then((lists) => {
    for (const json of lists) {
      if (!Array.isArray(json)) continue;
      json.forEach((iconSet) => {
        const name = iconSet.name;
        collections.set(name, iconSet);
        setIdToName.set(setIdFromName(name), name);
        delete iconSet.name;
      });
    }
    setCollectionsPanel();
  });
}

/** Sanitize tag for URL path (must match build/index.js tagToFilename). */
function tagToFilename(tag) {
  // Allow leading @ for style tags (@color.txt, @filled.txt, ...)
  if (/^@?[a-z0-9][a-z0-9._+-]*$/i.test(tag)) return tag;
  return encodeURIComponent(tag);
}

/**
 * Style filtering (@color / @filled / @duotone / @outline).
 * The four canonical names are groups, because sets name the same visual
 * style differently. Any other @<style> is the exact style bucket.
 * Keep in sync with icon-crawler build/lib/tags.js (STYLE_GROUPS).
 */
const STYLE_GROUPS = {
  color: ["color", "branded"],
  filled: ["filled", "solid"],
  duotone: [
    "duotone",
    "twotone",
    "duotone-bold",
    "duotone-regular",
    "duotone-thin",
    "sharp-duotone",
    "sharp-twotone",
  ],
  outline: [
    "outline",
    "line",
    "regular",
    "light",
    "thin",
    "stroke",
    "stroke-rounded",
    "stroke-sharp",
    "sharp-stroke",
    "outline-bold",
    "outline-regular",
    "outline-thin",
    "sharp",
    "rounded",
    "blackline",
  ],
};
const STYLE_ALIASES = {
  fill: "filled",
  outlined: "outline",
  twotone: "duotone",
  "two-tone": "duotone",
};

/** "color.2" -> "color" */
function baseStyleName(style) {
  return String(style ?? "").trim().toLowerCase().replace(/\.\d+$/, "");
}

/** "@twotone" / "fill" -> canonical group or exact style name, else null. */
function styleQueryName(tag) {
  if (typeof tag !== "string" || !tag.startsWith("@") || tag.length < 2) {
    return null;
  }
  const name = tag.slice(1).toLowerCase();
  if (STYLE_ALIASES[name]) return STYLE_ALIASES[name];
  if (STYLE_GROUPS[name]) return name;
  // exact style bucket present in sets.json (@solid, @line, @light, ...)
  for (const meta of setsMetaById.values()) {
    for (const style of Object.keys(meta.styles || {})) {
      if (baseStyleName(style) === name) return name;
    }
  }
  return null;
}

function isStyleQuery(tag) {
  return styleQueryName(tag) !== null;
}

/** Does an icon style bucket match a style query name? */
function styleMatches(style, queryName) {
  const base = baseStyleName(style);
  if (!base || !queryName) return false;
  if (STYLE_GROUPS[queryName]) return STYLE_GROUPS[queryName].includes(base);
  return base === queryName;
}

/** All @style suggestions: canonical groups + exact styles in sets.json. */
function styleTags() {
  const tags = new Set(Object.keys(STYLE_GROUPS).map((g) => "@" + g));
  for (const meta of setsMetaById.values()) {
    for (const style of Object.keys(meta.styles || {})) {
      tags.add("@" + baseStyleName(style));
    }
  }
  return [...tags];
}

/**
 * Style filter suggestions for the current results only: exact styles
 * present in the results, plus a canonical group (@color/@filled/
 * @duotone/@outline) only when some result actually belongs to it.
 * Suggesting every style in the DB would offer e.g. @duotone while
 * browsing @material-symbols, which has no duotone icons.
 */
function presentStyleTags(icons) {
  const present = new Set();
  for (const icon of icons) {
    const base = baseStyleName(icon[3]);
    if (base) present.add(base);
  }
  const tags = new Set([...present].map((style) => "@" + style));
  for (const [group, members] of Object.entries(STYLE_GROUPS)) {
    if (members.some((member) => present.has(member))) {
      tags.add("@" + group);
    }
  }
  return [...tags];
}

/** Filter-box match: "@filled" matches by style, other text by tags. */
function matchesFilter(icon, filterText) {
  if (!filterText) return true;
  if (filterText.startsWith("@")) {
    const name = styleQueryName(filterText) ||
      STYLE_ALIASES[filterText.slice(1).toLowerCase()] ||
      filterText.slice(1).toLowerCase();
    // icon[3] is the style bucket; older tuples may not have it
    return styleMatches(icon[3], name);
  }
  return icon[1].includes(filterText);
}

/** Autocomplete list only — small. */
function initSearchTags() {
  return Promise.all(iconDBs.map((db) =>
    fetch(`${db}/tags.json`)
      .then((response) => response.ok ? response.json() : [])
      .catch(() => [])
  ))
    .then((lists) => {
      const tags = lists.flat();
      // Suggest @set-id for whole-set browse and @style for style
      // browse/filter (@color, @filled, @duotone, @outline, ...)
      const setTags = [...setsMetaById.keys()].map((id) => "@" + id);
      const all = [...new Set([...tags, ...setTags, ...styleTags()])].sort((
        a,
        b,
      ) => a.localeCompare(b));
      searchTags = new Set(all);
      const searchText = document.getElementById("searchText");
      if (searchSuggest) searchSuggest.destroy();
      searchSuggest = initSuggest(searchText, all, searchIcons);
    });
}

/**
 * Fetch per-tag index on demand, from both DBs.
 * Cached in tagRefCache. Refs carry their DB: { db, ref }.
 */
async function loadTagRefs(tag) {
  if (tagRefCache.has(tag)) return tagRefCache.get(tag);

  const all = [];
  for (const db of enabledDBs()) {
    // Hot: tags/{tag}.txt
    const url = `${db}/tags/${tagToFilename(tag)}.txt`;
    const response = await fetch(url).catch(() => null);
    if (response?.ok) {
      const text = await response.text();
      for (const ref of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
        all.push({ db, ref });
      }
      continue;
    }
    // Cold: @rare-map → @rare.N.json
    const part = rareMaps.get(db)?.get(tag);
    if (part) {
      const pack = await loadRarePack(db, part);
      for (const ref of pack[tag] || []) all.push({ db, ref });
    }
  }
  if (!all.length) console.warn("no tag index for", tag);
  tagRefCache.set(tag, all);
  return all;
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
  img.src = "data:image/svg+xml;charset=utf-8," +
    encodeURIComponent(themedSvg(svgText));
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
      if (!matchesFilter(searchResults[i], filterText)) continue;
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
  // Style filters (@color, @filled, @duotone, @outline, @<style>)
  // narrow the current results by style bucket. Only styles that
  // exist in these results are suggested.
  for (const tag of presentStyleTags(searchResults)) filterTags.add(tag);
  const filterText = document.getElementById("filterText");
  if (filterSuggest) filterSuggest.destroy();
  filterSuggest = initSuggest(
    filterText,
    [...filterTags].sort((a, b) => a.localeCompare(b)),
    filterResults,
  );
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

async function fetchRangeIcons(db, set, style, from, to) {
  const url = `${db}/json/${set}/${style}.json`;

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
 * Resolve refs for a tag, drawing each batch as it arrives.
 * Icon tuple: [svg, tagsString, displaySetName, style]
 * Ref: set/style#byteFrom-byteTo
 */
async function resolveRefs(refs) {
  for (const { db, ref } of refs) {
    const p = parseRef(ref);
    if (!p) {
      console.warn("bad ref", ref);
      continue;
    }
    const displayName = setIdToName.get(p.set) || p.set;
    let rows = [];
    try {
      rows = await fetchRangeIcons(db, p.set, p.style, p.from, p.to);
    } catch (e) {
      console.warn("range parse failed", ref, e);
      continue;
    }
    const batch = [];
    for (const row of rows) {
      if (!row || !row[0]) continue;
      batch.push([row[0], row[1] || "", displayName, baseStyleName(p.style)]);
    }
    if (batch.length) {
      drawIcons(batch);
      await new Promise((r) => requestAnimationFrame(r));
    }
  }
}

/** Load sets.json — lists style / style.N parts and icon counts per set. */
function initSetsMeta() {
  return Promise.all(iconDBs.map((db) =>
    fetch(`${db}/sets.json`)
      .then((response) => response.ok ? response.json() : [])
      .then((arr) => {
        if (!Array.isArray(arr)) return;
        for (const entry of arr) {
          if (entry && entry.set) {
            entry.db = db;
            setsMetaById.set(entry.set, entry);
          }
        }
      })
      .catch((e) => console.warn("sets.json not loaded", db, e))
  ));
}

/**
 * Resolve style file names for a set (e.g. ["color.1","color.2"] or ["outline"]).
 * Prefer sets.json; fall back to probing is not done (needs meta after index).
 */

/** @rare-map.json: { tag: N } → tags/@rare.N.json */
function initRareMap() {
  return Promise.all(iconDBs.map((db) =>
    fetch(`${db}/tags/@rare-map.json`)
      .then((response) => response.ok ? response.json() : {})
      .then((obj) => {
        const map = new Map();
        if (obj && typeof obj === "object") {
          for (const [tag, n] of Object.entries(obj)) {
            map.set(tag, Number(n));
          }
        }
        rareMaps.set(db, map);
      })
      .catch((e) => console.warn("@rare-map.json not loaded", db, e))
  ));
}

async function loadRarePack(db, part) {
  const key = `${db}:${part}`;
  if (rarePackCache.has(key)) return rarePackCache.get(key);
  const url = `${db}/tags/@rare.${part}.json`;
  const response = await fetch(url);
  if (!response.ok) {
    console.warn("failed to load rare pack", url, response.status);
    rarePackCache.set(key, {});
    return {};
  }
  const obj = await response.json();
  rarePackCache.set(key, obj);
  return obj;
}

const STYLE_ORDER = [
  "default",
  "outline",
  "line",
  "regular",
  "light",
  "thin",
  "filled",
  "solid",
  "duotone",
  "twotone",
  "color",
];

function stylePartsForSet(setId) {
  const meta = setsMetaById.get(setId);
  if (!meta || !meta.styles) return [];
  // Primary style first (outline before duotone, etc.), parts in
  // numeric order within a style: outline, filled, duotone, color.1...
  const rank = (style) => {
    const i = STYLE_ORDER.indexOf(baseStyleName(style));
    return i === -1 ? STYLE_ORDER.length : i;
  };
  return Object.keys(meta.styles).sort((a, b) => {
    const d = rank(a) - rank(b);
    if (d !== 0) return d;
    return a.localeCompare(b, undefined, {
      numeric: true,
      sensitivity: "base",
    });
  });
}

/**
 * Full-file load of one style/part JSON.
 * No Range header → CDN/gzip can apply; one request per part (≤10MB).
 */
async function loadFullStyleFile(set, style) {
  const db = setsMetaById.get(set)?.db ?? iconDBs[0];
  const url = `${db}/json/${set}/${style}.json`;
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
  const meta = setsMetaById.get(setId);
  if (meta?.db && !dbEnabled[meta.db]) return;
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
      batch.push([row[0], row[1] || "", displayName, baseStyleName(style)]);
    }
    // Append + paint current page as soon as this part is ready
    drawIcons(batch);
    // Let the browser paint between parts
    await new Promise((r) => requestAnimationFrame(r));
  }
}

/**
 * Browse by style (@color, @filled, @duotone, @outline, @<style>).
 * Prefer the synthetic style tag index (tags/@filled.txt, written by
 * icon-crawler build/index.js); fall back to sets.json so filtering
 * also works against an icon-db built before style tags existed.
 */
async function fetchStyleIcons(tag) {
  const name = styleQueryName(tag);
  if (!name) return;
  const refs = await loadTagRefs("@" + name);
  if (refs.length) {
    await resolveRefs(refs);
    return;
  }
  for (const [setId, meta] of setsMetaById) {
    if (meta.db && !dbEnabled[meta.db]) continue;
    const displayName = setIdToName.get(setId) || setId;
    for (const style of stylePartsForSet(setId)) {
      if (!styleMatches(style, name)) continue;
      if (!meta.styles[style]) continue;
      const rows = await loadFullStyleFile(setId, style);
      if (!rows.length) continue;
      const batch = [];
      for (const row of rows) {
        if (!row) continue;
        batch.push([row[0], row[1] || "", displayName, baseStyleName(style)]);
      }
      drawIcons(batch);
      await new Promise((r) => requestAnimationFrame(r));
    }
  }
}

async function fetchIcons(tag) {
  try {
    if (isStyleQuery(tag)) {
      await fetchStyleIcons(tag);
    } else if (isSetQuery(tag)) {
      await fetchSetIconsProgressive(setIdFromQuery(tag));
    } else {
      const refs = await loadTagRefs(tag);
      await resolveRefs(refs);
    }
    if (!searchResults.length) {
      // e.g. a set that exists in sets.json but was built with 0 icons
      document.getElementById("noTags").classList.remove("invisible");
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
  if (!searchTags.has(tag) && !knownSet && !isStyleQuery(tag)) {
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
    if (!matchesFilter(searchResults[i], tag)) continue;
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

/**
 * Quick chips under the search box: the @ notation is invisible to
 * first-time users, so show a few style groups and popular sets as
 * buttons. Clicking fills the search box with the @ token and searches,
 * which teaches the notation by example. All 206 sets live in the
 * Collections panel (📦), whose names link to the same @ search.
 */
const QUICK_STYLES = ["filled", "outline", "duotone", "color"];
const QUICK_SETS = [
  "material-symbols",
  "font-awesome",
  "lucide",
  "tabler-icons",
  "phosphor-icons",
  "bootstrap-icons",
];

function formatCount(n) {
  return n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n);
}

function searchQuery(query) {
  document.getElementById("searchText").value = query;
  searchIcons();
}

function setQuickChips() {
  const container = document.getElementById("quickChips");
  if (!container) return;
  const styleCounts = {};
  for (const meta of setsMetaById.values()) {
    for (const [style, count] of Object.entries(meta.styles ?? {})) {
      const base = baseStyleName(style);
      const group = Object.keys(STYLE_GROUPS).find((g) =>
        STYLE_GROUPS[g].includes(base)
      );
      if (group) styleCounts[group] = (styleCounts[group] ?? 0) + count;
    }
  }
  const chips = [];
  for (const style of QUICK_STYLES) {
    chips.push([`@${style}`, styleCounts[style] ?? 0, "style"]);
  }
  for (const setId of QUICK_SETS) {
    const meta = setsMetaById.get(setId);
    if (!meta) continue;
    const total = Object.values(meta.styles ?? {}).reduce(
      (a, b) => a + b,
      0,
    );
    chips.push([`@${setId}`, total, "set"]);
  }
  container.replaceChildren(...chips.map(([query, count, kind]) => {
    const button = document.createElement("button");
    button.type = "button";
    // Style chips blue, set chips gray
    button.className = "btn btn-sm " +
      (kind === "style" ? "btn-outline-primary" : "btn-outline-secondary");
    button.title = count ? `${count.toLocaleString()} icons` : "";
    button.textContent = query;
    button.onclick = () => searchQuery(query);
    return button;
  }));
}

function setCollectionsPanel() {
  const arr = Array.from(collections);
  setRecentlyCollections(arr);
  setCollectionsTable(arr);
  // Proper set name, but clicking inserts the @ token into the search
  // box (and searches), teaching the notation like the quick chips.
  document.getElementById("collections").onclick = (event) => {
    const query = event.target.dataset?.query;
    if (!query) return;
    event.preventDefault();
    Offcanvas.getOrCreateInstance(
      document.getElementById("collections"),
    ).hide();
    searchQuery(query);
  };
}

function setRecentlyCollections(arr) {
  let html = `<table class="table table-sm table-striped"><tbody>`;
  arr.reverse().slice(0, 3).forEach(([name, iconSet]) => {
    html += `
      <tr>
        <td><a href="#" data-query="@${setIdFromName(name)}">${name}</a>
          <a class="ps-1" href="${iconSet.homepage}" target="_blank" rel="noopener" title="${name} homepage">↗</a></td>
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
        <td><a href="#" data-query="@${setIdFromName(name)}">${name}</a>
          <a class="ps-1" href="${iconSet.homepage}" target="_blank" rel="noopener" title="${name} homepage">↗</a></td>
        <td><a class="ps-1" href="${iconSet.licenseUrl}">${iconSet.license}</a></td>
      </tr>
    `;
  });
  html += "</tbody></table>";
  document.getElementById("collectionsTable").innerHTML = html;
}

// --- config ---
// Icon sets live in icon-db, emoji sets in emoji-db (path data size);
// search reads both and merges. Each DB serves collections.json,
// tags.json, tags/{tag}.txt, json/{set}/{style}.json. A missing
// emoji DB is tolerated (pre-migration).
const iconDBs = ["/icon-db", "/emoji-db"];

/** Icon/emoji DB on/off toggles (persisted). Both on = cross search. */
const dbEnabled = {
  "/icon-db": localStorage.getItem("dbIcon") !== "0",
  "/emoji-db": localStorage.getItem("dbEmoji") !== "0",
};

function enabledDBs() {
  return iconDBs.filter((db) => dbEnabled[db]);
}

function setDbToggle(button, db, key) {
  const sync = () => {
    button.classList.toggle("active", dbEnabled[db]);
    button.setAttribute("aria-pressed", String(dbEnabled[db]));
  };
  sync();
  button.onclick = () => {
    // Keep at least one DB on
    if (dbEnabled[db] && enabledDBs().length === 1) return;
    dbEnabled[db] = !dbEnabled[db];
    localStorage.setItem(key, dbEnabled[db] ? "1" : "0");
    sync();
    tagRefCache.clear();
    const query = document.getElementById("searchText").value;
    if (query) {
      prevSearchText = "";
      searchIcons();
    }
  };
}

const searchParams = new Proxy(new URLSearchParams(location.search), {
  get: (params, prop) => params.get(prop),
});

/** @type {Map<string, object>} displayName -> meta */
const collections = new Map();
/** @type {Map<string, string>} setId -> displayName */
const setIdToName = new Map();
/** @type {Map<string, { set: string, styles: Record<string, number>, order: number|null }>} setId -> meta from sets.json */
const setsMetaById = new Map();
/** @type {Map<string, Map<string, number>>} db -> rare tag -> @rare.N part */
const rareMaps = new Map();
/** @type {Map<string, Record<string, string[]>>} "db:part" -> pack */
const rarePackCache = new Map();
/** @type {Map<string, Array<{db: string, ref: string}>>} tag -> refs */
const tagRefCache = new Map();
/** @type {Set<string>} */
let searchTags = new Set();
/** @type {Set<string>} */
let filterTags = new Set();
/** @type {Array<[string, string, string, string]>} [svg, tags, setName, style] */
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
  setQuickChips();
  const tag = searchParams.q;
  if (tag) {
    document.getElementById("searchText").value = tag;
    searchIcons();
  }
});

document.getElementById("toggleDarkMode").onclick = toggleDarkMode;
setDbToggle(document.getElementById("toggleIconDb"), "/icon-db", "dbIcon");
setDbToggle(document.getElementById("toggleEmojiDb"), "/emoji-db", "dbEmoji");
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

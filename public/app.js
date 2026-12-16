if (location.protocol === "file:") {
  location.replace("http://localhost:3000/");
} else {
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[char]));
const driveThumbnailProxyUrl = (photo, quality) => {
  const fileId = photo.fileId || ((photo.source === "google-drive" || photo.thumbnailUrl) ? photo.id : "");
  if (!fileId) return "";
  if (typeof photo.url === "string" && photo.url.startsWith("/api/gallery/")) {
    const url = new URL(photo.url, location.origin);
    url.searchParams.set("quality", quality);
    return `${url.pathname}${url.search}`;
  }
  return `/api/drive/thumbnail/${encodeURIComponent(fileId)}?quality=${quality}`;
};
const driveThumbnailFallback = photo => driveThumbnailProxyUrl(photo, "medium");
const originalThumbnailFallback = photo => driveThumbnailProxyUrl(photo, "original");
function addThumbnailFallbacks(container) {
  container.querySelectorAll("img[data-fallback-src]").forEach(image => {
    image.addEventListener("error", () => {
      const fallbacks = [image.dataset.fallbackSrc, image.dataset.finalFallbackSrc].filter(Boolean);
      const fallbackIndex = Number(image.dataset.fallbackIndex || 0);
      if (fallbackIndex >= fallbacks.length) return;
      image.dataset.fallbackIndex = String(fallbackIndex + 1);
      image.src = fallbacks[fallbackIndex];
    });
  });
}

function upgradeGalleryImages(grid) {
  galleryImageObserver?.disconnect();
  const images = [...grid.querySelectorAll("img[data-preview-src]")];
  if (!images.length) return;
  const queue = [];
  let activeRequests = 0;
  const startNext = () => {
    while (activeRequests < 4 && queue.length) {
      const image = queue.shift();
      activeRequests++;
      const hdImage = new Image();
      hdImage.decoding = "async";
      hdImage.fetchPriority = "low";
      hdImage.onload = () => {
        if (image.isConnected) image.src = image.dataset.hdSrc;
        activeRequests--;
        startNext();
      };
      hdImage.onerror = () => {
        activeRequests--;
        startNext();
      };
      hdImage.src = image.dataset.hdSrc;
    }
  };
  const enqueueHd = image => {
    if (!image.dataset.hdSrc || image.dataset.hdQueued) return;
    const hdUrl = new URL(image.dataset.hdSrc, location.origin).href;
    if (!image.isConnected || image.src === hdUrl) return;
    image.dataset.hdQueued = "true";
    queue.push(image);
    startNext();
  };
  const loadPreview = image => {
    if (image.dataset.previewRequested) return;
    image.dataset.previewRequested = "true";
    image.loading = "eager";
    if (image.dataset.hdSrc) {
      if (image.complete && image.naturalWidth) enqueueHd(image);
      else image.addEventListener("load", () => enqueueHd(image), {once:true});
    }
    if (!image.hasAttribute("src")) image.src = image.dataset.previewSrc;
  };

  if (typeof IntersectionObserver !== "function") {
    images.forEach(loadPreview);
    return;
  }

  galleryImageObserver = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      galleryImageObserver.unobserve(entry.target);
      loadPreview(entry.target);
    });
  }, {root: $("#viewerModal"), rootMargin: "300px 0px"});
  images.forEach(image => galleryImageObserver.observe(image));
}

const editorState = {
  folderUrl: "",
  photos: [],
  selectedPhotoIds: new Set(),
  theme: "ivory",
  typeStyle: "modern",
  coverStyle: "full-bleed",
  layout: "masonry",
  gridStyle: "vertical",
  thumbnailSize: "regular",
  gridSpacing: "regular",
  navigationStyle: "text",
  allowDownloads: true,
  allowLikes: true,
  expiresAt: "",
  coverPhotoId: "",
  publishedGalleryId: ""
};
let currentTab = "theme";
let currentSettingsTab = "general";
let currentStatsTab = "visits";
let loadingFolder = false;
let galleryAdminKey = "";
let galleryImageObserver = null;

function toast(message) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.add("show");
  setTimeout(() => element.classList.remove("show"), 2800);
}

async function api(url, options = {}) {
  let response;
  try {
    response = await fetch(url, {
      ...options,
      headers: {"Content-Type": "application/json", ...(options.headers || {})}
    });
  } catch (error) {
    throw new Error(`Could not connect to the gallery server: ${error.message}`);
  }
  const contentType = response.headers.get("content-type") || "";
  const responseText = await response.text();
  let data = {};
  if (contentType.includes("application/json")) {
    try {
      data = JSON.parse(responseText);
    } catch {
      throw new Error(`The gallery server returned invalid JSON (HTTP ${response.status}).`);
    }
  }
  if (!response.ok) {
    throw new Error(data.error || `Gallery request failed (HTTP ${response.status}).`);
  }
  if (!contentType.includes("application/json")) {
    throw new Error(`The gallery server returned an unexpected response (HTTP ${response.status}).`);
  }
  return data;
}

function show(id) {
  document.getElementById(id)?.classList.remove("hidden");
}

function hide(id) {
  document.getElementById(id)?.classList.add("hidden");
}

async function loadGalleries() {
  const grid = $("#galleryGrid");
  const count = $("#galleryCount");
  const emptyState = $("#emptyState");
  try {
    const galleries = await api("/api/galleries");
    count.textContent = `${galleries.length} ${galleries.length === 1 ? "gallery" : "galleries"}`;
    if (!galleries.length) {
      grid.innerHTML = "";
      emptyState.textContent = "No published galleries yet.";
      emptyState.classList.remove("hidden");
      return;
    }

    emptyState.classList.add("hidden");
    grid.innerHTML = galleries.map(gallery => {
      const title = gallery.title || "Untitled gallery";
      const cover = gallery.cover
        ? `<img loading="lazy" src="${esc(gallery.cover)}" data-fallback-src="${esc(gallery.coverFallback || "")}" data-final-fallback-src="${esc(gallery.coverFallbackFinal || "")}" alt="">`
        : `<div class="gallery-card-placeholder">${gallery.passwordProtected ? "Password protected" : "No preview available"}</div>`;
      const photoCount = Number(gallery.count) || 0;
      return `
        <article class="gallery-card">
          <a class="gallery-card-open" href="/?gallery=${encodeURIComponent(gallery.id)}" aria-label="Open ${esc(title)}">
            <span class="gallery-card-cover">${cover}</span>
            <span class="gallery-card-details">
              <span class="gallery-card-title">${esc(title)}</span>
              <span class="gallery-card-count">${photoCount} ${photoCount === 1 ? "photo" : "photos"}</span>
            </span>
          </a>
          <button class="gallery-card-delete" type="button" data-gallery-id="${esc(gallery.id)}" data-gallery-title="${esc(title)}" aria-label="Delete ${esc(title)}">Delete</button>
        </article>
      `;
    }).join("");
    addThumbnailFallbacks(grid);
    grid.querySelectorAll(".gallery-card-delete").forEach(button => {
      button.addEventListener("click", () => deleteGallery(button.dataset.galleryId, button.dataset.galleryTitle));
    });
  } catch (error) {
    grid.innerHTML = "";
    count.textContent = "Unable to load galleries";
    emptyState.textContent = error.message;
    emptyState.classList.remove("hidden");
  }
}

async function deleteGallery(id, title) {
  if (!window.confirm(`Permanently delete "${title}"? This cannot be undone.`)) return;
  const adminKey = galleryAdminKey || window.prompt("Enter the gallery admin key to delete this gallery:");
  if (!adminKey) return;

  try {
    await api(`/api/gallery/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: {"x-admin-key": adminKey}
    });
    galleryAdminKey = adminKey;
    toast(`Deleted "${title}"`);
    await loadGalleries();
  } catch (error) {
    if (error.message === "Admin key required") galleryAdminKey = "";
    toast(error.message);
  }
}

async function openGallery(id, password = "") {
  try {
    const gallery = await api(`/api/gallery/${id}?password=${encodeURIComponent(password)}`);
    const card = $("#viewerModal .viewer-card");
    const theme = themeOptions.some(option => option.id === gallery.theme) ? gallery.theme : "noir";
    $("#viewerModal").dataset.theme = theme;
    const hero = $("#galleryHero");
    card.className = `viewer-card theme-${theme} type-${gallery.typeStyle || "editorial"}`;
    hero.className = `gallery-hero cover-${gallery.coverStyle || "full-bleed"}`;
    hero.style.backgroundImage = "none";
    $("#viewerTitle").textContent = gallery.title;
    $("#viewerDescription").textContent = gallery.author || gallery.description || `${gallery.photos.length} photographs`;
    $("#galleryStats").textContent = `${gallery.photos.length} PHOTOS · ${gallery.stats?.views || 0} VIEWS`;
    $("#downloadAll").classList.toggle("hidden", gallery.allowDownloads === false);
    $("#downloadAll").onclick = () => location.href =
      `/api/gallery/${gallery.id}/download-all?password=${encodeURIComponent(password)}`;
    const grid = $("#photoGrid");
    grid.className = `photo-grid layout-${gallery.layout || "masonry"} grid-style-${gallery.gridStyle || "vertical"} size-${gallery.thumbnailSize || "regular"} spacing-${gallery.gridSpacing || "regular"} nav-${gallery.navigationStyle || "text"}`;
    grid.innerHTML = gallery.photos.map((photo, index) => {
      const mediumUrl = driveThumbnailFallback(photo);
      const hdUrl = mediumUrl ? driveThumbnailProxyUrl(photo, "hd") : "";
      const sourceUrl = mediumUrl || photo.url;
      const eager = index < 8;
      return `
        <div class="photo-item">
          <img loading="${eager ? "eager" : "lazy"}" fetchpriority="${index < 3 ? "high" : "auto"}" decoding="async" ${eager ? `src="${esc(sourceUrl)}"` : ""} data-preview-src="${esc(sourceUrl)}" ${hdUrl ? `data-hd-src="${esc(hdUrl)}" data-fallback-src="${esc(hdUrl)}" data-final-fallback-src="${esc(originalThumbnailFallback(photo))}"` : ""} alt="${esc(photo.name)}" onclick="window.open(this.dataset.hdSrc || this.currentSrc,'_blank')">
          <div class="photo-tools">
            <span>${esc(photo.name)}</span>
            <span class="photo-actions">
              ${gallery.allowLikes === false ? "" : `<button class="like-photo" data-photo-id="${esc(photo.id)}" aria-label="Like ${esc(photo.name)}">♡ ${gallery.likes?.includes(photo.id) ? "1" : ""}</button>`}
              ${gallery.allowDownloads === false ? "" : `<a href="/api/gallery/${gallery.id}/photo/${encodeURIComponent(photo.id)}/download?password=${encodeURIComponent(password)}">Download ↓</a>`}
            </span>
          </div>
        </div>
      `;
    }).join("");
    addThumbnailFallbacks(grid);
    grid.querySelectorAll(".like-photo").forEach(button => {
      button.addEventListener("click", async () => {
        try {
          const result = await api(`/api/gallery/${gallery.id}/like/${encodeURIComponent(button.dataset.photoId)}?password=${encodeURIComponent(password)}`, {method:"POST"});
          button.textContent = result.liked ? "♥ 1" : "♡";
          $("#galleryStats").textContent = `${gallery.photos.length} PHOTOS · ${gallery.stats?.views || 0} VIEWS · ${result.likes} LIKES`;
        } catch (error) {
          toast(error.message);
        }
      });
    });
    show("viewerModal");
    upgradeGalleryImages(grid);
  } catch (error) {
    if (error.message === "Password required") {
      const enteredPassword = prompt("Enter gallery password");
      if (enteredPassword !== null) openGallery(id, enteredPassword);
    } else {
      toast(error.message);
    }
  }
}

document.querySelectorAll("[data-close]").forEach(button => {
  button.addEventListener("click", () => hide(button.dataset.close));
});
document.querySelectorAll(".modal").forEach(modal => {
  modal.addEventListener("click", event => {
    if (event.target === modal) hide(modal.id);
  });
});

function isDriveLink(value) {
  try {
    const url = new URL(value);
    return ["drive.google.com", "www.drive.google.com", "docs.google.com"].includes(url.hostname)
      && /\/folders\/[a-zA-Z0-9_-]+/.test(url.pathname);
  } catch {
    return false;
  }
}

function renderPhotoWall() {
  const wall = $("#editorPhotoWall");
  const photoLayout = editorState.layout === "masonry"
    ? "masonry"
    : editorState.gridStyle === "horizontal" ? "horizontal" : "grid";
  wall.className = `editor-photo-wall layout-${photoLayout} grid-style-${editorState.gridStyle} size-${editorState.thumbnailSize} spacing-${editorState.gridSpacing}`;
  wall.innerHTML = editorState.photos.map(photo => `
    <figure class="editor-photo ${editorState.selectedPhotoIds.has(photo.id) ? "" : "is-unselected"}" data-photo-id="${esc(photo.id)}" title="Click to include or remove this photo">
      <img loading="lazy" src="${esc(photo.thumbnailUrl)}" data-fallback-src="${esc(driveThumbnailFallback(photo))}" data-final-fallback-src="${esc(originalThumbnailFallback(photo))}" alt="${esc(photo.name)}">
    </figure>
  `).join("");
  addThumbnailFallbacks(wall);
  wall.querySelectorAll(".editor-photo").forEach(figure => {
    figure.addEventListener("click", () => {
      const id = figure.dataset.photoId;
      if (editorState.selectedPhotoIds.has(id)) editorState.selectedPhotoIds.delete(id);
      else editorState.selectedPhotoIds.add(id);
      figure.classList.toggle("is-unselected", !editorState.selectedPhotoIds.has(id));
      renderCoverPicker();
    });
  });
}

const themeOptions = [
  {id:"ivory",label:"Light",colors:["#fff","#f5f5f2","#353535"]},
  {id:"noir",label:"Dark",colors:["#171717","#292929","#555"]},
  {id:"terracotta",label:"Santa Clause",colors:["#c52d3a","#fff4e8","#ffe1bd"]},
  {id:"forest",label:"Christmas",colors:["#34542b","#f6f0dc","#ddc58c"]},
  {id:"champagne",label:"Gold",colors:["#fff9e8","#f4e3b4","#b98934"]},
  {id:"rose",label:"Rose",colors:["#fff0f3","#f1cad3","#c87b8c"]},
  {id:"clay",label:"Terracotta",colors:["#b45f3f","#ead0bf","#633928"]},
  {id:"sand",label:"Sand",colors:["#d8c5a8","#efe2cc","#806b51"]},
  {id:"sage",label:"Olive",colors:["#596b46","#dce4d8","#8e9b71"]},
  {id:"slate",label:"Agave",colors:["#59636c","#dce2e5","#9cabb2"]},
  {id:"ocean",label:"Sea",colors:["#164c61","#cde5eb","#80c7d4"]},
  {id:"midnight",label:"Halloween",colors:["#101b34","#6a56a0","#d8864d"]},
  {id:"lavender",label:"Easter",colors:["#f2edfc","#d8cbed","#8170a8"]}
];
const typographyOptions = [
  {id:"modern",label:"Sans",description:"A neutral font",sample:"Aa"},
  {id:"editorial",label:"Serif",description:"A classic font",sample:"Aa"},
  {id:"classic",label:"Modern",description:"A sophisticated font",sample:"Aa"},
  {id:"romantic",label:"Timeless",description:"A light and airy font",sample:"Aa"},
  {id:"bold",label:"Bold",description:"A punchy font",sample:"Aa"},
  {id:"minimal",label:"Subtle",description:"A minimal font",sample:"Aa"}
];
const coverOptions = [
  {id:"type-only",label:"None"},
  {id:"centered",label:"Center"},
  {id:"editorial",label:"Left"},
  {id:"magazine",label:"Novel"},
  {id:"classic",label:"Vintage"},
  {id:"framed",label:"Frame"},
  {id:"bordered",label:"Stripe"},
  {id:"split",label:"Divider"},
  {id:"cinematic",label:"Journal"},
  {id:"poster",label:"Stamp"},
  {id:"overlay",label:"Outline"},
  {id:"soft",label:"Classic"},
  {id:"panorama",label:"Split"},
  {id:"minimal",label:"Label"},
  {id:"gallery",label:"Border"},
  {id:"full-bleed",label:"Album"}
];

function renderCoverPicker() {
  const picker = $("#coverPhotoPicker");
  picker.innerHTML = editorState.photos.map(photo => `
    <img src="${esc(photo.thumbnailUrl)}" alt="${esc(photo.name)}" title="${esc(photo.name)}"
      class="${photo.id === editorState.coverPhotoId ? "selected" : ""}" data-cover-id="${esc(photo.id)}"
      data-fallback-src="${esc(driveThumbnailFallback(photo))}" data-final-fallback-src="${esc(originalThumbnailFallback(photo))}">
  `).join("");
  addThumbnailFallbacks(picker);
  picker.querySelectorAll("[data-cover-id]").forEach(image => {
    image.addEventListener("click", () => {
      editorState.coverPhotoId = image.dataset.coverId;
      picker.querySelectorAll("img").forEach(item => item.classList.toggle("selected", item === image));
    });
  });
}

async function renderStats() {
  const content = $("#statsContent");
  if (!editorState.publishedGalleryId) {
    content.textContent = "Save the gallery to see visitor activity.";
    return;
  }
  try {
    const galleries = await api("/api/galleries");
    const gallery = galleries.find(item => item.id === editorState.publishedGalleryId);
    if (!gallery) {
      content.textContent = "Visitor activity is not available.";
      return;
    }
    const metric = {
      visits: gallery.stats?.views || 0,
      downloads: gallery.stats?.downloads || 0,
      likes: gallery.stats?.likes || 0
    }[currentStatsTab];
    content.textContent = `${metric} ${currentStatsTab}`;
  } catch (error) {
    content.textContent = error.message;
  }
}

function renderDesignOptions() {
  const options = $("#designOptions");
  const coverPicker = $("#coverPhotoPicker");
  coverPicker.classList.toggle("hidden", currentTab !== "cover");
  let items = [];
  if (currentTab === "theme") {
    items = themeOptions.map(option => ({
      ...option,
      selected: editorState.theme === option.id,
      content: `<span class="swatch-row">${option.colors.map(color => `<i class="swatch" style="background:${color}"></i>`).join("")}</span>`
    }));
  } else if (currentTab === "typography") {
    items = typographyOptions.map(option => ({
      ...option,
      selected: editorState.typeStyle === option.id,
      content: `<span class="type-sample type-${option.id}">${option.sample}</span><small>${option.description}</small>`
    }));
  } else if (currentTab === "cover") {
    items = coverOptions.map(option => ({
      ...option,
      selected: editorState.coverStyle === option.id,
      content: `<span class="cover-sample cover-${option.id}">Aa</span>`
    }));
    renderCoverPicker();
  } else {
    const groups = [
      {key:"layout",label:"Layout",values:[["masonry","Masonry"],["grid","Grid"]]},
      {key:"gridStyle",label:"Grid style",values:[["vertical","Vertical"],["horizontal","Horizontal"]]},
      {key:"thumbnailSize",label:"Thumbnail size",values:[["regular","Regular"],["large","Large"]]},
      {key:"gridSpacing",label:"Grid spacing",values:[["regular","Regular"],["large","Large"]]},
      {key:"navigationStyle",label:"Navigation style",values:[["text","Icon & text"],["icon","Icon only"]]}
    ];
    options.innerHTML = groups.map(group => `
      <section class="design-control-group">
        <h3>${group.label}</h3>
        <div class="design-control-options">
          ${group.values.map(([value,label]) => `
            <button class="design-option compact ${editorState[group.key] === value ? "selected" : ""}" data-control="${group.key}" data-option="${value}" type="button">${label}</button>
          `).join("")}
        </div>
      </section>
    `).join("");
    options.querySelectorAll("[data-control]").forEach(button => {
      button.addEventListener("click", () => {
        editorState[button.dataset.control] = button.dataset.option;
        renderPhotoWall();
        renderDesignOptions();
      });
    });
    return;
  }
  options.innerHTML = items.map(option => `
    <button class="design-option ${option.selected ? "selected" : ""}" data-option="${option.id}" type="button">
      ${option.content}<span>${option.label}</span>
    </button>
  `).join("");
  options.querySelectorAll("[data-option]").forEach(button => {
    button.addEventListener("click", () => {
      if (currentTab === "theme") {
        editorState.theme = button.dataset.option;
        $("#galleryEditor").dataset.theme = editorState.theme;
      } else if (currentTab === "typography") {
        editorState.typeStyle = button.dataset.option;
        $("#galleryEditor").dataset.type = editorState.typeStyle;
      } else if (currentTab === "cover") {
        editorState.coverStyle = button.dataset.option;
      } else {
        editorState.layout = button.dataset.option;
        renderPhotoWall();
      }
      renderDesignOptions();
    });
  });
}

function openEditor(folderUrl, photos) {
  editorState.folderUrl = folderUrl;
  editorState.photos = photos;
  editorState.selectedPhotoIds = new Set(photos.map(photo => photo.id));
  editorState.coverPhotoId = photos[0]?.id || "";
  editorState.theme = "ivory";
  editorState.typeStyle = "modern";
  editorState.coverStyle = "full-bleed";
  editorState.layout = "masonry";
  editorState.gridStyle = "vertical";
  editorState.thumbnailSize = "regular";
  editorState.gridSpacing = "regular";
  editorState.navigationStyle = "text";
  editorState.allowDownloads = true;
  editorState.allowLikes = true;
  editorState.expiresAt = "";
  editorState.publishedGalleryId = "";
  let savedDraft = null;
  try {
    const storedDraft = localStorage.getItem("pio-gallery-draft");
    const parsedDraft = storedDraft ? JSON.parse(storedDraft) : null;
    if (parsedDraft?.folderUrl === folderUrl) savedDraft = parsedDraft;
  } catch (error) {
    toast(`Could not restore saved design: ${error.message}`);
  }
  if (savedDraft) {
    const photoIds = new Set(photos.map(photo => photo.id));
    if (Array.isArray(savedDraft.selectedPhotoIds)) {
      editorState.selectedPhotoIds = new Set(savedDraft.selectedPhotoIds.filter(id => photoIds.has(id)));
    }
    if (themeOptions.some(option => option.id === savedDraft.theme)) editorState.theme = savedDraft.theme;
    if (typographyOptions.some(option => option.id === savedDraft.typeStyle)) editorState.typeStyle = savedDraft.typeStyle;
    if (coverOptions.some(option => option.id === savedDraft.coverStyle)) editorState.coverStyle = savedDraft.coverStyle;
    if (["masonry","grid"].includes(savedDraft.layout)) editorState.layout = savedDraft.layout;
    if (["vertical","horizontal"].includes(savedDraft.gridStyle)) editorState.gridStyle = savedDraft.gridStyle;
    if (["regular","large"].includes(savedDraft.thumbnailSize)) editorState.thumbnailSize = savedDraft.thumbnailSize;
    if (["regular","large"].includes(savedDraft.gridSpacing)) editorState.gridSpacing = savedDraft.gridSpacing;
    if (["text","icon"].includes(savedDraft.navigationStyle)) editorState.navigationStyle = savedDraft.navigationStyle;
    if (photoIds.has(savedDraft.coverPhotoId)) editorState.coverPhotoId = savedDraft.coverPhotoId;
    editorState.allowDownloads = savedDraft.allowDownloads !== false;
    editorState.allowLikes = savedDraft.allowLikes !== false;
    editorState.expiresAt = savedDraft.expiresAt || "";
  }
  $("#galleryEditor").dataset.theme = editorState.theme;
  $("#galleryEditor").dataset.type = editorState.typeStyle;
  $("#settingsPassword").value = "";
  $("#settingsDescription").value = savedDraft?.description || "";
  $("#editorTitle").value = savedDraft?.title || "My Photo Gallery";
  $("#settingsTitle").value = $("#editorTitle").value;
  $("#editorAuthor").value = savedDraft?.author || "";
  $("#settingsAuthor").value = $("#editorAuthor").value;
  $("#settingsExpiry").value = editorState.expiresAt;
  $("#allowDownloads").checked = editorState.allowDownloads;
  $("#allowLikes").checked = editorState.allowLikes;
  currentSettingsTab = "general";
  document.querySelectorAll(".settings-tab").forEach(tab => tab.classList.toggle("active", tab.dataset.settingsTab === currentSettingsTab));
  document.querySelectorAll("[data-settings-section]").forEach(section => section.classList.toggle("hidden", section.dataset.settingsSection !== currentSettingsTab));
  currentStatsTab = "visits";
  document.querySelectorAll(".stats-tab").forEach(tab => tab.classList.toggle("active", tab.dataset.statsTab === currentStatsTab));
  $("#editorPage").classList.add("hidden");
  $("#galleryEditor").classList.remove("hidden");
  $("#designPanel").classList.add("is-hidden");
  $("#settingsPopover").classList.add("hidden");
  $("#statsPopover").classList.add("hidden");
  document.querySelectorAll(".editor-toolbar .toolbar-icon").forEach(button => button.classList.remove("active"));
  currentTab = "theme";
  document.querySelectorAll(".design-tab").forEach(tab => tab.classList.toggle("active", tab.dataset.tab === currentTab));
  renderPhotoWall();
  renderDesignOptions();
}

async function previewFolder(folderUrl) {
  if (loadingFolder || !isDriveLink(folderUrl)) return;
  loadingFolder = true;
  const button = $("#openLandingFolder");
  button.disabled = true;
  button.setAttribute("aria-label", "Finding photos");
  try {
    const result = await api("/api/drive/preview", {
      method: "POST",
      body: JSON.stringify({folderUrl})
    });
    if (!result.photos?.length) throw new Error("No photos found in this folder.");
    openEditor(folderUrl, result.photos);
  } catch (error) {
    toast(error.message);
    button.disabled = false;
  } finally {
    loadingFolder = false;
    button.setAttribute("aria-label", "Open Drive folder");
  }
}

const landingDriveUrl = $("#landingDriveUrl");
const openLandingFolder = $("#openLandingFolder");
landingDriveUrl.addEventListener("input", () => {
  openLandingFolder.disabled = !isDriveLink(landingDriveUrl.value.trim());
});
landingDriveUrl.addEventListener("paste", () => {
  setTimeout(() => previewFolder(landingDriveUrl.value.trim()), 0);
});
landingDriveUrl.addEventListener("change", () => previewFolder(landingDriveUrl.value.trim()));
landingDriveUrl.addEventListener("keydown", event => {
  if (event.key === "Enter") previewFolder(landingDriveUrl.value.trim());
});
openLandingFolder.addEventListener("click", () => previewFolder(landingDriveUrl.value.trim()));
$("#pasteDriveUrl").addEventListener("click", async () => {
  try {
    const text = await navigator.clipboard.readText();
    landingDriveUrl.value = text.trim();
    openLandingFolder.disabled = !isDriveLink(text.trim());
    await previewFolder(text.trim());
  } catch {
    landingDriveUrl.focus();
  }
});

document.querySelectorAll(".design-tab").forEach(tab => {
  tab.addEventListener("click", () => {
    currentTab = tab.dataset.tab;
    document.querySelectorAll(".design-tab").forEach(item => item.classList.toggle("active", item === tab));
    renderDesignOptions();
  });
});

$("#editorTitle").addEventListener("input", event => $("#settingsTitle").value = event.target.value);
$("#settingsTitle").addEventListener("input", event => $("#editorTitle").value = event.target.value);
$("#editorAuthor").addEventListener("input", event => $("#settingsAuthor").value = event.target.value);
$("#settingsAuthor").addEventListener("input", event => $("#editorAuthor").value = event.target.value);
$("#settingsExpiry").addEventListener("change", event => editorState.expiresAt = event.target.value);
$("#allowDownloads").addEventListener("change", event => editorState.allowDownloads = event.target.checked);
$("#allowLikes").addEventListener("change", event => editorState.allowLikes = event.target.checked);

document.querySelectorAll(".settings-tab").forEach(tab => {
  tab.addEventListener("click", () => {
    currentSettingsTab = tab.dataset.settingsTab;
    document.querySelectorAll(".settings-tab").forEach(item => item.classList.toggle("active", item === tab));
    document.querySelectorAll("[data-settings-section]").forEach(section => {
      section.classList.toggle("hidden", section.dataset.settingsSection !== currentSettingsTab);
    });
  });
});

document.querySelectorAll(".stats-tab").forEach(tab => {
  tab.addEventListener("click", () => {
    currentStatsTab = tab.dataset.statsTab;
    document.querySelectorAll(".stats-tab").forEach(item => item.classList.toggle("active", item === tab));
    renderStats();
  });
});

$("#settingsButton").addEventListener("click", () => {
  $("#statsPopover").classList.add("hidden");
  const isOpening = $("#settingsPopover").classList.contains("hidden");
  $("#settingsPopover").classList.toggle("hidden");
  $("#designPanel").classList.add("is-hidden");
  $("#settingsButton").classList.toggle("active", isOpening);
  $("#designButton").classList.remove("active");
  $("#statsButton").classList.remove("active");
});
$("#designButton").addEventListener("click", () => {
  $("#settingsPopover").classList.add("hidden");
  $("#statsPopover").classList.add("hidden");
  $("#designPanel").classList.toggle("is-hidden");
  $("#designButton").classList.toggle("active", !$("#designPanel").classList.contains("is-hidden"));
  $("#settingsButton").classList.remove("active");
  $("#statsButton").classList.remove("active");
});
$("#statsButton").addEventListener("click", () => {
  $("#settingsPopover").classList.add("hidden");
  $("#designPanel").classList.add("is-hidden");
  $("#statsPopover").classList.toggle("hidden");
  $("#statsButton").classList.toggle("active", !$("#statsPopover").classList.contains("hidden"));
  $("#settingsButton").classList.remove("active");
  $("#designButton").classList.remove("active");
  renderStats();
});
$("#profileButton").addEventListener("click", () => {
  currentSettingsTab = "general";
  document.querySelectorAll(".settings-tab").forEach(tab => tab.classList.toggle("active", tab.dataset.settingsTab === currentSettingsTab));
  document.querySelectorAll("[data-settings-section]").forEach(section => section.classList.toggle("hidden", section.dataset.settingsSection !== currentSettingsTab));
  $("#settingsPopover").classList.remove("hidden");
  $("#designPanel").classList.add("is-hidden");
  $("#settingsButton").classList.add("active");
  $("#designButton").classList.remove("active");
  $("#statsButton").classList.remove("active");
});
$("#exitEditor").addEventListener("click", () => {
  $("#galleryEditor").classList.add("hidden");
  $("#editorPage").classList.remove("hidden");
});

$("#saveDraft").addEventListener("click", () => {
  const draft = {
    folderUrl: editorState.folderUrl,
    title: $("#editorTitle").value,
    author: $("#editorAuthor").value,
    description: $("#settingsDescription").value,
    selectedPhotoIds: [...editorState.selectedPhotoIds],
    theme: editorState.theme,
    typeStyle: editorState.typeStyle,
    coverStyle: editorState.coverStyle,
    layout: editorState.layout,
    gridStyle: editorState.gridStyle,
    thumbnailSize: editorState.thumbnailSize,
    gridSpacing: editorState.gridSpacing,
    navigationStyle: editorState.navigationStyle,
    allowDownloads: editorState.allowDownloads,
    allowLikes: editorState.allowLikes,
    expiresAt: editorState.expiresAt,
    coverPhotoId: editorState.coverPhotoId
  };
  try {
    localStorage.setItem("pio-gallery-draft", JSON.stringify(draft));
    toast("Design saved on this device");
  } catch (error) {
    toast(`Could not save draft: ${error.message}`);
  }
});

let publishedUrl = "";
$("#publishGallery").addEventListener("click", async event => {
  if (!editorState.selectedPhotoIds.size) {
    toast("Select at least one photo to publish.");
    return;
  }
  const button = event.currentTarget;
  button.disabled = true;
  button.textContent = "Publishing…";
  try {
    const gallery = await api("/api/galleries/from-drive", {
      method: "POST",
      body: JSON.stringify({
        folderUrl: editorState.folderUrl,
        photoIds: [...editorState.selectedPhotoIds],
        title: $("#editorTitle").value.trim(),
        author: $("#editorAuthor").value.trim(),
        description: $("#settingsDescription").value.trim(),
        password: $("#settingsPassword").value,
        theme: editorState.theme,
        typeStyle: editorState.typeStyle,
        coverStyle: editorState.coverStyle,
        layout: editorState.layout === "grid" && editorState.gridStyle === "horizontal" ? "horizontal" : editorState.layout,
        gridStyle: editorState.gridStyle,
        thumbnailSize: editorState.thumbnailSize,
        gridSpacing: editorState.gridSpacing,
        navigationStyle: editorState.navigationStyle,
        allowDownloads: editorState.allowDownloads,
        allowLikes: editorState.allowLikes,
        expiresAt: editorState.expiresAt,
        coverPhotoId: editorState.coverPhotoId
      })
    });
    editorState.publishedGalleryId = gallery.id;
    loadGalleries();
    publishedUrl = `${location.origin}/?gallery=${gallery.id}`;
    $("#shareLink").value = publishedUrl;
    $("#publishAccessText").textContent = $("#settingsPassword").value
      ? "Your gallery is password protected. Share the password separately."
      : "Anyone with this link can view your gallery.";
    show("publishDialog");
    try {
      await navigator.clipboard.writeText(publishedUrl);
      $("#copyShareLink").textContent = "Copied";
    } catch {
      $("#copyShareLink").textContent = "Copy link";
    }
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Publish";
  }
});

$("#copyShareLink").addEventListener("click", async () => {
  if (!publishedUrl) return;
  try {
    await navigator.clipboard.writeText(publishedUrl);
    $("#copyShareLink").textContent = "Copied";
    setTimeout(() => $("#copyShareLink").textContent = "Copy link", 1800);
  } catch {
    $("#shareLink").select();
  }
});
$("#openShareLink").addEventListener("click", () => {
  if (publishedUrl) location.href = publishedUrl;
});
$("#closePublish").addEventListener("click", () => hide("publishDialog"));

loadGalleries();
const galleryId = new URLSearchParams(location.search).get("gallery");
if (galleryId) openGallery(galleryId);
}

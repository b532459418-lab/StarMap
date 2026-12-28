/* ==========================================================================
   StarMap 2026 — Spatial Hobby & Social Atlas Interactive Runtime (Polished)
   P0: Smart Declutter & Clustering, Pure Satellite + Label Toggle,
       True 390px Mobile Adaptive Layout, Real Local Photo Upload Covers
   P1: Contextual Non-Map Top Chrome, Localized Chinese Tag Labels,
       Favorite Stars, Delete Record, 900x1200 Polaroid Share Poster Export,
       Native SQLite f_note Persistence
   P2: Unified 1.8px Linear SVG Icons, Bottom Vignette Fade Scrim
   ========================================================================== */
(function () {
  "use strict";

  var STORAGE_THEME_KEY = "starmap_2026_theme";
  var STORAGE_LAYOUT_KEY = "starmap_2026_layout";
  var STORAGE_LOCALE_KEY = "starmap_2026_locale";
  var STORAGE_NOTES_KEY = "starmap_2026_notes_v1";
  var STORAGE_PHOTOS_KEY = "starmap_2026_photos_v1";
  var STORAGE_FAVS_KEY_BASE = "starmap_2026_favs_v1";
  var STORAGE_PHOTO_RECOVERY_KEY_BASE = "starmap_2026_photo_recovery_v1";
  var STORAGE_PHOTO_EXPECTED_KEY_BASE = "starmap_2026_photo_expected_v1";
  var IDB_PHOTO_EXPECTED_KEY = "photo_expected_originals_v1";
  var STORAGE_FAVS_KEY = STORAGE_FAVS_KEY_BASE;
  var STORAGE_PHOTO_RECOVERY_KEY = STORAGE_PHOTO_RECOVERY_KEY_BASE;
  var STORAGE_PHOTO_EXPECTED_KEY = STORAGE_PHOTO_EXPECTED_KEY_BASE;
  var STORAGE_BLOCK_TEMPLATES_KEY = "starmap_beta_block_templates_v1";
  var STORAGE_CUSTOM_LAYER_TPLS_KEY = "starmap_custom_layer_templates_v1";
  var activeProfileScope = (typeof window.StarMapProfile === "function" && window.StarMapProfile()) || "local";
  var accessState = {
    authorizedLayerIds: null,
    revokedLayerIds: new Set(),
    readableFieldsByLayer: new Map(),
    epoch: 0
  };
  var crossLayerIndexes = new Map();
  var CMD_PREVIEW_LIMIT = 10;
  var CMD_PAGE_SIZE = 20;
  var COLD_SYNC_THRESHOLD = 12000;
  var COLD_FIRST_BATCH_BUDGET_MS = 10;
  var COLD_FIRST_MAX_BUDGET_MS = 36;
  var COLD_VISIBLE_TICK_BUDGET_MS = 10;
  var COLD_TICK_BUDGET_MS = 28;
  var COLD_CHUNK_ROWS = 4096;
  // A WebView also has to lay out the keyboard and composite the map. Give
  // the first matching row a chance to paint before collecting the rest.
  var ANDROID_SEARCH_CHUNK = 1024;
  var ANDROID_FIRST_HIT_MS = 4;
  var ANDROID_EMPTY_SLICE_MS = 18;
  var cmdSearchSeq = 0;
  var cmdSearchTimer = null;
  var cmdSearchRaf = null;
  var cmdSearchSession = null;
  var pendingCmdComposition = null;
  var commandCover = null;
  var cmdLastCompleted = null;
  var cmdModalCache = null;
  var cmdInputCache = null;
  var cmdResultsCache = null;
  function formatIntCount(n) {
    return String(Math.floor(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  var railSearchSeq = 0;
  var railSearchTimer = null;
  var railCrossSession = null;
  var relationDataEpoch = 0;
  var WEBGL_PIN_THRESHOLD = 40;
  var WEBGL_PINS_SOURCE_ID = "starmap-webgl-pins";
  var WEBGL_CLUSTERS_LAYER_ID = "starmap-webgl-clusters";
  var WEBGL_CLUSTER_COUNT_LAYER_ID = "starmap-webgl-cluster-count";
  var WEBGL_UNCLUSTERED_LAYER_ID = "starmap-webgl-unclustered-point";

  var SUN_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
      '<circle cx="12" cy="12" r="4"></circle>' +
      '<path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path>' +
    '</svg>';

  var MOON_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>' +
    '</svg>';

  var STAR_OUTLINE_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
      '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>' +
    '</svg>';

  var STAR_FILLED_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
      '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>' +
    '</svg>';

  var TAG_LABEL_MAP = {
    concrete: "清水混凝土",
    timber: "原木构",
    steel: "钢构玻璃",
    stone: "石材空间",
    brick: "红砖遗产",
    shell: "曲面穹顶",
    wetland: "湿地生境",
    mangrove: "红树林",
    roastery: "独立烘豆",
    bakery: "社区烘焙",
    "35mm": "35mm 胶片",
    neon: "霓虹夜景",
    noir: "迷影氛围",
    alpine: "高山秘境",
    ridge: "山脊线",
    waterbird: "水鸟观测"
  };

  var TAG_REVERSE_MAP = {};
  Object.keys(TAG_LABEL_MAP).forEach(function (k) {
    TAG_REVERSE_MAP[TAG_LABEL_MAP[k]] = k;
  });

  /* R10 / R11 Compliant Standard Basemap Registry:
   * - Standard light/dark maps use self-hosted Protomaps PMTiles / open vector tiles
   *   when configured via `window.STARMAP_BASEMAP_CONFIG`, with built-in L0 offline vector fallback.
   * - Free vector 3D buildings (`fill-extrusion`) & viewer density presets (`minimal`/`balanced`/`detailed`)
   *   follow the viewer without mutating any map template.
   * - High-res satellite imagery NEVER silently hits unverified Esri endpoints; it requires an
   *   entitled official proxy or user-configured self-hosted imagery URL, otherwise falls back to standard.
   */
  var BASEMAP_DENSITY_PRESETS = {
    minimal: { label: "极简", showRoads: false, showMinorRoads: false, showLabels: false, showPois: false },
    balanced: { label: "均衡", showRoads: true, showMinorRoads: false, showLabels: true, showPois: false },
    detailed: { label: "详细", showRoads: true, showMinorRoads: true, showLabels: true, showPois: true }
  };

  var pmtilesProtocolInstance = null;
  var pendingBasemapStyleSync = false;

  function ensurePmtilesProtocol() {
    if (pmtilesProtocolInstance) return true;
    if (typeof maplibregl === "undefined" || typeof maplibregl.addProtocol !== "function") return false;
    var lib = (typeof pmtiles !== "undefined" ? pmtiles : (window && window.pmtiles)) || null;
    if (!lib || typeof lib.Protocol !== "function") return false;
    try {
      pmtilesProtocolInstance = new lib.Protocol();
      maplibregl.addProtocol("pmtiles", pmtilesProtocolInstance.tile.bind(pmtilesProtocolInstance));
      return true;
    } catch (_) {
      pmtilesProtocolInstance = null;
      return false;
    }
  }

  function normalizeBasemapConfigInput(raw) {
    if (!raw || typeof raw !== "object") return {};
    var inner = raw.basemap && typeof raw.basemap === "object" ? raw.basemap : raw;
    var merged = Object.assign({}, raw, inner);
    if (merged.basemap) delete merged.basemap;
    return merged;
  }

  function getBasemapConfig() {
    var cfg = normalizeBasemapConfigInput(
      (window && window.STARMAP_BASEMAP_CONFIG && typeof window.STARMAP_BASEMAP_CONFIG === "object")
        ? window.STARMAP_BASEMAP_CONFIG
        : {}
    );
    var vectorTiles = Array.isArray(cfg.vectorTiles) ? cfg.vectorTiles.filter(Boolean) : [];
    var pmtilesUrl = typeof cfg.pmtilesUrl === "string" && cfg.pmtilesUrl.trim() ? cfg.pmtilesUrl.trim() : "";
    var satelliteTiles = Array.isArray(cfg.satelliteTiles) ? cfg.satelliteTiles.filter(Boolean) : [];
    var satelliteOverlay = Array.isArray(cfg.satelliteOverlay) ? cfg.satelliteOverlay.filter(Boolean) : null;
    return {
      pmtilesUrl: pmtilesUrl,
      vectorTiles: vectorTiles,
      glyphsUrl: typeof cfg.glyphsUrl === "string" && cfg.glyphsUrl.trim() ? cfg.glyphsUrl.trim() : null,
      attribution: typeof cfg.attribution === "string" && cfg.attribution.trim()
        ? cfg.attribution.trim()
        : "© OpenStreetMap contributors · Protomaps",
      satelliteTiles: satelliteTiles,
      satelliteOverlay: satelliteOverlay,
      satelliteAttribution: typeof cfg.satelliteAttribution === "string" && cfg.satelliteAttribution.trim()
        ? cfg.satelliteAttribution.trim()
        : "© StarMap Authorized Imagery",
      entitledPaidBasemap: Boolean(cfg.entitledPaidBasemap || satelliteTiles.length > 0)
    };
  }

  function setBasemapConfig(nextCfg) {
    if (!nextCfg || typeof nextCfg !== "object") return getBasemapConfig();
    var normalized = normalizeBasemapConfigInput(nextCfg);
    window.STARMAP_BASEMAP_CONFIG = Object.assign({}, window.STARMAP_BASEMAP_CONFIG || {}, normalized);
    ensurePmtilesProtocol();
    if (map && appState.mapReady && appState.basemap !== "offline") {
      pendingBasemapStyleSync = false;
      rebuildMapStylePreserveCamera();
    } else {
      // A future constructor reads this config directly. Only an existing
      // map can have started loading an older style.
      pendingBasemapStyleSync = Boolean(map);
    }
    updateReadout();
    if (typeof refreshOfflineReadinessPanel === "function" &&
        document.getElementById("modal-import")?.classList.contains("open")) {
      refreshOfflineReadinessPanel();
    }
    return getBasemapConfig();
  }

  var BASEMAP_SOURCES = {
    light: {
      label: "标准浅色",
      kind: "standard_vector",
      attribution: "© OpenStreetMap contributors · Protomaps"
    },
    dark: {
      label: "标准暗夜",
      kind: "standard_vector",
      attribution: "© OpenStreetMap contributors · Protomaps"
    },
    satellite: {
      label: "卫星影像",
      kind: "entitled_imagery",
      attribution: "© StarMap Authorized Imagery"
    },
    offline: {
      label: "离线矢量",
      kind: "offline_l0",
      attribution: "StarMap L0 Offline Vector"
    }
  };

  var LAYER_COLORS = [
    "#38bdf8", "#f59e0b", "#34d399", "#fb7185", "#a78bfa", "#f97316", "#2dd4bf"
  ];

  var LAYER_TEMPLATES = [
    { key: "architecture", title: "建筑观察", desc: "材料、建成年份、建筑师与用途" },
    { key: "birding", title: "湿地观鸟", desc: "物种名录、观测记录与生境" },
    { key: "cinema", title: "影视取景", desc: "机位、胶片色调与片单" },
    { key: "travel", title: "城市漫游", desc: "咖啡馆、书店与私藏路线" },
    { key: "blank", title: "空白星图", desc: "从零定制你的爱好字段" }
  ];

  var PLAZA_PACKS = [
    {
      id: "pack-east-asia-arch",
      category: "建筑巡礼",
      featured: true,
      templateKey: "architecture",
      title: "东亚清水混凝土与木构巡礼",
      subtitle: "从东京湾岸图书馆到京都山林礼堂，收录 4 座极具光影张力的现当代建筑地标，附最佳拍摄时段与材质手记。",
      creator: "林栖 · 建筑摄影师",
      avatar: "林",
      avatarBg: "linear-gradient(135deg,#0284c7,#6366f1)",
      saves: "2.4k 收藏",
      artKey: "concrete",
      pins: [
        { title: "直岛地中美术馆", material: "concrete", year: 2004, status: "visited", lat: 34.4519, lon: 133.9854, city: "香川 · 日本", note: "安藤忠雄把建筑沉入濑户内海山丘，自然天光随云层变化在莫奈睡莲室缓缓流动。" },
        { title: "轻井泽石之教堂", material: "stone", year: 1988, status: "revisit", lat: 36.3612, lon: 138.5877, city: "长野 · 日本", note: "石与玻璃交替拱券，清晨十点阳光斜切进苔藓水渠，静谧得像森林呼吸。" },
        { title: "宁波历史博物馆", material: "brick", year: 2008, status: "visited", lat: 29.8184, lon: 121.5471, city: "宁波 · 中国", note: "王澍用百万片旧瓦片筑起瓦爿墙，在阴雨天呈现出深沉而有温度的肌理。" },
        { title: "台南美术馆二馆", material: "steel", year: 2019, status: "queued", lat: 22.9902, lon: 120.2010, city: "台南 · 中国", note: "纯白碎形五角遮阳屋顶把热带午后日光过滤成凤凰花树影，层次惊艳。" }
      ]
    },
    {
      id: "pack-wetland-birds",
      category: "湿地观鸟",
      templateKey: "birding",
      title: "东亚-澳大利西亚候鸟驿站",
      subtitle: "春秋迁徙季必蹲的 3 处海岸与内陆湿地观鸟塔，包含涉禽潮汐窗口与长焦隐藏机位。",
      creator: "白鹭洲 · 生态记录者",
      avatar: "鹭",
      avatarBg: "linear-gradient(135deg,#059669,#14b8a6)",
      saves: "1.8k 收藏",
      artKey: "wetland",
      pins: [
        { title: "崇明东滩观鸟栈道", material: "wetland", year: 2025, status: "visited", lat: 31.5018, lon: 121.9642, city: "上海 · 中国", note: "涨潮前两小时大批黑腹滨鹬贴水面掠过芦苇荡，日出逆光金边极美。" },
        { title: "鄱阳湖吴城大湖池", material: "wetland", year: 2025, status: "revisit", lat: 29.1886, lon: 116.0135, city: "江西 · 中国", note: "深冬白鹤成群起落，清晨湖面轻雾缭绕，建议携带 400mm 以上定焦。" },
        { title: "香港米埔自然保护区", material: "mangrove", year: 2024, status: "queued", lat: 22.4955, lon: 114.0394, city: "香港 · 中国", note: "黑脸琵鹭经典越冬地，木制观鸟屋视野极佳且不惊扰水鸟。" }
      ]
    },
    {
      id: "pack-city-coffee",
      category: "咖啡漫游",
      templateKey: "travel",
      title: "全球独立烘豆与蓝调时刻咖啡馆",
      subtitle: "避开连锁与网红滤镜，挑选拥有绝佳手冲豆单、自然采光与安静窗景的社区咖啡空间。",
      creator: "Kiko · 城市漫游者",
      avatar: "K",
      avatarBg: "linear-gradient(135deg,#d97706,#ea580c)",
      saves: "3.1k 收藏",
      artKey: "cafe",
      pins: [
        { title: "Koffee Mameya 表参道", material: "roastery", year: 2025, status: "visited", lat: 35.6672, lon: 139.7112, city: "东京 · 日本", note: "木质格栅极简吧台，咖啡师会像调香师一样根据风味偏好一对一推荐浅烘豆。" },
        { title: "La Cabra 哥本哈根老店", material: "bakery", year: 2024, status: "revisit", lat: 55.6805, lon: 12.5784, city: "哥本哈根 · 丹麦", note: "豆蔻面包配水洗肯尼亚手冲，午后斜阳洒在北欧旧木桌上。" },
        { title: "永康路转角手冲窗口", material: "roastery", year: 2026, status: "visited", lat: 31.2094, lon: 121.4547, city: "上海 · 中国", note: "梧桐树影下的街角窗口，拿一杯冰美式沿着老洋房慢走半小时最舒服。" }
      ]
    },
    {
      id: "pack-cinema-pilgrimage",
      category: "电影取景地",
      templateKey: "cinema",
      title: "华语与日系电影胶片取景地图",
      subtitle: "走进银幕里的天桥、渡轮与深夜电车站，重走《花样年华》《重庆森林》与《海街日记》的真实坐标。",
      creator: "阿帧 · 迷影胶片控",
      avatar: "帧",
      avatarBg: "linear-gradient(135deg,#7c3aed,#ec4899)",
      saves: "4.2k 收藏",
      artKey: "cinema",
      pins: [
        { title: "镰仓高校前平交道口", material: "35mm", year: 2024, status: "visited", lat: 35.3067, lon: 139.5005, city: "镰仓 · 日本", note: "避开正午人潮，清晨六点半的江之电伴着湘南海岸反光，像一帧干净的动漫。" },
        { title: "香港中环半山扶梯", material: "neon", year: 2025, status: "revisit", lat: 22.2827, lon: 114.1549, city: "香港 · 中国", note: "雨夜霓虹反射在潮湿阶梯上，耳边仿佛响起王菲翻唱的 Dreams。" },
        { title: "九份竖崎路石阶夜灯", material: "noir", year: 2023, status: "queued", lat: 25.1089, lon: 121.8452, city: "新北 · 中国", note: "傍晚海雾升起时红灯笼依次亮起，山城与太平洋在同一画框交汇。" }
      ]
    },
    {
      id: "pack-alpine-huts",
      category: "秘境徒步",
      templateKey: "travel",
      title: "阿尔卑斯与雪山木屋观星点",
      subtitle: "低光害、高海拔的徒步木屋与湖畔露营坐标，适合拍摄夏季银河与晨曦日照金山。",
      creator: "北辰 · 星空徒步者",
      avatar: "辰",
      avatarBg: "linear-gradient(135deg,#0ea5e9,#1d4ed8)",
      saves: "1.5k 收藏",
      artKey: "alpine",
      pins: [
        { title: "采尔马特利菲尔湖倒影", material: "alpine", year: 2025, status: "visited", lat: 45.9830, lon: 7.7623, city: "瓦莱州 · 瑞士", note: "清晨无风时的镜面湖水完整倒映马特洪峰金顶，午夜可见清晰银心。" },
        { title: "多洛米蒂刀锋山脊", material: "ridge", year: 2024, status: "queued", lat: 46.6001, lon: 11.7260, city: "南蒂罗尔 · 意大利", note: "斜插云端的白云岩锯齿峰，黄昏时分整个山谷被染成玫瑰金色。" }
      ]
    }
  ];

  var activePlazaPacks = cloneDeep(PLAZA_PACKS);

  /* R1 / R17: Empty workspaces start cleanly without auto-seeding demo buildings. */
  var STORY_ENRICHMENT = {};

  const narrowScreen = window.matchMedia("(max-width: 720px)");
  function isMobileViewport() {
    if (typeof window !== "undefined" && typeof window.innerWidth === "number" && window.innerWidth > 0) {
      return narrowScreen.matches || window.innerWidth <= 720;
    }
    return narrowScreen.matches;
  }
  var lastKnownMobileViewport = isMobileViewport();
  var railAutoCollapsedOnNarrow = false;
  var detailLayout = "closed";
  var showRailWithCompactDetail = false;

  var localPhotos = Object.create(null), localFavs = {};
  var pendingPhotoTarget = null; /* "new_record" or entryId */
  var draftNewRecordPhoto = null;

  var isNativeHost = Boolean(
    (window.chrome && window.chrome.webview) ||
    (window.StarMapAndroidBridge && typeof window.StarMapAndroidBridge.postMessage === "function")
  );

  var appState = {
    theme: loadSavedTheme(),
    layoutMode: loadSavedLayout(), /* hybrid (Option C default) | docked (Option A) | floating (Option B) */
    locale: loadSavedLocale(),     /* zh-Hans | en */
    onboardingDismissed: false,
    lastWorkspaceView: "map",
    view: "map",
    projection: "globe3d",
    basemap: "light",
    basemapDensity: "balanced", /* Viewer preference: minimal | balanced | detailed */
    vector3dBuildings: true,    /* Free vector 3D fill-extrusion buildings (R11) */
    showSatLabels: false,
    railOpen: !isMobileViewport(),
    mobileMenuOpen: false,
    filter: "all",
    viewFilterPredicate: null,
    search: "",
    searchScope: "current_layer", /* current_layer | current_view | my_library */
    plazaCategory: "全部精选",
    pickLocationMode: false,
    editDrawerOpen: false,
    selectedTemplateKey: "blank",
    nativeHydrated: false,
    runtimeLabel: "本地离线",
    runtimeTooltip: "Format v5 SQLite 离线存储引擎已就绪",
    layers: [],
    activeLayerId: "",
    recordsByLayer: Object.create(null),
    selectedEntryId: null,
    detailOpen: false,
    mapReady: false,
    hasAutoFitted: false,
    undoStack: [],
    tableSort: { key: null, dir: null },
    kanbanGroupBy: "f_status",
    calendarMode: "split",
    calendarYear: new Date().getFullYear(),
    calendarMonth: new Date().getMonth(),
    placeFullEntryId: null,
    placeFullTab: "overview",
    placeFullReturnView: "map",
    repSearch: "",
    plazaSearch: "",
    templateCenterTab: "layer",
    sharePrecision: "city"
  };

  var map = null;
  var markersList = [];
  var isWebglPinMode = false;
  var toastTimer = null;
  var viewportTimer = null;
  var declutterTimer = null;

  var layerViewStates = new Map();
  var cameraOwnerLayerId = null;
  var cameraAtLayerEntry = null;
  var pendingCameraRestoreLayerId = null;
  var layerSwitchSeq = 0;
  var restoringLayerCamera = false;
  var checkinState = {
    inFlight: false,
    sessionSeq: 0,
    targetLayerId: "",
    targetScope: "",
    workspaceRef: null,
    draftEntryId: null,
    fromMapCenter: false
  };
  var detailEditInFlight = false;
  var backfillCenterInFlight = false;

  var svgUidCounter = 0;
  var tileErrorTimestamps = [];
  var hasAutoFallbackToOffline = false;

  /* ========================================================================
     Bespoke Atmospheric Editorial SVG Artworks + Real Uploaded Photo Covers
     ======================================================================== */
  function pickArtKey(record) {
    var enriched = STORY_ENRICHMENT[record.title];
    if (enriched && enriched.artKey) return enriched.artKey;
    var mat = String(record.material || "").toLowerCase();
    var title = String(record.title || "").toLowerCase();
    var text = (mat + " " + title + " " + (record.layerId || "")).toLowerCase();
    if (mat.indexOf("timber") >= 0 || mat.indexOf("木") >= 0) return "timber";
    if (mat.indexOf("brick") >= 0 || mat.indexOf("砖") >= 0 || title.indexOf("仓") >= 0) return "brick";
    if (mat.indexOf("stone") >= 0 || mat.indexOf("石") >= 0 || mat.indexOf("alpine") >= 0 || mat.indexOf("ridge") >= 0) return "alpine";
    if (mat.indexOf("steel") >= 0 || mat.indexOf("玻璃") >= 0 || mat.indexOf("钢") >= 0) return "gallery";
    if (text.indexOf("bird") >= 0 || text.indexOf("wetland") >= 0 || text.indexOf("mangrove") >= 0 || text.indexOf("湿地") >= 0 || text.indexOf("鸟") >= 0 || text.indexOf("芦") >= 0) return "wetland";
    if (text.indexOf("cafe") >= 0 || text.indexOf("roast") >= 0 || text.indexOf("bakery") >= 0 || text.indexOf("coffee") >= 0 || text.indexOf("咖啡") >= 0 || text.indexOf("烘") >= 0) return "cafe";
    if (text.indexOf("cinema") >= 0 || text.indexOf("neon") >= 0 || text.indexOf("noir") >= 0 || text.indexOf("35mm") >= 0 || text.indexOf("影") >= 0 || text.indexOf("歌剧") >= 0) return "cinema";
    if (text.indexOf("timber") >= 0 || text.indexOf("木") >= 0) return "timber";
    if (text.indexOf("alpine") >= 0 || text.indexOf("雪") >= 0 || text.indexOf("山") >= 0) return "alpine";
    if (text.indexOf("馆") >= 0) return "gallery";
    if (record.artKey) return record.artKey;
    return "concrete";
  }

  function getRecordPhoto(record) {
    if (!record) return null;
    if (localPhotos[record.entryId]) return localPhotos[record.entryId];
    if (record.photoUrl) return record.photoUrl;
    return null;
  }

  function renderCoverMedia(record) {
    var photo = getRecordPhoto(record);
    if (photo) {
      return '<img src="' + escapeHtml(photo) + '" alt="' + escapeHtml(record.title || "打卡封面") + '" loading="lazy" />';
    }
    return renderCoverSvg(pickArtKey(record));
  }

  function renderCoverSvg(artKey) {
    var uid = "smu" + (++svgUidCounter);
    switch (artKey) {
      case "timber":
        return (
          '<svg viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">' +
          '<defs>' +
            '<linearGradient id="' + uid + 's" x1="0" y1="0" x2="0.8" y2="1"><stop offset="0%" stop-color="#0f2342"/><stop offset="48%" stop-color="#365578"/><stop offset="82%" stop-color="#c98456"/><stop offset="100%" stop-color="#f2b880"/></linearGradient>' +
            '<radialGradient id="' + uid + 'g" cx="76%" cy="28%" r="42%"><stop offset="0%" stop-color="#fef3c7" stop-opacity="0.85"/><stop offset="45%" stop-color="#f59e0b" stop-opacity="0.25"/><stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/></radialGradient>' +
            '<linearGradient id="' + uid + 'w" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#172c47"/><stop offset="100%" stop-color="#071120"/></linearGradient>' +
          '</defs>' +
          '<rect width="400" height="240" fill="url(#' + uid + 's)"/>' +
          '<rect width="400" height="240" fill="url(#' + uid + 'g)"/>' +
          '<path d="M0 148 Q70 96 146 132 T296 92 L400 142 L400 170 L0 170 Z" fill="#182b44" opacity="0.62"/>' +
          '<path d="M0 162 L78 124 L164 152 L262 110 L400 156 L400 176 L0 176 Z" fill="#101f33" opacity="0.82"/>' +
          '<rect x="0" y="168" width="400" height="72" fill="url(#' + uid + 'w)"/>' +
          '<polygon points="82,168 198,100 318,168" fill="#3a2112"/>' +
          '<polygon points="96,168 198,108 304,168" fill="#a86838"/>' +
          '<polygon points="104,168 198,113 296,168" fill="#1f120b"/>' +
          '<g fill="#fcd34d"><rect x="134" y="142" width="28" height="24" opacity="0.88"/><rect x="168" y="142" width="28" height="24" opacity="0.95"/><rect x="202" y="142" width="28" height="24" opacity="0.9"/><rect x="236" y="142" width="28" height="24" opacity="0.82"/></g>' +
          '<g stroke="#29160b" stroke-width="2"><line x1="148" y1="142" x2="148" y2="166"/><line x1="182" y1="142" x2="182" y2="166"/><line x1="216" y1="142" x2="216" y2="166"/><line x1="250" y1="142" x2="250" y2="166"/></g>' +
          '<g stroke="#fde68a" stroke-linecap="round"><line x1="126" y1="180" x2="274" y2="180" stroke-opacity="0.45" stroke-width="2.2"/><line x1="144" y1="194" x2="254" y2="194" stroke-opacity="0.28" stroke-width="1.8"/><line x1="168" y1="208" x2="232" y2="208" stroke-opacity="0.18" stroke-width="1.5"/></g>' +
          '</svg>'
        );
      case "brick":
        return (
          '<svg viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">' +
          '<defs>' +
            '<linearGradient id="' + uid + 's" x1="0" y1="0" x2="0.2" y2="1"><stop offset="0%" stop-color="#171326"/><stop offset="52%" stop-color="#4e2a3e"/><stop offset="100%" stop-color="#c96f49"/></linearGradient>' +
            '<radialGradient id="' + uid + 'g" cx="24%" cy="30%" r="44%"><stop offset="0%" stop-color="#fed7aa" stop-opacity="0.72"/><stop offset="100%" stop-color="#fb923c" stop-opacity="0"/></radialGradient>' +
            '<linearGradient id="' + uid + 'b" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#7c3329"/><stop offset="100%" stop-color="#3b1615"/></linearGradient>' +
          '</defs>' +
          '<rect width="400" height="240" fill="url(#' + uid + 's)"/>' +
          '<rect width="400" height="240" fill="url(#' + uid + 'g)"/>' +
          '<path d="M28 240 V116 L96 80 V116 L164 80 V116 L232 80 V116 L300 80 V116 L368 80 V240 Z" fill="url(#' + uid + 'b)"/>' +
          '<path d="M96 80 V116 L112 116 L96 80 Z M164 80 V116 L180 116 L164 80 Z M232 80 V116 L248 116 L232 80 Z M300 80 V116 L316 116 L300 80 Z" fill="#fef3c7" opacity="0.22"/>' +
          '<g fill="#fde68a" opacity="0.88"><rect x="54" y="138" width="28" height="46" rx="14"/><rect x="114" y="138" width="28" height="46" rx="14"/><rect x="174" y="138" width="28" height="46" rx="14"/><rect x="234" y="138" width="28" height="46" rx="14"/><rect x="294" y="138" width="28" height="46" rx="14"/></g>' +
          '<g stroke="#451a14" stroke-width="1.5"><line x1="68" y1="138" x2="68" y2="184"/><line x1="128" y1="138" x2="128" y2="184"/><line x1="188" y1="138" x2="188" y2="184"/><line x1="248" y1="138" x2="248" y2="184"/><line x1="308" y1="138" x2="308" y2="184"/></g>' +
          '<rect x="0" y="198" width="400" height="42" fill="#140d18" opacity="0.9"/>' +
          '<path d="M46 212 H334 M88 224 H292" stroke="#fdba74" stroke-opacity="0.25" stroke-width="1.5" stroke-linecap="round"/>' +
          '</svg>'
        );
      case "wetland":
        return (
          '<svg viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">' +
          '<defs>' +
            '<linearGradient id="' + uid + 's" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#07222c"/><stop offset="46%" stop-color="#165a62"/><stop offset="74%" stop-color="#e9a968"/><stop offset="100%" stop-color="#091d27"/></linearGradient>' +
            '<radialGradient id="' + uid + 'g" cx="59%" cy="49%" r="36%"><stop offset="0%" stop-color="#fffbeb" stop-opacity="0.95"/><stop offset="40%" stop-color="#fcd34d" stop-opacity="0.45"/><stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/></radialGradient>' +
          '</defs>' +
          '<rect width="400" height="240" fill="url(#' + uid + 's)"/>' +
          '<rect width="400" height="240" fill="url(#' + uid + 'g)"/>' +
          '<circle cx="236" cy="118" r="30" fill="#fef9c3" opacity="0.92"/>' +
          '<rect x="0" y="148" width="400" height="92" fill="#071b24" opacity="0.78"/>' +
          '<ellipse cx="236" cy="166" rx="92" ry="9" fill="#fde68a" opacity="0.42"/>' +
          '<ellipse cx="236" cy="186" rx="54" ry="5" fill="#fcd34d" opacity="0.26"/>' +
          '<path d="M112 78 q12 -11 24 0 q12 -11 24 0 M158 58 q8 -8 16 0 q8 -8 16 0 M84 96 q7 -6 14 0 q7 -6 14 0" stroke="#082026" stroke-width="2.1" fill="none" stroke-linecap="round"/>' +
          '<g stroke="#041319" stroke-width="2.6" stroke-linecap="round" fill="none"><path d="M28 240 Q36 174 22 126"/><path d="M46 240 Q58 180 54 118"/><path d="M68 240 Q72 192 86 148"/><path d="M332 240 Q324 184 344 128"/><path d="M356 240 Q348 176 368 138"/><path d="M376 240 Q372 192 388 154"/></g>' +
          '</svg>'
        );
      case "cafe":
        return (
          '<svg viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">' +
          '<defs>' +
            '<linearGradient id="' + uid + 's" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1f120d"/><stop offset="50%" stop-color="#5e2f19"/><stop offset="100%" stop-color="#d4914a"/></linearGradient>' +
            '<radialGradient id="' + uid + 'g" cx="32%" cy="32%" r="55%"><stop offset="0%" stop-color="#fde68a" stop-opacity="0.48"/><stop offset="100%" stop-color="#92400e" stop-opacity="0"/></radialGradient>' +
          '</defs>' +
          '<rect width="400" height="240" fill="url(#' + uid + 's)"/>' +
          '<rect width="400" height="240" fill="url(#' + uid + 'g)"/>' +
          '<rect x="34" y="28" width="188" height="154" rx="14" fill="#170d09" stroke="#f59e0b" stroke-opacity="0.22"/>' +
          '<polygon points="48,172 138,44 206,44 122,172" fill="#fef3c7" opacity="0.14"/>' +
          '<line x1="128" y1="28" x2="128" y2="182" stroke="#2d1a12" stroke-width="3"/>' +
          '<line x1="34" y1="106" x2="222" y2="106" stroke="#2d1a12" stroke-width="3"/>' +
          '<rect x="0" y="180" width="400" height="60" fill="#23140e"/>' +
          '<ellipse cx="294" cy="184" rx="52" ry="12" fill="#f1f5f9" opacity="0.9"/>' +
          '<path d="M260 132 h68 v34 c0 16 -15 24 -34 24 s-34 -8 -34 -24 z" fill="#f8fafc"/>' +
          '<path d="M328 142 c14 0 18 18 0 22" fill="none" stroke="#f8fafc" stroke-width="5" stroke-linecap="round"/>' +
          '<ellipse cx="294" cy="132" rx="34" ry="8" fill="#78350f"/>' +
          '<ellipse cx="294" cy="132" rx="20" ry="4" fill="#d97706" opacity="0.55"/>' +
          '<path d="M280 114 q-6 -12 4 -22 M298 112 q-6 -12 4 -22 M312 116 q-5 -10 3 -18" stroke="#fef3c7" stroke-width="2" fill="none" stroke-linecap="round" opacity="0.68"/>' +
          '</svg>'
        );
      case "cinema":
        return (
          '<svg viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">' +
          '<defs>' +
            '<linearGradient id="' + uid + 's" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#090c1e"/><stop offset="50%" stop-color="#2a1345"/><stop offset="100%" stop-color="#9d174d"/></linearGradient>' +
            '<radialGradient id="' + uid + 'g" cx="72%" cy="36%" r="42%"><stop offset="0%" stop-color="#f43f5e" stop-opacity="0.52"/><stop offset="100%" stop-color="#f43f5e" stop-opacity="0"/></radialGradient>' +
            '<radialGradient id="' + uid + 'c" cx="24%" cy="56%" r="36%"><stop offset="0%" stop-color="#38bdf8" stop-opacity="0.42"/><stop offset="100%" stop-color="#38bdf8" stop-opacity="0"/></radialGradient>' +
          '</defs>' +
          '<rect width="400" height="240" fill="url(#' + uid + 's)"/>' +
          '<rect width="400" height="240" fill="url(#' + uid + 'g)"/>' +
          '<rect width="400" height="240" fill="url(#' + uid + 'c)"/>' +
          '<path d="M36 188 Q128 96 206 116 T372 178 L372 204 L36 204 Z" fill="#141834" stroke="#f472b6" stroke-opacity="0.42" stroke-width="1.5"/>' +
          '<path d="M72 188 Q168 118 248 134 T364 188" fill="none" stroke="#38bdf8" stroke-opacity="0.5" stroke-width="1.4"/>' +
          '<g fill="#fde68a" opacity="0.85"><circle cx="118" cy="166" r="2.2"/><circle cx="152" cy="158" r="2.2"/><circle cx="188" cy="154" r="2.2"/><circle cx="226" cy="158" r="2.2"/><circle cx="264" cy="164" r="2.2"/></g>' +
          '<rect x="0" y="196" width="400" height="44" fill="#070a18" opacity="0.92"/>' +
          '<path d="M68 210 H194 M218 216 H328 M112 226 H268" stroke="#f472b6" stroke-width="2.2" stroke-opacity="0.45" stroke-linecap="round"/>' +
          '</svg>'
        );
      case "alpine":
        return (
          '<svg viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">' +
          '<defs>' +
            '<linearGradient id="' + uid + 's" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#051126"/><stop offset="56%" stop-color="#173e69"/><stop offset="100%" stop-color="#60a5fa"/></linearGradient>' +
            '<radialGradient id="' + uid + 'g" cx="72%" cy="22%" r="44%"><stop offset="0%" stop-color="#bae6fd" stop-opacity="0.42"/><stop offset="100%" stop-color="#0284c7" stop-opacity="0"/></radialGradient>' +
          '</defs>' +
          '<rect width="400" height="240" fill="url(#' + uid + 's)"/>' +
          '<rect width="400" height="240" fill="url(#' + uid + 'g)"/>' +
          '<g fill="#ffffff" opacity="0.85"><circle cx="66" cy="44" r="1.4"/><circle cx="122" cy="28" r="1.2"/><circle cx="198" cy="48" r="1.5"/><circle cx="264" cy="30" r="1.8"/><circle cx="338" cy="52" r="1.3"/><circle cx="94" cy="72" r="1"/></g>' +
          '<path d="M0 192 L106 84 L182 146 L278 52 L400 184 L400 240 L0 240 Z" fill="#0d2240"/>' +
          '<path d="M278 52 L318 108 L290 96 L268 112 L248 94 Z" fill="#e0f2fe" opacity="0.92"/>' +
          '<path d="M106 84 L136 118 L112 108 L88 122 Z" fill="#bae6fd" opacity="0.84"/>' +
          '<rect x="0" y="182" width="400" height="58" fill="#061224" opacity="0.86"/>' +
          '<path d="M106 232 L182 192 L278 234" stroke="#7dd3fc" stroke-opacity="0.34" stroke-width="1.8" fill="none"/>' +
          '</svg>'
        );
      case "gallery":
        return (
          '<svg viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">' +
          '<defs>' +
            '<linearGradient id="' + uid + 's" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0b1529"/><stop offset="52%" stop-color="#1f3b5c"/><stop offset="100%" stop-color="#d97746"/></linearGradient>' +
            '<radialGradient id="' + uid + 'g" cx="80%" cy="28%" r="45%"><stop offset="0%" stop-color="#fed7aa" stop-opacity="0.78"/><stop offset="48%" stop-color="#f97316" stop-opacity="0.25"/><stop offset="100%" stop-color="#f97316" stop-opacity="0"/></radialGradient>' +
            '<linearGradient id="' + uid + 'm" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#e2e8f0"/><stop offset="100%" stop-color="#94a3b8"/></linearGradient>' +
          '</defs>' +
          '<rect width="400" height="240" fill="url(#' + uid + 's)"/>' +
          '<rect width="400" height="240" fill="url(#' + uid + 'g)"/>' +
          '<polygon points="24,186 24,96 276,80 276,186" fill="url(#' + uid + 'm)"/>' +
          '<polygon points="276,80 374,108 374,186 276,186" fill="#475569"/>' +
          '<rect x="44" y="110" width="212" height="58" fill="#0f172a"/>' +
          '<polygon points="44,168 122,110 174,110 96,168" fill="#38bdf8" opacity="0.28"/>' +
          '<polygon points="154,168 228,110 256,110 184,168" fill="#fb923c" opacity="0.28"/>' +
          '<g stroke="#cbd5e1" stroke-opacity="0.35" stroke-width="1.5"><line x1="96" y1="110" x2="96" y2="168"/><line x1="150" y1="110" x2="150" y2="168"/><line x1="204" y1="110" x2="204" y2="168"/></g>' +
          '<rect x="0" y="186" width="400" height="54" fill="#091222" opacity="0.92"/>' +
          '<path d="M52 204 H260 M84 218 H228" stroke="#fdba74" stroke-opacity="0.32" stroke-width="1.8" stroke-linecap="round"/>' +
          '</svg>'
        );
      default:
        return (
          '<svg viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">' +
          '<defs>' +
            '<linearGradient id="' + uid + 's" x1="0" y1="0" x2="0.9" y2="1"><stop offset="0%" stop-color="#071126"/><stop offset="50%" stop-color="#143259"/><stop offset="100%" stop-color="#2b7cb3"/></linearGradient>' +
            '<radialGradient id="' + uid + 'g" cx="78%" cy="24%" r="44%"><stop offset="0%" stop-color="#bae6fd" stop-opacity="0.52"/><stop offset="100%" stop-color="#38bdf8" stop-opacity="0"/></radialGradient>' +
            '<linearGradient id="' + uid + 'c" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#dce4ee"/><stop offset="100%" stop-color="#94a3b8"/></linearGradient>' +
          '</defs>' +
          '<rect width="400" height="240" fill="url(#' + uid + 's)"/>' +
          '<rect width="400" height="240" fill="url(#' + uid + 'g)"/>' +
          '<polygon points="32,174 32,88 264,66 264,174" fill="url(#' + uid + 'c)"/>' +
          '<polygon points="264,66 356,98 356,174 264,174" fill="#52657d"/>' +
          '<rect x="52" y="110" width="192" height="40" fill="#0b1526"/>' +
          '<rect x="58" y="116" width="54" height="28" fill="#fcd34d" opacity="0.88"/>' +
          '<rect x="120" y="116" width="56" height="28" fill="#7dd3fc" opacity="0.72"/>' +
          '<rect x="184" y="116" width="54" height="28" fill="#fbbf24" opacity="0.82"/>' +
          '<g stroke="#64748b" stroke-opacity="0.35" stroke-width="1"><line x1="32" y1="104" x2="264" y2="88"/><line x1="32" y1="158" x2="264" y2="158"/></g>' +
          '<rect x="0" y="174" width="400" height="66" fill="#050e1e" opacity="0.94"/>' +
          '<g stroke-linecap="round"><line x1="58" y1="190" x2="244" y2="190" stroke="#fde68a" stroke-opacity="0.38" stroke-width="2"/><line x1="84" y1="204" x2="218" y2="204" stroke="#7dd3fc" stroke-opacity="0.32" stroke-width="1.8"/><line x1="112" y1="218" x2="192" y2="218" stroke="#fde68a" stroke-opacity="0.22" stroke-width="1.5"/></g>' +
          '</svg>'
        );
    }
  }

  /* ========================================================================
     Helpers & Persistence
     ======================================================================== */
  function cloneDeep(obj) { return JSON.parse(JSON.stringify(obj)); }

  function generateUuidV4() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === "function") {
        return window.crypto.randomUUID();
      }
    } catch (_) {}
    try {
      if (window.crypto && typeof window.crypto.getRandomValues === "function") {
        var bytes = new Uint8Array(16);
        window.crypto.getRandomValues(bytes);
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        var hex = [];
        for (var i = 0; i < 16; i++) {
          hex.push((bytes[i] + 0x100).toString(16).slice(1));
        }
        return (
          hex.slice(0, 4).join("") + "-" +
          hex.slice(4, 6).join("") + "-" +
          hex.slice(6, 8).join("") + "-" +
          hex.slice(8, 10).join("") + "-" +
          hex.slice(10, 16).join("")
        );
      }
    } catch (_) {}
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      var v = c === "x" ? r : ((r & 0x3) | 0x8);
      return v.toString(16);
    });
  }

  function loadJsonStorage(key, fallback) {
    try {
      var raw = window.localStorage.getItem(key);
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return fallback;
  }

  function saveJsonStorage(key, value) {
    try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (_) {}
  }

  function loadSavedTheme() {
    try {
      var saved = window.localStorage.getItem(STORAGE_THEME_KEY);
      if (saved === "light" || saved === "dark") return saved;
    } catch (_) {}
    return "dark";
  }

  function loadSavedLayout() {
    try {
      var saved = window.localStorage.getItem(STORAGE_LAYOUT_KEY);
      if (saved === "hybrid" || saved === "docked" || saved === "floating") return saved;
    } catch (_) {}
    return "hybrid";
  }

  function loadSavedLocale() {
    try {
      var saved = window.localStorage.getItem(STORAGE_LOCALE_KEY);
      if (saved === "zh-Hans" || saved === "en") return saved;
    } catch (_) {}
    return "zh-Hans";
  }

  var UI_I18N = {
    "zh-Hans": {
      navWorkspace: "地图工作台", navWorkspaceShort: "工作台", navPlaza: "发现广场", navPlazaShort: "广场",
      navSearch: "全局搜索 (Ctrl+K)", navNewLayer: "新建图层与模板", navSettings: "外观、布局与偏好设置",
      searchPlaceholder: "搜索记录或字段值…", scopeLayer: "当前层", scopeView: "当前视图", scopeAll: "全部资料",
      viewMap: "地图", viewTable: "表格", viewGallery: "画廊", viewKanban: "看板", viewCalendar: "日历", viewTimeline: "时间线",
      mapLoading: "地图加载中，表格已可用。",
      mapUnavailable: "地图未能加载。你仍可在表格中查看和编辑地点。", openTableFallback: "打开表格",
      proj3d: "3D 地球", proj2d: "2D 平面", baseLight: "浅色", baseDark: "深色", baseSat: "卫星", memberBadge: "会员", baseOffline: "离线",
      btnNewShort: "新建", btnNewRecord: "+ 新建记录", btnNewLayer: "+ 新建",
      mobProj: "视图投影", mobBase: "底图风格", mobQuickNav: "快捷导航", mobNavLayers: "我的图层与列表",
      mobNavImport: "导入资料", mobNavSync: "备份与同步状态", mobNavSyncHint: "当前为本机保存，未连接云同步",
      mobNavShare: "分享与协作", mobNavTheme: "切换深浅主题", mobNavSettings: "外观与设置", mobNavBack: "← 返回地图",
      themeSwitchedLight: "已切换至浅色主题", themeSwitchedDark: "已切换至深色主题",
      cancel: "取消", close: "关闭",
      onbTitle: "从这里开始建立你的世界图谱",
      onbSub: "资料默认保存在本机离线资料库，无需登录、无需定位即可记录，也不会自动写入示例数据。",
      onbPrimaryBadge: "推荐起点",
      onbImportBadge: "已有积累",
      onbMoreLabel: "更多开始方式",
      onbC1T: "从模板新建图层", onbC1D: "建筑观察、湿地观鸟、影视取景、城市漫游或空白图",
      onbC2T: "记一个地点", onbC2D: "只填名称和一句话也能先保存，坐标可稍后补齐",
      onbC3T: "逛逛发现广场", onbC3D: "浏览精选主题地图包，一键复刻为你的独立图层",
      onbC4T: "整理已有资料", onbC4D: "本机离线导入照片 EXIF、GPX / KML / CSV / GeoJSON 或 PDF",
      railTitle: "我的世界图谱", statDocumented: "已记录", statPending: "待跟进", statLayers: "图层数",
      myLayers: "我的图层", fltAll: "全部", fltDoc: "已记录", fltFollow: "待跟进", fltUnplaced: "待定位",
      photoLabel: "实拍", actRelocate: "调整落点", actEdit: "编辑手记", actPoster: "分享海报",
      btnSaveBlockTpl: "存为组合块模板", btnInsertBlockTpl: "插入组合块", coordLabel: "空间坐标", btnFly: "飞向地点",
      lblTitle: "地点名称", lblMaterial: "分类 / 材质", lblYear: "年份", lblStatus: "记录状态（模板字段）",
      lblStatusOpt: "状态（可选）", lblCoord: "经纬度（可留空）", lblCoordOpt: "坐标（留空则存入待定位）", coordLaterPh: "可稍后定位",
      checkinTargetLayerLbl: "目标图层", checkinStorageLbl: "存储位置", checkinLocStateLbl: "位置状态",
      legacyReadonlyTag: "只读保留", legacyReadonlyReason: "只读保留：当前版本暂不支持编辑此旧字段，原值将完整保留",
      lblNote: "记录手记", lblShortNote: "一句话手记", btnDeleteRec: "移除地点", btnCollapse: "收起", btnSaveChanges: "保存更改",
      hGallery: "图鉴画廊", hTimeline: "时间线", hKanban: "看板视图", hCalendar: "日历视图", hPlaza: "发现广场", hTable: "多维数据表",
      subPlaza: "同好精选主题地图包 · 本地开源离线可用，一键复刻为你的独立自由图层", btnBackMap: "回到 3D 地球",
      tblFltAll: "全部记录", btnUndo: "撤销", btnAddField: "＋ 字段", btnBatchUpdate: "批量更新",
      batchTitle: "确认批量更新状态", batchConfirmBtn: "确认更新",
      fieldModalTitle: "图层字段", fieldName: "字段名称", fieldKind: "字段类型", fieldChoices: "单选选项（用逗号分开，可追加）",
      optRequired: "必填", optSearchable: "参与搜索", optOnCard: "地点面板显示", btnDeleteField: "删除字段", btnSaveField: "保存字段",
      checkinTitle: "新建地点记录", photoCoverTitle: "封面实拍照片（可选）", photoCoverHint: "留空将自动匹配专属艺术封面",
      btnPickPhoto: "选择照片", btnUseCenter: "填入当前中心", btnSaveRecord: "保存记录",
      newLayerTitle: "新建图层", layerNameLbl: "图层名称", startFromTpl: "从模板开始", btnCreateLayer: "创建并切换",
      posterTitle: "拍立得分享海报", posterNote: "离线本地高清生成 · 无水印", btnDownloadPoster: "下载 PNG 海报",
      cmdPlaceholder: "跨全部图层搜索地点、字段、手记，或切换视图与布局…",
      settingsTitle: "外观、布局与偏好设置", setLayoutTitle: "桌面导航布局风格（支持三套方案实时切换）",
      layoutHybridT: "方案 C · 混合自适应（默认）", layoutHybridD: "极简左轨 + 地图态全屏毛玻璃浮层 + 表格/看板态贴边工作台",
      layoutDockedT: "方案 A · 经典双栏生产力", layoutDockedD: "最左侧全局图标轨 + 全视图常驻贴边图层树与顶部视图栏",
      layoutFloatingT: "方案 B · 空间浮岛双轨", layoutFloatingD: "顶部全局浮岛胶囊 + 底部纯单层视图 Dock，极致全屏地球",
      setThemeTitle: "色彩主题", themeDark: "深色星图", themeLight: "通透浅色",
      setLangTitle: "界面语言 / Language", setMapPrefTitle: "个人底图显示偏好（仅影响本人视图，不随地图分享改变）",
      setDensityLbl: "底图信息密度", densMinimal: "极简", densBalanced: "均衡", densDetailed: "详细",
      set3dLbl: "免费矢量 3D 建筑", setLocalTitle: "本地资料库与引擎信息",
      ctxRename: "重命名图层", ctxOpenTable: "在表格中编辑字段", ctxDelete: "删除空图层",
      grpCreations: "我的创作", grpOverlays: "我的记录（个人叠加）",
      stDocumented: "已记录", stPriority: "重点关注", stFollowup: "待跟进", stUnplaced: "待定位",
      actMarkFollow: "标为待跟进", actMarkDoc: "标为已记录",
      navImport: "本地批量导入与备份", ctxLayerSettings: "图层设置与标签样式", ctxExport: "导出图层数据 (CSV / GeoJSON)",
      btnFullPage: "完整页", btnBackReturn: "← 返回", ownPublic: "公共地点坐标", ownLayer: "所属图层与模板", ownMine: "我的私有记录",
      pfTabOverview: "概览与字段", pfTabBlocks: "内容块文档", pfTabRepeatable: "独立重复记录", pfTabMedia: "封面与海报",
      pfCoreMeta: "基础档案", pfCity: "城市 / 地区", pfDate: "日期 (YYYY-MM-DD)", pfCustomFields: "结构化自定义字段（与多维表同源）",
      blocksHint: "支持在任意段落中输入 / 呼出块菜单，或直接点击下方插入结构块",
      repTitle: "独立重复记录（多轮复访 / 观测日志）", repSub: "每条记录拥有独立 ID，可按单次独立筛选排序，不消耗额外图层配额（0 额外图层）。",
      btnAddRep: "+ 新增独立记录", kanbanGroupLbl: "分组依据", calToday: "本月", calModeSplit: "月历+归档", calModeMonth: "仅月历", calModeBuckets: "按期归档",
      btnLayerStyle: "图层样式", btnImport: "导入", btnExport: "导出 ▾", batchFieldLbl: "目标字段", batchValueLbl: "批量设为",
      btnOpenImport: "打开本地批量导入 / 备份", lsTitle: "图层设置与地图标签样式", lsColorLbl: "图层标识色",
      lsLabelStyleTitle: "地图标注呈现样式（应用到本图层所有落点）", lsSizeLbl: "标注尺寸", lsSummaryLbl: "副标题展示字段", lsSchemaTitle: "当前图层自定义字段",
      impTitle: "本地批量导入与离线备份", impTrust: "所有解析均在本机完成，0 字节上传云端，直接写入当前图层或本地备份文件。",
      impTabPhotos: "照片 EXIF 批量落点", impTabFile: "GPX / KML / CSV / PDF 导入", impTabBackup: "导出与离线备份",
      offlineCheckTitle: "离线出发前资料核对", offlineRecheckBtn: "重新核对",
      impPhotoPrompt: "选择多张实拍照片或本地相册文件夹", impPhotoHint: "自动提取 JPEG EXIF 中的经纬度、拍摄日期与机型；无 GPS 照片将归入「待定位」列表。",
      impBtnPhotos: "选择多张照片", impBtnFolder: "选择照片文件夹", impAttachCover: "同时将照片缩略图存为地点封面",
      impFileDropPrompt: "拖拽或选择空间轨迹、地标表格与 PDF 攻略", impFileDropHint: "离线解析 GPX 轨迹/航点、KML 地标、CSV、GeoJSON 与 PDF 文本层（自动识别扫描件），0 字节上传云端。",
      impPasteHint: "或在下方直接粘贴 GPX / KML / CSV / GeoJSON 文本：", impPastePh: "支持粘贴 GPX (<gpx>...)、KML (<kml>...)、CSV 或 GeoJSON 文本…", impSampleGpx: "GPX 示例", impSampleKml: "KML 示例", impSampleGeoJson: "GeoJSON 示例",
      impCommitBtn: "确认导入到当前图层", impPickFile: "选择 .gpx / .kml / .csv / .geojson / .pdf 文件", impParsePreview: "解析并预览",
      impTargetLayerLbl: "目标图层", impSelectAll: "全选", impInvert: "反选", impSelectNone: "全不选", impPrevPage: "上一页", impNextPage: "下一页",
      navTemplateCenter: "4 级模板中心与新建图层", navCompare: "双层 / 双人空间对比",
      ctxCompare: "双层空间对比", ctxShare: "脱敏分享与精度导出",
      plazaSearchPh: "筛选地图包、城市或创作者…", btnPlazaCompare: "双层空间对比", btnOpenTemplates: "4 级模板中心",
      tcTitle: "4 级模板中心", tcSub: "图层模板、地点信息页模板、内容块组合（0 图层占用）与地图标注样式一站复用。",
      tcTabLayer: "图层模板", tcTabPlace: "地点页模板", tcTabBlocks: "内容块组合", tcTabLabel: "标注样式预设",
      tcSaveCurrent: "将当前图层存为模板（剥离私有记录）",
      tcUpgradeTargetLbl: "升级目标图层", tcUpgradeCancel: "取消变更", tcUpgradeConfirm: "确认升级该图层",
      cbModalTitle: "复制单个内容块到自有地点", cbModalSub: "生成静态独立副本，复制后与原块互相独立，不新增图层。",
      cbTargetLayerLbl: "目标自有图层", cbTargetEntryLbl: "目标自有地点记录",
      cbIndepHint: "复制后两处内容块完全独立，修改任意一方不会联动另一方，且不会多占图层（0 额外图层）。",
      cbConfirmBtn: "确认复制内容块",
      pdCopyMode: "复刻方式", pdModeIndep: "独立自由图层（完整可编辑）", pdModeOverlay: "个人叠加记录层（仅保留我的私记）",
      pdPinsHeading: "包含坐标与地点预览", pdCompareMine: "与我的当前图层空间对比", pdCloneCta: "复刻到我的世界图谱",
      cmpTitle: "双层 / 双人空间足迹对比", cmpSub: "本机离线计算名称匹配与 250 米空间重合度，找出共同足迹与互补灵感点。",
      cmpLeftLbl: "我的基准图层（左）", cmpRightLbl: "对比图层 / 广场地图包（右）",
      shareTitle: "隐私脱敏分享与协作", sharePrecTitle: "对外坐标精度边界（严格收口，不泄露原始精坐标）",
      shareStripNotes: "剥离我的私有手记", shareStripRep: "剥离独立重复记录", shareStripBlocks: "剥离内容块文档",
      shareExpGeo: "导出脱敏 GeoJSON", shareExpPkg: "导出脱敏分享包 (.starmap.json)"
    },
    "en": {
      navWorkspace: "Map Workspace", navWorkspaceShort: "Workspace", navPlaza: "Discover Plaza", navPlazaShort: "Discover",
      navSearch: "Global Search (Ctrl+K)", navNewLayer: "New Layer & Templates", navSettings: "Appearance, Layout & Settings",
      searchPlaceholder: "Search places or fields…", scopeLayer: "This Layer", scopeView: "This View", scopeAll: "All Library",
      viewMap: "Map", viewTable: "Table", viewGallery: "Gallery", viewKanban: "Kanban", viewCalendar: "Calendar", viewTimeline: "Timeline",
      mapLoading: "Loading map. The table is ready.",
      mapUnavailable: "The map couldn't load. You can still view and edit places in the table.", openTableFallback: "Open table",
      proj3d: "3D Globe", proj2d: "2D Map", baseLight: "Light", baseDark: "Dark", baseSat: "Satellite", memberBadge: "Member", baseOffline: "Offline",
      btnNewShort: "New", btnNewRecord: "+ New Record", btnNewLayer: "+ New",
      mobProj: "Projection", mobBase: "Basemap", mobQuickNav: "Quick Actions", mobNavLayers: "Layers & Places",
      mobNavImport: "Import Data", mobNavSync: "Backup & Sync Status", mobNavSyncHint: "Saved locally · Cloud sync not connected",
      mobNavShare: "Share & Collaborate", mobNavTheme: "Switch Theme", mobNavSettings: "Appearance & Settings", mobNavBack: "← Back to Map",
      themeSwitchedLight: "Switched to Light Theme", themeSwitchedDark: "Switched to Dark Theme",
      cancel: "Cancel", close: "Close",
      onbTitle: "Start your personal world graph",
      onbSub: "Saved locally offline with no account or location permission required, and zero pre-seeded demo clutter.",
      onbPrimaryBadge: "Quick Start",
      onbImportBadge: "Bring Data",
      onbMoreLabel: "More Ways to Start",
      onbC1T: "New Layer from Template", onbC1D: "Architecture, birding, cinema, city walk, or blank map",
      onbC2T: "Record a Place", onbC2D: "Save with just a name and a quick note—add coordinates later",
      onbC3T: "Explore Discover Plaza", onbC3D: "Browse curated map packs and clone as your own local layer",
      onbC4T: "Organize Existing Material", onbC4D: "Import photos (EXIF), GPX, KML, CSV, GeoJSON, or PDF locally offline",
      railTitle: "World Graph", statDocumented: "Saved", statPending: "Pending", statLayers: "Layers",
      myLayers: "My Layers", fltAll: "All", fltDoc: "Saved", fltFollow: "Pending", fltUnplaced: "Unplaced",
      photoLabel: "Photo", actRelocate: "Move Pin", actEdit: "Edit Notes", actPoster: "Poster",
      btnSaveBlockTpl: "Save Block Template", btnInsertBlockTpl: "Insert Block", coordLabel: "Coordinates", btnFly: "Fly To",
      lblTitle: "Place Title", lblMaterial: "Tag / Material", lblYear: "Year", lblStatus: "Status (Template Field)",
      lblStatusOpt: "Status (Optional)", lblCoord: "Lat, Lon (Optional)", lblCoordOpt: "Coordinates (blank = unplaced)", coordLaterPh: "Locate later (optional)",
      checkinTargetLayerLbl: "Target Layer", checkinStorageLbl: "Storage", checkinLocStateLbl: "Location Status",
      legacyReadonlyTag: "Read-only preserved", legacyReadonlyReason: "Read-only preserved: unsupported legacy field value is kept intact",
      lblNote: "Field Notes", lblShortNote: "Quick Note", btnDeleteRec: "Remove Place", btnCollapse: "Collapse", btnSaveChanges: "Save Changes",
      hGallery: "Gallery", hTimeline: "Timeline", hKanban: "Kanban Board", hCalendar: "Calendar", hPlaza: "Discover Plaza", hTable: "Data Table",
      subPlaza: "Curated offline-ready community map packs · Clone any pack as your independent free layer", btnBackMap: "Back to 3D Globe",
      tblFltAll: "All Records", btnUndo: "Undo", btnAddField: "+ Field", btnBatchUpdate: "Batch Update",
      batchTitle: "Confirm Batch Status Update", batchConfirmBtn: "Confirm Update",
      fieldModalTitle: "Layer Field", fieldName: "Field Name", fieldKind: "Field Type", fieldChoices: "Options (comma-separated)",
      optRequired: "Required", optSearchable: "Searchable", optOnCard: "Show on Card", btnDeleteField: "Delete Field", btnSaveField: "Save Field",
      checkinTitle: "New Place Record", photoCoverTitle: "Cover Photo (Optional)", photoCoverHint: "Leave empty to use editorial artwork",
      btnPickPhoto: "Choose Photo", btnUseCenter: "Use Map Center", btnSaveRecord: "Save Record",
      newLayerTitle: "New Layer", layerNameLbl: "Layer Name", startFromTpl: "Start from Template", btnCreateLayer: "Create & Switch",
      posterTitle: "Polaroid Share Poster", posterNote: "Generated locally offline · No watermark", btnDownloadPoster: "Download PNG",
      cmdPlaceholder: "Search places, fields, notes across all layers, or switch layout/views…",
      settingsTitle: "Appearance, Layout & Preferences", setLayoutTitle: "Desktop Navigation Layout (Switchable Live)",
      layoutHybridT: "Option C · Hybrid Adaptive (Default)", layoutHybridD: "Slim left rail + floating glass on Map + docked workspace on Table/Kanban",
      layoutDockedT: "Option A · Docked Dual-Rail", layoutDockedD: "Left icon rail + docked sidebar & view header across every view",
      layoutFloatingT: "Option B · Floating Dual-Track", layoutFloatingD: "Top global pills + bottom single-layer View Dock for full-bleed globe",
      setThemeTitle: "Color Theme", themeDark: "Obsidian Dark", themeLight: "Editorial Light",
      setLangTitle: "Interface Language", setMapPrefTitle: "Personal Basemap Preferences (Follows You Only)",
      setDensityLbl: "Basemap Density", densMinimal: "Minimal", densBalanced: "Balanced", densDetailed: "Detailed",
      set3dLbl: "Free Vector 3D Buildings", setLocalTitle: "Local Library & Engine",
      ctxRename: "Rename Layer", ctxOpenTable: "Edit Fields in Table", ctxDelete: "Delete Empty Layer",
      grpCreations: "My Creations", grpOverlays: "My Notes (Overlays)",
      stDocumented: "Documented", stPriority: "Priority", stFollowup: "To Follow Up", stUnplaced: "Unplaced",
      actMarkFollow: "Mark Follow-up", actMarkDoc: "Mark Saved",
      navImport: "Local Batch Import & Backup", ctxLayerSettings: "Layer Settings & Label Style", ctxExport: "Export Layer (CSV / GeoJSON)",
      btnFullPage: "Full Page", btnBackReturn: "← Back", ownPublic: "Public Coordinates", ownLayer: "Layer & Template", ownMine: "My Local Records",
      pfTabOverview: "Overview & Fields", pfTabBlocks: "Content Blocks", pfTabRepeatable: "Repeatable Records", pfTabMedia: "Cover & Poster",
      pfCoreMeta: "Core Profile", pfCity: "City / Region", pfDate: "Date (YYYY-MM-DD)", pfCustomFields: "Structured Custom Fields (Table-Synced)",
      blocksHint: "Type / in any paragraph block for quick insert, or pick a block below",
      repTitle: "Independent Repeatable Records (Visits & Logs)", repSub: "Each sub-record carries an independent ID for strict single-record filtering with 0 extra layer slots.",
      btnAddRep: "+ Add Sub-Record", kanbanGroupLbl: "Group By", calToday: "Today", calModeSplit: "Month + Archive", calModeMonth: "Month Grid", calModeBuckets: "Archive",
      btnLayerStyle: "Layer Style", btnImport: "Import", btnExport: "Export ▾", batchFieldLbl: "Target Field", batchValueLbl: "Set Value To",
      btnOpenImport: "Open Local Import / Backup", lsTitle: "Layer Settings & Map Label Style", lsColorLbl: "Layer Accent",
      lsLabelStyleTitle: "Map Pin Label Presentation (Applied to Active Layer)", lsSizeLbl: "Label Size", lsSummaryLbl: "Secondary Field", lsSchemaTitle: "Custom Layer Fields",
      impTitle: "Local Batch Import & Offline Backup", impTrust: "100% parsed locally on this device · 0 bytes uploaded · writes straight to local library.",
      impTabPhotos: "Photo EXIF GPS Import", impTabFile: "GPX / KML / CSV / PDF Import", impTabBackup: "Export & Local Backup",
      offlineCheckTitle: "Offline Pre-Departure Check", offlineRecheckBtn: "Re-check",
      impPhotoPrompt: "Choose multiple photos or a local photo folder", impPhotoHint: "Extracts JPEG EXIF GPS coordinates, capture date & camera locally; photos without GPS enter Unplaced.",
      impBtnPhotos: "Choose Photos", impBtnFolder: "Choose Photo Folder", impAttachCover: "Save photo thumbnails as place covers",
      impFileDropPrompt: "Drop or choose GPX trails, KML pins, CSV, GeoJSON, or PDF guides", impFileDropHint: "Parses GPX waypoints/tracks, KML placemarks, CSV, GeoJSON & PDF text layers (auto-detects scanned PDFs) offline with 0 bytes uploaded.",
      impPasteHint: "Or paste GPX / KML / CSV / GeoJSON text below:", impPastePh: "Paste GPX (<gpx>...), KML (<kml>...), CSV, or GeoJSON text here…", impSampleGpx: "GPX Sample", impSampleKml: "KML Sample", impSampleGeoJson: "GeoJSON Sample",
      impCommitBtn: "Import into Active Layer", impPickFile: "Choose .gpx / .kml / .csv / .geojson / .pdf", impParsePreview: "Parse & Preview",
      impTargetLayerLbl: "Target Layer", impSelectAll: "Select All", impInvert: "Invert", impSelectNone: "Clear", impPrevPage: "Prev", impNextPage: "Next",
      navTemplateCenter: "4-Tier Template Center", navCompare: "Dual-Layer Spatial Compare",
      ctxCompare: "Compare With Another Layer", ctxShare: "Privacy-Clamped Share",
      plazaSearchPh: "Filter packs, cities, or creators…", btnPlazaCompare: "Spatial Compare", btnOpenTemplates: "Template Center",
      tcTitle: "4-Tier Template Center", tcSub: "Reuse Layer templates, Place Page blueprints, Block Groups (0 extra layers) & Label Style presets.",
      tcTabLayer: "Layer Templates", tcTabPlace: "Place Page", tcTabBlocks: "Block Groups", tcTabLabel: "Label Styles",
      tcSaveCurrent: "Save Active Layer as Template (Strips Private Data)",
      tcUpgradeTargetLbl: "Target Layer to Upgrade", tcUpgradeCancel: "Cancel Upgrade", tcUpgradeConfirm: "Confirm Layer Upgrade",
      cbModalTitle: "Copy Content Block to Owned Place", cbModalSub: "Creates an independent static snapshot without adding any layer.",
      cbTargetLayerLbl: "Owned Target Layer", cbTargetEntryLbl: "Owned Target Place Record",
      cbIndepHint: "Both blocks stay completely independent after copying—editing one never mutates the other (0 extra layers).",
      cbConfirmBtn: "Copy Content Block",
      pdCopyMode: "Clone Mode", pdModeIndep: "Independent Editable Layer", pdModeOverlay: "Personal Overlay Layer",
      pdPinsHeading: "Included Places Preview", pdCompareMine: "Compare With My Active Layer", pdCloneCta: "Clone to World Graph",
      cmpTitle: "Dual-Layer / Two-Person Spatial Compare", cmpSub: "Offline title & 250m proximity matching to surface shared footprints and unvisited picks.",
      cmpLeftLbl: "Baseline Layer (Left)", cmpRightLbl: "Target Layer / Plaza Pack (Right)",
      shareTitle: "Privacy-Clamped Share & Collaboration", sharePrecTitle: "Coordinate Precision Boundary (Zero Exact-Coord Leakage)",
      shareStripNotes: "Strip my private notes", shareStripRep: "Strip repeatable logs", shareStripBlocks: "Strip content blocks",
      shareExpGeo: "Export Sanitized GeoJSON", shareExpPkg: "Export Sanitized Package (.starmap.json)"
    }
  };

  function tr(key, fallback) {
    var dict = UI_I18N[appState.locale] || UI_I18N["zh-Hans"];
    return dict[key] || fallback || key;
  }

  function applyLocale(localeKey, skipRender) {
    appState.locale = localeKey === "en" ? "en" : "zh-Hans";
    try { window.localStorage.setItem(STORAGE_LOCALE_KEY, appState.locale); } catch (_) {}
    document.documentElement.lang = appState.locale;
    document.querySelectorAll("[data-i18n]").forEach(function (node) {
      var key = node.getAttribute("data-i18n");
      if (key) node.textContent = tr(key, node.textContent);
    });
    document.querySelectorAll("[data-i18n-ph]").forEach(function (node) {
      var key = node.getAttribute("data-i18n-ph");
      if (key) node.setAttribute("placeholder", tr(key, node.getAttribute("placeholder") || ""));
    });
    document.querySelectorAll("[data-i18n-tip]").forEach(function (node) {
      var key = node.getAttribute("data-i18n-tip");
      if (key) {
        var val = tr(key, node.getAttribute("data-tooltip") || "");
        node.setAttribute("data-tooltip", val);
        node.setAttribute("aria-label", val);
      }
    });
    var langBtn = document.getElementById("btn-lang-toggle");
    if (langBtn) langBtn.textContent = appState.locale === "en" ? "中文" : "EN";
    syncSettingsModalUi();
    if (document.getElementById("modal-checkin")?.classList.contains("open")) {
      syncCheckinContextUi();
    }
    if (document.getElementById("modal-import")?.classList.contains("open")) {
      syncImportA11yLocale();
      renderPhotoRecoveryPanel();
      renderBackupExportNotice();
      syncBackupRestoreButtonA11y();
      refreshOfflineReadinessPanel();
    }
    window.dispatchEvent(new CustomEvent("starmap:localechange", { detail: { locale: appState.locale } }));
    if (!skipRender && appState.layers.length) renderAll();
  }

  function applyLayoutMode(modeKey) {
    var mode = (modeKey === "docked" || modeKey === "floating" || modeKey === "hybrid") ? modeKey : "hybrid";
    appState.layoutMode = mode;
    try { window.localStorage.setItem(STORAGE_LAYOUT_KEY, mode); } catch (_) {}
    document.body.classList.remove("layout-hybrid", "layout-docked", "layout-floating");
    document.body.classList.add("layout-" + mode);
    syncSettingsModalUi();
    syncWorkspaceChrome();
    if (map && appState.view === "map") {
      setTimeout(function () { if (map && appState.view === "map") { map.resize(); renderMapMarkers(); } }, 60);
    }
    return mode;
  }

  function syncSettingsModalUi() {
    document.querySelectorAll("[data-layout-opt]").forEach(function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-layout-opt") === appState.layoutMode);
    });
    document.querySelectorAll("[data-set-theme]").forEach(function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-set-theme") === appState.theme);
    });
    document.querySelectorAll("[data-set-lang]").forEach(function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-set-lang") === appState.locale);
    });
    document.querySelectorAll("[data-set-density]").forEach(function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-set-density") === appState.basemapDensity);
    });
    var v3d = document.getElementById("btn-set-vector3d");
    if (v3d) {
      v3d.textContent = appState.vector3dBuildings
        ? (appState.locale === "en" ? "Enabled" : "已开启")
        : (appState.locale === "en" ? "Disabled" : "已关闭");
    }
    var metaEl = document.getElementById("settings-local-meta");
    if (metaEl) {
      metaEl.textContent = appState.locale === "en"
        ? (appState.runtimeTooltip + " · Local layers are unlimited under the open-source MIT Core.")
        : (appState.runtimeTooltip + " · 开源 MIT 核心下本地图层永久不限量。");
    }
  }

  function openSettingsModal() {
    syncSettingsModalUi();
    var m = document.getElementById("modal-settings");
    if (m) m.classList.add("open");
  }

  function getCmdModalEl() {
    if (!cmdModalCache || !cmdModalCache.isConnected) cmdModalCache = document.getElementById("modal-cmd");
    return cmdModalCache;
  }

  function getCmdInputEl() {
    if (!cmdInputCache || !cmdInputCache.isConnected) cmdInputCache = document.getElementById("cmd-input");
    return cmdInputCache;
  }

  function getCmdResultsEl() {
    if (!cmdResultsCache || !cmdResultsCache.isConnected) cmdResultsCache = document.getElementById("cmd-results");
    return cmdResultsCache;
  }

  function ensureCmdResultsDelegation(host) {
    if (!host || host._cmdClickDelegated) return;
    host._cmdClickDelegated = true;
    host.addEventListener("click", function (ev) {
      var target = ev && ev.target;
      if (!target || typeof target.closest !== "function") return;
      var jumpBtn = target.closest("button[data-cmd-jump-entry]");
      if (jumpBtn && jumpBtn !== host && !jumpBtn.disabled) {
        jumpToSearchResult(jumpBtn.getAttribute("data-cmd-jump-layer"), jumpBtn.getAttribute("data-cmd-jump-entry"));
        return;
      }
      var viewAllBtn = target.closest("button[data-cmd-view-all]");
      if (viewAllBtn && viewAllBtn !== host && !viewAllBtn.disabled) {
        setCommandPaletteViewAll(true);
        return;
      }
      var collapseBtn = target.closest("button[data-cmd-collapse-all]");
      if (collapseBtn && collapseBtn !== host && !collapseBtn.disabled) {
        setCommandPaletteViewAll(false);
        return;
      }
      var prevBtn = target.closest("button[data-cmd-page-prev]");
      if (prevBtn && prevBtn !== host && !prevBtn.disabled) {
        if (cmdSearchSession) setCommandPalettePage((cmdSearchSession.page || 1) - 1);
        return;
      }
      var nextBtn = target.closest("button[data-cmd-page-next]");
      if (nextBtn && nextBtn !== host && !nextBtn.disabled) {
        if (cmdSearchSession) setCommandPalettePage((cmdSearchSession.page || 1) + 1);
        return;
      }
      var firstBtn = target.closest("button[data-cmd-page-first]");
      if (firstBtn && firstBtn !== host && !firstBtn.disabled) {
        setCommandPalettePage(1);
        return;
      }
      var lastBtn = target.closest("button[data-cmd-page-last]");
      if (lastBtn && lastBtn !== host && !lastBtn.disabled) {
        if (cmdSearchSession) {
          var pages = Math.max(1, Math.ceil((cmdSearchSession.totalHits || 0) / (cmdSearchSession.pageSize || CMD_PAGE_SIZE)));
          setCommandPalettePage(pages);
        }
        return;
      }
      var actBtn = target.closest("button[data-cmd-act]");
      if (actBtn && actBtn !== host && !actBtn.disabled) {
        var act = actBtn.getAttribute("data-cmd-act");
        cancelPendingCommandSearch();
        var modal = getCmdModalEl();
        if (modal) modal.classList.remove("open");
        if (act === "new_record") openCheckinModal();
        else if (act === "new_layer") openTemplateCenter("layer");
        else if (act === "compare_layers") openCompareModal();
        else if (act === "share_local") openShareModal();
        else if (act === "import_local") openImportModal("photos");
        else if (act === "layer_settings") openLayerSettingsModal();
        else if (act === "settings") openSettingsModal();
        else if (act === "toggle_theme") applyTheme(appState.theme === "dark" ? "light" : "dark", true);
      }
    });
  }

  function isCmdModalOpen() {
    var m = getCmdModalEl();
    return Boolean(m && m.classList.contains("open"));
  }

  function resolveSessionWaiters(session) {
    if (!session || !Array.isArray(session.waitResolvers) || !session.waitResolvers.length) return;
    var waiters = session.waitResolvers.splice(0, session.waitResolvers.length);
    for (var i = 0; i < waiters.length; i++) {
      try { waiters[i](); } catch (_) {}
    }
  }

  function cancelPendingCommandSearch() {
    cmdSearchSeq++;
    if (pendingCmdComposition) {
      pendingCmdComposition.resolve();
      pendingCmdComposition = null;
    }
    if (cmdSearchTimer !== null) {
      clearTimeout(cmdSearchTimer);
      cmdSearchTimer = null;
    }
    if (cmdSearchRaf !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(cmdSearchRaf);
      cmdSearchRaf = null;
    }
    if (cmdFastChannel) cmdFastChannel.port1.onmessage = null;
    if (cmdSearchSession) {
      cmdSearchSession.warming = false;
      resolveSessionWaiters(cmdSearchSession);
      cmdSearchSession = null;
    }
  }

  function cancelPendingRailSearch() {
    railSearchSeq++;
    if (railSearchTimer !== null) {
      clearTimeout(railSearchTimer);
      railSearchTimer = null;
    }
    railCrossSession = null;
  }

  function entryExistsInLayer(layerId, entryId) {
    if (!layerId || !entryId || !isLayerAccessible(layerId)) return false;
    var cached = crossLayerIndexes.get(layerId);
    if (cached && cached.index && cached.index.isFullyIndexed()) {
      return cached.index.hasEntry(entryId);
    }
    var rawWs = workspace && workspace.rows && workspace.rows.entries && workspace.rows.entries.get(entryId);
    if (rawWs && rawWs.layerId === layerId) return true;
    var list = appState.recordsByLayer[layerId];
    if (Array.isArray(list)) {
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].entryId === entryId) return true;
      }
    }
    var rawUnopened = unopened.get(layerId);
    if (Array.isArray(rawUnopened)) {
      for (var j = 0; j < rawUnopened.length; j++) {
        if (rawUnopened[j] && rawUnopened[j].entryId === entryId) return true;
      }
    }
    return false;
  }

  function jumpToSearchResult(layerId, entryId) {
    if (!layerId || !entryId || !isLayerAccessible(layerId)) return false;
    if (!appState.layers.some(function (l) { return l.layerId === layerId; })) return false;
    if (!entryExistsInLayer(layerId, entryId)) return false;
    cancelPendingCommandSearch();
    var modal = document.getElementById("modal-cmd");
    if (modal) modal.classList.remove("open");
    if (layerId !== appState.activeLayerId) selectLayer(layerId);
    if (appState.view !== "map") setView("map");
    selectEntry(entryId, { openDetail: true, fly: true, instant: Boolean(commandCover?.restore) });
    return true;
  }

  // Android IMEs can send several spellings in the same frame, including
  // the committed text. Keep live suggestions but scan only the latest one.
  function onCommandInput(ev) {
    const input = ev.target;
    if (!window.StarMapAndroidBridge || !ev.isComposing ||
        typeof requestAnimationFrame !== "function" || !isCmdModalOpen()) {
      renderCommandPalette(input.value);
      return;
    }
    if (pendingCmdComposition) return;
    cancelPendingCommandSearch();
    // Retire stale jump targets immediately, including any view-all controls.
    getCmdResultsEl()?.querySelector(".cmd-matches")?.replaceChildren();
    const pending = {};
    pending.ready = new Promise(resolve => { pending.resolve = resolve; });
    pendingCmdComposition = pending;
    cmdSearchRaf = requestAnimationFrame(function () {
      if (pendingCmdComposition !== pending) return;
      cmdSearchRaf = null;
      if (isCmdModalOpen()) renderCommandPalette(input.value);
      else cancelPendingCommandSearch();
    });
  }

  // Inert keeps the covered surfaces out of tab order and the accessibility
  // tree. Only restore surfaces that this sheet actually disabled.
  function syncCommandCover(mobile = lastKnownMobileViewport) {
    const modal = getCmdModalEl();
    if (!modal?.classList.contains("open") || !modal.classList.contains("android-search") || !mobile) {
      if (!commandCover) return;
      commandCover.observer.disconnect();
      for (const node of commandCover.nodes) {
        node.classList.remove("cmd-covered");
        node.inert = false;
      }
      commandCover = null;
      return;
    }
    if (commandCover || typeof MutationObserver !== "function") return;
    const nodes = [];
    if ("inert" in modal) {
      for (const node of document.body.children) {
        if (node.inert || !node.matches(
          "#starfield, #map, .top-floating, .bottom-dock, .dock-bottom-fade, " +
          "#map-tools, #left-rail, #map-display-bar, #map-readout, #global-app-rail, " +
          "#empty-onboarding, #detail-card, .page-overlay"
        )) continue;
        nodes.push(node);
        node.inert = true;
        node.classList.add("cmd-covered");
      }
    }
    const observer = new MutationObserver(function () {
      if (commandCover?.observer !== observer || isCmdModalOpen()) return;
      const restore = commandCover.restore;
      syncCommandCover();
      if (restore && map && appState.view === "map") restore();
    });
    observer.observe(modal, { attributes: true, attributeFilter: ["class"] });
    commandCover = { nodes, observer, restore: null };
  }

  function openCommandPalette(prefill) {
    var m = getCmdModalEl();
    var inp = getCmdInputEl();
    if (!m || !inp) return;
    if (typeof prefill === "string") inp.value = prefill;
    m.classList.toggle("android-search", Boolean(window.StarMapAndroidBridge));
    m.classList.add("open");
    // Use the tracked breakpoint here. Reading viewport dimensions just
    // after opening the sheet would force layout before the results arrive.
    if (window.StarMapAndroidBridge) syncCommandCover();
    // With an empty Android sheet, let focus/IME layout measure the input
    // without laying out eight shortcuts first. An immediate paste cancels
    // this frame and renders matches directly. Clear existing hits synchronously.
    if (window.StarMapAndroidBridge && !inp.value && !getCmdResultsEl()?.childNodes.length &&
        typeof requestAnimationFrame === "function") {
      cancelPendingCommandSearch();
      const token = cmdSearchSeq;
      cmdSearchRaf = requestAnimationFrame(function () {
        if (token !== cmdSearchSeq) return;
        cmdSearchRaf = null;
        if (m.classList.contains("open")) renderCommandPalette(inp.value || "");
      });
    } else {
      renderCommandPalette(inp.value || "");
    }
    var openedQuery = inp.value;
    setTimeout(function () {
      // Do not steal the caret or select a word typed during a slow open.
      if (!m.classList.contains("open") || inp.value !== openedQuery) return;
      if (typeof inp.focus === "function") inp.focus();
      if (typeof inp.select === "function") inp.select();
    }, 25);
  }

  function buildCmdQuickActionsHtml(isEn) {
    return (
      '<div class="cmd-section-lbl">' + escapeHtml(isEn ? "Quick Actions & Layout" : "快捷操作与桌面布局") + '</div>' +
      '<button class="cmd-row" type="button" data-cmd-act="new_record"><span>' + escapeHtml(isEn ? "New Place Record" : "新建地点记录") + '</span><span class="cmd-badge">Ctrl+N</span></button>' +
      '<button class="cmd-row" type="button" data-cmd-act="new_layer"><span>' + escapeHtml(isEn ? "Open 4-Tier Template Center" : "打开 4 级模板中心（图层/地点页/块/标注）") + '</span><span class="cmd-badge">' + escapeHtml(isEn ? "4-Tier" : "4 级模板") + '</span></button>' +
      '<button class="cmd-row" type="button" data-cmd-act="compare_layers"><span>' + escapeHtml(isEn ? "Dual-Layer / Two-Person Spatial Compare" : "双层 / 双人空间足迹对比") + '</span><span class="cmd-badge">' + escapeHtml(isEn ? "Compare" : "对比") + '</span></button>' +
      '<button class="cmd-row" type="button" data-cmd-act="share_local"><span>' + escapeHtml(isEn ? "Privacy-Clamped Share & Collaboration" : "隐私脱敏分享与协作") + '</span><span class="cmd-badge">' + escapeHtml(isEn ? "Privacy" : "脱敏") + '</span></button>' +
      '<button class="cmd-row" type="button" data-cmd-act="import_local"><span>' + escapeHtml(isEn ? "Local Batch Import (Photo EXIF / CSV / GeoJSON)" : "本地批量导入（照片 EXIF / CSV / GeoJSON）") + '</span><span class="cmd-badge">' + escapeHtml(isEn ? "Offline" : "离线") + '</span></button>' +
      '<button class="cmd-row" type="button" data-cmd-act="layer_settings"><span>' + escapeHtml(isEn ? "Layer Settings & Map Label Style" : "当前图层设置与地图标签样式") + '</span><span class="cmd-badge">' + escapeHtml(getActiveLayer().displayName || "") + '</span></button>' +
      '<button class="cmd-row" type="button" data-cmd-act="settings"><span>' + escapeHtml(isEn ? "Switch Desktop Layout (Option C / A / B) & Language" : "切换桌面布局（方案 C / A / B）与语言") + '</span><span class="cmd-badge">' + escapeHtml(appState.layoutMode) + '</span></button>' +
      '<button class="cmd-row" type="button" data-cmd-act="toggle_theme"><span>' + escapeHtml(isEn ? "Toggle Dark / Light Theme" : "切换深色星图 / 通透浅色主题") + '</span><span class="cmd-badge">' + escapeHtml(appState.theme) + '</span></button>'
    );
  }

  function sliceGroupHits(groups, offset, limit) {
    var out = [];
    if (!groups || !groups.length || limit <= 0) return out;
    var skip = Math.max(0, offset || 0);
    var remaining = limit;
    var globalIdx = 0;
    for (var g = 0; g < groups.length && remaining > 0; g++) {
      var grp = groups[g];
      var rows = grp.rows;
      var len = rows.length;
      if (skip >= len) {
        skip -= len;
        globalIdx += len;
        continue;
      }
      var start = skip;
      skip = 0;
      var take = Math.min(len - start, remaining);
      for (var i = 0; i < take; i++) {
        out.push({ layer: grp.layer, row: rows[start + i], isRaw: Boolean(grp.isRaw), index: globalIdx + start + i });
      }
      globalIdx += len;
      remaining -= take;
    }
    return out;
  }

  function searchInputPending(session) {
    return session.androidProgressive && window.navigator?.scheduling?.isInputPending?.();
  }

  function stepProgressiveLibrarySearch(session, softBudgetMs, hardBudgetMs, minFirstHits) {
    var tStart = performance.now();
    var infinite = softBudgetMs === Infinity;
    while (session.layerCursor < session.layers.length) {
      var layer = session.layers[session.layerCursor];
      if (!layer || !isLayerAccessible(layer.layerId)) {
        session.layerCursor++;
        session.currentLayerStarted = false;
        session.currentLayerGroup = null;
        session.currentScanner = null;
        continue;
      }
      var preSig = session.layerSigs ? session.layerSigs[session.layerCursor] : undefined;
      if (!session.currentLayerStarted) {
        session.currentLayerStarted = true;
        var warmEntry = getWarmIndexIfReady(layer.layerId, preSig);
        if (warmEntry) {
          var warmRows = warmEntry.index.query(session.trimmed, "all");
          if (warmRows.length) {
            session.groups.push({ layer: layer, rows: warmRows, isRaw: warmEntry.isRaw });
            session.totalHits += warmRows.length;
          }
          session.scannedRows += warmEntry.index.rows.length;
          session.layerCursor++;
          session.currentLayerStarted = false;
          session.currentLayerGroup = null;
          session.currentScanner = null;
          if (!infinite) {
            var warmElapsed = performance.now() - tStart;
            if ((warmElapsed >= softBudgetMs && session.totalHits >= minFirstHits) || warmElapsed >= hardBudgetMs) {
              break;
            }
          }
          continue;
        }
        var src = getSearchSourceForLayer(layer.layerId);
        var scanner = createLayerColdScanner(layer, src.rows, session.trimmed, "all", src.isRaw);
        session.currentScanner = scanner;
        session.currentLayerGroup = { layer: layer, rows: [], isRaw: src.isRaw };
        session.groups.push(session.currentLayerGroup);
      }

      var activeScanner = session.currentScanner;
      while (activeScanner && !activeScanner.done) {
        var beforeLen = session.currentLayerGroup.rows.length;
        var chunk = activeScanner.scanChunk(session.chunkRows || COLD_CHUNK_ROWS, session.currentLayerGroup.rows);
        var added = session.currentLayerGroup.rows.length - beforeLen;
        if (added > 0) session.totalHits += added;
        session.scannedRows += chunk.processed;
        if (chunk.done || chunk.processed === 0) break;
        if (!infinite) {
          var elapsed = performance.now() - tStart;
          if ((elapsed >= softBudgetMs && session.totalHits >= minFirstHits) || elapsed >= hardBudgetMs ||
              (elapsed >= ANDROID_FIRST_HIT_MS && searchInputPending(session))) {
            return false;
          }
        }
      }

      if (!activeScanner || activeScanner.done) {
        if (session.currentLayerGroup && session.currentLayerGroup.rows.length === 0) {
          session.groups.pop();
        }
        session.layerCursor++;
        session.currentLayerStarted = false;
        session.currentLayerGroup = null;
        session.currentScanner = null;
      }
      if (!infinite) {
        var afterLayerElapsed = performance.now() - tStart;
        if ((afterLayerElapsed >= softBudgetMs && session.totalHits >= minFirstHits) || afterLayerElapsed >= hardBudgetMs ||
            (afterLayerElapsed >= ANDROID_FIRST_HIT_MS && searchInputPending(session))) {
          break;
        }
      }
    }
    if (session.layerCursor >= session.layers.length) {
      session.done = true;
      return true;
    }
    return false;
  }

  var cmdFastChannel = null;
  function scheduleMacrotask(fn, preferFast) {
    if (preferFast && typeof MessageChannel === "function") {
      if (!cmdFastChannel) cmdFastChannel = new MessageChannel();
      cmdFastChannel.port1.onmessage = function () { fn(); };
      cmdFastChannel.port2.postMessage(null);
      return null;
    }
    return setTimeout(fn, 0);
  }

  function afterCommandPaint(session, resume) {
    // Leave the result frame free for layout and compositing, even when
    // the first rAF runs in the same frame as the input event.
    cmdSearchRaf = requestAnimationFrame(function () {
      cmdSearchRaf = requestAnimationFrame(function () {
        cmdSearchRaf = null;
        if (cmdSearchSession !== session || session.token !== cmdSearchSeq) return;
        cmdSearchTimer = setTimeout(resume, 0);
      });
    });
  }

  function scheduleCommandSearchTick(session) {
    if (cmdSearchTimer !== null) {
      clearTimeout(cmdSearchTimer);
      cmdSearchTimer = null;
    }
    if (cmdSearchRaf !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(cmdSearchRaf);
      cmdSearchRaf = null;
    }
    var runTick = function () {
      if (!cmdSearchSession || cmdSearchSession !== session) return;
      cmdSearchTimer = null;
      if (session.token !== cmdSearchSeq || session.epoch !== accessState.epoch || !isCmdModalOpen()) {
        resolveSessionWaiters(session);
        return;
      }
      if (computeAuthorizedLibrarySig(session.layers) !== session.policySig) {
        renderCommandPalette(session.query, { viewAll: session.viewAll, page: session.page });
        return;
      }
      var prevTotal = session.totalHits;
      var prevScanned = session.scannedRows;
      var hadFullPreview = !session.viewAll && prevTotal > CMD_PREVIEW_LIMIT;
      // Avoid an extra paint of the empty preview for rare/absent terms.
      // Once a result is visible, yield in small slices for typing and paging.
      var budget = session.totalHits === 0 ? COLD_FIRST_MAX_BUDGET_MS : COLD_VISIBLE_TICK_BUDGET_MS;
      if (session.androidProgressive && !prevTotal) {
        // A rare match can need several layers. Bound continuations too, so
        // a replacement input need not wait behind a desktop-sized slice.
        stepProgressiveLibrarySearch(session, ANDROID_FIRST_HIT_MS, ANDROID_EMPTY_SLICE_MS, 1);
      } else {
        stepProgressiveLibrarySearch(session, budget, budget, Infinity);
      }
      if (session.token !== cmdSearchSeq || session.epoch !== accessState.epoch || !isCmdModalOpen()) {
        resolveSessionWaiters(session);
        return;
      }
      if (session.done) {
        if (hadFullPreview) {
          var doneHost = getCmdResultsEl();
          if (doneHost) {
            var doneIsEn = appState.locale === "en";
            var donePages = Math.max(1, Math.ceil(session.totalHits / (session.pageSize || CMD_PAGE_SIZE)));
            doneHost.dataset.cmdTotal = String(session.totalHits);
            doneHost.dataset.cmdTotalPages = String(donePages);
            doneHost.dataset.cmdScanning = "0";
            var doneLbl = doneHost.querySelector(".cmd-section-lbl");
            if (doneLbl) {
              doneLbl.textContent = doneIsEn
                ? ("Cross-Layer Matches (" + session.totalHits + ")")
                : ("跨全部图层命中记录（" + session.totalHits + " 条）");
            }
            var doneHeadBtn = doneHost.querySelector(".cmd-view-all-btn[data-cmd-view-all]");
            if (doneHeadBtn) {
              doneHeadBtn.textContent = doneIsEn ? ("View all (" + session.totalHits + ")") : ("查看全部（" + session.totalHits + " 条）");
            }
            var doneFootBtn = doneHost.querySelector(".cmd-view-all-footer[data-cmd-view-all]");
            if (doneFootBtn) {
              doneFootBtn.textContent = doneIsEn ? ("View all " + session.totalHits + " matching records →") : ("查看全部 " + session.totalHits + " 条命中结果 →");
            }
          } else {
            paintCommandPaletteSession(session, true);
          }
        } else {
          paintCommandPaletteSession(session, true);
        }
        finishCommandSearchPhase1(session);
      } else {
        if (session.androidProgressive && !session.totalHits) {
          // Repainting a changing count on every empty slice can hold up
          // the next scan on a software renderer. Never delay actual hits or
          // the final empty state.
          var now = performance.now();
          if (now - session.progressAt < 100) {
            scheduleCommandSearchTick(session);
            return;
          }
          session.progressAt = now;
        }
        if (hadFullPreview || prevTotal === session.totalHits) {
          // Scans only append hits. Keep existing buttons (and keyboard focus)
          // intact when this slice only advances the progress indicator.
          var host = getCmdResultsEl();
          if (host) {
            host.dataset.cmdTotal = String(session.totalHits);
            var isEn = appState.locale === "en";
            var lbl = host.querySelector(".cmd-section-lbl");
            if (lbl) {
              lbl.textContent = isEn
                ? ("Cross-Layer Matches (" + session.totalHits + " so far · indexing " + formatIntCount(session.scannedRows) + " / " + formatIntCount(session.totalRows) + "…)")
                : ("跨全部图层命中记录（已命中 " + session.totalHits + " 条 · 索引中 " + formatIntCount(session.scannedRows) + " / " + formatIntCount(session.totalRows) + "…）");
            }
            if (hadFullPreview) {
              var headViewBtn = host.querySelector(".cmd-view-all-btn[data-cmd-view-all]");
              if (headViewBtn) {
                headViewBtn.textContent = isEn ? ("View all (" + session.totalHits + ")") : ("查看全部（" + session.totalHits + " 条）");
              }
              var footViewBtn = host.querySelector(".cmd-view-all-footer[data-cmd-view-all]");
              if (footViewBtn) {
                footViewBtn.textContent = isEn ? ("View all " + session.totalHits + " matching records →") : ("查看全部 " + session.totalHits + " 条命中结果 →");
              }
            }
          }
        } else if (session.totalHits !== prevTotal || session.scannedRows !== prevScanned) {
          paintCommandPaletteSession(session, true);
        }
        scheduleCommandSearchTick(session);
      }
    };
    // Give queued input a turn. A sparse hit in a large library can take
    // multiple slices. Bound priority work even on a long run of misses.
    if (session.totalHits === 0) {
      if (searchInputPending(session)) {
        cmdSearchTimer = setTimeout(runTick, 0);
      } else if (session.prioritySlices > 0 && window.scheduler?.postTask) {
        session.prioritySlices--;
        window.scheduler.postTask(runTick, { priority: "user-blocking" });
      } else {
        cmdSearchTimer = scheduleMacrotask(runTick, true);
      }
    } else if (session.androidProgressive && !session.previewYielded && typeof requestAnimationFrame === "function") {
      // No-hit queries still run immediately. Yield only on the first
      // actual hit so a slow continuation cannot hold up its presentation.
      session.previewYielded = true;
      afterCommandPaint(session, runTick);
    } else if (typeof requestAnimationFrame === "function") {
      cmdSearchRaf = requestAnimationFrame(function () {
        cmdSearchRaf = null;
        if (!cmdSearchSession || cmdSearchSession !== session || session.token !== cmdSearchSeq) return;
        cmdSearchTimer = setTimeout(runTick, 0);
      });
    } else {
      cmdSearchTimer = setTimeout(runTick, 0);
    }
  }

  function finishCommandSearchPhase1(session) {
    cmdLastCompleted = session;
    if (session.needsWarmHydration && isCmdModalOpen()) {
      session.warming = true;
      session.warmCursor = 0;
      scheduleCommandWarmTick(session, true);
    } else {
      resolveSessionWaiters(session);
    }
  }

  function scheduleCommandWarmTick(session, isFirst) {
    if (cmdSearchTimer !== null) {
      clearTimeout(cmdSearchTimer);
      cmdSearchTimer = null;
    }
    if (cmdSearchRaf !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(cmdSearchRaf);
      cmdSearchRaf = null;
    }
    var runWarm = function () {
      cmdSearchTimer = null;
      if (!cmdSearchSession || cmdSearchSession !== session ||
          session.token !== cmdSearchSeq || session.epoch !== accessState.epoch || !isCmdModalOpen()) {
        session.warming = false;
        resolveSessionWaiters(session);
        return;
      }
      if (computeAuthorizedLibrarySig(session.layers) !== session.policySig) {
        session.warming = false;
        resolveSessionWaiters(session);
        return;
      }
      var t0 = performance.now();
      while (session.warmCursor < session.layers.length) {
        var layer = session.layers[session.warmCursor];
        var preSig = session.layerSigs ? session.layerSigs[session.warmCursor] : undefined;
        if (!layer || !isLayerAccessible(layer.layerId)) {
          session.warmCursor++;
          continue;
        }
        var entry = getOrCreateLazySearchIndex(layer, preSig);
        if (!entry || !entry.index || entry.index.isFullyIndexed()) {
          session.warmCursor++;
          continue;
        }
        while (!entry.index.isFullyIndexed()) {
          var step = entry.index.appendRange(entry.index.indexedCount, 2048);
          if (step.done || step.processed === 0) break;
          if (performance.now() - t0 >= COLD_VISIBLE_TICK_BUDGET_MS) {
            scheduleCommandWarmTick(session, false);
            return;
          }
        }
        if (entry.index.isFullyIndexed()) session.warmCursor++;
        if (performance.now() - t0 >= COLD_VISIBLE_TICK_BUDGET_MS) {
          scheduleCommandWarmTick(session, false);
          return;
        }
      }
      session.warming = false;
      resolveSessionWaiters(session);
    };
    if (isFirst && typeof requestAnimationFrame === "function") {
      afterCommandPaint(session, runWarm);
    } else {
      cmdSearchTimer = setTimeout(runWarm, 0);
    }
  }

  const renderedShortcuts = new WeakMap();
  function replaceCommandRows(host, html, viewAll, isEn) {
    // Only the badge values and locale affect shortcuts. Never cache hits
    // or access decisions, and do not rebuild eight buttons per keystroke.
    let hits = host.querySelector(".cmd-matches");
    const previous = hits && renderedShortcuts.get(hits);
    const layerName = viewAll ? "" : getActiveLayer().displayName || "";
    if (!previous || previous.viewAll !== viewAll || previous.isEn !== isEn ||
        previous.layerName !== layerName || previous.layout !== appState.layoutMode ||
        previous.theme !== appState.theme) {
      hits = document.createElement("div");
      hits.className = "cmd-matches";
      renderedShortcuts.set(hits, { viewAll, isEn, layerName, layout: appState.layoutMode, theme: appState.theme });
      host.replaceChildren(hits);
      if (!viewAll) host.insertAdjacentHTML("beforeend", '<div class="cmd-shortcuts">' + buildCmdQuickActionsHtml(isEn) + '</div>');
    }
    hits.innerHTML = html;
  }

  function paintCommandPaletteSession(session, skipPolicyRecheck) {
    var host = getCmdResultsEl();
    if (!host || !session) return;
    ensureCmdResultsDelegation(host);
    if (session.token !== cmdSearchSeq || session.epoch !== accessState.epoch) return;
    if (!skipPolicyRecheck && computeAuthorizedLibrarySig(session.layers) !== session.policySig) {
      renderCommandPalette(session.query, { viewAll: session.viewAll, page: session.page });
      return;
    }
    var isEn = appState.locale === "en";
    var totalHits = session.totalHits;
    var viewAll = Boolean(session.viewAll && totalHits > CMD_PREVIEW_LIMIT);
    var pageSize = session.pageSize || CMD_PAGE_SIZE;
    var totalPages = Math.max(1, Math.ceil(totalHits / pageSize));
    var page = viewAll ? Math.min(Math.max(1, session.page || 1), totalPages) : 1;
    session.page = page;

    var startOffset = viewAll ? (page - 1) * pageSize : 0;
    var sliceLimit = viewAll ? pageSize : CMD_PREVIEW_LIMIT;
    var visibleItems = sliceGroupHits(session.groups, startOffset, sliceLimit);

    host.dataset.cmdQuery = session.trimmed;
    host.dataset.cmdTotal = String(totalHits);
    host.dataset.cmdExpanded = viewAll ? "1" : "0";
    host.dataset.cmdPage = String(page);
    host.dataset.cmdTotalPages = String(totalPages);
    host.dataset.cmdScanning = session.done ? "0" : "1";

    var rowsHtml = "";
    if (totalHits > 0 || !session.done) {
      var headText;
      if (session.done) {
        headText = isEn
          ? ("Cross-Layer Matches (" + totalHits + ")")
          : ("跨全部图层命中记录（" + totalHits + " 条）");
      } else {
        headText = isEn
          ? ("Cross-Layer Matches (" + totalHits + " so far · indexing " + formatIntCount(session.scannedRows) + " / " + formatIntCount(session.totalRows) + "…)")
          : ("跨全部图层命中记录（已命中 " + totalHits + " 条 · 索引中 " + formatIntCount(session.scannedRows) + " / " + formatIntCount(session.totalRows) + "…）");
      }
      var headAction = "";
      if (totalHits > CMD_PREVIEW_LIMIT) {
        headAction = viewAll
          ? '<button class="cmd-view-all-btn" type="button" data-cmd-collapse-all="1">' + escapeHtml(isEn ? "Collapse Preview" : "收起预览") + '</button>'
          : '<button class="cmd-view-all-btn" type="button" data-cmd-view-all="1">' + escapeHtml(isEn ? ("View all (" + totalHits + ")") : ("查看全部（" + totalHits + " 条）")) + '</button>';
      }
      rowsHtml += '<div class="cmd-section-head"><span class="cmd-section-lbl">' + escapeHtml(headText) + '</span>' + headAction + '</div>';

      for (var i = 0; i < visibleItems.length; i++) {
        var item = visibleItems[i];
        var layer = item.layer;
        var rec = toDisplayRecord(item.row, item.isRaw);
        var readable = getReadableFieldsForLayer(layer.layerId);
        var visibleTitle = getVisibleTitleForLayer(layer, rec, readable);
        var titleText = visibleTitle || (isEn ? "Untitled Place" : "未命名地点");
        var locText = getVisibleLocationForLayer(layer, rec, readable);
        var matchedList = resolveMatchedFields(layer, rec, session.foldedQuery, readable);
        var primary = matchedList[0] || null;
        var matchKey = primary ? primary.key : "";
        var matchLabel = primary ? primary.label : "";
        var matchSnippet = primary ? primary.snippet : "";
        var extraCount = matchedList.length > 1 ? (" +" + (matchedList.length - 1)) : "";
        var showLoc = Boolean(locText && (!primary || primary.key !== "f_city" || locText !== matchSnippet));
        rowsHtml +=
          '<button class="cmd-row cmd-hit-row" type="button"' +
            ' data-cmd-jump-layer="' + escapeHtml(layer.layerId) + '"' +
            ' data-cmd-jump-entry="' + escapeHtml(rec.entryId) + '"' +
            ' data-cmd-hit-index="' + String(item.index) + '"' +
            ' data-matched-field-key="' + escapeHtml(matchKey) + '"' +
            ' data-matched-field-label="' + escapeHtml(matchLabel) + '">' +
            '<span class="cmd-hit-content">' +
              '<span class="cmd-hit-top">' +
                '<strong class="cmd-row-title">' + escapeHtml(titleText) + '</strong>' +
                (showLoc ? ('<span class="cmd-row-loc">' + escapeHtml(locText) + '</span>') : '') +
              '</span>' +
              (primary
                ? ('<span class="cmd-row-match">' +
                    '<span class="cmd-match-label">' + escapeHtml((isEn ? "Matched · " : "命中字段：") + matchLabel + extraCount) + '</span>' +
                    '<span class="cmd-match-snippet">' + escapeHtml(matchSnippet) + '</span>' +
                  '</span>')
                : '') +
            '</span>' +
            '<span class="cmd-badge cmd-layer-badge">' + escapeHtml(layer.displayName || layer.layerId) + '</span>' +
          '</button>';
      }

      if (!viewAll && totalHits > CMD_PREVIEW_LIMIT) {
        rowsHtml +=
          '<button class="cmd-view-all-footer" type="button" data-cmd-view-all="1">' +
            escapeHtml(isEn ? ("View all " + totalHits + " matching records →") : ("查看全部 " + totalHits + " 条命中结果 →")) +
          '</button>';
      } else if (viewAll && totalHits > CMD_PREVIEW_LIMIT) {
        var rangeStart = startOffset + 1;
        var rangeEnd = Math.min(totalHits, startOffset + visibleItems.length);
        var pageInfoText = isEn
          ? ("Page " + page + " / " + totalPages + " · " + rangeStart + "–" + rangeEnd + " of " + totalHits)
          : ("第 " + page + " / " + totalPages + " 页 · 显示 " + rangeStart + "–" + rangeEnd + " / 共 " + totalHits + " 条");
        rowsHtml +=
          '<div class="cmd-pager" data-cmd-pager="1">' +
            (totalPages > 2 ? ('<button class="cmd-pager-btn" type="button" data-cmd-page-first="1"' + (page <= 1 ? ' disabled' : '') + '>' + escapeHtml(isEn ? "First" : "首页") + '</button>') : '') +
            '<button class="cmd-pager-btn" type="button" data-cmd-page-prev="1"' + (page <= 1 ? ' disabled' : '') + '>' + escapeHtml(isEn ? "Prev" : "上一页") + '</button>' +
            '<span class="cmd-pager-info" data-cmd-page-info="1">' + escapeHtml(pageInfoText) + '</span>' +
            '<button class="cmd-pager-btn" type="button" data-cmd-page-next="1"' + (page >= totalPages ? ' disabled' : '') + '>' + escapeHtml(isEn ? "Next" : "下一页") + '</button>' +
            (totalPages > 2 ? ('<button class="cmd-pager-btn" type="button" data-cmd-page-last="1"' + (page >= totalPages ? ' disabled' : '') + '>' + escapeHtml(isEn ? "Last" : "末页") + '</button>') : '') +
          '</div>';
      }
    } else {
      rowsHtml += '<div class="cmd-section-lbl">' + escapeHtml(isEn ? "No matching records across your library" : "全部图层中暂未命中匹配记录") + '</div>';
    }

    replaceCommandRows(host, rowsHtml, viewAll, isEn);
  }

  function renderCommandPalette(query, options) {
    var host = getCmdResultsEl();
    if (!host) return;
    ensureCmdResultsDelegation(host);
    var rawQuery = String(query == null ? "" : query);
    var trimmed = rawQuery.trim();
    cancelPendingCommandSearch();
    var isEn = appState.locale === "en";

    if (!trimmed) {
      host.dataset.cmdQuery = "";
      host.dataset.cmdTotal = "0";
      host.dataset.cmdExpanded = "0";
      host.dataset.cmdPage = "1";
      host.dataset.cmdTotalPages = "1";
      host.dataset.cmdScanning = "0";
      replaceCommandRows(host,
        '<div class="cmd-empty-hint" data-cmd-empty-query="1">' +
          escapeHtml(isEn
            ? "Type keywords to search titles, custom fields, aliases, or notes across authorized layers."
            : "输入关键词，跨全部已授权图层搜索地点名称、自定义字段、别名或手记。") +
        '</div>', false, isEn);
      return;
    }

    var accessibleLayers = appState.layers.filter(function (l) { return isLayerAccessible(l.layerId); });
    var totalRows = 0;
    var unindexedRows = 0;
    var layerSigs = new Array(accessibleLayers.length);
    var sigParts = ["ep:" + accessState.epoch, "loc:" + appState.locale, "n:" + accessibleLayers.length];
    for (var i = 0; i < accessibleLayers.length; i++) {
      var lid = accessibleLayers[i].layerId;
      var cnt = layerRecordCount(lid);
      totalRows += cnt;
      var sig = getLayerSearchSignature(accessibleLayers[i]);
      layerSigs[i] = sig;
      sigParts.push(sig);
      var cached = crossLayerIndexes.get(lid);
      if (!cached || cached.sig !== sig || !cached.index || !cached.index.isFullyIndexed()) {
        unindexedRows += cnt;
      }
    }

    var session = {
      token: cmdSearchSeq,
      epoch: accessState.epoch,
      policySig: sigParts.join("||"),
      layerSigs: layerSigs,
      query: rawQuery,
      trimmed: trimmed,
      foldedQuery: foldText(trimmed),
      layers: accessibleLayers,
      groups: [],
      totalHits: 0,
      scannedRows: 0,
      totalRows: totalRows,
      layerCursor: 0,
      currentLayerStarted: false,
      currentLayerGroup: null,
      currentScanner: null,
      viewAll: Boolean(options && options.viewAll),
      page: Math.max(1, Number(options && options.page) || 1),
      pageSize: CMD_PAGE_SIZE,
      done: false,
      needsWarmHydration: unindexedRows > COLD_SYNC_THRESHOLD,
      warming: false,
      warmCursor: 0,
      waitResolvers: []
    };
    cmdSearchSession = session;

    // Strictly same-epoch, same-policy prefix narrowing within an active session
    var prevDone = cmdLastCompleted;
    if (prevDone && prevDone.done && prevDone.epoch === session.epoch &&
        prevDone.policySig === session.policySig && prevDone.totalRows === session.totalRows &&
        prevDone.foldedQuery && session.foldedQuery.indexOf(prevDone.foldedQuery) !== -1 &&
        prevDone.totalHits <= 4096) {
      if (session.foldedQuery === prevDone.foldedQuery) {
        session.groups = prevDone.groups;
        session.totalHits = prevDone.totalHits;
      } else {
        for (var pg = 0; pg < prevDone.groups.length; pg++) {
          var prevGrp = prevDone.groups[pg];
          var narrowed = [];
          var narrowScanner = createLayerColdScanner(prevGrp.layer, prevGrp.rows, session.trimmed, "all", prevGrp.isRaw);
          narrowScanner.scanChunk(Infinity, narrowed);
          if (narrowed.length) {
            session.groups.push({ layer: prevGrp.layer, rows: narrowed, isRaw: prevGrp.isRaw });
            session.totalHits += narrowed.length;
          }
        }
      }
      session.scannedRows = totalRows;
      session.layerCursor = accessibleLayers.length;
      session.done = true;
    } else if (window.StarMapAndroidBridge && unindexedRows > ANDROID_SEARCH_CHUNK && isCmdModalOpen()) {
      session.androidProgressive = true;
      session.prioritySlices = unindexedRows > COLD_SYNC_THRESHOLD ? 2 : 1;
      // The desktop sync cutoff also excludes mid-sized libraries from
      // post-paint indexing. Warm these too, or every new term scans again.
      session.needsWarmHydration = true;
      session.chunkRows = ANDROID_SEARCH_CHUNK;
      session.progressAt = performance.now();
      stepProgressiveLibrarySearch(session, ANDROID_FIRST_HIT_MS, ANDROID_EMPTY_SLICE_MS, 1);
    } else if (unindexedRows <= COLD_SYNC_THRESHOLD) {
      stepProgressiveLibrarySearch(session, Infinity, Infinity, Infinity);
    } else {
      stepProgressiveLibrarySearch(session, COLD_FIRST_BATCH_BUDGET_MS, COLD_FIRST_MAX_BUDGET_MS, CMD_PREVIEW_LIMIT);
    }

    paintCommandPaletteSession(session, true);
    if (!session.done && isCmdModalOpen()) {
      scheduleCommandSearchTick(session);
    } else if (session.done) {
      finishCommandSearchPhase1(session);
    } else {
      resolveSessionWaiters(session);
    }
  }

  function setCommandPaletteViewAll(enabled) {
    if (!cmdSearchSession) return false;
    cmdSearchSession.viewAll = Boolean(enabled);
    cmdSearchSession.page = 1;
    paintCommandPaletteSession(cmdSearchSession);
    return true;
  }

  function setCommandPalettePage(pageNum) {
    if (!cmdSearchSession) return false;
    var pageSize = cmdSearchSession.pageSize || CMD_PAGE_SIZE;
    var totalPages = Math.max(1, Math.ceil((cmdSearchSession.totalHits || 0) / pageSize));
    var target = Math.min(Math.max(1, Math.floor(Number(pageNum) || 1)), totalPages);
    cmdSearchSession.viewAll = true;
    cmdSearchSession.page = target;
    paintCommandPaletteSession(cmdSearchSession);
    return true;
  }

  function getCommandPaletteState() {
    if (!cmdSearchSession) {
      return {
        open: isCmdModalOpen(),
        query: (el("cmd-input") && el("cmd-input").value) || "",
        totalHits: 0,
        viewAll: false,
        page: 1,
        pageSize: CMD_PAGE_SIZE,
        totalPages: 1,
        scanning: Boolean(pendingCmdComposition),
        scannedRows: 0,
        totalRows: 0
      };
    }
    var pageSize = cmdSearchSession.pageSize || CMD_PAGE_SIZE;
    var totalPages = Math.max(1, Math.ceil((cmdSearchSession.totalHits || 0) / pageSize));
    return {
      open: isCmdModalOpen(),
      query: cmdSearchSession.trimmed,
      totalHits: cmdSearchSession.totalHits,
      viewAll: Boolean(cmdSearchSession.viewAll && cmdSearchSession.totalHits > CMD_PREVIEW_LIMIT),
      page: cmdSearchSession.page,
      pageSize: pageSize,
      totalPages: totalPages,
      scanning: !cmdSearchSession.done,
      scannedRows: cmdSearchSession.scannedRows,
      totalRows: cmdSearchSession.totalRows
    };
  }

  function whenCommandSearchIdle() {
    if (pendingCmdComposition) return pendingCmdComposition.ready.then(whenCommandSearchIdle);
    if (!cmdSearchSession || (cmdSearchSession.done && !cmdSearchSession.warming)) {
      return Promise.resolve(getCommandPaletteState());
    }
    var session = cmdSearchSession;
    return new Promise(function (resolve) {
      session.waitResolvers.push(function () { resolve(getCommandPaletteState()); });
    });
  }

  function isShareLandingRoute() {
    var pathname = (typeof window !== "undefined" && window.location && typeof window.location.pathname === "string")
      ? window.location.pathname
      : "";
    return /^\/s\/[^/?#]+/.test(pathname);
  }

  function syncTopChromeOffset() {
    var root = document.documentElement;
    var header = document.querySelector(".top-floating");
    if (!root || !root.style || !header || typeof header.getBoundingClientRect !== "function") return;
    var rect = header.getBoundingClientRect();
    var isMobile = isMobileViewport();
    var baseOffset = isMobile ? 54 : 56;
    if (rect && rect.height > 0 && rect.bottom > 0 && rect.bottom + 8 > baseOffset) {
      var offsetVal = Math.ceil(rect.bottom + 8) + "px";
      if (typeof root.style.setProperty === "function") root.style.setProperty("--top-chrome-bottom", offsetVal);
      else root.style["--top-chrome-bottom"] = offsetVal;
    } else if (typeof root.style.removeProperty === "function") {
      root.style.removeProperty("--top-chrome-bottom");
    } else {
      root.style["--top-chrome-bottom"] = "";
    }
  }

  function syncMobileMenuUi() {
    var menuBtn = document.getElementById("btn-mobile-map-menu");
    if (menuBtn) {
      menuBtn.setAttribute("aria-expanded", String(Boolean(appState.mobileMenuOpen)));
    }
    var backBtn = document.getElementById("btn-mobile-nav-back");
    if (backBtn) {
      backBtn.hidden = appState.view === "map";
      if (appState.view === "place_full") {
        backBtn.textContent = tr("btnBackReturn", "← 返回");
      } else {
        backBtn.textContent = tr("mobNavBack", "← 返回地图");
      }
    }
    var themeBtn = document.getElementById("btn-mobile-nav-theme");
    if (themeBtn) {
      themeBtn.textContent = appState.locale === "en"
        ? (appState.theme === "light" ? "Theme: Light → Dark" : "Theme: Dark → Light")
        : (appState.theme === "light" ? "主题：浅色（切至深色）" : "主题：深色（切至浅色）");
    }
  }

  function syncWorkspaceChrome() {
    var isMap = appState.view === "map";
    var isPlaza = appState.view === "plaza";
    document.body.classList.toggle("view-plaza", isPlaza);
    var rail = document.getElementById("left-rail");
    var keepRailInWorkspace = !isMobileViewport() && (appState.layoutMode === "hybrid" || appState.layoutMode === "docked");
    var showMobileDrawer = isMobileViewport() && appState.railOpen;
    if (rail) {
      rail.style.display = (showMobileDrawer || (!isPlaza && (isMap || keepRailInWorkspace))) ? "flex" : "none";
    }
    document.querySelectorAll("#top-view-tabs [data-view]").forEach(function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-view") === appState.view);
    });
    document.querySelectorAll("[data-global-nav]").forEach(function (btn) {
      var nav = btn.getAttribute("data-global-nav");
      btn.classList.toggle("active", nav === "plaza" ? isPlaza : !isPlaza);
    });
    var activeLayer = getActiveLayer();
    var lbl = document.getElementById("active-layer-label");
    var dot = document.getElementById("active-layer-dot");
    if (lbl) lbl.textContent = activeLayer && activeLayer.layerId ? (activeLayer.displayName || "我的地图") : "";
    if (dot && activeLayer) {
      var idx = Math.max(0, appState.layers.findIndex(function (l) { return l.layerId === activeLayer.layerId; }));
      dot.style.background = activeLayer.color || LAYER_COLORS[idx % LAYER_COLORS.length];
    }
    syncMobileMenuUi();
    syncTopChromeOffset();
    var onb = document.getElementById("empty-onboarding");
    if (onb) {
      var wasOnbVisible = onb.classList.contains("visible");
      var totalEntries = 0;
      appState.layers.forEach(function (l) { totalEntries += layerRecordCount(l.layerId); });
      var nextOnbVisible = isMap && totalEntries === 0 && !appState.onboardingDismissed && !isShareLandingRoute();
      onb.classList.toggle("visible", nextOnbVisible);
      var pending = document.getElementById("map-engine-pending");
      if (pending) pending.hidden = !mapEnginePending || !isMap || nextOnbVisible || isShareLandingRoute();
      var fallback = document.getElementById("map-unavailable");
      if (fallback) fallback.hidden = !isMap || nextOnbVisible || isShareLandingRoute() ||
        !document.body.classList.contains("map-unavailable");
      if (wasOnbVisible && !nextOnbVisible && isNodeInside(onb, document.activeElement) && !getTopmostImportDialog()) {
        restoreFocusAfterDialogClose(null, null);
      }
    }
  }

  function formatTagLabel(raw) {
    if (!raw) return "";
    var key = String(raw).trim().toLowerCase();
    return TAG_LABEL_MAP[key] || String(raw).trim();
  }

  function normalizeMaterialKey(input, previousRaw) {
    var trimmed = String(input == null ? "" : input).trim();
    if (!trimmed) return "";
    if (previousRaw && formatTagLabel(previousRaw) === trimmed) {
      return String(previousRaw).trim();
    }
    if (Object.prototype.hasOwnProperty.call(TAG_REVERSE_MAP, trimmed)) {
      return TAG_REVERSE_MAP[trimmed];
    }
    var lower = trimmed.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(TAG_LABEL_MAP, lower)) {
      return lower;
    }
    return trimmed;
  }

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function statusMeta(record) {
    if (!isPlaced(record)) {
      return { key: "unplaced", label: tr("stUnplaced", "待定位"), cls: "status-unplaced", color: "#fb7185" };
    }
    var st = String(record.status || "").toLowerCase();
    if (st === "visited" || st === "reviewed") {
      return { key: "visited", label: tr("stDocumented", "已记录"), cls: "status-visited", color: "#34d399" };
    }
    if (st === "revisit") {
      return { key: "visited", label: tr("stPriority", "重点关注"), cls: "status-visited", color: "#38bdf8" };
    }
    return { key: "wishlist", label: tr("stFollowup", "待跟进"), cls: "status-wishlist", color: "#fbbf24" };
  }

  function isPlaced(record) {
    return record && typeof record.lat === "number" && typeof record.lon === "number" &&
      !isNaN(record.lat) && !isNaN(record.lon);
  }

  function isFavorite(entryId) {
    return Boolean(entryId && localFavs[entryId]);
  }

  function isLayerAccessible(layerId) {
    if (!layerId) return false;
    if (accessState.revokedLayerIds.has(layerId)) return false;
    if (accessState.authorizedLayerIds && !accessState.authorizedLayerIds.has(layerId)) return false;
    return true;
  }

  function getReadableFieldsForLayer(layerId) {
    if (!layerId) return null;
    return accessState.readableFieldsByLayer.get(layerId) || null;
  }

  function isFieldVisibleOnLayer(layerDef, field) {
    if (!field || !field.key) return false;
    const readable = getReadableFieldsForLayer(layerDef && layerDef.layerId);
    if (model && typeof model.isFieldVisible === "function") {
      return model.isFieldVisible(field, readable);
    }
    return !field.hidden && (!readable || readable.has(field.key));
  }

  function isFieldSearchableOnLayer(layerDef, field) {
    if (!field || !field.key) return false;
    const readable = getReadableFieldsForLayer(layerDef && layerDef.layerId);
    if (model && typeof model.isFieldSearchable === "function") {
      return model.isFieldSearchable(field, readable);
    }
    return isFieldVisibleOnLayer(layerDef, field) && field.searchable !== false;
  }

  function clearAllIndexes() {
    resetTextSummaries();
    cmdLastCompleted = null;
    cancelPendingCommandSearch();
    cancelPendingRailSearch();
    if (index && typeof index.clear === "function") index.clear();
    if (preparedIndex && typeof preparedIndex.clear === "function") preparedIndex.clear();
    index = null;
    preparedIndex = null;
    crossLayerIndexes.forEach(function (cached) {
      if (cached && cached.index && typeof cached.index.clear === "function") cached.index.clear();
    });
    crossLayerIndexes.clear();
  }

  // Delay presentation objects for unopened layers. Only this layer pays
  // for display defaults and labels. The durable map stays canonical.
  let unopened = new Map();
  let textSummaries = new WeakMap();
  let summaryIdle = null;
  function resetTextSummaries() {
    textSummaries = new WeakMap();
    if (summaryIdle !== null && typeof cancelIdleCallback === "function") cancelIdleCallback(summaryIdle);
    summaryIdle = null;
  }

  // Only unopened raw buckets are eligible. Never wait for a summary to search.
  function prepareTextSummaries() {
    if (typeof requestIdleCallback !== "function" || !unopened.size) return;
    const current = textSummaries;
    let layer = 0, writer = null, rows = null;
    function run(deadline) {
      if (current !== textSummaries) return;
      summaryIdle = null;
      if (cmdSearchSession || railCrossSession) return;
      const stop = performance.now() + (deadline ? 8 : 12);
      while (layer < appState.layers.length && performance.now() < stop) {
        if (deadline && deadline.timeRemaining() < 2) break;
        const def = appState.layers[layer];
        if (!writer) {
          rows = unopened.get(def.layerId);
          if (!rows || rows.length < 4096 || !isLayerAccessible(def.layerId)) { layer++; continue; }
          writer = model.createTextSummary(def, rows, getReadableFieldsForLayer(def.layerId));
          if (!writer) { layer++; continue; }
          current.set(rows, { bits: writer.bits, signature: getLayerSearchSignature(def) });
        }
        if (rows !== unopened.get(def.layerId) || writer.append()) {
          writer = null;
          layer++;
        }
      }
      if (layer < appState.layers.length) summaryIdle = requestIdleCallback(run);
    }
    // Bound initial work on large, text-only loads. Smaller or media-heavy
    // libraries leave the whole task for idle time.
    if (workspace.rows.entries.size >= 65536 && !photoExpectedOriginals.length &&
        !photoMediaRecoveryItems.length && !activeSessionPhotoFiles.size && !Object.keys(localPhotos).length) run();
    else summaryIdle = requestIdleCallback(run);
  }

  function layerRecordCount(layerId) {
    if (!isLayerAccessible(layerId)) return 0;
    const raw = unopened.get(layerId);
    if (raw) return raw.length;
    const list = appState.recordsByLayer[layerId];
    return list ? list.length : 0;
  }
  function getSearchSourceForLayer(layerId) {
    if (!isLayerAccessible(layerId)) return { rows: [], isRaw: false };
    const raw = unopened.get(layerId);
    if (raw) return { rows: raw, isRaw: true };
    return { rows: appState.recordsByLayer[layerId] || [], isRaw: false };
  }
  function toDisplayRecord(row, isRaw) {
    if (!row) return row;
    return isRaw ? model.display(row) : row;
  }
  function getWarmIndexIfReady(layerId, preSig) {
    if (!isLayerAccessible(layerId)) return null;
    const cached = crossLayerIndexes.get(layerId);
    if (!cached || !cached.index || !cached.index.isFullyIndexed()) return null;
    const src = getSearchSourceForLayer(layerId);
    if (cached.rows !== src.rows) return null;
    const layerDef = appState.layers.find(l => l.layerId === layerId);
    if (!layerDef) return null;
    const sig = typeof preSig === "string" ? preSig : getLayerSearchSignature(layerDef);
    if (cached.sig !== sig) return null;
    return { index: cached.index, isRaw: Boolean(cached.isRaw) };
  }
  function getOrCreateLazySearchIndex(layerDef, preSig) {
    if (!layerDef || !isLayerAccessible(layerDef.layerId)) return null;
    const src = getSearchSourceForLayer(layerDef.layerId);
    const sig = typeof preSig === "string" ? preSig : getLayerSearchSignature(layerDef);
    const cached = crossLayerIndexes.get(layerDef.layerId);
    if (cached && cached.rows === src.rows && cached.sig === sig && cached.index) {
      return cached;
    }
    if (cached && cached.index && typeof cached.index.clear === "function") {
      cached.index.clear();
    }
    const readable = getReadableFieldsForLayer(layerDef.layerId);
    const describer = createLayerDescriber(layerDef, readable, src.isRaw);
    const nextIdx = new model.LayerIndex(layerDef, src.rows, describer, displayedSearchValue, {
      readableFields: readable,
      lazy: true,
      fastNonRelation: true
    });
    const entry = { index: nextIdx, rows: src.rows, sig: sig, isRaw: src.isRaw };
    crossLayerIndexes.set(layerDef.layerId, entry);
    if (layerDef.layerId === appState.activeLayerId) index = nextIdx;
    return entry;
  }
  function createLayerColdScanner(layerDef, rows, query, filter, isRaw) {
    const readable = getReadableFieldsForLayer(layerDef && layerDef.layerId);
    const hint = isRaw && textSummaries.get(rows);
    return model.createColdScanner(layerDef, rows, query, {
      summary: hint && hint.signature === getLayerSearchSignature(layerDef) ? hint.bits : null,
      isRaw: Boolean(isRaw),
      filter: filter || "all",
      readableFields: readable,
      statusLabels: {
        unplaced: tr("stUnplaced", "待定位"),
        visited: tr("stDocumented", "已记录"),
        revisit: tr("stPriority", "重点关注"),
        wishlist: tr("stFollowup", "待跟进")
      },
      tagMap: TAG_LABEL_MAP,
      resolveRelation: displayedSearchValue,
      canSearchRelation: function (f) { return mayUseLinkedTitle(f, true); },
      storiesByTitle: storiesByTitle,
      coordinateText: coordinateText
    });
  }
  function recordsFor(layerId) {
    if (!isLayerAccessible(layerId)) return [];
    const raw=unopened.get(layerId);
    if (raw) {
      const disp = raw.map(model.display);
      appState.recordsByLayer[layerId]=disp;
      unopened.delete(layerId);
      const cached = crossLayerIndexes.get(layerId);
      if (cached && cached.rows === raw && cached.index) {
        const layerDef = appState.layers.find(l => l.layerId === layerId);
        const nextDescriber = layerDef ? createLayerDescriber(layerDef, getReadableFieldsForLayer(layerId), false) : null;
        if (typeof cached.index.rebindRows === "function" && cached.index.rebindRows(disp, nextDescriber)) {
          cached.rows = disp;
          cached.isRaw = false;
        } else {
          if (typeof cached.index.clear === "function") cached.index.clear();
          crossLayerIndexes.delete(layerId);
          if (layerId === appState.activeLayerId) index = null;
        }
      }
    }
    return appState.recordsByLayer[layerId] || [];
  }
  function getActiveRecords() { return recordsFor(appState.activeLayerId); }

  function getActiveLayer() {
    if (isLayerAccessible(appState.activeLayerId)) {
      for (var i = 0; i < appState.layers.length; i++) {
        if (appState.layers[i].layerId === appState.activeLayerId) return appState.layers[i];
      }
    }
    for (var j = 0; j < appState.layers.length; j++) {
      if (isLayerAccessible(appState.layers[j].layerId)) return appState.layers[j];
    }
    return { layerId: "", displayName: "", color: "#38bdf8", fields: [] };
  }

  let index = null, preparedIndex = null;
  const selectedRows = new Set();
  let pendingBatch = null;
  const el = id => document.getElementById(id);
  // Labels and coordinate components repeat frequently within a layer. Keep
  // these small even on an import containing a unique location for every row.
  const storiesByTitle=new Map(Object.entries(STORY_ENRICHMENT));
  const coordinates=new Map();
  function coordinateText(n) {
    let text=coordinates.get(n);
    if (text===undefined) {
      text=n.toFixed(2);
      if (coordinates.size===2048) coordinates.clear();
      coordinates.set(n,text);
    }
    return text;
  }
  function foldText(str) {
    if (model && typeof model.foldSearchText === "function") return model.foldSearchText(str);
    return String(str == null ? "" : str).normalize("NFKC").toLowerCase();
  }
  function createLayerDescriber(layerDef, readableFields, isRaw) {
    const l = layerDef || { fields: [] };
    const readable = readableFields !== undefined ? readableFields : getReadableFieldsForLayer(l.layerId);
    const canSearch = key => model && typeof model.isBuiltinKeySearchable === "function"
      ? model.isBuiltinKeySearchable(l, key, readable)
      : true;
    const sTitle = canSearch("f_title");
    const sMaterial = canSearch("f_material");
    const sStatus = canSearch("f_status");
    const sCity = canSearch("f_city");
    const sNote = canSearch("f_note");
    const sYear = canSearch("f_year");
    const sDate = canSearch("f_date");
    const lblUnplaced = tr("stUnplaced", "待定位");
    const lblDoc = tr("stDocumented", "已记录");
    const lblPriority = tr("stPriority", "重点关注");
    const lblFollowup = tr("stFollowup", "待跟进");
    const hasStories = storiesByTitle.size > 0;
    const rawMode = Boolean(isRaw);
    const out = { state: "unplaced", text: "" };
    return function describeForLayer(row) {
      const v = rawMode ? ((row && row.values) || {}) : null;
      const p = rawMode ? v.f_point : null;
      const lat = rawMode ? (p ? p.lat : null) : (row && row.lat);
      const lon = rawMode ? (p ? p.lon : null) : (row && row.lon);
      const placed = typeof lat === "number" && typeof lon === "number" && !isNaN(lat) && !isNaN(lon);
      const stRaw = rawMode ? (v.f_status || "visited") : (row && row.status);
      let state, stLabel;
      if (!placed) {
        state = "unplaced";
        stLabel = lblUnplaced;
      } else {
        if (stRaw === "visited" || stRaw === "reviewed") {
          state = "visited";
          stLabel = lblDoc;
        } else if (stRaw === "revisit") {
          state = "visited";
          stLabel = lblPriority;
        } else if (typeof stRaw === "string" && (stRaw.toLowerCase() === "visited" || stRaw.toLowerCase() === "reviewed")) {
          state = "visited";
          stLabel = lblDoc;
        } else if (typeof stRaw === "string" && stRaw.toLowerCase() === "revisit") {
          state = "visited";
          stLabel = lblPriority;
        } else {
          state = "wishlist";
          stLabel = lblFollowup;
        }
      }
      const titleVal = rawMode ? (v.f_title ?? "") : (row && row.title);
      let text = "";
      if (sTitle && titleVal) text = titleVal;
      if (sMaterial) {
        const rawMat = rawMode ? (v.f_material ?? "") : (row && row.material);
        if (rawMat) {
          const tag = TAG_LABEL_MAP[rawMat] || formatTagLabel(rawMat);
          text = text ? (text + "\n" + rawMat) : rawMat;
          if (tag && tag !== rawMat) text += "\n" + tag;
        }
      }
      if (sStatus) {
        const stVal = stRaw || "";
        text = text ? (text + "\n" + stVal + "\n" + stLabel) : (stVal + "\n" + stLabel);
      }
      if (sCity) {
        let cityText = rawMode ? (v.f_city ?? "") : ((row && row.city) || "");
        if (!cityText && hasStories) cityText = storiesByTitle.get(titleVal)?.city || "";
        if (!cityText) cityText = placed ? (coordinateText(lat) + "°N, " + coordinateText(lon) + "°E") : "尚未定位";
        if (cityText) text = text ? (text + "\n" + cityText) : cityText;
      }
      if (sNote) {
        const noteVal = rawMode ? v.f_note : (row && row.note);
        if (noteVal != null && noteVal !== "") {
          const noteText = typeof noteVal === "string" ? noteVal : String(noteVal);
          text = text ? (text + "\n" + noteText) : noteText;
        }
      }
      if (sYear) {
        const yearVal = rawMode ? v.f_year : (row && row.year);
        if (yearVal != null && yearVal !== "") {
          text = text ? (text + "\n" + yearVal) : String(yearVal);
        }
      }
      if (sDate) {
        const dateVal = rawMode ? v.f_date : (row && row.values && row.values.f_date);
        if (dateVal) {
          text = text ? (text + "\n" + dateVal) : String(dateVal);
        }
      }
      out.state = state;
      out.text = text;
      return out;
    };
  }
  function describeRecord(row, layerDef, readableFields) {
    const l = layerDef || appState.layers.find(x => x.layerId === row.layerId) || getActiveLayer();
    return createLayerDescriber(l, readableFields)(row);
  }

  function mayUseLinkedTitle(field, forSearch) {
    const id = field.targetLayerId;
    if (!id || !isLayerAccessible(id)) return false;
    const layer = appState.layers.find(l => l.layerId === id);
    if (!layer) return false;
    const readable = getReadableFieldsForLayer(id);
    return forSearch ? model.isBuiltinKeySearchable(layer, "f_title", readable)
                     : model.isBuiltinKeyVisible(layer, "f_title", readable);
  }

  function resolveRelationTargetTitle(targetLayerId, entryId, forSearch) {
    if (!entryId || !mayUseLinkedTitle({ targetLayerId }, forSearch)) {
      return forSearch ? "" : "关联记录不可用";
    }
    var linked = null;
    var cachedTarget = crossLayerIndexes.get(targetLayerId);
    if (cachedTarget && cachedTarget.index && cachedTarget.index._byId) {
      var hit = cachedTarget.index._byId.get(entryId);
      if (hit && hit.row) linked = hit.row;
    }
    if (!linked && workspace && workspace.rows && workspace.rows.entries) {
      linked = workspace.rows.entries.get(entryId) || null;
    }
    if (!linked || linked.layerId !== targetLayerId) {
      return forSearch ? "" : "关联记录不可用";
    }
    var rawTitle = linked.values ? linked.values.f_title : linked.title;
    return rawTitle || (forSearch ? "" : "未命名记录");
  }

  function displayedValue(field, value, optionLabels) {
    if (value == null) return "";
    if ((field.type === "relation" || field.type === "bidirectional_relation") && field.targetLayerId) {
      const resolveOne = id => resolveRelationTargetTitle(field.targetLayerId, id, false);
      if (Array.isArray(value)) return value.map(resolveOne).join(", ");
      return resolveOne(value);
    }
    if (typeof value === "boolean") return value ? "是" : "否";
    if (optionLabels) {
      if (Array.isArray(value)) {
        const parts = [];
        for (let i = 0; i < value.length; i++) {
          const item = value[i];
          if (item == null) continue;
          const mapped = optionLabels.get(String(item));
          parts.push(mapped !== undefined ? mapped : String(item));
        }
        return parts.join(", ");
      }
      const mapped = optionLabels.get(String(value));
      if (mapped !== undefined) return mapped;
    }
    if (Array.isArray(value)) {
      return value.map(v => model.valueLabel(field, v)).filter(Boolean).join(", ");
    }
    return model.valueLabel(field, value);
  }

  function displayedSearchValue(field, value, optionLabels) {
    if (value == null) return "";
    if ((field.type === "relation" || field.type === "bidirectional_relation") && field.targetLayerId) {
      const resolveOne = id => resolveRelationTargetTitle(field.targetLayerId, id, true);
      if (Array.isArray(value)) return value.map(resolveOne).filter(Boolean).join(", ");
      return resolveOne(value);
    }
    return displayedValue(field, value, optionLabels);
  }

  function getLayerSearchSignature(layerDef) {
    const readable = getReadableFieldsForLayer(layerDef && layerDef.layerId);
    const baseSig = model && typeof model.searchPolicySignature === "function"
      ? model.searchPolicySignature(layerDef, readable)
      : String(layerDef?.layerId || "");
    const relFields = (layerDef?.fields || []).filter(f => f && (f.type === "relation" || f.type === "bidirectional_relation"));
    let relSuffix = "";
    if (relFields.length) {
      const targetParts = [];
      for (let i = 0; i < relFields.length; i++) {
        const tId = relFields[i].targetLayerId || "";
        const tAcc = tId && isLayerAccessible(tId) ? 1 : 0;
        const tDef = tAcc ? appState.layers.find(l => l.layerId === tId) : null;
        const tRead = tAcc ? getReadableFieldsForLayer(tId) : null;
        const tVis = (tAcc && tDef && model.isBuiltinKeyVisible(tDef, "f_title", tRead)) ? 1 : 0;
        const tSearch = (tAcc && tDef && model.isBuiltinKeySearchable(tDef, "f_title", tRead)) ? 1 : 0;
        targetParts.push(tId + ":" + tAcc + ":" + tVis + ":" + tSearch + ":" + (tDef ? (tDef.definitionRevision || 0) : 0));
      }
      relSuffix = "|v:" + (workspace?.version || 0) + "|rel:" + relationDataEpoch + "|rt:" + targetParts.join(";");
    }
    return baseSig + "|ep:" + accessState.epoch + "|loc:" + appState.locale + relSuffix;
  }

  function computeAuthorizedLibrarySig(layersList) {
    var list = layersList || appState.layers.filter(function (l) { return isLayerAccessible(l.layerId); });
    var parts = ["ep:" + accessState.epoch, "loc:" + appState.locale, "n:" + list.length];
    for (var i = 0; i < list.length; i++) {
      parts.push(getLayerSearchSignature(list[i]));
    }
    return parts.join("||");
  }

  function getFieldDisplayLabel(layerDef, fieldKey, fieldObj) {
    var f = fieldObj || (layerDef && layerDef.fields ? layerDef.fields.find(function (x) { return x && x.key === fieldKey; }) : null);
    var isEn = appState.locale === "en";
    if (f && f.label) {
      if (typeof f.label === "string" && f.label.trim()) return f.label.trim();
      if (typeof f.label === "object") {
        var chosen = isEn ? (f.label.en || f.label["zh-Hans"]) : (f.label["zh-Hans"] || f.label.en);
        if (chosen) return chosen;
        var vals = Object.values(f.label);
        if (vals.length && vals[0]) return String(vals[0]);
      }
    }
    var builtinsZh = { f_title: "名称", f_material: "标签", f_year: "年份", f_status: "状态", f_note: "笔记", f_city: "城市", f_date: "日期", f_point: "坐标" };
    var builtinsEn = { f_title: "Title", f_material: "Tag", f_year: "Year", f_status: "Status", f_note: "Note", f_city: "City", f_date: "Date", f_point: "Coordinates" };
    return (isEn ? builtinsEn[fieldKey] : builtinsZh[fieldKey]) || fieldKey;
  }

  function getVisibleTitleForLayer(layerDef, row, readableFields) {
    if (!row) return "";
    var readable = readableFields !== undefined ? readableFields : getReadableFieldsForLayer(layerDef && layerDef.layerId);
    var visible = model && typeof model.isBuiltinKeyVisible === "function"
      ? model.isBuiltinKeyVisible(layerDef, "f_title", readable)
      : ((!layerDef || !(layerDef.fields || []).some(function (f) { return f && f.key === "f_title" && f.hidden === true; })) && (!readable || readable.has("f_title")));
    return visible ? (row.title || "") : "";
  }

  function getVisibleLocationForLayer(layerDef, row, readableFields) {
    if (!row) return "";
    var readable = readableFields !== undefined ? readableFields : getReadableFieldsForLayer(layerDef && layerDef.layerId);
    var cityVisible = model && typeof model.isBuiltinKeyVisible === "function"
      ? model.isBuiltinKeyVisible(layerDef, "f_city", readable)
      : (!readable || readable.has("f_city"));
    if (cityVisible && row.city) return String(row.city);
    if (cityVisible && storiesByTitle.size > 0) {
      var enrichedCity = storiesByTitle.get(row.title)?.city;
      if (enrichedCity) return String(enrichedCity);
    }
    var pointVisible = model && typeof model.isBuiltinKeyVisible === "function"
      ? model.isBuiltinKeyVisible(layerDef, "f_point", readable)
      : (!readable || readable.has("f_point"));
    if (pointVisible && isPlaced(row)) {
      return coordinateText(row.lat) + "°N, " + coordinateText(row.lon) + "°E";
    }
    return "";
  }

  function makeMatchSnippet(value, foldedQuery, maxLen) {
    var limit = maxLen || 48;
    var raw = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
    if (raw.length <= limit) return raw;
    var idx = foldedQuery ? raw.toLowerCase().indexOf(foldedQuery) : -1;
    if (idx < 0 && foldedQuery) idx = foldText(raw).indexOf(foldedQuery);
    if (idx < 0) return raw.slice(0, limit - 1) + "…";
    var qLen = Math.max(1, foldedQuery.length);
    var half = Math.max(8, Math.floor((limit - qLen) / 2));
    var start = Math.max(0, idx - half);
    var end = Math.min(raw.length, start + limit);
    if (end - start < limit && start > 0) start = Math.max(0, end - limit);
    return (start > 0 ? "…" : "") + raw.slice(start, end) + (end < raw.length ? "…" : "");
  }

  function resolveMatchedFields(layerDef, row, foldedQuery, readableFields) {
    var matches = [];
    if (!layerDef || !row || !foldedQuery) return matches;
    var readable = readableFields !== undefined ? readableFields : getReadableFieldsForLayer(layerDef.layerId);
    var canSearchBuiltin = function (key) {
      return model && typeof model.isBuiltinKeySearchable === "function"
        ? model.isBuiltinKeySearchable(layerDef, key, readable)
        : true;
    };
    var pushMatch = function (key, label, value) {
      var valStr = String(value == null ? "" : value).trim();
      matches.push({ key: key, label: label, value: valStr, snippet: makeMatchSnippet(valStr, foldedQuery, 48) });
    };

    if (canSearchBuiltin("f_title") && row.title && foldText(row.title).indexOf(foldedQuery) !== -1) {
      pushMatch("f_title", getFieldDisplayLabel(layerDef, "f_title"), row.title);
    }

    var customFields = model.fields(layerDef);
    for (var i = 0; i < customFields.length; i++) {
      var f = customFields[i];
      if (!isFieldSearchableOnLayer(layerDef, f)) continue;
      var rawVal = row.values && row.values[f.key];
      if (rawVal == null) continue;
      var disp = displayedSearchValue(f, rawVal);
      var hitDisp = disp && foldText(disp).indexOf(foldedQuery) !== -1;
      var hitBoolRaw = typeof rawVal === "boolean" && foldText(String(rawVal)).indexOf(foldedQuery) !== -1;
      if (hitDisp || hitBoolRaw) {
        var shown = hitDisp ? disp : (disp ? (disp + " (" + String(rawVal) + ")") : String(rawVal));
        pushMatch(f.key, getFieldDisplayLabel(layerDef, f.key, f), shown);
      }
    }

    if (canSearchBuiltin("f_city")) {
      var cityText = getRecordCity(row);
      if (cityText && foldText(cityText).indexOf(foldedQuery) !== -1) {
        pushMatch("f_city", getFieldDisplayLabel(layerDef, "f_city"), cityText);
      }
    }

    if (canSearchBuiltin("f_material") && row.material) {
      var tagDisp = formatTagLabel(row.material);
      var hitTagDisp = tagDisp && foldText(tagDisp).indexOf(foldedQuery) !== -1;
      var hitTagRaw = foldText(row.material).indexOf(foldedQuery) !== -1;
      if (hitTagDisp || hitTagRaw) {
        var matShown = hitTagDisp ? tagDisp : (tagDisp && tagDisp !== row.material ? (tagDisp + " (" + row.material + ")") : row.material);
        pushMatch("f_material", getFieldDisplayLabel(layerDef, "f_material"), matShown);
      }
    }

    if (canSearchBuiltin("f_year") && row.year != null && row.year !== "") {
      var yearStr = String(row.year);
      if (foldText(yearStr).indexOf(foldedQuery) !== -1) {
        pushMatch("f_year", getFieldDisplayLabel(layerDef, "f_year"), yearStr);
      }
    }

    if (canSearchBuiltin("f_date") && row.values && row.values.f_date) {
      var dateStr = String(row.values.f_date);
      if (foldText(dateStr).indexOf(foldedQuery) !== -1) {
        pushMatch("f_date", getFieldDisplayLabel(layerDef, "f_date"), dateStr);
      }
    }

    if (canSearchBuiltin("f_status")) {
      var st = statusMeta(row);
      var hitStLabel = st.label && foldText(st.label).indexOf(foldedQuery) !== -1;
      var hitStRaw = row.status && foldText(row.status).indexOf(foldedQuery) !== -1;
      if (hitStLabel || hitStRaw) {
        var stShown = hitStLabel ? st.label : (st.label + " (" + row.status + ")");
        pushMatch("f_status", getFieldDisplayLabel(layerDef, "f_status"), stShown);
      }
    }

    if (canSearchBuiltin("f_note")) {
      var noteText = getRawRecordNote(row);
      if (noteText && foldText(noteText).indexOf(foldedQuery) !== -1) {
        pushMatch("f_note", getFieldDisplayLabel(layerDef, "f_note"), noteText);
      }
    }

    var preserved = row.values && row.values._preservedRaw;
    if (preserved && typeof preserved === "object" && !Array.isArray(preserved) &&
        (!readable || readable.has("_preservedRaw"))) {
      var nonSearchable = new Set((layerDef.fields || []).filter(function (f) { return !isFieldSearchableOnLayer(layerDef, f); }).map(function (f) { return f.key; }));
      var keys = Object.keys(preserved);
      for (var k = 0; k < keys.length; k++) {
        var pk = keys[k];
        if (nonSearchable.has(pk)) continue;
        var pv = preserved[pk];
        if (pv == null || pv === "") continue;
        var ps = String(pv);
        if (foldText(ps).indexOf(foldedQuery) !== -1) {
          pushMatch("_preservedRaw." + pk, pk, ps);
        }
      }
    }

    return matches;
  }

  function getIndexForLayer(layerId, opts) {
    if (!isLayerAccessible(layerId)) return null;
    const layerDef = appState.layers.find(l => l.layerId === layerId);
    if (!layerDef) return null;
    const rows = recordsFor(layerId);
    const sig = (opts && typeof opts.sig === "string") ? opts.sig : getLayerSearchSignature(layerDef);
    const cached = crossLayerIndexes.get(layerId);
    if (cached && cached.rows === rows && cached.sig === sig) {
      if (layerId === appState.activeLayerId) index = cached.index;
      return cached.index;
    }
    if (cached && cached.index && typeof cached.index.clear === "function") {
      cached.index.clear();
    }
    let nextIdx = null;
    const readable = getReadableFieldsForLayer(layerId);
    const lazy = Boolean(opts && opts.lazy);
    if (preparedIndex && preparedIndex.rows === rows && preparedIndex.signature === model.searchPolicySignature(layerDef, readable)) {
      nextIdx = preparedIndex;
      preparedIndex = null;
    } else {
      const describer = createLayerDescriber(layerDef, readable);
      nextIdx = new model.LayerIndex(layerDef, rows, describer, displayedSearchValue, { readableFields: readable, lazy: lazy, fastNonRelation: true });
    }
    crossLayerIndexes.set(layerId, { index: nextIdx, rows: rows, sig: sig });
    if (layerId === appState.activeLayerId) index = nextIdx;
    return nextIdx;
  }

  function layerIndex() {
    const active = getIndexForLayer(appState.activeLayerId);
    if (active) return active;
    if (!index || index.rows.length) {
      index = new model.LayerIndex({ layerId: "", fields: [] }, [], describeRecord, displayedValue);
    }
    return index;
  }
  function getRecordById(entryId) {
    return entryId ? layerIndex().byId.get(entryId)?.row || null : null;
  }

  function clearSelection() {
    selectedRows.clear();
    pendingBatch = null;
    if (el("batch-confirm").open) el("batch-confirm").close();
  }
  function resetScope(resetSearch=false) {
    clearSelection();
    el("table-scroll").scrollTop = el("place-list").scrollTop = 0;
    if (resetSearch) {
      appState.search = el("search-input").value = "";
      appState.filter = "all";
    }
    el("table-filter").value = appState.filter;
    document.querySelectorAll(".filter-pill").forEach(btn=>{
      btn.classList.toggle("active",btn.dataset.filter===appState.filter);
    });
  }

  function getFilteredRecords() {
    if (!isLayerAccessible(appState.activeLayerId)) return [];
    const hasSearch = Boolean(String(appState.search || "").trim());
    const useLayerWide = hasSearch && appState.searchScope === "current_layer";
    const filter = useLayerWide ? "all" : appState.filter;
    const rows = layerIndex().query(appState.search, filter);
    if (!useLayerWide && typeof appState.viewFilterPredicate === "function") {
      return rows.filter(appState.viewFilterPredicate);
    }
    return rows;
  }

  function getRawRecordNote(record) {
    if (!record) return "";
    if (record.note != null) return String(record.note);
    return "";
  }

  function getRecordNote(record) {
    if (!record) return "";
    var raw = getRawRecordNote(record);
    if (record.note != null) return raw;
    if (STORY_ENRICHMENT[record.title] && STORY_ENRICHMENT[record.title].note) {
      return STORY_ENRICHMENT[record.title].note;
    }
    var cityPart = record.city ? record.city + " · " : "";
    var matPart = record.material ? "标签「" + formatTagLabel(record.material) + "」" : "自由记录";
    return cityPart + matPart + "。点击「编辑手记」补充你的现场光影、机位或私藏攻略。";
  }

  function getRecordCity(record) {
    if (!record) return "";
    if (record.city) return record.city;
    const city=storiesByTitle.get(record.title)?.city;
    if (city) return city;
    if (isPlaced(record)) {
      return coordinateText(record.lat) + "°N, " + coordinateText(record.lon) + "°E";
    }
    return "尚未定位";
  }



  let storagePort=null, editKey=null, nativeTable=false, tableOpen=false, tableStream=null;
  // The Android UI looper may be busy drawing the keyboard or a new
  // table window. Check for an already committed edit without waiting
  // for a frame. The normal message port remains the reliable fallback.
  function checkEditReceipt(key,id,retry=true) {
    if (key!==editKey || !calls.has(id)) return;
    const start=performance.now();
    let message;
    try { message=window.StarMapAndroidBridge.takeEditReceipt(key,id); }
    catch (_) { return; }
    if (message) {
      if (message.startsWith(id+"\n")) receiveMessage(message);
    } else if (retry && performance.now()-start<4) {
      // A synchronous renderer-to-Java hop can itself take a frame on
      // a busy device. Only probe twice when the first hop was cheap.
      setTimeout(checkEditReceipt,20,key,id,false);
    }
  }

  function postToHost(payload) {
    try {
      if ((payload.type==="workspace" || payload.type==="native_table") && storagePort) {
        const wire=JSON.stringify(payload);
        // Only bypass the inbound UI queue for small edits. An accepted
        // enqueue is never a save confirmation. Never resend an accepted edit.
        if (editKey && payload.change && wire.length<=16384 &&
            window.StarMapAndroidBridge.enqueueEdit(editKey,wire)) {
          if (typeof window.StarMapAndroidBridge.takeEditReceipt==="function") {
            setTimeout(checkEditReceipt,20,editKey,payload.requestId);
          }
          return;
        }
        storagePort.postMessage(wire);
      } else if (window.chrome && window.chrome.webview) {
        window.chrome.webview.postMessage(payload);
      } else if (window.StarMapAndroidBridge && typeof window.StarMapAndroidBridge.postMessage === "function") {
        window.StarMapAndroidBridge.postMessage(JSON.stringify(payload));
      }
    } catch (_) {}
  }

  function showToast(msg) {
    var el = document.getElementById("toast");
    if (!el) return;
    if (el.textContent!==msg) el.textContent = msg;
    el.classList.add("visible");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.remove("visible");
    }, 2600);
  }

  /* ========================================================================
     MapLibre GL JS v5 Engine (Pure Satellite + Toggleable Labels + Declutter)
     ======================================================================== */
  function buildGraticuleGeoJson() {
    var features = [];
    for (var lon = -150; lon <= 180; lon += 30) {
      var coords = [];
      for (var lat = -80; lat <= 80; lat += 10) coords.push([lon, lat]);
      features.push({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords } });
    }
    for (var lat2 = -60; lat2 <= 60; lat2 += 30) {
      var coords2 = [];
      for (var lon2 = -180; lon2 <= 180; lon2 += 10) coords2.push([lon2, lat2]);
      features.push({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords2 } });
    }
    return { type: "FeatureCollection", features: features };
  }

  function buildMapStyle(basemapKey, projectionKey, isLightTheme, opts) {
    var bmCfg = getBasemapConfig();
    var densityKey = (opts && opts.density && BASEMAP_DENSITY_PRESETS[opts.density])
      ? opts.density
      : (BASEMAP_DENSITY_PRESETS[appState.basemapDensity] ? appState.basemapDensity : "balanced");
    var density = BASEMAP_DENSITY_PRESETS[densityKey];
    var enable3dBuildings = (opts && typeof opts.vector3dBuildings === "boolean")
      ? opts.vector3dBuildings
      : Boolean(appState.vector3dBuildings);

    var requestedSatellite = basemapKey === "satellite";
    var hasAuthorizedSatellite = bmCfg.entitledPaidBasemap && bmCfg.satelliteTiles.length > 0;
    var effectiveKey = (requestedSatellite && !hasAuthorizedSatellite)
      ? (isLightTheme ? "light" : "dark")
      : (BASEMAP_SOURCES[basemapKey] ? basemapKey : (isLightTheme ? "light" : "dark"));

    var isOffline = effectiveKey === "offline";
    var isDarkCanvas = effectiveKey === "dark" || effectiveKey === "satellite" || (!isLightTheme && isOffline);
    var sources = {
      "starmap-graticule": { type: "geojson", data: buildGraticuleGeoJson() },
      "starmap-countries": {
        type: "geojson",
        data: window.STARMAP_WORLD_COUNTRIES || { type: "FeatureCollection", features: [] }
      }
    };
    var layers = [
      {
        id: "starmap-bg",
        type: "background",
        paint: {
          "background-color": isDarkCanvas ? "#050609" : "#f1f2f5"
        }
      },
      {
        id: "starmap-countries-fill",
        type: "fill",
        source: "starmap-countries",
        paint: {
          "fill-color": isDarkCanvas ? "#14161c" : "#ffffff",
          "fill-opacity": isOffline ? 0.98 : 0.96
        }
      },
      {
        id: "starmap-countries-line",
        type: "line",
        source: "starmap-countries",
        paint: {
          "line-color": isDarkCanvas ? "rgba(255,255,255,0.13)" : "rgba(17,17,20,0.16)",
          "line-width": isOffline ? 0.85 : 0.72
        }
      },
      {
        id: "starmap-graticule-line",
        type: "line",
        source: "starmap-graticule",
        paint: {
          "line-color": isDarkCanvas ? "rgba(255,255,255,0.045)" : "rgba(17,17,20,0.055)",
          "line-width": 0.55
        }
      }
    ];

    if (effectiveKey === "satellite" && hasAuthorizedSatellite) {
      sources["starmap-basemap"] = {
        type: "raster",
        tiles: bmCfg.satelliteTiles,
        tileSize: 256,
        attribution: bmCfg.satelliteAttribution,
        maxzoom: 18
      };
      layers.push({
        id: "starmap-basemap-layer",
        type: "raster",
        source: "starmap-basemap",
        paint: {
          "raster-fade-duration": 220,
          "raster-saturation": 0.08,
          "raster-contrast": 0.05
        }
      });
      if (bmCfg.satelliteOverlay && bmCfg.satelliteOverlay.length > 0 && appState.showSatLabels) {
        sources["starmap-labels"] = {
          type: "raster",
          tiles: bmCfg.satelliteOverlay,
          tileSize: 256,
          maxzoom: 18
        };
        layers.push({
          id: "starmap-labels-layer",
          type: "raster",
          source: "starmap-labels",
          paint: { "raster-opacity": 0.72 }
        });
      }
    } else if (!isOffline && ((bmCfg.pmtilesUrl && ensurePmtilesProtocol()) || bmCfg.vectorTiles.length > 0)) {
      /* Self-hosted Protomaps PMTiles or open vector tile basemap (R10/R11) */
      var hasPmtilesSource = Boolean(bmCfg.pmtilesUrl && ensurePmtilesProtocol());
      var pmtilesSourceUrl = hasPmtilesSource
        ? (/^pmtiles:\/\//i.test(bmCfg.pmtilesUrl) ? bmCfg.pmtilesUrl : "pmtiles://" + bmCfg.pmtilesUrl)
        : "";
      sources["starmap-protomaps"] = hasPmtilesSource
        ? { type: "vector", url: pmtilesSourceUrl, attribution: bmCfg.attribution }
        : { type: "vector", tiles: bmCfg.vectorTiles, attribution: bmCfg.attribution, maxzoom: 15 };

      layers.push(
        {
          id: "starmap-pm-earth",
          type: "fill",
          source: "starmap-protomaps",
          "source-layer": "earth",
          paint: { "fill-color": isDarkCanvas ? "#101b2e" : "#f4f6f8" }
        },
        {
          id: "starmap-pm-water",
          type: "fill",
          source: "starmap-protomaps",
          "source-layer": "water",
          paint: { "fill-color": isDarkCanvas ? "#0a1628" : "#d8e6f3" }
        },
        {
          id: "starmap-pm-landuse",
          type: "fill",
          source: "starmap-protomaps",
          "source-layer": "landuse",
          paint: {
            "fill-color": isDarkCanvas ? "#16263d" : "#eaf1ea",
            "fill-opacity": densityKey === "minimal" ? 0.35 : 0.7
          }
        },
        {
          id: "starmap-pm-boundaries",
          type: "line",
          source: "starmap-protomaps",
          "source-layer": "boundaries",
          paint: {
            "line-color": isDarkCanvas ? "rgba(148,163,184,0.28)" : "rgba(100,116,139,0.32)",
            "line-width": ["interpolate", ["linear"], ["zoom"], 2, 0.5, 10, 1.2]
          }
        }
      );

      if (density.showRoads) {
        layers.push({
          id: "starmap-pm-roads-major",
          type: "line",
          source: "starmap-protomaps",
          "source-layer": "roads",
          filter: ["in", ["get", "pmap:kind"], ["literal", ["highway", "major_road"]]],
          paint: {
            "line-color": isDarkCanvas ? "#2b3d59" : "#cfd8e3",
            "line-width": ["interpolate", ["linear"], ["zoom"], 6, 0.5, 14, 2.2]
          }
        });
      }
      if (density.showMinorRoads) {
        layers.push({
          id: "starmap-pm-roads-minor",
          type: "line",
          source: "starmap-protomaps",
          "source-layer": "roads",
          filter: ["==", ["get", "pmap:kind"], "minor_road"],
          paint: {
            "line-color": isDarkCanvas ? "#21314a" : "#dde4ec",
            "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.4, 16, 1.4]
          }
        });
      }
      if (enable3dBuildings) {
        layers.push({
          id: "starmap-pm-buildings-3d",
          type: "fill-extrusion",
          source: "starmap-protomaps",
          "source-layer": "buildings",
          minzoom: 13,
          paint: {
            "fill-extrusion-color": isDarkCanvas ? "#1f324f" : "#d8e0ea",
            "fill-extrusion-height": ["coalesce", ["get", "height"], 12],
            "fill-extrusion-base": ["coalesce", ["get", "min_height"], 0],
            "fill-extrusion-opacity": 0.78
          }
        });
      }
      if (density.showLabels && bmCfg.glyphsUrl) {
        layers.push({
          id: "starmap-pm-places",
          type: "symbol",
          source: "starmap-protomaps",
          "source-layer": "places",
          layout: {
            "text-field": ["coalesce", ["get", "name:zh"], ["get", "name"]],
            "text-size": ["interpolate", ["linear"], ["zoom"], 4, 10, 12, 13]
          },
          paint: {
            "text-color": isDarkCanvas ? "#cbd5e1" : "#334155",
            "text-halo-color": isDarkCanvas ? "#0b1120" : "#ffffff",
            "text-halo-width": 1.2
          }
        });
      }
      if (density.showPois && bmCfg.glyphsUrl) {
        layers.push({
          id: "starmap-pm-pois",
          type: "symbol",
          source: "starmap-protomaps",
          "source-layer": "pois",
          minzoom: 14,
          layout: {
            "text-field": ["coalesce", ["get", "name:zh"], ["get", "name"]],
            "text-size": 10.5
          },
          paint: {
            "text-color": isDarkCanvas ? "#94a3b8" : "#64748b",
            "text-halo-color": isDarkCanvas ? "#0b1120" : "#ffffff",
            "text-halo-width": 1
          }
        });
      }
    }

    var style = {
      version: 8,
      name: "StarMap-" + effectiveKey,
      metadata: {
        requestedBasemap: basemapKey,
        effectiveBasemap: effectiveKey,
        standardFallback: requestedSatellite && !hasAuthorizedSatellite,
        basemapDensity: densityKey,
        vector3dBuildings: enable3dBuildings
      },
      projection: { type: projectionKey === "globe3d" ? "globe" : "mercator" },
      sources: sources,
      layers: layers
    };
    if (bmCfg.glyphsUrl) {
      style.glyphs = bmCfg.glyphsUrl;
    }

    if (projectionKey === "globe3d") {
      style.sky = isLightTheme && effectiveKey === "light"
        ? { "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 0.55, 5, 0.3, 7, 0] }
        : {
            "sky-color": "#040508",
            "sky-horizon-blend": 0.4,
            "horizon-color": "#111b2e",
            "horizon-fog-blend": 0.55,
            "fog-color": "#06080f",
            "fog-ground-blend": 0.35,
            "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 0.78, 5, 0.45, 7, 0]
          };
    }

    return style;
  }

  var mapEnginePending = false;

  function startBrowserMap() {
    // A web bundle may defer the engine scripts and their stylesheet.
    // The local host keeps its normal deferred scripts and startup order.
    const assets = document.getElementById("map-engine-scripts")?.content;
    if (!assets) return startMap();
    mapEnginePending = true;
    const sheet = document.getElementById("map-engine-style");
    const href = sheet?.getAttribute("data-href");
    // Keep the link before the app overrides. Without the engine CSS
    // the canvas and markers lose their absolute positioning.
    const stylesReady = href ? new Promise(done => {
      sheet.onload = () => done(true);
      sheet.onerror = () => done(false);
      sheet.href = href;
    }) : true;
    const downloads = Array.from(assets.querySelectorAll("script[src]"), source =>
      new Promise(done => {
        const script = document.createElement("script");
        script.async = false;
        script.onload = script.onerror = done;
        script.src = source.getAttribute("src");
        document.head.appendChild(script);
      })
    );
    Promise.all([stylesReady, ...downloads]).then(([styled]) => {
      mapEnginePending = false;
      if (styled) startMap();
      else document.body.classList.add("map-unavailable");
      syncWorkspaceChrome();
    });
  }

  function startMap() {
    if (typeof maplibregl !== "undefined") {
      try {
        initMap();
        document.body.classList.remove("map-unavailable");
        return;
      } catch (_) {
        // A missing WebGL context must not block local storage or the table.
        try { map?.remove(); } catch (_) {}
        map = null;
      }
    }
    document.body.classList.add("map-unavailable");
  }

  function emptyMapCamera() {
    return { center: [118, 31], zoom: isMobileViewport() ? 1.8 : 2.45 };
  }

  function initMap() {
    ensurePmtilesProtocol();
    const initial = isNativeHost
      ? { center: [122, 31], zoom: isMobileViewport() ? 1.85 : 2.55 }
      : emptyMapCamera();
    map = new maplibregl.Map({
      container: "map",
      // Resize on visible map changes only. A keyboard can resize the table every frame.
      trackResize: false,
      style: buildMapStyle(appState.basemap, appState.projection, appState.theme === "light"),
      center: initial.center,
      zoom: initial.zoom,
      pitch: 14,
      attributionControl: false,
      antialias: true
    });
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");

    // A first drag can start after the canvas appears but before the last
    // source loads. Do not interrupt it with the initial camera fit.
    if (!isNativeHost) map.once?.("dragstart", function () {
      if (!appState.mapReady && appState.view === "map") appState.hasAutoFitted = true;
    });

    map.on("load", function () {
      appState.mapReady = true;
      if (pendingBasemapStyleSync && appState.basemap !== "offline") {
        pendingBasemapStyleSync = false;
        rebuildMapStylePreserveCamera();
      }
      if (appState.view!=="map") return;
      if (!appState.hasAutoFitted) {
        if (!restorePendingLayerCameraIfAny()) fitGlobeToPlaced(false);
      }
      renderMapMarkers();
      updateReadout();
    });

    map.on("styleimagemissing", function (ev) {
      var id = ev && ev.id ? String(ev.id) : "";
      if (id.indexOf("sm-cluster-count-") !== 0) return;
      if (typeof map.hasImage === "function" && map.hasImage(id)) return;
      var label = id.slice("sm-cluster-count-".length) || "";
      var size = 64;
      var canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      var ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, size, size);
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 " + (label.length >= 4 ? "20" : "24") + "px -apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC',sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, size / 2, size / 2 + 1);
      var imgData = ctx.getImageData(0, 0, size, size);
      try {
        map.addImage(id, { width: size, height: size, data: imgData.data }, { pixelRatio: 2 });
      } catch (_) {}
    });

    map.on("click", WEBGL_CLUSTERS_LAYER_ID, function (ev) {
      if (appState.pickLocationMode) return;
      var features = ev && ev.features ? ev.features : [];
      if (!features.length) return;
      if (ev.originalEvent) ev.originalEvent._starmapHandled = true;
      var coords = features[0].geometry && features[0].geometry.coordinates;
      if (!coords) return;
      var targetZoom = Math.min(16, map.getZoom() + 2);
      map.easeTo({
        center: coords,
        zoom: targetZoom,
        duration: 450
      });
    });

    map.on("click", WEBGL_UNCLUSTERED_LAYER_ID, function (ev) {
      if (appState.pickLocationMode) return;
      var features = ev && ev.features ? ev.features : [];
      if (!features.length) return;
      if (ev.originalEvent) ev.originalEvent._starmapHandled = true;
      var entryId = features[0].properties && features[0].properties.entryId;
      if (entryId) {
        selectEntry(entryId, { openDetail: true, fly: true, fromPin: true });
      }
    });

    [WEBGL_CLUSTERS_LAYER_ID, WEBGL_UNCLUSTERED_LAYER_ID].forEach(function (layerId) {
      map.on("mouseenter", layerId, function () {
        if (map && typeof map.getCanvas === "function") {
          map.getCanvas().style.cursor = "pointer";
        }
      });
      map.on("mouseleave", layerId, function () {
        if (map && typeof map.getCanvas === "function") {
          map.getCanvas().style.cursor = "";
        }
      });
    });

    map.on("moveend", function () {
      if (appState.view!=="map") return;
      if (!restoringLayerCamera && appState.activeLayerId && isLayerAccessible(appState.activeLayerId)) {
        cameraOwnerLayerId = appState.activeLayerId;
        appState.hasAutoFitted = true;
        syncActiveLayerCameraSnapshot();
      }
      updateReadout();
      if (!isWebglPinMode) {
        if (declutterTimer) clearTimeout(declutterTimer);
        declutterTimer = setTimeout(function () {
          renderMapMarkers();
        }, 90);
      }
      if (viewportTimer) clearTimeout(viewportTimer);
      viewportTimer = setTimeout(function () {
        postToHost({ type: "viewport_changed", viewport: getCurrentViewport() });
      }, 240);
    });

    map.on("click", function (ev) {
      closeMobileMenu();
      if (ev && ev.originalEvent && ev.originalEvent._starmapHandled) return;
      if (!ev || !ev.lngLat) return;
      var lat = ev.lngLat.lat;
      var lon = ev.lngLat.lng;
      if (appState.pickLocationMode) {
        handlePlaceCoordinateAt(lat, lon);
        return;
      }
    });

    map.on("error", function (ev) {
      if (hasAutoFallbackToOffline || appState.basemap === "offline") return;
      var isOfflineNav = typeof navigator !== "undefined" && navigator.onLine === false;
      var srcId = ev && ev.sourceId ? String(ev.sourceId) : "";
      var errMsg = ev && ev.error && ev.error.message ? String(ev.error.message) : "";
      var isTileOrNetErr =
        isOfflineNav ||
        srcId === "starmap-basemap" ||
        srcId === "starmap-labels" ||
        Boolean(ev && ev.tile) ||
        /tile|network|failed to fetch|load|ajax|status|timeout|err_|404|500|502|503|504/i.test(errMsg);
      if (!isTileOrNetErr) return;

      var now = Date.now();
      tileErrorTimestamps = tileErrorTimestamps.filter(function (ts) {
        return now - ts <= 10000;
      });
      tileErrorTimestamps.push(now);

      if (isOfflineNav || tileErrorTimestamps.length >= 3) {
        hasAutoFallbackToOffline = true;
        tileErrorTimestamps = [];
        applyBasemap("offline");
        showToast("在线底图暂不可用，已自动切换至 L0 离线矢量底图");
      }
    });
  }

  function getCurrentViewport() {
    if (!map) {
      return { minLat: -85, maxLat: 85, minLon: -180, maxLon: 180, zoom: 2.55, projection: appState.projection };
    }
    var b = map.getBounds();
    return {
      minLat: Math.max(-85, b.getSouth()),
      maxLat: Math.min(85, b.getNorth()),
      minLon: Math.max(-180, b.getWest()),
      maxLon: Math.min(180, b.getEast()),
      zoom: Number(map.getZoom().toFixed(2)),
      projection: appState.projection
    };
  }

  function syncMapControlsUi() {
    document.getElementById("btn-proj-3d").classList.toggle("active", appState.projection === "globe3d");
    document.getElementById("btn-proj-2d").classList.toggle("active", appState.projection === "planar2d");
    ["satellite", "dark", "light", "offline"].forEach(function (k) {
      var btn = document.getElementById("btn-base-" + k);
      if (btn) btn.classList.toggle("active", k === appState.basemap);
    });
    document.querySelectorAll("[data-m-proj]").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-m-proj") === appState.projection);
    });
    document.querySelectorAll("[data-m-base]").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-m-base") === appState.basemap);
    });
    var lblBtn = document.getElementById("btn-toggle-labels");
    if (lblBtn) lblBtn.classList.toggle("tool-active", appState.showSatLabels);
    var mLblBtn = document.getElementById("btn-mobile-sat-labels");
    if (mLblBtn) mLblBtn.textContent = "影像地名标注：" + (appState.showSatLabels ? "开" : "关");
    var densityPreset = BASEMAP_DENSITY_PRESETS[appState.basemapDensity] || BASEMAP_DENSITY_PRESETS.balanced;
    var mDensityBtn = document.getElementById("btn-mobile-map-density");
    if (mDensityBtn) mDensityBtn.textContent = "底图密度：" + densityPreset.label;
    var v3dBtn = document.getElementById("btn-vector-3d");
    if (v3dBtn) v3dBtn.classList.toggle("tool-active", Boolean(appState.vector3dBuildings));
    var mV3dBtn = document.getElementById("btn-mobile-vector-3d");
    if (mV3dBtn) mV3dBtn.textContent = "矢量 3D 建筑：" + (appState.vector3dBuildings ? "开" : "关");
    syncSettingsModalUi();
    syncMobileMenuUi();
  }

  function applyProjection(projKey) {
    if (projKey !== "globe3d" && projKey !== "planar2d") projKey = "globe3d";
    appState.projection = projKey;
    syncMapControlsUi();

    if (map && appState.mapReady) {
      try {
        map.setProjection({ type: projKey === "globe3d" ? "globe" : "mercator" });
      } catch (_) {
        rebuildMapStylePreserveCamera();
      }
      setTimeout(renderMapMarkers, 120);
    }
    updateReadout();
    postToHost({ type: "projection_changed", projection: projKey, viewport: getCurrentViewport() });
  }

  function applyBasemap(basemapKey) {
    if (!BASEMAP_SOURCES[basemapKey] && basemapKey !== "offline") basemapKey = "light";
    var bmCfg = getBasemapConfig();
    if (basemapKey === "satellite" && !(bmCfg.entitledPaidBasemap && bmCfg.satelliteTiles.length > 0)) {
      appState.basemap = appState.theme === "light" ? "light" : "dark";
      syncMapControlsUi();
      rebuildMapStylePreserveCamera();
      updateReadout();
      showToast("高清卫星影像需开启会员付费图源或自配图源，已使用标准底图");
      return;
    }
    tileErrorTimestamps = [];
    appState.basemap = basemapKey;
    syncMapControlsUi();
    rebuildMapStylePreserveCamera();
    updateReadout();
    if (typeof refreshOfflineReadinessPanel === "function" &&
        document.getElementById("modal-import")?.classList.contains("open")) {
      refreshOfflineReadinessPanel();
    }
  }

  function applyBasemapDensity(densityKey) {
    if (!BASEMAP_DENSITY_PRESETS[densityKey]) densityKey = "balanced";
    appState.basemapDensity = densityKey;
    syncMapControlsUi();
    rebuildMapStylePreserveCamera();
    updateReadout();
  }

  function cycleBasemapDensity() {
    var order = ["minimal", "balanced", "detailed"];
    var idx = order.indexOf(appState.basemapDensity);
    var next = order[(idx + 1) % order.length];
    applyBasemapDensity(next);
    showToast("底图信息密度已切换为「" + BASEMAP_DENSITY_PRESETS[next].label + "」（仅影响本人视图）");
  }

  function setVector3dBuildings(enabled) {
    appState.vector3dBuildings = Boolean(enabled);
    syncMapControlsUi();
    rebuildMapStylePreserveCamera();
    updateReadout();
  }

  function toggleSatelliteLabels() {
    appState.showSatLabels = !appState.showSatLabels;
    syncMapControlsUi();
    if (appState.basemap === "satellite") {
      rebuildMapStylePreserveCamera();
    }
    showToast(appState.showSatLabels ? "已开启卫星地名标注" : "已切换至纯净卫星地球");
  }

  function rebuildMapStylePreserveCamera() {
    if (!map) return;
    var center = map.getCenter();
    var zoom = map.getZoom();
    var pitch = map.getPitch();
    var bearing = map.getBearing();
    map.setStyle(buildMapStyle(appState.basemap, appState.projection, appState.theme === "light"));
    map.once("style.load", function () {
      map.jumpTo({ center: center, zoom: zoom, pitch: pitch, bearing: bearing });
      renderMapMarkers();
    });
  }

  function applyTheme(themeKey, syncBasemap) {
    appState.theme = themeKey === "light" ? "light" : "dark";
    document.body.classList.toggle("theme-light", appState.theme === "light");
    var iconEl = document.getElementById("theme-icon");
    if (iconEl) iconEl.innerHTML = appState.theme === "light" ? MOON_SVG : SUN_SVG;
    try { window.localStorage.setItem(STORAGE_THEME_KEY, appState.theme); } catch (_) {}
    syncSettingsModalUi();
    syncMobileMenuUi();
    postToHost({ type: "theme_changed", theme: appState.theme });

    if (syncBasemap) {
      if (appState.theme === "light" && appState.basemap !== "light" && appState.basemap !== "offline") {
        applyBasemap("light");
      } else if (appState.theme === "dark" && appState.basemap === "light") {
        applyBasemap("dark");
      }
    }
  }

  function clearMarkers() {
    for (var i = 0; i < markersList.length; i++) {
      try { markersList[i].remove(); } catch (_) {}
    }
    markersList = [];
  }

  function emptyWebglPinsSource() {
    if (!map || typeof map.getSource !== "function") return;
    try {
      var src = map.getSource(WEBGL_PINS_SOURCE_ID);
      if (src && typeof src.setData === "function") {
        src.setData({ type: "FeatureCollection", features: [] });
      }
    } catch (_) {}
  }

  function ensureWebglPinLayers() {
    if (!map || typeof map.getSource !== "function" || typeof map.addSource !== "function") return null;
    try {
      var existing = map.getSource(WEBGL_PINS_SOURCE_ID);
      if (!existing) {
        map.addSource(WEBGL_PINS_SOURCE_ID, {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
          cluster: true,
          clusterMaxZoom: 12,
          clusterRadius: 46
        });
      }
      var isLight = appState.theme === "light";
      var strokeColor = isLight ? "#0f172a" : "#ffffff";
      if (typeof map.getLayer !== "function" || !map.getLayer(WEBGL_CLUSTERS_LAYER_ID)) {
        map.addLayer({
          id: WEBGL_CLUSTERS_LAYER_ID,
          type: "circle",
          source: WEBGL_PINS_SOURCE_ID,
          filter: ["has", "point_count"],
          paint: {
            "circle-color": [
              "step",
              ["get", "point_count"],
              "#0a84ff",
              25,
              "#2563eb",
              100,
              "#1d4ed8"
            ],
            "circle-radius": [
              "step",
              ["get", "point_count"],
              18,
              25,
              22,
              100,
              26
            ],
            "circle-stroke-width": 2,
            "circle-stroke-color": strokeColor
          }
        });
      }
      if (typeof map.getLayer !== "function" || !map.getLayer(WEBGL_CLUSTER_COUNT_LAYER_ID)) {
        map.addLayer({
          id: WEBGL_CLUSTER_COUNT_LAYER_ID,
          type: "symbol",
          source: WEBGL_PINS_SOURCE_ID,
          filter: ["has", "point_count"],
          layout: {
            "icon-image": ["concat", "sm-cluster-count-", ["get", "point_count_abbreviated"]],
            "icon-allow-overlap": true,
            "icon-ignore-placement": true
          }
        });
      }
      if (typeof map.getLayer !== "function" || !map.getLayer(WEBGL_UNCLUSTERED_LAYER_ID)) {
        map.addLayer({
          id: WEBGL_UNCLUSTERED_LAYER_ID,
          type: "circle",
          source: WEBGL_PINS_SOURCE_ID,
          filter: ["!", ["has", "point_count"]],
          paint: {
            "circle-color": ["coalesce", ["get", "color"], "#0a84ff"],
            "circle-radius": ["case", ["==", ["get", "selected"], 1], 9, 7],
            "circle-stroke-width": 2,
            "circle-stroke-color": strokeColor
          }
        });
      }
      return map.getSource(WEBGL_PINS_SOURCE_ID);
    } catch (_) {
      return null;
    }
  }

  /* Smart Screen-Space Decluttering & Hybrid WebGL / Polaroid Clustering */
  let pinData = null, pinFrame = 0;
  function renderMapMarkers() {
    if (appState.view!=="map") return;
    // Coalesce camera, filter and data events before serializing large GeoJSON.
    // If a user immediately opens the table there is no hidden map work to do.
    if (getActiveRecords().length>WEBGL_PIN_THRESHOLD) {
      if (!pinFrame) pinFrame=requestAnimationFrame(()=>{
        pinFrame=0;
        drawMapMarkers();
      });
    } else {
      cancelAnimationFrame(pinFrame);
      pinFrame=0;
      drawMapMarkers();
    }
  }
  function drawMapMarkers() {
    if (appState.view!=="map" || !map || typeof maplibregl === "undefined") return;
    clearMarkers();

    var layer = getActiveLayer();
    var pinColor = layer.color || "#38bdf8";
    const filtered=getFilteredRecords();
    const source=pinData && map.getSource(WEBGL_PINS_SOURCE_ID);
    if (source && pinData.source===source && pinData.filtered===filtered &&
        pinData.selected===appState.selectedEntryId && pinData.color===pinColor) {
      if (pinData.selectedRec) renderSinglePinMarker(pinData.selectedRec,pinColor,true,false);
      return;
    }
    pinData=null;
    const records=filtered.filter(isPlaced);
    if (records.length === 0) {
      isWebglPinMode = false;
      emptyWebglPinsSource();
      return;
    }

    if (records.length > WEBGL_PIN_THRESHOLD) {
      isWebglPinMode = true;
      var selectedRec = null;
      var features = records.map(function (rec) {
        var st = statusMeta(rec);
        var isSelected = rec.entryId === appState.selectedEntryId;
        if (isSelected) selectedRec = rec;
        return {
          type: "Feature",
          geometry: { type: "Point", coordinates: [rec.lon, rec.lat] },
          properties: {
            entryId: rec.entryId,
            title: rec.title || "",
            color: st.key === "wishlist" ? "#fbbf24" : pinColor,
            selected: isSelected ? 1 : 0
          }
        };
      });
      var src = ensureWebglPinLayers();
      if (src && typeof src.setData === "function") {
        src.setData({ type: "FeatureCollection", features: features });
        pinData={source:src,filtered,color:pinColor,selected:appState.selectedEntryId,selectedRec};
      }
      if (selectedRec) {
        renderSinglePinMarker(selectedRec, pinColor, true, false);
      }
      return;
    }

    isWebglPinMode = false;
    emptyWebglPinsSource();

    var zoom = map.getZoom();
    var clusterThresholdPx = zoom < 5.2 ? 96 : (zoom < 6.4 ? 68 : 0);

    var projected = records.map(function (rec) {
      var pt = map.project([rec.lon, rec.lat]);
      return {
        rec: rec,
        x: pt.x,
        y: pt.y,
        selected: rec.entryId === appState.selectedEntryId
      };
    });

    /* Sort selected first so it is never absorbed into a cluster */
    projected.sort(function (a, b) { return (b.selected ? 1 : 0) - (a.selected ? 1 : 0); });

    var groups = [];
    for (var i = 0; i < projected.length; i++) {
      var item = projected[i];
      if (item.selected || clusterThresholdPx <= 0) {
        groups.push({ items: [item], x: item.x, y: item.y, hasSelected: item.selected });
        continue;
      }
      var merged = false;
      for (var g = 0; g < groups.length; g++) {
        if (groups[g].hasSelected) continue;
        var dx = groups[g].x - item.x;
        var dy = groups[g].y - item.y;
        if (Math.hypot(dx, dy) < clusterThresholdPx) {
          groups[g].items.push(item);
          var n = groups[g].items.length;
          groups[g].x = (groups[g].x * (n - 1) + item.x) / n;
          groups[g].y = (groups[g].y * (n - 1) + item.y) / n;
          merged = true;
          break;
        }
      }
      if (!merged) {
        groups.push({ items: [item], x: item.x, y: item.y, hasSelected: false });
      }
    }

    groups.forEach(function (group) {
      if (group.items.length > 1) {
        renderClusterMarker(group.items);
      } else {
        var single = group.items[0];
        /* On mobile or crowded low zoom, compact non-selected pins if another group is close */
        var isCompact = false;
        if (!single.selected && isMobileViewport() && zoom < 4.5) {
          isCompact = true;
        }
        renderSinglePinMarker(single.rec, pinColor, single.selected, isCompact);
      }
    });
  }

  function renderClusterMarker(items) {
    var avgLon = 0, avgLat = 0;
    items.forEach(function (it) { avgLon += it.rec.lon; avgLat += it.rec.lat; });
    avgLon /= items.length;
    avgLat /= items.length;

    var host = document.createElement("div");
    host.className = "sm-marker-host";

    var avatarsHtml = items.slice(0, 2).map(function (it) {
      return '<span class="sm-cluster-avatar">' + renderCoverMedia(it.rec) + '</span>';
    }).join("");

    var el = document.createElement("div");
    el.className = "sm-cluster";
    el.innerHTML =
      '<span class="sm-cluster-stack">' + avatarsHtml + '</span>' +
      '<span class="sm-cluster-count">' + items.length + (appState.locale === "en" ? " places" : " 处地点") + '</span>';

    host.appendChild(el);
    host.addEventListener("click", function (ev) {
      ev.stopPropagation();
      var targetZoom = Math.min(11, Math.max(map.getZoom() + 2.5, 6.8));
      map.flyTo({
        center: [avgLon, avgLat],
        zoom: targetZoom,
        pitch: appState.projection === "globe3d" ? 18 : 0,
        padding: getCameraPadding(),
        speed: 1.4
      });
    });

    var marker = new maplibregl.Marker({ element: host, anchor: "center" })
      .setLngLat([avgLon, avgLat])
      .addTo(map);
    markersList.push(marker);
  }

  function renderSinglePinMarker(rec, pinColor, isSelected, isCompact) {
    var st = statusMeta(rec);
    var layer = getActiveLayer();
    var ls = (layer && layer.labelStyle) || {};
    var form = ls.form || ls.shape || "pin";
    var size = ls.size || "md";
    var effectiveColor = (ls.color && /^#[0-9a-f]{3,8}$/i.test(ls.color)) ? ls.color : (st.key === "wishlist" ? "#fbbf24" : pinColor);
    var subText = st.label + (rec.year ? " · " + rec.year : "");
    if (ls.summaryField && rec.values && rec.values[ls.summaryField] != null && rec.values[ls.summaryField] !== "") {
      var sf = (layer.fields || []).find(function (f) { return f.key === ls.summaryField; });
      subText = sf ? displayedValue(sf, rec.values[ls.summaryField]) : String(rec.values[ls.summaryField]);
    }

    var host = document.createElement("div");
    host.className = "sm-marker-host" + (isSelected ? " is-selected" : "");

    var el = document.createElement("div");
    var styleCls = form && form !== "pin" ? (" sm-style-" + form) : "";
    var sizeCls = (size === "sm" || size === "lg") ? (" sm-size-" + size) : "";
    el.className = "sm-bubble" + styleCls + sizeCls + (isSelected ? " selected" : "") + (isCompact ? " compact" : "");
    el.style.setProperty("--pin-color", effectiveColor);
    el.innerHTML =
      '<span class="sm-bubble-thumb">' + renderCoverMedia(rec) + '</span>' +
      '<span class="sm-bubble-text">' +
        '<span class="sm-bubble-title">' + escapeHtml(rec.title) + '</span>' +
        '<span class="sm-bubble-sub">' + escapeHtml(subText) + '</span>' +
      '</span>';

    host.appendChild(el);
    host.addEventListener("click", function (ev) {
      ev.stopPropagation();
      selectEntry(rec.entryId, { openDetail: true, fly: true, fromPin: true });
    });

    var anchor = (isCompact || form === "dot") ? "center" : "left";
    var marker = new maplibregl.Marker({ element: host, anchor: anchor })
      .setLngLat([rec.lon, rec.lat])
      .addTo(map);
    markersList.push(marker);
  }

  function getCameraPadding() {
    if (isMobileViewport()) {
      var bottom = 84;
      if (appState.detailOpen) {
        // offsetTop ignores the slide-in transform. Leave at least one pin's
        // height above the sheet even when the keyboard shortens the viewport.
        var sheet = document.getElementById("detail-card");
        var height = window.innerHeight;
        var covered = sheet && sheet.offsetTop > 0 ? height - sheet.offsetTop : 360;
        bottom = height ? Math.max(0, Math.min(covered, height - 64 - 44)) : 360;
      }
      return { top: 64, left: 18, right: 18, bottom: bottom };
    }
    return {
      left: isRailVisible() ? 296 : 24,
      right: appState.detailOpen ? 378 : 24,
      top: 76,
      bottom: 90
    };
  }

  function isValidFilterKey(key) {
    return key === "all" || key === "visited" || key === "wishlist" || key === "unplaced";
  }

  function recordMatchesFilter(rec, filterKey) {
    if (!rec) return false;
    var flt = isValidFilterKey(filterKey) ? filterKey : "all";
    if (flt !== "all" && statusMeta(rec).key !== flt) return false;
    if (typeof appState.viewFilterPredicate === "function" && !appState.viewFilterPredicate(rec)) return false;
    return true;
  }

  function readCurrentMapCamera() {
    if (!map || typeof map.getCenter !== "function" || typeof map.getZoom !== "function") return null;
    var c = map.getCenter();
    if (!c) return null;
    var lng = Array.isArray(c) ? Number(c[0]) : Number(c.lng != null ? c.lng : c.lon);
    var lat = Array.isArray(c) ? Number(c[1]) : Number(c.lat);
    var zoom = Number(map.getZoom());
    var bearing = typeof map.getBearing === "function" ? Number(map.getBearing()) : 0;
    var pitch = typeof map.getPitch === "function" ? Number(map.getPitch()) : 0;
    if (!isFinite(lng) || !isFinite(lat) || !isFinite(zoom)) return null;
    if (!isFinite(bearing)) bearing = 0;
    if (!isFinite(pitch)) pitch = 0;
    return {
      center: [lng, lat],
      zoom: zoom,
      bearing: bearing,
      pitch: pitch
    };
  }

  function cloneCameraState(cam) {
    if (!cam || !Array.isArray(cam.center) || cam.center.length < 2) return null;
    var lng = Number(cam.center[0]);
    var lat = Number(cam.center[1]);
    var zoom = Number(cam.zoom);
    var bearing = Number(cam.bearing || 0);
    var pitch = Number(cam.pitch || 0);
    if (!isFinite(lng) || !isFinite(lat) || !isFinite(zoom)) return null;
    return {
      center: [lng, lat],
      zoom: zoom,
      bearing: isFinite(bearing) ? bearing : 0,
      pitch: isFinite(pitch) ? pitch : 0
    };
  }

  function camerasDiffer(a, b) {
    if (!a || !b) return Boolean(a) !== Boolean(b);
    return Math.abs(a.center[0] - b.center[0]) > 1e-6 ||
      Math.abs(a.center[1] - b.center[1]) > 1e-6 ||
      Math.abs(a.zoom - b.zoom) > 1e-6 ||
      Math.abs((a.bearing || 0) - (b.bearing || 0)) > 1e-6 ||
      Math.abs((a.pitch || 0) - (b.pitch || 0)) > 1e-6;
  }

  function applyCameraState(cam, ownerLayerId) {
    var cloned = cloneCameraState(cam);
    if (!map || !cloned) return false;
    restoringLayerCamera = true;
    try {
      if (typeof map.stop === "function") map.stop();
      var opts = {
        center: [cloned.center[0], cloned.center[1]],
        zoom: cloned.zoom,
        bearing: cloned.bearing,
        pitch: cloned.pitch
      };
      if (typeof map.jumpTo === "function") {
        map.jumpTo(opts);
      } else if (typeof map.easeTo === "function") {
        map.easeTo(Object.assign({ duration: 0 }, opts));
      } else {
        return false;
      }
      appState.hasAutoFitted = true;
      cameraOwnerLayerId = ownerLayerId || appState.activeLayerId || null;
      pendingCameraRestoreLayerId = null;
      cameraAtLayerEntry = cloneCameraState(readCurrentMapCamera() || cloned);
      return true;
    } finally {
      restoringLayerCamera = false;
    }
  }

  function resetMapCameraToNeutral() {
    cameraOwnerLayerId = null;
    cameraAtLayerEntry = null;
    pendingCameraRestoreLayerId = null;
    appState.hasAutoFitted = false;
    if (!map) return;
    restoringLayerCamera = true;
    try {
      if (typeof map.stop === "function") map.stop();
      var neutral = {
        center: [118, 31],
        zoom: isMobileViewport() ? 1.8 : 2.45,
        bearing: 0,
        pitch: appState.projection === "globe3d" ? 14 : 0
      };
      if (typeof map.jumpTo === "function") {
        map.jumpTo(neutral);
      } else if (typeof map.easeTo === "function") {
        map.easeTo(Object.assign({ duration: 0 }, neutral));
      }
    } finally {
      restoringLayerCamera = false;
    }
  }

  function captureLayerViewState(layerId) {
    if (!layerId || !isLayerAccessible(layerId)) return;
    if (!appState.layers.some(function (l) { return l.layerId === layerId; })) return;
    var prev = layerViewStates.get(layerId) || { filter: "all", selectedEntryId: null, detailOpen: false, camera: null };
    var filter = isValidFilterKey(appState.filter) ? appState.filter : "all";
    var selectedEntryId = null;
    var detailOpen = false;
    if (layerId === appState.activeLayerId && appState.selectedEntryId) {
      var rec = getRecordById(appState.selectedEntryId);
      if (rec && rec.layerId === layerId && recordMatchesFilter(rec, filter)) {
        selectedEntryId = rec.entryId;
        detailOpen = Boolean(appState.detailOpen);
      }
    }
    var camera = cloneCameraState(prev.camera);
    if (layerId === appState.activeLayerId && appState.view === "map" && map && appState.mapReady) {
      var liveCam = readCurrentMapCamera();
      if (liveCam && (cameraOwnerLayerId === layerId || !cameraAtLayerEntry || camerasDiffer(liveCam, cameraAtLayerEntry))) {
        camera = liveCam;
      }
    }
    layerViewStates.set(layerId, {
      filter: filter,
      selectedEntryId: selectedEntryId,
      detailOpen: detailOpen,
      camera: camera
    });
  }

  function syncActiveLayerSavedFilterAndSelection() {
    var layerId = appState.activeLayerId;
    if (!layerId || !isLayerAccessible(layerId)) return;
    if (!appState.layers.some(function (l) { return l.layerId === layerId; })) return;
    var prev = layerViewStates.get(layerId) || { filter: "all", selectedEntryId: null, detailOpen: false, camera: null };
    var filter = isValidFilterKey(appState.filter) ? appState.filter : "all";
    var selectedEntryId = null;
    var detailOpen = false;
    if (appState.selectedEntryId) {
      var rec = getRecordById(appState.selectedEntryId);
      if (rec && rec.layerId === layerId && recordMatchesFilter(rec, filter)) {
        selectedEntryId = rec.entryId;
        detailOpen = Boolean(appState.detailOpen);
      }
    }
    layerViewStates.set(layerId, {
      filter: filter,
      selectedEntryId: selectedEntryId,
      detailOpen: detailOpen,
      camera: cloneCameraState(prev.camera)
    });
  }

  function syncActiveLayerCameraSnapshot() {
    var layerId = appState.activeLayerId;
    if (!layerId || !isLayerAccessible(layerId) || appState.view !== "map" || !map || !appState.mapReady || restoringLayerCamera) return;
    var liveCam = readCurrentMapCamera();
    if (!liveCam) return;
    var prev = layerViewStates.get(layerId) || {
      filter: isValidFilterKey(appState.filter) ? appState.filter : "all",
      selectedEntryId: appState.selectedEntryId || null,
      detailOpen: Boolean(appState.detailOpen),
      camera: null
    };
    prev.camera = liveCam;
    layerViewStates.set(layerId, prev);
  }

  function restorePendingLayerCameraIfAny() {
    var layerId = appState.activeLayerId;
    if (!layerId || !isLayerAccessible(layerId) || !map || !appState.mapReady || appState.view !== "map") return false;
    var saved = layerViewStates.get(layerId);
    if (saved && saved.camera) {
      return applyCameraState(saved.camera, layerId);
    }
    return false;
  }

  function invalidateSelectionIfFilteredOut() {
    if (!appState.selectedEntryId) return false;
    var rec = getRecordById(appState.selectedEntryId);
    if (rec && rec.layerId === appState.activeLayerId && recordMatchesFilter(rec, appState.filter)) {
      return false;
    }
    appState.selectedEntryId = null;
    appState.detailOpen = false;
    appState.editDrawerOpen = false;
    var saved = layerViewStates.get(appState.activeLayerId);
    if (saved) {
      saved.selectedEntryId = null;
      saved.detailOpen = false;
    }
    return true;
  }

  function clearEntryFromLayerViewStates(layerId, entryId) {
    if (!entryId) return;
    if (layerId) {
      var st = layerViewStates.get(layerId);
      if (st && st.selectedEntryId === entryId) {
        st.selectedEntryId = null;
        st.detailOpen = false;
      }
      return;
    }
    layerViewStates.forEach(function (st) {
      if (st && st.selectedEntryId === entryId) {
        st.selectedEntryId = null;
        st.detailOpen = false;
      }
    });
  }

  function pruneLayerViewStates() {
    var accessibleSet = new Set(appState.layers.filter(function (l) { return l && isLayerAccessible(l.layerId); }).map(function (l) { return l.layerId; }));
    for (const lid of Array.from(layerViewStates.keys())) {
      if (!accessibleSet.has(lid)) {
        layerViewStates.delete(lid);
        continue;
      }
      var st = layerViewStates.get(lid);
      if (!st) continue;
      if (!isValidFilterKey(st.filter)) st.filter = "all";
      if (st.selectedEntryId) {
        var raw = workspace?.rows.entries.get(st.selectedEntryId);
        var loadedList = !unopened.has(lid) ? (appState.recordsByLayer[lid] || null) : null;
        var loadedRec = loadedList ? loadedList.find(function (r) { return r && r.entryId === st.selectedEntryId; }) : null;
        if (workspace && (!raw || raw.layerId !== lid)) {
          st.selectedEntryId = null;
          st.detailOpen = false;
        } else if (loadedList && (!loadedRec || !recordMatchesFilter(loadedRec, st.filter))) {
          st.selectedEntryId = null;
          st.detailOpen = false;
        }
      }
    }
    if (cameraOwnerLayerId && !accessibleSet.has(cameraOwnerLayerId)) {
      cameraOwnerLayerId = null;
    }
    if (pendingCameraRestoreLayerId && !accessibleSet.has(pendingCameraRestoreLayerId)) {
      pendingCameraRestoreLayerId = null;
    }
  }

  function fitGlobeToPlaced(animate) {
    if (!map) return;
    if (appState.view!=="map") {
      appState.hasAutoFitted=false;
      return;
    }
    appState.hasAutoFitted=true;
    cameraOwnerLayerId = appState.activeLayerId || null;
    pendingCameraRestoreLayerId = null;
    var placed = getActiveRecords().filter(isPlaced);
    if (placed.length === 0) {
      const target = emptyMapCamera();
      // A zero-duration ease still invalidates tiles and triggers moveend.
      const atTarget = !animate && !isNativeHost && map.getZoom?.() === target.zoom &&
        Math.abs(map.getCenter().lng - target.center[0]) < 1e-7 &&
        Math.abs(map.getCenter().lat - target.center[1]) < 1e-7;
      if (!atTarget) map.easeTo({ ...target, duration: animate ? 800 : 0 });
      if (!animate) syncActiveLayerCameraSnapshot();
      return;
    }
    if (placed.length === 1) {
      map.easeTo({ center: [placed[0].lon, placed[0].lat], zoom: 5.5, padding: getCameraPadding(), duration: animate ? 900 : 0 });
      if (!animate) syncActiveLayerCameraSnapshot();
      return;
    }
    let west=Infinity, east=-Infinity, south=Infinity, north=-Infinity;
    for (const rec of placed) {
      west=Math.min(west,rec.lon); east=Math.max(east,rec.lon);
      south=Math.min(south,rec.lat); north=Math.max(north,rec.lat);
    }
    if (east-west > 90) {
      // Only a worldwide layer uses the median to choose the camera center.
      const lons=placed.map(r=>r.lon).sort((a,b)=>a-b);
      const lats=placed.map(r=>r.lat).sort((a,b)=>a-b);
      var midIdx = Math.floor(lons.length / 2);
      var focusLon = lons[midIdx] - (isMobileViewport() ? 4 : 8);
      var focusLat = Math.max(18, Math.min(44, lats[midIdx]));
      map.easeTo({
        center: [focusLon, focusLat],
        zoom: isMobileViewport() ? 1.85 : (appState.projection === "globe3d" ? 2.55 : 2.2),
        pitch: appState.projection === "globe3d" ? 14 : 0,
        padding: isMobileViewport() ? { top: 56, bottom: 72, left: 12, right: 12 } : { left: isRailVisible() ? 260 : 20, right: 20, top: 64, bottom: 72 },
        duration: animate ? 950 : 0
      });
    } else {
      map.fitBounds([[west, south], [east, north]], {
        padding: getCameraPadding(),
        maxZoom: 10.5,
        duration: animate ? 900 : 0
      });
    }
    if (!animate) syncActiveLayerCameraSnapshot();
  }

  function flyToRecord(rec, fromPin, instant) {
    if (!map || !isPlaced(rec)) return;
    // A requested location wins over a deferred layer fit.
    layerSwitchSeq++;
    appState.hasAutoFitted=true;
    cameraOwnerLayerId = (rec && rec.layerId) || appState.activeLayerId || null;
    pendingCameraRestoreLayerId = null;
    var targetZoom = Math.max(map.getZoom(), 6.8);
    if (targetZoom > 13) targetZoom = 11;
    var flight = {
      center: [rec.lon, rec.lat],
      zoom: targetZoom,
      pitch: appState.projection === "globe3d" ? 20 : 0,
      padding: getCameraPadding(),
      speed: 1.4,
      curve: 1.3
    };
    // Restoring the canvas after an Android keyboard resize can interrupt
    // a flight mid-route. Set its destination before the sheet is revealed.
    if (instant) {
      map.jumpTo(flight);
      return;
    }
    // A tapped pin is already in view. Leave long-distance navigation unchanged.
    if (fromPin) {
      // MapLibre's reduced-motion flyTo fallback omits the new panel padding.
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        map.jumpTo(flight);
        return;
      }
      flight.duration = 240;
    }
    map.flyTo(flight);
  }

  function updateReadout(customText) {
    var el = document.getElementById("readout-text");
    if (!el) return;
    if (customText) { el.textContent = customText; return; }
    var layer = getActiveLayer();
    var placedCount = getActiveRecords().length - layerIndex().counts.unplaced;
    var projLabel = appState.projection === "globe3d" ? "3D 地球" : "2D 平面";
    var baseLabel = BASEMAP_SOURCES[appState.basemap] ? BASEMAP_SOURCES[appState.basemap].label : "离线矢量";
    var zoomStr = map ? (" · Z" + map.getZoom().toFixed(1)) : "";
    el.textContent = layer.displayName + " · " + placedCount + " 处落点 · " + projLabel + " " + baseLabel + zoomStr;
  }

  /* ========================================================================
     UI Renderers (Left Rail, Detail Card, Gallery, Timeline, Plaza, Table)
     ======================================================================== */
  function isRailVisible() {
    return appState.railOpen && (detailLayout !== "compact" || showRailWithCompactDetail);
  }

  function isParkedAndroidDrawer() {
    return window.StarMapAndroidBridge && isMobileViewport() && !appState.railOpen;
  }

  function syncDetailLayoutOffsets(open) {
    var tools = document.getElementById("map-tools");
    var displayBar = document.getElementById("map-display-bar");
    var shifted = open && !isMobileViewport();
    if (tools) tools.classList.toggle("shifted", shifted);
    if (displayBar) displayBar.classList.toggle("shifted", shifted);
    var next = !open ? "closed" : !shifted ? "mobile" : window.innerWidth <= 960 ? "compact" : "wide";
    if (next === detailLayout) return;

    // Two side panels leave no room for the pin on a narrow desktop or tablet.
    // Park the rail without changing the user's preference, including on resize.
    var previous = detailLayout;
    detailLayout = next;
    showRailWithCompactDetail = false;
    if (next === "compact" || previous === "compact") syncRailVisibility();

    // The initial flight supplies its own padding. A resize keeps the old
    // padding in MapLibre, which can put the selection behind the new panel.
    if (previous !== "closed" && (open || previous === "compact") &&
        appState.view === "map" && map && typeof map.setPadding === "function" &&
        isPlaced(getRecordById(appState.selectedEntryId))) {
      map.setPadding(getCameraPadding());
    }
  }

  function syncRailVisibility() {
    var rail = document.getElementById("left-rail");
    var btn = document.getElementById("btn-toggle-rail");
    var scrim = document.getElementById("mobile-scrim");
    var mobile = isMobileViewport();
    var visible = isRailVisible();
    rail.classList.toggle("collapsed", !visible);
    document.body.classList.toggle("rail-is-collapsed", !visible);
    if (mobile && visible) {
      rail.style.display = "flex";
    }
    if (btn) {
      btn.classList.toggle("active", visible);
      btn.setAttribute("aria-expanded", String(visible));
    }
    if (scrim) scrim.classList.toggle("open", mobile && visible);
  }

  function handleViewportWidthChange() {
    var nowMobile = isMobileViewport();
    if (!lastKnownMobileViewport && nowMobile) {
      if (appState.railOpen) {
        appState.railOpen = false;
        railAutoCollapsedOnNarrow = true;
      }
      closeMobileMenu();
    } else if (lastKnownMobileViewport && !nowMobile) {
      if (railAutoCollapsedOnNarrow) {
        appState.railOpen = true;
        railAutoCollapsedOnNarrow = false;
      }
      closeMobileMenu();
    }
    lastKnownMobileViewport = nowMobile;
    ["active-layer-popover", "layer-ctx-menu", "export-layer-popover"].forEach(function (id) {
      var pop = document.getElementById(id);
      if (pop) pop.classList.remove("open");
    });
  }

  function renderAll() {
    syncRailVisibility();
    syncWorkspaceChrome();
    if (appState.view !== "plaza") {
      renderRailStatsAndLayers();
      renderPlaceList();
    }
    if (appState.view === "map") {
      renderMapMarkers();
    }
    renderDetailCard();
    if (appState.view === "place_full") renderPlaceFullPage();
    if (appState.view === "gallery") renderGallery();
    if (appState.view === "timeline") renderTimeline();
    if (appState.view === "kanban") renderKanban();
    if (appState.view === "calendar") renderCalendar();
    if (appState.view === "plaza") renderPlaza();
    if (appState.view === "table") renderTable();
    if (appState.view === "map") updateReadout();
  }

  var pendingLayerCtxId = null;
  function renderRailStatsAndLayers() {
    const counts=layerIndex().counts;
    const visited=counts.visited, wishlist=counts.wishlist+counts.unplaced;
    document.getElementById("stat-visited").textContent = String(visited);
    document.getElementById("stat-wishlist").textContent = String(wishlist);
    document.getElementById("stat-layers").textContent = String(appState.layers.length);

    var badgeText = document.getElementById("runtime-badge-text");
    var badgeEl = document.getElementById("runtime-badge");
    if (badgeText) badgeText.textContent = appState.locale === "en" ? "Local Library" : appState.runtimeLabel;
    if (badgeEl) badgeEl.title = appState.runtimeTooltip;

    var pillsWrap = document.getElementById("layer-pills");
    // A phone starts with its drawer closed. Drop old labels immediately on
    // an access change, but build the button tree only when it can be used.
    if (isParkedAndroidDrawer()) {
      pillsWrap.replaceChildren();
      return;
    }
    var creations = [];
    var overlays = [];
    appState.layers.forEach(function (layer, idx) {
      var item = { layer: layer, idx: idx };
      if (layer.kind === "personal_overlay" || String(layer.layerId || "").indexOf("overlay:") === 0) overlays.push(item);
      else creations.push(item);
    });
    function renderLayerRows(list) {
      return list.map(function (entry) {
        var layer = entry.layer;
        var color = layer.color || LAYER_COLORS[entry.idx % LAYER_COLORS.length];
        var active = layer.layerId === appState.activeLayerId ? " active" : "";
        var count = layerRecordCount(layer.layerId);
        return (
          '<div class="layer-tree-row">' +
            '<button type="button" class="layer-chip' + active + '" data-layer-id="' + escapeHtml(layer.layerId) + '">' +
              '<span class="layer-chip-main"><span class="layer-dot" style="background:' + color + ';"></span>' +
              '<span class="layer-chip-title">' + escapeHtml(layer.displayName) + '</span></span>' +
              '<span class="layer-chip-count">' + count + '</span>' +
            '</button>' +
            '<button type="button" class="layer-more-btn" data-layer-ctx="' + escapeHtml(layer.layerId) + '" title="' + escapeHtml(tr("ctxRename", "图层操作")) + '" aria-label="图层操作">⋯</button>' +
          '</div>'
        );
      }).join("");
    }
    var html = '<div class="layer-group-label"><span>' + escapeHtml(tr("grpCreations", "我的创作")) + '</span><span>' + creations.length + '</span></div>' + renderLayerRows(creations);
    if (overlays.length) {
      html += '<div class="layer-group-label" style="margin-top:4px;"><span>' + escapeHtml(tr("grpOverlays", "我的记录（个人叠加）")) + '</span><span>' + overlays.length + '</span></div>' + renderLayerRows(overlays);
    }
    pillsWrap.innerHTML = html;

    pillsWrap.querySelectorAll(".layer-chip").forEach(function (btn) {
      btn.addEventListener("click", function () {
        selectLayer(btn.getAttribute("data-layer-id"));
      });
    });
    pillsWrap.querySelectorAll("[data-layer-ctx]").forEach(function (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        pendingLayerCtxId = btn.getAttribute("data-layer-ctx");
        var menu = document.getElementById("layer-ctx-menu");
        var delBtn = document.getElementById("ctx-delete-layer");
        var recCount = recordsFor(pendingLayerCtxId).length;
        if (delBtn) delBtn.hidden = recCount > 0 || appState.layers.length <= 1;
        var rect = btn.getBoundingClientRect();
        var maxLeft = Math.max(8, window.innerWidth - 240);
        var maxTop = Math.max(8, window.innerHeight - 180);
        menu.style.left = Math.max(8, Math.min(rect.left, maxLeft)) + "px";
        menu.style.top = Math.max(8, Math.min(rect.bottom + 4, maxTop)) + "px";
        menu.classList.add("open");
      });
    });
  }

  function bindWindow(scroller,draw) {
    let scheduled=false;
    function refresh() {
      if (scheduled) return;
      scheduled=true;
      requestAnimationFrame(()=>{
        scheduled=false;
        if (scroller.clientHeight) draw();
      });
    }
    scroller.addEventListener("scroll",refresh,{passive:true});
    new ResizeObserver(([entry])=>{
      if (entry.contentRect.height) scroller.viewportHeight=entry.contentRect.height;
      refresh();
    }).observe(scroller);
  }
  function recordPage(container,rows) {
    const size=48;
    if (container.sourceRows!==getFilteredRecords()) container.pageNumber=0;
    container.sourceRows=getFilteredRecords();
    let nav=el(container.id+"-nav");
    if (nav) nav.remove();
    if (rows.length<=size) return rows;
    const pages=Math.ceil(rows.length/size);
    const page=Math.min(container.pageNumber || 0,pages-1);
    nav=document.createElement("nav");
    nav.className="record-pager";
    nav.id=container.id+"-nav";
    nav.innerHTML='<button class="btn-ghost" type="button">上一页</button><span></span><button class="btn-ghost" type="button">下一页</button>';
    nav.children[1].textContent=(page+1)+" / "+pages;
    for (const offset of [-1,1]) {
      const button=nav.children[offset+1];
      button.disabled=page+offset<0 || page+offset>=pages;
      button.onclick=()=>{
        container.pageNumber=page+offset;
        container.closest(".page-overlay").scrollTop=0;
        renderAll();
      };
    }
    container.after(nav);
    return rows.slice(page*size,page*size+size);
  }
  function scheduleRailCrossSearchTick(session) {
    if (railSearchTimer !== null) clearTimeout(railSearchTimer);
    railSearchTimer = setTimeout(function () {
      railSearchTimer = null;
      if (!railCrossSession || railCrossSession !== session) return;
      if (session.token !== railSearchSeq || session.epoch !== accessState.epoch ||
          appState.searchScope !== "my_library" || String(appState.search || "").trim() !== session.trimmed) {
        return;
      }
      if (computeAuthorizedLibrarySig(session.layers) !== session.policySig) {
        renderPlaceList(false);
        return;
      }
      stepProgressiveLibrarySearch(session, COLD_TICK_BUDGET_MS, COLD_TICK_BUDGET_MS, Infinity);
      if (session.token !== railSearchSeq || session.epoch !== accessState.epoch) return;
      paintRailCrossList(session, false);
      if (!session.done) scheduleRailCrossSearchTick(session);
    }, 0);
  }

  function paintRailCrossList(session, scrollOnly) {
    var listEl = el("place-list");
    if (!listEl || !session) return;
    var total = session.totalHits;
    var win = model.windowRange(total, listEl.scrollTop, listEl.clientHeight, 68);
    var span = "cross:" + session.token + ":" + total + ":" + win.start + ":" + win.end;
    if (scrollOnly && listEl.dataset.span === span) return;
    listEl.dataset.span = span;
    if (total === 0) {
      listEl.innerHTML =
        '<div style="padding:26px 12px;text-align:center;color:var(--ink-muted);font-size:12.5px;line-height:1.6;">' +
        escapeHtml(!session.done
          ? (appState.locale === "en" ? "Searching authorized layers…" : "正在跨图层检索…")
          : (appState.locale === "en" ? "No matching records across your library" : "全部已授权图层中暂无匹配记录")) +
        '</div>';
      return;
    }
    var visible = sliceGroupHits(session.groups, win.start, win.end - win.start);
    listEl.innerHTML = visible.map(function (item) {
      var layer = item.layer;
      var rec = toDisplayRecord(item.row, item.isRaw);
      var readable = getReadableFieldsForLayer(layer.layerId);
      var st = statusMeta(rec);
      var active = (rec.entryId === appState.selectedEntryId && layer.layerId === appState.activeLayerId) ? " active" : "";
      var favMark = isFavorite(rec.entryId) ? '<span style="color:#fbbf24;font-size:11px;">★</span>' : "";
      var titleText = getVisibleTitleForLayer(layer, rec, readable) || (appState.locale === "en" ? "Untitled Place" : "未命名地点");
      var locText = getVisibleLocationForLayer(layer, rec, readable);
      var matched = resolveMatchedFields(layer, rec, session.foldedQuery, readable)[0] || null;
      var matchHtml = matched
        ? '<span class="place-mini-match" data-matched-field-key="' + escapeHtml(matched.key) + '" data-matched-field-label="' + escapeHtml(matched.label) + '">' +
            escapeHtml(matched.label + ": " + matched.snippet) +
          '</span>'
        : '';
      return (
        '<div class="place-mini' + active + '" data-entry-id="' + escapeHtml(rec.entryId) + '" data-layer-id="' + escapeHtml(layer.layerId) + '"' +
          (matched ? (' data-matched-field-key="' + escapeHtml(matched.key) + '" data-matched-field-label="' + escapeHtml(matched.label) + '"') : '') + '>' +
          '<div class="place-thumb">' + renderCoverMedia(rec) + '</div>' +
          '<div class="place-mini-body">' +
            '<div class="place-mini-title">' + escapeHtml(titleText) + ' ' + favMark + '</div>' +
            '<div class="place-mini-meta">' +
              '<span class="place-mini-layer">' + escapeHtml(layer.displayName || layer.layerId) + '</span>' +
              (locText ? ('<span>' + escapeHtml(locText) + '</span>') : '') +
              matchHtml +
            '</div>' +
          '</div>' +
          '<span class="place-status-dot" style="background:' + st.color + ';" title="' + escapeHtml(st.label) + '"></span>' +
        '</div>'
      );
    }).join("");

    if (win.top) listEl.insertAdjacentHTML("afterbegin", '<div aria-hidden="true" style="height:' + win.top + 'px"></div>');
    if (win.bottom) listEl.insertAdjacentHTML("beforeend", '<div aria-hidden="true" style="height:' + win.bottom + 'px"></div>');
    listEl.querySelectorAll(".place-mini").forEach(function (rowEl) {
      rowEl.addEventListener("click", function () {
        if (isMobileViewport()) {
          appState.railOpen = false;
          syncRailVisibility();
        }
        var lid = rowEl.getAttribute("data-layer-id");
        var eid = rowEl.getAttribute("data-entry-id");
        jumpToSearchResult(lid, eid);
      });
    });
  }

  function renderPlaceList(scrollOnly=false) {
    if (isParkedAndroidDrawer()) {
      cancelPendingRailSearch();
      el("place-list").replaceChildren();
      return;
    }
    var railVisible = appState.view === "map" ||
      (isMobileViewport() && appState.railOpen) ||
      (appState.view !== "plaza" && !isMobileViewport() && appState.layoutMode !== "floating");
    if (!railVisible) return;
    const listEl=el("place-list");
    if (resetRailOnShow) {
      listEl.scrollTop=0;
      resetRailOnShow=false;
    }
    const trimmedSearch = String(appState.search || "").trim();
    if (trimmedSearch && appState.searchScope === "my_library") {
      if (scrollOnly && railCrossSession && railCrossSession.trimmed === trimmedSearch && railCrossSession.epoch === accessState.epoch) {
        paintRailCrossList(railCrossSession, true);
        return;
      }
      var accessibleLayers = appState.layers.filter(function (l) { return isLayerAccessible(l.layerId); });
      var liveSig = computeAuthorizedLibrarySig(accessibleLayers);
      if (!railCrossSession || railCrossSession.trimmed !== trimmedSearch || railCrossSession.epoch !== accessState.epoch || railCrossSession.policySig !== liveSig) {
        cancelPendingRailSearch();
        var totalRows = 0, unindexedRows = 0;
        for (var li = 0; li < accessibleLayers.length; li++) {
          var lid = accessibleLayers[li].layerId;
          var cnt = layerRecordCount(lid);
          totalRows += cnt;
          var c = crossLayerIndexes.get(lid);
          var s = getLayerSearchSignature(accessibleLayers[li]);
          if (!c || c.sig !== s || !c.index || !c.index.isFullyIndexed()) unindexedRows += cnt;
        }
        railCrossSession = {
          token: railSearchSeq,
          epoch: accessState.epoch,
          policySig: liveSig,
          trimmed: trimmedSearch,
          foldedQuery: foldText(trimmedSearch),
          layers: accessibleLayers,
          groups: [],
          totalHits: 0,
          scannedRows: 0,
          totalRows: totalRows,
          layerCursor: 0,
          currentLayerStarted: false,
          currentLayerGroup: null,
          done: false
        };
        if (unindexedRows <= COLD_SYNC_THRESHOLD) {
          stepProgressiveLibrarySearch(railCrossSession, Infinity, Infinity, Infinity);
        } else {
          stepProgressiveLibrarySearch(railCrossSession, COLD_FIRST_BATCH_BUDGET_MS, COLD_FIRST_MAX_BUDGET_MS, 20);
        }
      }
      paintRailCrossList(railCrossSession, scrollOnly);
      if (railCrossSession && !railCrossSession.done) scheduleRailCrossSearchTick(railCrossSession);
      return;
    }
    if (railCrossSession) cancelPendingRailSearch();

    const filtered=getFilteredRecords();
    const win=model.windowRange(filtered.length,listEl.scrollTop,listEl.clientHeight,68);
    const span=win.start+":"+win.end+":"+trimmedSearch;
    if (scrollOnly && listEl.dataset.span===span) return;
    listEl.dataset.span=span;
    // Spacer children contribute to scrollHeight only. Padding on this flex
    // item would expand clientHeight and feed the whole layer back into resize.
    if (filtered.length === 0) {
      listEl.innerHTML =
        '<div style="padding:26px 12px;text-align:center;color:var(--ink-muted);font-size:12.5px;line-height:1.6;">' +
        (appState.locale === "en"
          ? 'No matching records<br/>Click "+ New" or explore Discover Plaza'
          : '暂无符合条件的记录<br/>点击「＋ 新建」或前往发现广场复刻主题地图') +
        '</div>';
      return;
    }

    const activeLayer = getActiveLayer();
    const readable = getReadableFieldsForLayer(activeLayer && activeLayer.layerId);
    const foldedQuery = trimmedSearch ? foldText(trimmedSearch) : "";

    listEl.innerHTML = filtered.slice(win.start,win.end).map(function (rec) {
      var st = statusMeta(rec);
      var active = rec.entryId === appState.selectedEntryId ? " active" : "";
      var favMark = isFavorite(rec.entryId) ? '<span style="color:#fbbf24;font-size:11px;">★</span>' : "";
      var pinBtn = !isPlaced(rec)
        ? '<button type="button" class="pin-place-btn" data-place-id="' + escapeHtml(rec.entryId) + '">定图</button>'
        : "";
      var visibleTitle = getVisibleTitleForLayer(activeLayer, rec, readable);
      var locText = getVisibleLocationForLayer(activeLayer, rec, readable) || getRecordCity(rec);
      var matched = foldedQuery ? (resolveMatchedFields(activeLayer, rec, foldedQuery, readable)[0] || null) : null;
      var metaInner = foldedQuery
        ? ('<span class="place-mini-layer">' + escapeHtml(activeLayer.displayName || activeLayer.layerId) + '</span>' +
           (locText ? ('<span>' + escapeHtml(locText) + '</span>') : '') +
           (matched ? ('<span class="place-mini-match" data-matched-field-key="' + escapeHtml(matched.key) + '" data-matched-field-label="' + escapeHtml(matched.label) + '">' + escapeHtml(matched.label + ": " + matched.snippet) + '</span>') : ''))
        : ('<span>' + escapeHtml(getRecordCity(rec)) + '</span>');
      return (
        '<div class="place-mini' + active + '" data-entry-id="' + escapeHtml(rec.entryId) + '" data-layer-id="' + escapeHtml(activeLayer.layerId || "") + '"' +
          (matched ? (' data-matched-field-key="' + escapeHtml(matched.key) + '" data-matched-field-label="' + escapeHtml(matched.label) + '"') : '') + '>' +
          '<div class="place-thumb">' + renderCoverMedia(rec) + '</div>' +
          '<div class="place-mini-body">' +
            '<div class="place-mini-title">' + escapeHtml(visibleTitle) + ' ' + favMark + '</div>' +
            '<div class="place-mini-meta">' + metaInner + '</div>' +
          '</div>' +
          (pinBtn || ('<span class="place-status-dot" style="background:' + st.color + ';" title="' + escapeHtml(st.label) + '"></span>')) +
        '</div>'
      );
    }).join("");

    if (win.top) listEl.insertAdjacentHTML("afterbegin",'<div aria-hidden="true" style="height:'+win.top+'px"></div>');
    if (win.bottom) listEl.insertAdjacentHTML("beforeend",'<div aria-hidden="true" style="height:'+win.bottom+'px"></div>');
    listEl.querySelectorAll(".place-mini").forEach(function (row) {
      row.addEventListener("click", function () {
        if (isMobileViewport()) {
          appState.railOpen = false;
          syncRailVisibility();
        }
        var eid = row.getAttribute("data-entry-id");
        if (appState.view !== "map") setView("map");
        selectEntry(eid, { openDetail: true, fly: true });
      });
    });

    listEl.querySelectorAll(".pin-place-btn").forEach(function (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        if (isMobileViewport()) {
          appState.railOpen = false;
          syncRailVisibility();
        }
        var id = btn.getAttribute("data-place-id");
        selectEntry(id, { openDetail: true, fly: false });
        setPickLocationMode(true);
      });
    });
  }

  function renderDetailCard(fromPin) {
    var card = document.getElementById("detail-card");
    var rec = getRecordById(appState.selectedEntryId);
    var shouldOpen = appState.detailOpen && appState.view === "map" && Boolean(rec);

    document.body.classList.toggle("pin-selected", shouldOpen && fromPin === true);
    card.classList.toggle("open", shouldOpen);
    syncDetailLayoutOffsets(shouldOpen);
    if (!shouldOpen) {
      // Purge stale summaries/values from the hidden detail card so revoked or switched-account data never lingers in DOM
      if (el("detail-cover-art")) el("detail-cover-art").innerHTML = "";
      if (el("detail-status-pill")) el("detail-status-pill").textContent = "";
      if (el("detail-title")) el("detail-title").textContent = "";
      if (el("detail-sub")) el("detail-sub").textContent = "";
      if (el("detail-tags")) el("detail-tags").innerHTML = "";
      if (el("detail-story")) el("detail-story").textContent = "";
      if (el("detail-field-blocks")) el("detail-field-blocks").innerHTML = "";
      if (el("detail-coord-text")) el("detail-coord-text").textContent = "";
      if (el("detail-rep-count")) el("detail-rep-count").textContent = "0";
      var editForm = el("detail-edit-form");
      if (editForm) {
        editForm.classList.remove("visible");
        delete editForm.dataset.entryId;
      }
      ["edit-title", "edit-material", "edit-year", "edit-coord", "edit-note"].forEach(function (fid) {
        if (el(fid)) el(fid).value = "";
      });
      if (el("edit-fields")) el("edit-fields").innerHTML = "";
      if (el("edit-error-banner")) {
        el("edit-error-banner").textContent = "";
        el("edit-error-banner").hidden = true;
      }
      if (el("btn-detail-use-center")) el("btn-detail-use-center").style.display = "none";
      return;
    }

    var st = statusMeta(rec);
    var fav = isFavorite(rec.entryId);
    document.getElementById("detail-cover-art").innerHTML = renderCoverMedia(rec);
    document.getElementById("detail-status-pill").textContent = st.label;
    document.getElementById("detail-title").textContent = rec.title || "未命名地点";
    document.getElementById("detail-sub").textContent =
      getRecordCity(rec) + (rec.year ? "  ·  " + rec.year : "");

    var favBtn = document.getElementById("btn-detail-fav");
    favBtn.classList.toggle("fav-active", fav);
    favBtn.innerHTML = fav ? STAR_FILLED_SVG : STAR_OUTLINE_SVG;

    var isVisited = st.key === "visited";
    document.getElementById("detail-toggle-label").textContent = isVisited ? tr("actMarkFollow", "标为待跟进") : tr("actMarkDoc", "标为已记录");

    var tags = [];
    var layer = getActiveLayer();
    if (layer && layer.displayName) tags.push("# " + layer.displayName);
    if (rec.material) tags.push(formatTagLabel(rec.material));
    if (rec.year) tags.push(String(rec.year) + " 年");
    tags.push(isPlaced(rec) ? "精确落点" : "待地图落点");

    document.getElementById("detail-tags").innerHTML = tags.map(function (t) {
      return '<span class="hobby-tag">' + escapeHtml(t) + '</span>';
    }).join("");

    document.getElementById("detail-story").textContent = getRecordNote(rec);
    const keys=layer.panels?.find(p=>p.id==="place")?.fieldKeys;
    const extras=custom().filter(f=>(!keys || keys.includes(f.key)) && rec.values?.[f.key]!=null)
      .map(f=>fieldLabel(f)+" · "+displayedValue(f,rec.values[f.key]));
    if (layer.reverseLink) {
      const {sourceLayerId,fieldKey}=layer.reverseLink;
      const observations=recordsFor(sourceLayerId);
      let count=0, placed=0;
      for (const row of observations) if (row.values?.[fieldKey]===rec.entryId) {
        count++;
        if (isPlaced(row)) placed++;
      }
      extras.push("关联观测 "+count+" 次 · 已定位 "+placed+" 次");
    }
    for (const value of extras) {
      const p=document.createElement("div"); p.textContent=value;
      document.getElementById("detail-story").appendChild(p);
    }
    if (rec.values && rec.values._preservedRaw && typeof rec.values._preservedRaw === "object" && !Array.isArray(rec.values._preservedRaw)) {
      var rawEntries = Object.entries(rec.values._preservedRaw).filter(function (kv) { return kv[1] != null && kv[1] !== ""; });
      if (rawEntries.length) {
        var rawDiv = document.createElement("div");
        rawDiv.dataset.preservedRaw = "1";
        rawDiv.textContent = "保留原文 · " + rawEntries.map(function (kv) { return kv[0] + ": " + kv[1]; }).join(" | ");
        document.getElementById("detail-story").appendChild(rawDiv);
      }
    }
    renderDetailFieldBlocks(layer, rec);
    var repCountEl = document.getElementById("detail-rep-count");
    if (repCountEl) {
      var repArr = Array.isArray(rec.values && rec.values._repeatable) ? rec.values._repeatable : [];
      repCountEl.textContent = String(repArr.length);
    }
    document.getElementById("detail-coord-text").textContent = isPlaced(rec)
      ? rec.lat.toFixed(4) + ", " + rec.lon.toFixed(4)
      : (appState.locale === "en" ? "Unplaced (fill map center or pick on map)" : "待定位（可填入当前中心或点图落点）");
    document.getElementById("btn-detail-fly").style.display = isPlaced(rec) ? "inline-flex" : "none";
    var btnDetailCenter = document.getElementById("btn-detail-use-center");
    if (btnDetailCenter) {
      btnDetailCenter.style.display = isPlaced(rec) ? "none" : "inline-flex";
      btnDetailCenter.disabled = Boolean(backfillCenterInFlight || failed);
    }

    var form = document.getElementById("detail-edit-form");
    form.classList.toggle("visible", appState.editDrawerOpen);
    if (!appState.editDrawerOpen) {
      if (form.dataset.entryId && form.dataset.entryId !== rec.entryId) {
        delete form.dataset.entryId;
      }
      if (el("edit-error-banner")) {
        el("edit-error-banner").textContent = "";
        el("edit-error-banner").hidden = true;
      }
    }
    if (appState.editDrawerOpen && form.dataset.entryId !== rec.entryId) {
      form.dataset.entryId = rec.entryId;
      document.getElementById("edit-title").value = rec.title || "";
      document.getElementById("edit-material").value = formatTagLabel(rec.material || "");
      document.getElementById("edit-year").value = rec.year != null ? String(rec.year) : "";
      document.getElementById("edit-status").value = rec.status || "visited";
      document.getElementById("edit-coord").value = isPlaced(rec)
        ? rec.lat + ", " + rec.lon
        : "";
      document.getElementById("edit-note").value = getRawRecordNote(rec);
      renderFields("edit-fields",rec);
    }
  }

  function renderGallery() {
    var layer = getActiveLayer();
    var records = getFilteredRecords();
    document.getElementById("gallery-sub").textContent =
      "当前图层「" + layer.displayName + "」共收藏 " + records.length + " 处灵感坐标，点击卡片直接飞往 3D 地球";

    var grid = document.getElementById("gallery-grid");
    grid.innerHTML = recordPage(grid,records).map(function (rec) {
      var st = statusMeta(rec);
      var fav = isFavorite(rec.entryId);
      var tagLabel = formatTagLabel(rec.material) || layer.displayName;
      return (
        '<article class="polaroid-card" data-entry-id="' + escapeHtml(rec.entryId) + '">' +
          '<div class="polaroid-media">' +
            renderCoverMedia(rec) +
            '<div class="polaroid-float-top">' +
              '<span class="polaroid-badge">' + escapeHtml(st.label) + '</span>' +
              '<div style="display:inline-flex;align-items:center;gap:6px;">' +
                '<span class="polaroid-badge">' + escapeHtml(tagLabel) + '</span>' +
                '<button type="button" class="polaroid-fav-btn' + (fav ? " fav-active" : "") + '" data-fav-id="' + escapeHtml(rec.entryId) + '" aria-label="收藏星标">' +
                  (fav ? STAR_FILLED_SVG : STAR_OUTLINE_SVG) +
                '</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<div class="polaroid-body">' +
            '<h3 class="polaroid-title">' + escapeHtml(rec.title) + '</h3>' +
            '<p class="polaroid-note">' + escapeHtml(getRecordNote(rec)) + '</p>' +
            '<div class="polaroid-footer">' +
              '<span>' + escapeHtml(getRecordCity(rec)) + '</span>' +
              '<span>' + (rec.year ? escapeHtml(String(rec.year)) : "—") + '</span>' +
            '</div>' +
          '</div>' +
        '</article>'
      );
    }).join("");

    grid.querySelectorAll(".polaroid-card").forEach(function (card) {
      card.addEventListener("click", function () {
        var id = card.getAttribute("data-entry-id");
        setView("map");
        selectEntry(id, { openDetail: true, fly: true });
      });
    });

    grid.querySelectorAll(".polaroid-fav-btn").forEach(function (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        toggleFavorite(btn.getAttribute("data-fav-id"));
      });
    });
  }

  function renderKanban() {
    var board = document.getElementById("kanban-board");
    if (!board) return;
    var layer = getActiveLayer();
    var records = getFilteredRecords();
    var isEn = appState.locale === "en";
    var selectFields = custom().filter(function (f) { return f.type === "select" && Array.isArray(f.options) && f.options.length; });
    var groupSel = document.getElementById("kanban-group-by");
    if (groupSel) {
      var validKeys = ["f_status"].concat(selectFields.map(function (f) { return f.key; }));
      if (!validKeys.includes(appState.kanbanGroupBy)) appState.kanbanGroupBy = "f_status";
      groupSel.innerHTML = '<option value="f_status">' + escapeHtml(isEn ? "Status" : "记录状态") + '</option>' +
        selectFields.map(function (f) {
          return '<option value="' + escapeHtml(f.key) + '">' + escapeHtml(fieldLabel(f)) + '</option>';
        }).join("");
      groupSel.value = appState.kanbanGroupBy;
    }

    var groupKey = appState.kanbanGroupBy || "f_status";
    var customGroupField = groupKey !== "f_status" ? selectFields.find(function (f) { return f.key === groupKey; }) : null;
    var sub = document.getElementById("kanban-sub");
    if (sub) {
      sub.textContent = isEn
        ? ("\"" + layer.displayName + "\" · " + records.length + " records · Drag cards between columns to update single-source fields")
        : ("「" + layer.displayName + "」共 " + records.length + " 条记录 · 支持拖拽卡片跨列流转，仅更新单源字段，不增加重复记录");
    }

    var columns = customGroupField
      ? customGroupField.options.map(function (opt) { return { key: String(model.optionId(opt)), title: model.optionLabel(opt) }; })
          .concat([{ key: "__unset__", title: isEn ? "Unassigned" : "未分组" }])
      : [
          { key: "queued", title: tr("stFollowup", "待跟进") },
          { key: "visited", title: tr("stDocumented", "已记录") },
          { key: "revisit", title: tr("stPriority", "重点关注") },
          { key: "draft", title: isEn ? "Draft / Other" : "草稿 / 其他" }
        ];

    var buckets = Object.create(null);
    columns.forEach(function (c) { buckets[c.key] = []; });
    records.forEach(function (rec) {
      var val = customGroupField
        ? (rec.values && rec.values[groupKey] != null && rec.values[groupKey] !== "" ? String(rec.values[groupKey]) : "__unset__")
        : rec.status;
      var k = buckets[val] ? val : (customGroupField ? "__unset__" : "draft");
      buckets[k].push(rec);
    });

    function moveCardToColumn(entryId, targetColKey) {
      var rec = getRecordById(entryId);
      if (!rec) return;
      rememberRow(rec);
      if (customGroupField) {
        rec.values = Object.assign({}, rec.values || {});
        if (targetColKey === "__unset__") delete rec.values[groupKey];
        else rec.values[groupKey] = targetColKey;
        saveRow(rec, isEn ? "Group updated" : "分组字段已同步更新");
      } else {
        rec.status = targetColKey;
        rec.values = Object.assign({}, rec.values || {}, { f_status: targetColKey });
        saveRow(rec, isEn ? "Status updated" : "状态已同步更新");
      }
      renderAll();
    }

    var colDotColors = { queued: "#fbbf24", visited: "#34d399", revisit: "#38bdf8", draft: "#71717a", __unset__: "#71717a" };
    board.innerHTML = columns.map(function (col, colIdx) {
      var list = buckets[col.key] || [];
      var dotColor = colDotColors[col.key] || LAYER_COLORS[colIdx % LAYER_COLORS.length];
      var nextCol = columns[(colIdx + 1) % columns.length];
      var cards = list.map(function (rec) {
        var nextKey = customGroupField
          ? nextCol.key
          : (col.key === "queued" ? "visited" : (col.key === "visited" ? "revisit" : "queued"));
        var nextLabel = customGroupField
          ? ("→ " + nextCol.title)
          : (nextKey === "visited" ? ("→ " + tr("stDocumented", "已记录")) : (nextKey === "revisit" ? ("→ " + tr("stPriority", "重点关注")) : ("→ " + tr("stFollowup", "待跟进"))));
        return (
          '<article class="kanban-card" draggable="true" data-kanban-entry-id="' + escapeHtml(rec.entryId) + '">' +
            '<div class="kanban-card-top">' +
              '<span class="kanban-card-thumb">' + renderCoverMedia(rec) + '</span>' +
              '<div style="min-width:0;flex:1;">' +
                '<div class="kanban-card-title" data-kanban-full="' + escapeHtml(rec.entryId) + '">' + escapeHtml(rec.title) + '</div>' +
                '<div class="kanban-card-meta">' + escapeHtml(getRecordCity(rec) || tr("stUnplaced", "待定位")) + (rec.year ? " · " + escapeHtml(String(rec.year)) : "") + '</div>' +
              '</div>' +
            '</div>' +
            '<div class="kanban-card-foot">' +
              '<button type="button" class="kanban-ghost-act" data-kanban-move="' + escapeHtml(rec.entryId) + '" data-kanban-next="' + escapeHtml(nextKey) + '">' + escapeHtml(nextLabel) + '</button>' +
              '<div class="kanban-card-hover-acts">' +
                '<button type="button" class="kanban-ghost-act" data-kanban-full="' + escapeHtml(rec.entryId) + '">' + escapeHtml(tr("btnFullPage", "完整页")) + '</button>' +
                '<button type="button" class="kanban-ghost-act" data-kanban-open="' + escapeHtml(rec.entryId) + '">' + escapeHtml(isEn ? "Map" : "定位") + '</button>' +
              '</div>' +
            '</div>' +
          '</article>'
        );
      }).join("") || '<div class="kanban-empty-drop">' + escapeHtml(isEn ? "Drop here" : "拖拽至此") + '</div>';
      return (
        '<div class="kanban-col" data-kanban-col="' + escapeHtml(col.key) + '">' +
          '<div class="kanban-col-head"><span class="kanban-col-title"><i class="kanban-col-dot" style="background:' + dotColor + ';"></i>' + escapeHtml(col.title) + '</span><span class="kanban-col-count">' + list.length + '</span></div>' +
          cards +
        '</div>'
      );
    }).join("");

    board.querySelectorAll("[data-kanban-move]").forEach(function (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        moveCardToColumn(btn.getAttribute("data-kanban-move"), btn.getAttribute("data-kanban-next"));
      });
    });
    board.querySelectorAll("[data-kanban-open]").forEach(function (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var id = btn.getAttribute("data-kanban-open");
        setView("map");
        selectEntry(id, { openDetail: true, fly: true });
      });
    });
    board.querySelectorAll("[data-kanban-full]").forEach(function (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        openPlaceFullPage(btn.getAttribute("data-kanban-full"), "overview");
      });
    });

    // HTML5 Drag & Drop across Kanban columns
    var draggedId = null;
    board.querySelectorAll(".kanban-card[draggable='true']").forEach(function (card) {
      card.addEventListener("dragstart", function (ev) {
        draggedId = card.getAttribute("data-kanban-entry-id");
        card.classList.add("dragging");
        if (ev.dataTransfer) {
          ev.dataTransfer.effectAllowed = "move";
          ev.dataTransfer.setData("text/plain", draggedId || "");
        }
      });
      card.addEventListener("dragend", function () {
        card.classList.remove("dragging");
        board.querySelectorAll(".kanban-col.drop-hover").forEach(function (c) { c.classList.remove("drop-hover"); });
      });
    });
    board.querySelectorAll(".kanban-col").forEach(function (colEl) {
      colEl.addEventListener("dragover", function (ev) {
        ev.preventDefault();
        colEl.classList.add("drop-hover");
      });
      colEl.addEventListener("dragleave", function () {
        colEl.classList.remove("drop-hover");
      });
      colEl.addEventListener("drop", function (ev) {
        ev.preventDefault();
        colEl.classList.remove("drop-hover");
        var id = (ev.dataTransfer && ev.dataTransfer.getData("text/plain")) || draggedId;
        var targetCol = colEl.getAttribute("data-kanban-col");
        if (id && targetCol) moveCardToColumn(id, targetCol);
      });
    });
  }

  function extractRecordDate(rec) {
    if (!rec) return null;
    var v = rec.values || {};
    var raw = v.f_date || v.visit_on || v.observed_on || v.visit_date || v.date;
    if (raw && /^\d{4}-\d{2}-\d{2}/.test(String(raw))) {
      return String(raw).slice(0, 10);
    }
    if (Array.isArray(v._repeatable) && v._repeatable.length) {
      for (var i = v._repeatable.length - 1; i >= 0; i--) {
        if (v._repeatable[i].date && /^\d{4}-\d{2}-\d{2}/.test(String(v._repeatable[i].date))) {
          return String(v._repeatable[i].date).slice(0, 10);
        }
      }
    }
    return null;
  }

  function renderCalendar() {
    var grid = document.getElementById("calendar-grid");
    var monthPanel = document.getElementById("calendar-month-panel");
    var wsEl = document.getElementById("calendar-workspace");
    if (!grid) return;
    var layer = getActiveLayer();
    var records = getFilteredRecords();
    var isEn = appState.locale === "en";
    var sub = document.getElementById("calendar-sub");
    if (sub) {
      sub.textContent = isEn
        ? ("\"" + layer.displayName + "\" · " + records.length + " records across calendar month & date archive")
        : ("「" + layer.displayName + "」共 " + records.length + " 条记录 · 月历网格与按期归档实时联动");
    }

    var mode = appState.calendarMode || "split";
    if (wsEl) {
      wsEl.classList.remove("mode-split", "mode-month", "mode-buckets");
      wsEl.classList.add("mode-" + mode);
    }
    document.querySelectorAll("#cal-mode-tabs [data-cal-mode]").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-cal-mode") === mode);
    });

    // Render Real 7-Column Month Grid
    var year = appState.calendarYear;
    var month = appState.calendarMonth; // 0-11
    var lbl = document.getElementById("cal-month-label");
    if (lbl) {
      var enMonths = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      lbl.textContent = isEn ? (enMonths[month] + " " + year) : (year + " 年 " + (month + 1) + " 月");
    }

    if (monthPanel) {
      var byDay = Object.create(null);
      records.forEach(function (rec) {
        var dStr = extractRecordDate(rec);
        if (dStr) {
          if (!byDay[dStr]) byDay[dStr] = [];
          byDay[dStr].push(rec);
        }
      });
      var firstDay = new Date(year, month, 1);
      var startWeekday = (firstDay.getDay() + 6) % 7; // Mon=0..Sun=6
      var daysInMonth = new Date(year, month + 1, 0).getDate();
      var prevMonthDays = new Date(year, month, 0).getDate();
      var today = new Date();
      var todayKey = today.getFullYear() + "-" + String(today.getMonth() + 1).padStart(2, "0") + "-" + String(today.getDate()).padStart(2, "0");

      var weekdays = isEn ? ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] : ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
      var cells = [];
      for (var p = startWeekday - 1; p >= 0; p--) {
        cells.push({ day: prevMonthDays - p, key: "", other: true });
      }
      for (var d = 1; d <= daysInMonth; d++) {
        var key = year + "-" + String(month + 1).padStart(2, "0") + "-" + String(d).padStart(2, "0");
        cells.push({ day: d, key: key, other: false });
      }
      var rem = (7 - (cells.length % 7)) % 7;
      for (var nx = 1; nx <= rem; nx++) {
        cells.push({ day: nx, key: "", other: true });
      }

      monthPanel.innerHTML =
        '<div class="cal-weekdays">' + weekdays.map(function (w) { return '<div>' + w + '</div>'; }).join("") + '</div>' +
        '<div class="cal-days-grid">' + cells.map(function (c) {
          var evs = c.key && byDay[c.key] ? byDay[c.key] : [];
          var cls = "cal-day-cell" + (c.other ? " is-other-month" : "") + (c.key === todayKey ? " is-today" : "");
          return (
            '<div class="' + cls + '"' + (c.key ? (' data-cal-day="' + c.key + '"') : '') + '>' +
              '<div class="cal-day-num">' + c.day + '</div>' +
              evs.slice(0, 3).map(function (rec) {
                return '<button type="button" class="cal-day-pill" data-cal-open-full="' + escapeHtml(rec.entryId) + '" title="' + escapeHtml(rec.title) + '">' + escapeHtml(rec.title) + '</button>';
              }).join("") +
              (evs.length > 3 ? ('<div style="font-size:10px;color:var(--ink-muted);">+' + (evs.length - 3) + '</div>') : '') +
            '</div>'
          );
        }).join("") + '</div>';

      monthPanel.querySelectorAll("[data-cal-open-full]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          openPlaceFullPage(btn.getAttribute("data-cal-open-full"), "overview");
        });
      });
    }

    // Archive Buckets (kept intact for dated, year-only, and undated records + E2E contract)
    var groups = new Map();
    records.forEach(function (rec) {
      var rawDate = extractRecordDate(rec);
      var key = rawDate ? String(rawDate).slice(0, 7) : (rec.year ? String(rec.year) + (isEn ? "" : " 年") : (isEn ? "Undated" : "未设日期"));
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(rec);
    });
    var sortedKeys = Array.from(groups.keys()).sort(function (a, b) { return b.localeCompare(a); });
    grid.innerHTML = sortedKeys.map(function (key) {
      var list = groups.get(key);
      return (
        '<div class="calendar-bucket" data-calendar-bucket="' + escapeHtml(key) + '">' +
          '<div class="calendar-bucket-title">' + escapeHtml(key) + '（' + list.length + '）</div>' +
          list.map(function (rec) {
            return (
              '<div class="calendar-item" data-calendar-entry="' + escapeHtml(rec.entryId) + '">' +
                '<strong>' + escapeHtml(rec.title) + '</strong>' +
                '<span style="color:var(--ink-muted);">' + escapeHtml(statusMeta(rec).label) + '</span>' +
              '</div>'
            );
          }).join("") +
        '</div>'
      );
    }).join("") || '<div style="font-size:13px;color:var(--ink-muted);">' + escapeHtml(isEn ? "No records in this layer yet" : "当前图层暂无可按日期展示的记录") + '</div>';

    grid.querySelectorAll("[data-calendar-entry]").forEach(function (item) {
      item.addEventListener("click", function () {
        var id = item.getAttribute("data-calendar-entry");
        setView("map");
        selectEntry(id, { openDetail: true, fly: true });
      });
    });
  }

  function ScopedSearchHit(layer, row, title, foldedQuery, readableFields, isRaw) {
    this.layerId = layer.layerId;
    this.layerName = layer.displayName;
    this.entryId = row.entryId;
    this.title = title;
    this._layer = layer;
    this._row = row;
    this._isRaw = Boolean(isRaw);
    this._dispRow = null;
    this._foldedQuery = foldedQuery;
    this._readable = readableFields;
    this._resolved = null;
  }
  ScopedSearchHit.prototype._ensureDisplay = function () {
    if (this._dispRow === null) {
      this._dispRow = toDisplayRecord(this._row, this._isRaw);
    }
    return this._dispRow;
  };
  ScopedSearchHit.prototype._ensureMatched = function () {
    if (this._resolved === null) {
      this._resolved = this._foldedQuery
        ? resolveMatchedFields(this._layer, this._ensureDisplay(), this._foldedQuery, this._readable)
        : [];
    }
    return this._resolved;
  };
  Object.defineProperties(ScopedSearchHit.prototype, {
    locationLabel: {
      enumerable: true,
      get: function () { return getVisibleLocationForLayer(this._layer, this._ensureDisplay(), this._readable); }
    },
    matchedFields: {
      enumerable: true,
      get: function () { return this._ensureMatched(); }
    },
    matchedField: {
      enumerable: true,
      get: function () { var list = this._ensureMatched(); return list.length ? list[0].key : null; }
    },
    matchedFieldLabel: {
      enumerable: true,
      get: function () { var list = this._ensureMatched(); return list.length ? list[0].label : ""; }
    },
    matchedValue: {
      enumerable: true,
      get: function () { var list = this._ensureMatched(); return list.length ? list[0].value : ""; }
    },
    matchedSnippet: {
      enumerable: true,
      get: function () { var list = this._ensureMatched(); return list.length ? list[0].snippet : ""; }
    }
  });
  ScopedSearchHit.prototype.toJSON = function () {
    var matched = this._ensureMatched();
    return {
      layerId: this.layerId,
      layerName: this.layerName,
      entryId: this.entryId,
      title: this.title,
      locationLabel: this.locationLabel,
      matchedField: matched.length ? matched[0].key : null,
      matchedFieldLabel: matched.length ? matched[0].label : "",
      matchedValue: matched.length ? matched[0].value : "",
      matchedSnippet: matched.length ? matched[0].snippet : "",
      matchedFields: matched
    };
  };

  function searchScopedRecords(query, scope, opts) {
    var options = opts && typeof opts === "object" ? opts : {};
    var rawScope = scope || appState.searchScope || "current_layer";
    var activeScope = rawScope === "current" ? "current_layer" : rawScope;
    var q = String(query || "");
    var trimmed = q.trim();
    var foldedQuery = trimmed ? foldText(trimmed) : "";
    var hits = [];

    if (activeScope === "current_view") {
      var activeLayer = getActiveLayer();
      if (!activeLayer || !activeLayer.layerId || !isLayerAccessible(activeLayer.layerId)) {
        return { scope: activeScope, viewportClipped: false, total: 0, hits: hits };
      }
      var viewFilter = options.filter !== undefined ? options.filter : appState.filter;
      var pred = typeof options.viewPredicate === "function" ? options.viewPredicate : appState.viewFilterPredicate;
      var readableView = getReadableFieldsForLayer(activeLayer.layerId);
      var titleVisibleView = model && typeof model.isBuiltinKeyVisible === "function"
        ? model.isBuiltinKeyVisible(activeLayer, "f_title", readableView)
        : (!(activeLayer.fields || []).some(function (f) { return f && f.key === "f_title" && f.hidden === true; }) && (!readableView || readableView.has("f_title")));
      var matched;
      var viewIsRaw = false;
      if (!trimmed) {
        var cachedView = getWarmIndexIfReady(activeLayer.layerId);
        if (cachedView) {
          matched = cachedView.index.query("", viewFilter);
          viewIsRaw = cachedView.isRaw;
        } else {
          var srcView = getSearchSourceForLayer(activeLayer.layerId);
          viewIsRaw = srcView.isRaw;
          if (viewFilter === "all") {
            matched = srcView.rows;
          } else {
            matched = [];
            createLayerColdScanner(activeLayer, srcView.rows, "", viewFilter, viewIsRaw).scanChunk(Infinity, matched);
          }
        }
      } else {
        var warmViewIdx = getWarmIndexIfReady(activeLayer.layerId);
        if (warmViewIdx) {
          matched = warmViewIdx.index.query(trimmed, viewFilter);
          viewIsRaw = warmViewIdx.isRaw;
        } else {
          var srcViewQ = getSearchSourceForLayer(activeLayer.layerId);
          viewIsRaw = srcViewQ.isRaw;
          matched = [];
          createLayerColdScanner(activeLayer, srcViewQ.rows, trimmed, viewFilter, viewIsRaw).scanChunk(Infinity, matched);
        }
      }
      for (var i = 0; i < matched.length; i++) {
        var r = matched[i];
        if (typeof pred === "function" && !pred(toDisplayRecord(r, viewIsRaw))) continue;
        var hitTitleView = titleVisibleView ? (viewIsRaw ? ((r.values && r.values.f_title != null) ? r.values.f_title : (r.title || "")) : (r.title || "")) : "";
        hits.push(new ScopedSearchHit(activeLayer, r, hitTitleView, foldedQuery, readableView, viewIsRaw));
      }
      return { scope: activeScope, viewportClipped: false, total: hits.length, hits: hits };
    }

    var layersToScan = activeScope === "my_library"
      ? appState.layers.filter(function (l) { return isLayerAccessible(l.layerId); })
      : appState.layers.filter(function (l) { return l.layerId === appState.activeLayerId && isLayerAccessible(l.layerId); });

    for (var li = 0; li < layersToScan.length; li++) {
      var layer = layersToScan[li];
      var readable = getReadableFieldsForLayer(layer.layerId);
      var titleVisible = model && typeof model.isBuiltinKeyVisible === "function"
        ? model.isBuiltinKeyVisible(layer, "f_title", readable)
        : (!(layer.fields || []).some(function (f) { return f && f.key === "f_title" && f.hidden === true; }) && (!readable || readable.has("f_title")));
      var matchedRows;
      var layerIsRaw = false;
      if (!trimmed) {
        var srcEmpty = getSearchSourceForLayer(layer.layerId);
        matchedRows = srcEmpty.rows;
        layerIsRaw = srcEmpty.isRaw;
      } else {
        var warmLayerEntry = getWarmIndexIfReady(layer.layerId);
        if (warmLayerEntry) {
          matchedRows = warmLayerEntry.index.query(trimmed, "all");
          layerIsRaw = warmLayerEntry.isRaw;
        } else {
          var srcCold = getSearchSourceForLayer(layer.layerId);
          layerIsRaw = srcCold.isRaw;
          matchedRows = [];
          createLayerColdScanner(layer, srcCold.rows, trimmed, "all", layerIsRaw).scanChunk(Infinity, matchedRows);
        }
      }
      for (var j = 0; j < matchedRows.length; j++) {
        var rec = matchedRows[j];
        var hitTitle = titleVisible ? (layerIsRaw ? ((rec.values && rec.values.f_title != null) ? rec.values.f_title : (rec.title || "")) : (rec.title || "")) : "";
        hits.push(new ScopedSearchHit(layer, rec, hitTitle, foldedQuery, readable, layerIsRaw));
      }
    }
    return { scope: activeScope, viewportClipped: false, total: hits.length, hits: hits };
  }

  function renderTimeline() {
    var records = getFilteredRecords().slice().sort(function (a, b) {
      return (b.year || 0) - (a.year || 0);
    });
    var layer = getActiveLayer();
    document.getElementById("timeline-sub").textContent =
      "「" + layer.displayName + "」按年份排列的 " + records.length + " 次停留与探索记录";

    var list = document.getElementById("timeline-list");
    list.innerHTML = recordPage(list,records).map(function (rec) {
      var st = statusMeta(rec);
      var tagLabel = formatTagLabel(rec.material);
      return (
        '<article class="timeline-item" data-entry-id="' + escapeHtml(rec.entryId) + '">' +
          '<div class="timeline-year">' + escapeHtml(rec.year ? String(rec.year) : "待定") + '</div>' +
          '<div class="timeline-thumb">' + renderCoverMedia(rec) + '</div>' +
          '<div>' +
            '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
              '<strong style="font-size:16px;">' + escapeHtml(rec.title) + '</strong>' +
              '<span class="status-badge ' + st.cls + '">' + escapeHtml(st.label) + '</span>' +
            '</div>' +
            '<div style="font-size:12.5px;color:var(--ink-muted);margin-top:6px;line-height:1.5;">' + escapeHtml(getRecordNote(rec)) + '</div>' +
            '<div style="font-size:11.5px;color:var(--ink-muted);margin-top:6px;">' + escapeHtml(getRecordCity(rec)) + (tagLabel ? " · " + escapeHtml(tagLabel) : "") + '</div>' +
          '</div>' +
          '<button type="button" class="mini-action-btn">定位查看 →</button>' +
        '</article>'
      );
    }).join("");

    list.querySelectorAll(".timeline-item").forEach(function (item) {
      item.addEventListener("click", function () {
        var id = item.getAttribute("data-entry-id");
        setView("map");
        selectEntry(id, { openDetail: true, fly: true });
      });
    });
  }

  function normalizePlazaPack(raw) {
    if (!raw || typeof raw !== "object") return null;
    var id = typeof raw.id === "string" ? raw.id.trim() : "";
    var title = typeof raw.title === "string" ? raw.title.trim() : "";
    if (!id || !title || !Array.isArray(raw.pins)) return null;

    var creator = String(raw.creator || raw.author || "StarMap 社区同好").trim() || "StarMap 社区同好";
    var category = String(raw.category || "精选主题").trim() || "精选主题";
    var templateKey = String(raw.templateKey || "blank").trim() || "blank";
    var subtitle = raw.subtitle != null
      ? String(raw.subtitle)
      : (raw.description != null ? String(raw.description) : "");
    var savesText;
    if (typeof raw.saves === "number" && !isNaN(raw.saves)) {
      savesText = raw.saves + " 收藏";
    } else if (raw.saves != null && String(raw.saves).trim()) {
      savesText = String(raw.saves).trim();
    } else {
      savesText = "精选合集";
    }
    var badge = raw.badge != null && String(raw.badge).trim()
      ? String(raw.badge).trim()
      : "编辑精选 · 主题地图包";
    var artKey = raw.artKey && String(raw.artKey).trim()
      ? String(raw.artKey).trim()
      : pickArtKey({ title: title, material: category, layerId: templateKey });

    var pins = raw.pins
      .filter(function (pin) { return pin && typeof pin === "object" && typeof pin.title === "string" && pin.title.trim(); })
      .map(function (pin) {
        var yr = pin.year != null && pin.year !== "" ? Number(pin.year) : null;
        return {
          title: pin.title.trim(),
          material: pin.material != null ? String(pin.material).trim() : "",
          year: yr != null && !isNaN(yr) ? yr : null,
          status: pin.status || "visited",
          lat: typeof pin.lat === "number" && !isNaN(pin.lat) ? pin.lat : null,
          lon: typeof pin.lon === "number" && !isNaN(pin.lon) ? pin.lon : null,
          city: pin.city != null ? String(pin.city) : "",
          note: pin.note != null ? String(pin.note) : ""
        };
      });

    return {
      id: id,
      category: category,
      featured: Boolean(raw.featured),
      templateKey: templateKey,
      title: title,
      subtitle: subtitle,
      creator: creator,
      author: creator,
      avatar: raw.avatar && String(raw.avatar).trim() ? String(raw.avatar).trim() : creator.slice(0, 1),
      avatarBg: raw.avatarBg || "linear-gradient(135deg,#0284c7,#6366f1)",
      saves: savesText,
      badge: badge,
      artKey: artKey,
      pins: pins
    };
  }

  function setPlazaPacks(packs) {
    if (!Array.isArray(packs) || packs.length === 0) return false;
    var normalized = [];
    for (var i = 0; i < packs.length; i++) {
      var item = normalizePlazaPack(packs[i]);
      if (item) normalized.push(item);
    }
    if (normalized.length === 0) return false;

    activePlazaPacks = normalized;
    if (appState.plazaCategory !== "全部精选") {
      var hasCurrentCategory = activePlazaPacks.some(function (p) {
        return p.category === appState.plazaCategory;
      });
      if (!hasCurrentCategory) {
        appState.plazaCategory = "全部精选";
      }
    }
    renderPlaza();
    return true;
  }

  function getPlazaPacks() {
    return activePlazaPacks.slice();
  }

  function renderPlaza() {
    var heroEl = document.getElementById("plaza-hero");
    var catsEl = document.getElementById("plaza-cats");
    var grid = document.getElementById("plaza-grid");
    if (!heroEl || !catsEl || !grid) return;

    if (!activePlazaPacks || activePlazaPacks.length === 0) {
      heroEl.innerHTML = "";
      catsEl.innerHTML = "";
      grid.innerHTML = "";
      return;
    }

    var heroPack = activePlazaPacks[0];
    for (var i = 0; i < activePlazaPacks.length; i++) {
      if (activePlazaPacks[i].featured) {
        heroPack = activePlazaPacks[i];
        break;
      }
    }

    heroEl.innerHTML =
      '<div class="plaza-hero-copy">' +
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
          '<span class="status-badge status-visited">' + escapeHtml(heroPack.badge || "编辑精选 · 主题地图包") + '</span>' +
          '<span style="font-size:12px;color:var(--ink-muted);">' + escapeHtml(heroPack.pins.length + " 处精选坐标 · " + heroPack.saves) + '</span>' +
        '</div>' +
        '<h2 class="plaza-hero-title">' + escapeHtml(heroPack.title) + '</h2>' +
        '<p class="plaza-hero-desc">' + escapeHtml(heroPack.subtitle) + '</p>' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-top:4px;">' +
          '<div class="creator-row">' +
            '<span class="avatar-dot" style="background:' + heroPack.avatarBg + ';">' + escapeHtml(heroPack.avatar) + '</span>' +
            '<span>' + escapeHtml(heroPack.creator) + '</span>' +
          '</div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
            '<button type="button" class="btn-ghost" data-inspect-pack="' + escapeHtml(heroPack.id) + '">' + escapeHtml(appState.locale === "en" ? "Preview Pack" : "查看详情") + '</button>' +
            '<button type="button" class="btn-primary" data-clone-pack="' + escapeHtml(heroPack.id) + '">' + escapeHtml(appState.locale === "en" ? "Clone Layer" : "一键复刻到我的星图") + '</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="plaza-hero-art">' + renderCoverSvg(heroPack.artKey) + '</div>';

    var cats = ["全部精选"];
    activePlazaPacks.forEach(function (p) {
      if (p.category && cats.indexOf(p.category) < 0) {
        cats.push(p.category);
      }
    });
    catsEl.innerHTML = cats.map(function (c) {
      var active = c === appState.plazaCategory ? " active" : "";
      return '<button type="button" class="layer-chip' + active + '" data-plaza-cat="' + escapeHtml(c) + '">' + escapeHtml(c) + '</button>';
    }).join("");

    catsEl.querySelectorAll(".layer-chip").forEach(function (btn) {
      btn.addEventListener("click", function () {
        appState.plazaCategory = btn.getAttribute("data-plaza-cat");
        renderPlaza();
      });
    });

    var pq = String(appState.plazaSearch || "").trim().toLowerCase();
    var visiblePacks = activePlazaPacks.filter(function (p) {
      var catOk = appState.plazaCategory === "全部精选" || p.category === appState.plazaCategory;
      if (!catOk) return false;
      if (!pq) return true;
      var hay = [p.title, p.subtitle, p.creator, p.category].concat((p.pins || []).map(function (x) { return x.title + " " + x.city; })).join(" ").toLowerCase();
      return hay.includes(pq);
    });

    grid.innerHTML = visiblePacks.map(function (pack) {
      return (
        '<article class="polaroid-card" data-inspect-pack="' + escapeHtml(pack.id) + '">' +
          '<div class="polaroid-media">' +
            renderCoverSvg(pack.artKey) +
            '<div class="polaroid-float-top">' +
              '<span class="polaroid-badge">' + escapeHtml(pack.category) + '</span>' +
              '<span class="polaroid-badge">' + escapeHtml(pack.pins.length + (appState.locale === "en" ? " places" : " 处地点")) + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="polaroid-body">' +
            '<h3 class="polaroid-title">' + escapeHtml(pack.title) + '</h3>' +
            '<p class="polaroid-note">' + escapeHtml(pack.subtitle) + '</p>' +
            '<div class="polaroid-footer">' +
              '<div class="creator-row">' +
                '<span class="avatar-dot" style="background:' + pack.avatarBg + ';">' + escapeHtml(pack.avatar) + '</span>' +
                '<span>' + escapeHtml(pack.creator) + '</span>' +
              '</div>' +
              '<div style="display:flex;gap:5px;">' +
                '<button type="button" class="mini-action-btn" data-inspect-pack="' + escapeHtml(pack.id) + '">' + escapeHtml(appState.locale === "en" ? "Details" : "详情") + '</button>' +
                '<button type="button" class="mini-action-btn" data-clone-pack="' + escapeHtml(pack.id) + '">' + escapeHtml(appState.locale === "en" ? "Clone" : "复刻") + '</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</article>'
      );
    }).join("") || '<div style="padding:28px;color:var(--ink-muted);font-size:13px;">没有匹配的主题地图包</div>';

    document.querySelectorAll("[data-clone-pack]").forEach(function (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        clonePlazaPack(btn.getAttribute("data-clone-pack"));
      });
    });
    document.querySelectorAll("[data-inspect-pack]").forEach(function (node) {
      node.addEventListener("click", function (ev) {
        ev.stopPropagation();
        openPlazaDetailModal(node.getAttribute("data-inspect-pack"));
      });
    });
  }

  const isFiltered = () => appState.filter!=="all" || !!appState.search.trim();
  const hasField = key => getActiveLayer().fields?.some(f=>f.key===key);
  function tableColumns() {
    const cols=[{key:"f_title",label:"名称",size:isMobileViewport() ? 116 : 184}];
    if (hasField("f_material")) cols.push({key:"f_material",label:"分类 / 标签",size:108});
    if (hasField("f_year")) cols.push({key:"f_year",label:"年份",size:88});
    cols.push(...custom().map(field=>({key:field.key,label:fieldLabel(field),field,size:126})),
      {key:"f_status",label:"状态",size:96},{key:"f_point",label:"空间坐标",size:148});
    for (const col of cols) {
      if (!col.field) {
        const f=getActiveLayer().fields?.find(f=>f.key===col.key);
        if (f) col.label=fieldLabel(f);
      }
    }
    return cols;
  }

  function getTableRows() {
    var base = getFilteredRecords();
    var sort = appState.tableSort;
    if (!sort || !sort.key || !sort.dir) return base;
    var col = tableColumns().find(function (c) { return c.key === sort.key; });
    var mult = sort.dir === "desc" ? -1 : 1;
    return base.slice().sort(function (a, b) {
      var va = col ? cellValue(col.key, col.field, a) : (a[sort.key] ?? "");
      var vb = col ? cellValue(col.key, col.field, b) : (b[sort.key] ?? "");
      if (sort.key === "f_year" || (col && col.field && (col.field.type === "number" || col.field.type === "integer"))) {
        var na = Number(va), nb = Number(vb);
        if (Number.isFinite(na) && Number.isFinite(nb)) return (na - nb) * mult;
      }
      return String(va || "").localeCompare(String(vb || ""), "zh-Hans") * mult;
    });
  }

  function setTableSort(key, dir) {
    if (!key) {
      appState.tableSort = { key: null, dir: null };
    } else if (dir) {
      appState.tableSort = { key: key, dir: dir };
    } else if (appState.tableSort.key === key) {
      appState.tableSort = appState.tableSort.dir === "asc"
        ? { key: key, dir: "desc" }
        : { key: null, dir: null };
    } else {
      appState.tableSort = { key: key, dir: "asc" };
    }
    firstScreenRows.clear();
    if (appState.view === "table") renderTable();
  }

  function updateSelection(rows=getTableRows()) {
    const count=selectedRows.size;
    const all=el("select-results");
    const checked=!!count && count===rows.length;
    const partial=!!count && count!==rows.length;
    if (all.checked!==checked) all.checked=checked;
    if (all.indeterminate!==partial) all.indeterminate=partial;
    if (all.disabled!==!rows.length) all.disabled=!rows.length;
    const summary="「"+getActiveLayer().displayName+"」"+
      (isFiltered() ? "匹配 "+rows.length+" / "+getActiveRecords().length+" 条" : "共 "+rows.length+" 条记录")+
      (count ? " · 已选 "+count+" 条" : " · 点击字段值直接编辑");
    if (el("table-sub").textContent!==summary) el("table-sub").textContent=summary;
    const batch=el("btn-table-batch");
    const isEn = appState.locale === "en";
    const label=count ? (isEn ? ("Batch Update ("+count+")") : ("批量更新 ("+count+")")) : isFiltered() ? (isEn ? "Update Filtered" : "批量更新筛选结果") : (isEn ? "Batch Update" : "批量更新");
    if (batch.textContent!==label) batch.textContent=label;
    const disabled=failed || !rows.length || !(count > 0 || rows.some(row=>row.status!=="visited"));
    if (batch.disabled!==disabled) batch.disabled=disabled;
    const undo=el("btn-table-undo"), noUndo=failed || undoIndex()<0;
    if (undo.disabled!==noUndo) undo.disabled=noUndo;
  }
  // Overlapping searches often share the same first screen on mobile.
  // Only retain unselected rows with no image/relationship dependencies.
  const firstScreenRows=new Map();
  function tableRange(count,box) {
    // Fewer offscreen rows while typing on a narrow display. Keep the
    // regular scroll buffer as soon as the user starts scrolling.
    const top=box.scrollTop;
    return model.windowRange(count,top,box.clientHeight,60,top===0 && isMobileViewport() ? 4 : 6);
  }
  let resetRailOnShow=false;
  function renderTable(fromSearch=false) {
    const table=el("pro-table-body").closest("table");
    const rows=getTableRows(), cols=tableColumns();
    const box=el("table-scroll");
    // A short result always fits in the overscan window, even when the
    // viewport is small. No layout read is needed to render those rows.
    const range=rows.length<=4 ? {start:0,end:rows.length,top:0,bottom:0} :
      fromSearch && box.viewportHeight ?
        model.windowRange(rows.length,0,box.viewportHeight,60,isMobileViewport() ? 4 : 6) :
        tableRange(rows.length,box);
    table.setAttribute("aria-rowcount",rows.length+1);
    const schema=getActiveLayer(), revision=schema.definitionRevision;
    const sortSig=(appState.tableSort.key || "")+":"+(appState.tableSort.dir || "");
    if (table.schema!==schema || table.revision!==revision || table.titleWidth!==cols[0].size || table.sortSig!==sortSig) {
      firstScreenRows.clear();
      table.schema=schema;
      table.revision=revision;
      table.titleWidth=cols[0].size;
      table.sortSig=sortSig;
      table.style.minWidth=cols.reduce((width,col)=>width+col.size,170)+"px";
      table.tHead.rows[0].innerHTML=
      '<th style="width:48px"><input id="select-results" type="checkbox" aria-label="选择全部匹配记录" title="选择全部匹配记录"></th>'+
      cols.map(col=>{
        const isSorted=appState.tableSort.key===col.key;
        const sortIcon=isSorted ? (appState.tableSort.dir==="asc" ? "↑" : "↓") : "⇅";
        const sortBtn=col.key==="f_point" ? "" : ('<button type="button" class="col-sort-btn'+(isSorted?" active":"")+'" data-sort-col="'+escapeHtml(col.key)+'" title="排序">'+sortIcon+'</button>');
        const headInner=col.field
          ? '<button class="column-edit" type="button" data-column="'+escapeHtml(col.key)+'" title="编辑字段">'+escapeHtml(col.label)+(col.field.required?" *":"")+' ✎</button>'
          : '<span>'+escapeHtml(col.label)+'</span>';
        return '<th scope="col" style="width:'+col.size+'px"><div class="th-flex">'+headInner+sortBtn+'</div></th>';
      }).join("")+
        '<th scope="col" style="width:122px">操作</th>';
    }
    updateSelection(rows);
    paintTableWindow(false,range,cols,rows);
  }

  function cellValue(key,field,rec) {
    if (field) return displayedValue(field,rec.values?.[key]);
    if (key==="f_title") return String(rec.title ?? "");
    if (key==="f_material") return String(formatTagLabel(rec.material) ?? "");
    return String(rec.year ?? "");
  }

  function cellContent(col,rec) {
    const key=col.key;
    if (key==="f_point") return isPlaced(rec) ? rec.lat.toFixed(4)+", "+rec.lon.toFixed(4) : "待定位";
    if (key==="f_status") {
      const st=statusMeta(rec);
      return '<span class="status-inline"><i class="status-inline-dot" style="background:'+st.color+';"></i><span>'+escapeHtml(st.label)+'</span></span>';
    }
    const raw=rec.values?.[key];
    const value=cellValue(key,col.field,rec);
    const content=escapeHtml(value || "—");
    if (col.field && (!editableKinds.has(col.field.type) || (raw!=null && typeof raw==="object"))) return content;
    const title=key==="f_title";
    const button='<button type="button" class="cell-edit" data-edit="'+escapeHtml(key)+'" title="'+escapeHtml(value)+
      '" aria-label="编辑'+escapeHtml(col.label)+'">'+content+(title ? '<small>'+escapeHtml(getRecordCity(rec))+'</small>' : '')+'</button>';
    if (!title) return button;
    const thumb=isMobileViewport() ? "" : '<div class="place-thumb">'+renderCoverMedia(rec)+'</div>';
    return '<div class="row-heading">'+thumb+button+'</div>';
  }

  function paintTableWindow(scrollOnly=false,range=null,cols=null,rows=null) {
    if (appState.view!=="table") return;
    rows ||= getTableRows();
    const box=el("table-scroll"), body=el("pro-table-body");
    const win=range || tableRange(rows.length,box);
    const span=win.start+":"+win.end;
    if (scrollOnly && body.dataset.span===span) return;
    if (scrollOnly && body.querySelector(".cell-input")) {
      body.querySelector(".cell-input").blur();
      if (body.querySelector(".cell-input")) return;
      if (rows!==getFilteredRecords()) return paintTableWindow();
    }
    body.dataset.span=span;
    cols ||= tableColumns();
    const spacer=h=>h ? '<tr class="spacer" aria-hidden="true"><td colspan="'+(cols.length+2)+'" style="height:'+h+'px"></td></tr>' : '';
    if (!rows.length) {
      body.innerHTML='<tr><td class="empty-table" colspan="'+(cols.length+2)+'">'+
        (isFiltered()?"没有匹配的记录，请调整搜索或筛选条件":"暂无记录，点击「＋ 记录」开始")+'</td></tr>';
      return;
    }
    const reuse=new Map();
    if (scrollOnly) for (const tr of body.querySelectorAll("tr[data-entry-id]")) reuse.set(tr.dataset.entryId,tr);
    const keepFirst=win.start===0 && !selectedRows.size &&
      isMobileViewport() && cols.length<=16 && !cols.some(col=>col.field?.type==="relation");
    const visible=rows.slice(win.start,win.end).map((rec,i)=>{
      const retained=reuse.get(rec.entryId);
      if (retained) return retained;
      const cached=keepFirst && firstScreenRows.get(rec);
      if (cached && cached.getAttribute("aria-selected")==="false" && !cached.querySelector(".cell-input")) {
        firstScreenRows.delete(rec);
        firstScreenRows.set(rec,cached);
        const position=String(i+2);
        if (cached.getAttribute("aria-rowindex")!==position) cached.setAttribute("aria-rowindex",position);
        return cached;
      }
      const tr=document.createElement("tr"), selected=selectedRows.has(rec.entryId);
      tr.dataset.entryId=rec.entryId;
      tr.setAttribute("aria-rowindex",win.start+i+2);
      tr.setAttribute("aria-selected",selected);
      tr.innerHTML='<td><input type="checkbox" class="select-row" aria-label="选择 '+escapeHtml(rec.title)+'" '+(selected?'checked':'')+'></td>'+
        cols.map(col=>'<td>'+cellContent(col,rec)+'</td>').join("")+
        '<td><div style="display:flex;gap:4px;"><button type="button" class="mini-action-btn" data-table-full="'+escapeHtml(rec.entryId)+'" title="展开完整页">⤢</button><button type="button" class="mini-action-btn" data-table-locate="'+escapeHtml(rec.entryId)+'">'+
        (isPlaced(rec) ? "定位" : "点图")+'</button></div></td>';
      if (keepFirst && i<32) {
        if (firstScreenRows.size>=64) firstScreenRows.delete(firstScreenRows.keys().next().value);
        firstScreenRows.set(rec,tr);
      }
      return tr;
    });
    // Do not detach and re-layout an identical window when only the total
    // number of matches changed. A spacer still represents the full result.
    if (keepFirst && body.children.length===visible.length+Number(win.bottom>0) &&
        visible.every((tr,i)=>tr===body.children[i]) &&
        (!win.bottom || body.lastElementChild.classList.contains("spacer"))) {
      if (win.bottom) body.lastElementChild.firstElementChild.style.height=win.bottom+"px";
      return;
    }
    // Narrowing a prefix can leave part of the first screen unchanged.
    // Keep those rows attached, including their native accessibility nodes.
    let common=0;
    if (keepFirst) {
      while (common<visible.length && visible[common]===body.children[common]) common++;
    }
    if (!common) body.replaceChildren(...visible);
    else {
      while (body.children.length>common) body.lastElementChild.remove();
      body.append(...visible.slice(common));
    }
    if (win.top) body.insertAdjacentHTML("afterbegin",spacer(win.top));
    if (win.bottom) body.insertAdjacentHTML("beforeend",spacer(win.bottom));
  }

  const editableKinds=new Set(["text","rich_text","integer","number","currency","percent","rating","elevation","select","multi_select","tags","boolean","date","date_range","url","email","phone","address","city","country_region","heading_viewpoint","relation"]);
  function startCellEdit(button,rec) {
    if (failed) return;
    const cached=firstScreenRows.get(rec);
    firstScreenRows.delete(rec);
    const key=button.dataset.edit;
    const field=custom().find(f=>f.key===key);
    const input=field ? fieldInput(field,rec.values?.[key]) : document.createElement("input");
    if (!field) {
      input.type=key==="f_year" ? "number" : "text";
      input.required=key==="f_title";
      input.value=key==="f_year" ? rec.year ?? "" : key==="f_title" ? rec.title : formatTagLabel(rec.material);
      input.dataset.initial=input.value;
    }
    if (input.readOnly) return;
    const td=button.closest("td");
    input.className="field-input cell-input";
    input.autocomplete="off";
    input.setAttribute("aria-label",button.getAttribute("aria-label"));
    td.replaceChildren(input);
    let done=false, pending;
    const finish=cancel=>{
      if (done || !input.isConnected) return;
      const value=input.value;
      if (!cancel && (!input.checkValidity() || (input.required && !value.trim()))) {
        input.setCustomValidity(input.validity.valid ? "请填写必填项" : "");
        input.reportValidity();
        input.focus();
        return;
      }
      done=true;
      let saving;
      if (!cancel && value!==input.dataset.initial && getRecordById(rec.entryId)===rec) {
        rememberRow(rec);
        if (field) rec.values={...rec.values,[key]:readValue(field.type,value)};
        else if (key==="f_title") rec.title=value.trim();
        else if (key==="f_material") rec.material=normalizeMaterialKey(value,rec.material);
        else rec.year=value==="" ? null : Number(value);
        saving=saveRow(rec,"已保存 · 可撤销");
      }
      // Preserve the next pointer target during blur. Replace only this cell
      // unless the edit actually removed the record from the current view.
      if (isFiltered() && !getFilteredRecords().includes(rec)) return renderTable();
      if (saving) {
        for (const tr of el("pro-table-body").querySelectorAll('tr[aria-selected="true"]')) {
          if (selectedRows.has(tr.dataset.entryId)) continue;
          tr.setAttribute("aria-selected","false");
          tr.querySelector(".select-row").checked=false;
        }
        updateSelection();
      }
      // On Android keeping the field live until SQLite acknowledges Enter
      // avoids an IME/layout pass competing with the native reply. Further
      // input, Escape or blur takes precedence over any outstanding reply.
      if (saving && window.StarMapAndroidBridge && document.activeElement===input) {
        input.dataset.initial=value;
        done=false;
        pending=saving;
        saving.then(()=>{
          if (done || pending!==saving || !input.isConnected || input.value!==value) return;
          const restoreFocus=document.hasFocus() && document.activeElement===input;
          finish(true);
          if (restoreFocus) td.querySelector("button")?.focus({preventScroll:true});
        },()=>{ done=true; input.readOnly=true; });
        return;
      }
      if (key!=="f_title") {
        // A scalar change has no dependent cells. Keep the existing button
        // and row so backspacing a search doesn't rebuild the whole record.
        button.title=cellValue(key,field,rec);
        button.textContent=button.title || "—";
        td.replaceChildren(button);
        if (cached && cached===td.parentElement && firstScreenRows.size<64) firstScreenRows.set(rec,cached);
      } else {
        td.innerHTML=cellContent(tableColumns().find(c=>c.key===key),rec);
        td.closest("tr").querySelector(".select-row").setAttribute("aria-label","选择 "+rec.title);
      }
    };
    input.oninput=()=>{
      pending=null;
      input.setCustomValidity("");
    };
    input.onkeydown=ev=>{
      if (ev.isComposing) return;
      if (ev.key==="Enter" || ev.key==="Escape") {
        ev.preventDefault(); ev.stopPropagation(); finish(ev.key==="Escape");
        // Allow the queued SQLite request to leave before focus forces layout.
        queueMicrotask(()=>{
          if (td.isConnected && !td.querySelector(".cell-input")) td.querySelector("button")?.focus({preventScroll:true});
        });
      }
    };
    input.onblur=()=>finish(false);
    input.focus();
    if (input.type==="text") input.select();
  }

  function bindTable() {
    const tableScroll=el("table-scroll");
    tableScroll.addEventListener("scroll",()=>{
      tableScroll.classList.toggle("scrolled-x",tableScroll.scrollLeft>0);
    },{passive:true});
    bindWindow(tableScroll,()=>paintTableWindow(true));
    bindWindow(el("place-list"),()=>renderPlaceList(true));
    el("table-filter").onchange=ev=>{
      appState.filter=ev.target.value;
      resetScope();
      invalidateSelectionIfFilteredOut();
      syncActiveLayerSavedFilterAndSelection();
      renderAll();
    };
    el("btn-table-undo").onclick=triggerUndo;
    el("batch-cancel").onclick=()=>el("batch-confirm").close();
    el("batch-confirm").onclose=()=>{if (!el("batch-confirm").open) pendingBatch=null;};
    el("batch-apply").onclick=commitBatch;
    el("table-scroll").onchange=ev=>{
      const input=ev.target;
      if (input.id==="select-results") {
        selectedRows.clear();
        if (input.checked) for (const row of getFilteredRecords()) selectedRows.add(row.entryId);
        paintTableWindow();
      } else if (input.matches(".select-row")) {
        const row=input.closest("tr"), id=row.dataset.entryId;
        if (input.checked) selectedRows.add(id);
        else selectedRows.delete(id);
        row.setAttribute("aria-selected",input.checked);
      } else return;
      updateSelection();
    };
    el("table-scroll").onclick=ev=>{
      const target=ev.target;
      if (target.closest("input, select")) return;
      const sortBtn=target.closest("[data-sort-col]");
      if (sortBtn) return setTableSort(sortBtn.dataset.sortCol);
      const column=target.closest("[data-column]");
      if (column) return editField(custom().find(f=>f.key===column.dataset.column));
      const fullBtn=target.closest("[data-table-full]");
      if (fullBtn) return openPlaceFullPage(fullBtn.dataset.tableFull, "overview");
      const tr=target.closest("tr[data-entry-id]");
      if (!tr) return;
      const id=tr.dataset.entryId, rec=getRecordById(id);
      const button=target.closest("[data-edit]");
      if (button) return startCellEdit(button,rec);
      setView("map");
      selectEntry(id,{openDetail:true,fly:isPlaced(rec)});
      if (!isPlaced(rec) && target.closest("[data-table-locate]")) setPickLocationMode(true);
    };
  }

  /* ========================================================================
     Photo Upload & Compression + 900x1200 Polaroid Share Poster Generator
     ======================================================================== */
  function triggerPhotoPicker(targetKey) {
    pendingPhotoTarget = targetKey;
    var input = document.getElementById("photo-file-input");
    if (input) {
      input.value = "";
      input.click();
    }
  }

  async function persistMedia(entryId, media, targetWorkspace, targetScope) {
    var ws = targetWorkspace || workspace;
    var sc = targetScope || activeProfileScope;
    if (!ws || ws !== workspace || sc !== activeProfileScope) return;
    try {
      await ws.saveMedia(entryId, media.photo, media.original);
      if (ws !== workspace || sc !== activeProfileScope) return;
      if (media.photo) localPhotos[entryId] = media.photo.dataUrl;
      if (media.original && typeof registerExpectedOriginalForPersistedMedia === "function") {
        registerExpectedOriginalForPersistedMedia(entryId, media.original, ws).catch(function () {});
      }
      renderAll();
      showToast("原件已保存到本机");
      window.dispatchEvent(new CustomEvent("starmap:photo-saved", {
        detail: {entryId, scope:ws.scope, mediaId:media.original.mediaId}
      }));
    } catch (e) {
      if (ws !== workspace || sc !== activeProfileScope) return;
      showToast("原件未保存 · "+e.message);
    }
  }
  async function readableSelection(file, token) {
    if (!token || !/^[0-9a-f-]{36}$/.test(token)) return file;
    // Some Android providers return a File with valid metadata but unreadable bytes.
    // Probe before handing it to IndexedDB. Do not buffer a healthy video in JS.
    try {
      if ((await file.slice(0, 1).arrayBuffer()).byteLength === 1) return file;
    } catch (_) { /* Retry through the one-use native stream for this selection only. */ }
    const result = await fetch("/picked-media/"+token, {cache:"no-store", mode:"same-origin", redirect:"error"});
    if (!result.ok) throw new Error("无法读取所选原件，请重新选择");
    const data = await result.blob();
    if (data.size !== file.size) throw new Error("所选原件读取不完整，请重新选择");
    return new File([data], file.name, {type:file.type, lastModified:file.lastModified});
  }
  async function handleSelectedPhotoFile(file, token) {
    if (!file || !file.size) return;
    const target = pendingPhotoTarget;
    const source = workspace;
    const submit = document.querySelector("#form-checkin [type=submit]");
    if (submit) submit.disabled=true;
    let photo = null;
    try {
      if (token) file = await readableSelection(file, token);
      const original = {mediaId:generateUuidV4(), blob:file, name:file.name, type:file.type, createdAt:Date.now()};
      if (file.type.startsWith("image/")) {
        const url = URL.createObjectURL(file);
        try {
          const image = new Image();
          image.src=url;
          await image.decode();
          const limit = Math.abs(image.width / image.height - 2)<0.03 ? 4096 : 2048;
          const scale=Math.min(1,limit/Math.max(image.width,image.height));
          const canvas = document.createElement("canvas");
          canvas.width=Math.max(1,Math.round(image.width*scale));
          canvas.height=Math.max(1,Math.round(image.height*scale));
          canvas.getContext("2d").drawImage(image,0,0,canvas.width,canvas.height);
          photo={dataUrl:canvas.toDataURL("image/jpeg",0.86),mediaId:original.mediaId,createdAt:original.createdAt};
        } catch (_) { /* Unsupported codecs still retain the original. */ }
        finally { URL.revokeObjectURL(url); }
      }
      if (source !== workspace || target !== pendingPhotoTarget) return;
      if (target === "new_record") {
        draftNewRecordPhoto = {photo,original};
        document.getElementById("new-rec-photo-preview").innerHTML=photo?'<img alt="预览" src="'+photo.dataUrl+'">':"";
        document.getElementById("new-rec-photo-hint").textContent=file.name+" · 将保留原件";
      } else if (target) {
        await persistMedia(target,{photo,original},source,activeProfileScope);
      }
    } finally { if (submit) submit.disabled=Boolean(checkinState.inFlight || failed); }
  }

  function openPosterModal(rec) {
    if (!rec) return;
    var modal = document.getElementById("modal-poster");
    modal.classList.add("open");
    renderPolaroidPosterCanvas(rec);
  }

  function renderPolaroidPosterCanvas(rec) {
    var canvas = document.getElementById("poster-canvas");
    if (!canvas) return;
    var ctx = canvas.getContext("2d");
    var W = canvas.width;
    var H = canvas.height;
    var isLight = appState.theme === "light";

    /* Backdrop card */
    var bgGrad = ctx.createLinearGradient(0, 0, W, H);
    if (isLight) {
      bgGrad.addColorStop(0, "#ffffff");
      bgGrad.addColorStop(1, "#edf3fb");
    } else {
      bgGrad.addColorStop(0, "#091328");
      bgGrad.addColorStop(1, "#040814");
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    /* Subtle frame border */
    ctx.strokeStyle = isLight ? "rgba(15,23,42,0.10)" : "rgba(255,255,255,0.14)";
    ctx.lineWidth = 3;
    ctx.strokeRect(24, 24, W - 48, H - 48);

    var photoSrc = getRecordPhoto(rec);
    var coverUrl = photoSrc || ("data:image/svg+xml;charset=utf-8," + encodeURIComponent(renderCoverSvg(pickArtKey(rec))));

    function drawTypography() {
      var st = statusMeta(rec);
      var layer = getActiveLayer();

      /* Pill badge over top-left of photo */
      ctx.fillStyle = "rgba(6, 12, 24, 0.72)";
      roundRectPath(ctx, 84, 84, 150, 44, 22);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = "600 22px 'PingFang SC','Microsoft YaHei UI',sans-serif";
      ctx.fillText(st.label, 114, 114);

      /* Title */
      ctx.fillStyle = isLight ? "#0f172a" : "#f8fafc";
      ctx.font = "800 50px 'PingFang SC','Microsoft YaHei UI',sans-serif";
      ctx.fillText(rec.title || "未命名地点", 64, 718);

      /* City + Year + Tag line */
      var metaParts = [getRecordCity(rec)];
      if (rec.year) metaParts.push(String(rec.year));
      if (rec.material) metaParts.push(formatTagLabel(rec.material));
      ctx.fillStyle = isLight ? "#0284c7" : "#38bdf8";
      ctx.font = "600 24px 'PingFang SC','Microsoft YaHei UI',sans-serif";
      ctx.fillText(metaParts.join("  ·  "), 64, 766);

      /* Divider */
      ctx.strokeStyle = isLight ? "rgba(15,23,42,0.10)" : "rgba(255,255,255,0.12)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(64, 800);
      ctx.lineTo(W - 64, 800);
      ctx.stroke();

      /* Wrapped Note */
      ctx.fillStyle = isLight ? "#334155" : "#cbd5e1";
      ctx.font = "400 27px 'PingFang SC','Microsoft YaHei UI',sans-serif";
      drawWrappedText(ctx, getRecordNote(rec), 64, 852, W - 128, 42, 4);

      /* Coordinates & StarMap Brand Footer */
      var coordStr = isPlaced(rec)
        ? (rec.lat.toFixed(4) + "°N  " + rec.lon.toFixed(4) + "°E")
        : "UNPLACED DRAFT";
      ctx.fillStyle = isLight ? "#64748b" : "#94a3b8";
      ctx.font = "600 21px 'Cascadia Mono','Consolas',monospace";
      ctx.fillText(coordStr, 64, 1118);

      ctx.fillStyle = isLight ? "#0f172a" : "#f8fafc";
      ctx.font = "700 24px 'PingFang SC','Microsoft YaHei UI',sans-serif";
      var brandTxt = "StarMap · " + (layer ? layer.displayName : "星图手账");
      var tw = ctx.measureText(brandTxt).width;
      ctx.fillText(brandTxt, W - 64 - tw, 1118);
    }

    var img = new Image();
    img.onload = function () {
      ctx.save();
      roundRectPath(ctx, 56, 56, W - 112, 576, 28);
      ctx.clip();
      var boxW = W - 112, boxH = 576;
      var imgRatio = img.width / img.height;
      var boxRatio = boxW / boxH;
      var drawW = boxW, drawH = boxH, offX = 56, offY = 56;
      if (imgRatio > boxRatio) {
        drawW = boxH * imgRatio;
        offX = 56 - (drawW - boxW) / 2;
      } else {
        drawH = boxW / imgRatio;
        offY = 56 - (drawH - boxH) / 2;
      }
      ctx.drawImage(img, offX, offY, drawW, drawH);
      ctx.restore();
      drawTypography();
    };
    img.onerror = drawTypography;
    img.src = coverUrl;
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function drawWrappedText(ctx, text, x, y, maxW, lineH, maxLines) {
    var chars = String(text || "").split("");
    var line = "";
    var lineCount = 0;
    for (var i = 0; i < chars.length; i++) {
      var test = line + chars[i];
      if (ctx.measureText(test).width > maxW && line.length > 0) {
        lineCount++;
        if (lineCount >= maxLines) {
          ctx.fillText(line.slice(0, -1) + "…", x, y);
          return;
        }
        ctx.fillText(line, x, y);
        line = chars[i];
        y += lineH;
      } else {
        line = test;
      }
    }
    if (line) ctx.fillText(line, x, y);
  }

  function downloadPosterPng() {
    var canvas = document.getElementById("poster-canvas");
    var rec = getRecordById(appState.selectedEntryId);
    if (!canvas) return;
    try {
      var fileName = "StarMap-" + ((rec && rec.title) ? rec.title : "poster") + ".png";
      var dataUrl = canvas.toDataURL("image/png");
      if (window.StarMapAndroidBridge && typeof window.StarMapAndroidBridge.postMessage === "function") {
        postToHost({
          type: "export_poster",
          fileName: fileName,
          dataUrl: dataUrl
        });
        return;
      }
      var link = document.createElement("a");
      link.download = fileName;
      link.href = dataUrl;
      link.click();
      showToast("已导出高清拍立得海报 PNG");
    } catch (_) {
      showToast("海报导出失败");
    }
  }

  /* ========================================================================
     Actions & Native Bidirectional Mutations
     ======================================================================== */
  function closeMobileMenu() {
    appState.mobileMenuOpen = false;
    var pop = document.getElementById("mobile-map-popover");
    if (pop) pop.classList.remove("open");
    var btn = document.getElementById("btn-mobile-map-menu");
    if (btn) btn.setAttribute("aria-expanded", "false");
  }

  // Only the Android dock launches the native local editor. Existing tools
  // still have a table view for schema, batch and account-backed workflows.
  async function openTable() {
    if (tableOpen) return;
    if (!nativeTable || workspace?.scope!=="local" || failed) return setView("table");
    tableOpen=true;
    try {
      const source=await getWorkspace();
      const layer=getActiveLayer();
      if (failed || !layer.layerId || !storagePort) return setView("table");
      const version=source.version;
      appState.view="native";
      cancelAnimationFrame(pinFrame);
      pinFrame=0;
      clearTimeout(viewportTimer);
      clearTimeout(declutterTimer);
      map?.stop();
      const epoch = accessState.epoch;
      const pages=model.nativeLayerPages(source,source.rows.layers.get(layer.layerId),getActiveRecords(),TAG_LABEL_MAP,{
        canUseTitle: mayUseLinkedTitle,
        valid: () => epoch === accessState.epoch && source === workspace
      });
      const result=await nativeRequest({type:"native_table",scope:"local",layerId:layer.layerId,projection:pages.header,
        version,search:appState.search,filter:appState.filter,name:layer.displayName,
        light:appState.theme==="light",tags:TAG_LABEL_MAP},pages);
      if (source!==workspace) return;
      await source.tail;
      if (result.reload || source.version!==version || appState.activeLayerId!==layer.layerId) {
        // A separate writer invalidated the snapshot. Never replay a patch
        // on top of a different revision.
        await source.open(false);
        applyWorkspace();
        return setView("map");
      }
      const changed=result.entries || [];
      if (changed.length) {
        const active=layerIndex();
        for (const entry of changed) {
          const row=active.byId.get(entry.entryId)?.row;
          if (!row || entry.layerId!==layer.layerId) throw Error("记录已变化，请重新打开");
          firstScreenRows.delete(row);
          Object.assign(row,model.display(cloneDeep(entry)));
          active.update(row);
          source.rows.entries.set(entry.entryId,entry);
          delete source.dirty.entries[entry.entryId];
        }
        source.version=result.version;
        appState.undoStack=[];
        pinData=null;
        window.dispatchEvent(new CustomEvent("starmap:local-commit"));
      }
      appState.search=el("search-input").value=result.search ?? appState.search;
      appState.filter=result.filter || appState.filter;
      resetScope();
      setView(result.view==="table" ? "table" : "map");
      if (result.target) {
        const row=getRecordById(result.target);
        if (row) {
          selectEntry(row.entryId,{openDetail:true,fly:isPlaced(row)});
          if (!isPlaced(row)) setPickLocationMode(true);
        }
      }
    } catch (err) {
      setView("table");
      failedWrite(err);
    } finally { tableOpen=false; tableStream=null; }
  }

  function setView(viewKey) {
    var prevView = appState.view;
    if (prevView === "map" && viewKey !== "map" && appState.activeLayerId) {
      captureLayerViewState(appState.activeLayerId);
    }
    appState.view = viewKey;
    if (viewKey !== "plaza") appState.lastWorkspaceView = viewKey;
    closeMobileMenu();
    var isMap = viewKey === "map";
    document.body.classList.toggle("view-overlay", !isMap);
    document.body.classList.toggle("view-table", viewKey==="table");
    if (!isMap) {
      cancelAnimationFrame(pinFrame);
      pinFrame=0;
      // stop() may fire moveend. Do not request a native scene for a hidden map.
      clearTimeout(viewportTimer);
      clearTimeout(declutterTimer);
      map?.stop();
    }

    document.querySelectorAll(".dock-item").forEach(function (btn) {
      var active = btn.getAttribute("data-view") === viewKey;
      btn.classList.toggle("active", active);
      if (active && typeof btn.scrollIntoView === "function") {
        try { btn.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch (_) {}
      }
    });
    ["place-full", "gallery", "timeline", "kanban", "calendar", "plaza", "table"].forEach(function (v) {
      var idKey = v === "place-full" ? "place_full" : v;
      var el = document.getElementById("page-" + v);
      if (el) el.classList.toggle("active", idKey === viewKey);
    });

    syncWorkspaceChrome();
    document.getElementById("map-tools").style.display = isMap ? "flex" : "none";
    document.getElementById("map-readout").style.display = isMap ? "inline-flex" : "none";
    if (isMap && map && appState.mapReady && !appState.hasAutoFitted && pendingCameraRestoreLayerId === appState.activeLayerId) {
      restorePendingLayerCameraIfAny();
    }
    renderAll();
    if (isMap && map) {
      setTimeout(function () {
        if (appState.view!=="map") return;
        map.resize();
        if (appState.mapReady && !appState.hasAutoFitted) {
          if (!restorePendingLayerCameraIfAny()) fitGlobeToPlaced(false);
        }
        renderMapMarkers();
      }, 40);
    }
  }

  function selectLayer(layerId, opts) {
    if (!layerId || layerId === appState.activeLayerId || !isLayerAccessible(layerId)) return;
    if (!appState.layers.some(function (l) { return l.layerId === layerId; })) return;
    opts = opts || {};
    var prevLayerId = appState.activeLayerId;
    if (prevLayerId) {
      captureLayerViewState(prevLayerId);
    }

    layerSwitchSeq++;
    var switchSeq = layerSwitchSeq;
    appState.activeLayerId = layerId;
    appState.editDrawerOpen = false;
    if (appState.pickLocationMode) setPickLocationMode(false);

    var saved = layerViewStates.get(layerId) || null;
    appState.search = el("search-input") ? (el("search-input").value = "") : "";
    appState.filter = (saved && isValidFilterKey(saved.filter)) ? saved.filter : "all";
    resetScope(false);

    appState.selectedEntryId = null;
    appState.detailOpen = false;
    if (saved && saved.selectedEntryId) {
      var restoredRec = getRecordById(saved.selectedEntryId);
      if (restoredRec && restoredRec.layerId === layerId && recordMatchesFilter(restoredRec, appState.filter)) {
        appState.selectedEntryId = restoredRec.entryId;
        appState.detailOpen = Boolean(saved.detailOpen);
      } else {
        saved.selectedEntryId = null;
        saved.detailOpen = false;
      }
    }

    cameraAtLayerEntry = readCurrentMapCamera();
    var hasSavedCamera = Boolean(!opts.skipCameraRestore && saved && saved.camera);
    if (hasSavedCamera) {
      if (appState.view === "map" && map && appState.mapReady) {
        applyCameraState(saved.camera, layerId);
      } else {
        pendingCameraRestoreLayerId = layerId;
        cameraOwnerLayerId = null;
        appState.hasAutoFitted = false;
      }
    } else {
      pendingCameraRestoreLayerId = null;
      cameraOwnerLayerId = null;
      appState.hasAutoFitted = false;
    }

    if (typeof onImportTargetLayerChanged === "function") onImportTargetLayerChanged("layer_changed");
    if (document.getElementById("modal-checkin")?.classList.contains("open")) {
      syncCheckinContextUi();
    }
    renderAll();
    // A table/gallery switch can happen in this same turn. Never scan or
    // sort a large layer to move an invisible camera.
    if (!hasSavedCamera && !opts.skipAutoFit && appState.view==="map" && appState.mapReady) {
      requestAnimationFrame(()=>{
        if (layerSwitchSeq !== switchSeq) return;
        if (appState.view==="map" && appState.activeLayerId === layerId && !appState.hasAutoFitted) {
          fitGlobeToPlaced(true);
        }
      });
    }
  }

  function selectEntry(entryId, opts) {
    opts = opts || {};
    var rec = getRecordById(entryId);
    if (!rec) {
      appState.selectedEntryId = null;
      appState.detailOpen = false;
      appState.editDrawerOpen = false;
      syncActiveLayerSavedFilterAndSelection();
      renderPlaceList();
      renderDetailCard();
      renderMapMarkers();
      return;
    }
    if (!recordMatchesFilter(rec, appState.filter) && appState.filter !== "all") {
      appState.filter = "all";
      resetScope(false);
    }
    appState.selectedEntryId = rec.entryId;
    appState.editDrawerOpen = false;
    if (opts.openDetail) appState.detailOpen = true;
    syncActiveLayerSavedFilterAndSelection();
    renderPlaceList();
    renderDetailCard(opts.fromPin);
    renderMapMarkers();
    if (opts.fly && isPlaced(rec)) {
      flyToRecord(rec, opts.fromPin, opts.instant);
    }
  }

  function toggleFavorite(entryId) {
    if (!entryId) return;
    if (localFavs[entryId]) {
      delete localFavs[entryId];
      showToast("已取消星标收藏");
    } else {
      localFavs[entryId] = true;
      showToast("已加入特别喜爱星标");
    }
    saveJsonStorage(STORAGE_FAVS_KEY, localFavs);
    renderAll();
  }

  function deleteSelectedRecord() {
    var rec = getRecordById(appState.selectedEntryId);
    if (!rec) return;
    const list=getActiveRecords(), at=list.indexOf(rec);
    remember({removed:rec,at});
    list.splice(at,1);
    appState.selectedEntryId = null;
    appState.detailOpen = false;
    appState.editDrawerOpen = false;
    clearEntryFromLayerViewStates(rec.layerId, rec.entryId);
    saveRow({entryId:rec.entryId,layerId:rec.layerId,deleted:true},"已移除记录 · 可撤销");
    renderAll();
  }

  function setPickLocationMode(enabled) {
    appState.pickLocationMode = Boolean(enabled);
    var mapEl = document.getElementById("map");
    var banner = document.getElementById("pick-banner");
    var btn = document.getElementById("btn-pick-mode");
    if (mapEl) mapEl.classList.toggle("pick-mode", appState.pickLocationMode);
    if (banner) banner.classList.toggle("visible", appState.pickLocationMode);
    if (btn) btn.classList.toggle("pick-active", appState.pickLocationMode);

    if (appState.pickLocationMode) {
      var rec = getRecordById(appState.selectedEntryId);
      document.getElementById("pick-banner-text").textContent = rec
        ? ("点击地图任意位置，为「" + rec.title + "」落点")
        : "点击地图任意位置创建新地点";
    }
  }

  function handlePlaceCoordinateAt(lat, lon) {
    var rec = getRecordById(appState.selectedEntryId);
    setPickLocationMode(false);
    if (rec) {
      rememberRow(rec);
      rec.lat = lat;
      rec.lon = lon;
      saveRow(rec,"已保存坐标");
      renderAll();
    } else {
      openCheckinModal(lat, lon);
    }
  }

  function readMapCenterPoint() {
    if (!map || typeof map.getCenter !== "function") return null;
    var c = map.getCenter();
    if (!c) return null;
    var lat = Number(Array.isArray(c) ? c[1] : c.lat);
    var lon = Number(Array.isArray(c) ? c[0] : (c.lng != null ? c.lng : c.lon));
    if (!isFinite(lat) || !isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
    return {
      lat: Number(lat.toFixed(5)),
      lon: Number(lon.toFixed(5)),
      text: lat.toFixed(5) + ", " + lon.toFixed(5)
    };
  }

  async function fillSelectedRecordWithMapCenter() {
    if (backfillCenterInFlight || failed || !workspace) return false;
    var targetWorkspace = workspace;
    var targetScope = activeProfileScope;
    var targetLayerId = appState.activeLayerId;
    var rec = getRecordById(appState.selectedEntryId);
    if (!rec || rec.layerId !== targetLayerId || !isLayerAccessible(targetLayerId)) return false;
    var center = readMapCenterPoint();
    if (!center) {
      showToast(appState.locale === "en"
        ? "Map center is unavailable; enter coordinates in Edit Notes"
        : "当前无法读取地图中心，请在「编辑手记」手动输入坐标");
      return false;
    }

    var candidate = cloneDeep(rec);
    candidate.lat = center.lat;
    candidate.lon = center.lon;
    if (candidate.values && candidate.status !== undefined && candidate.status !== (candidate.values.f_status || "visited")) {
      candidate.values = Object.assign({}, candidate.values, { f_status: candidate.status });
    }

    backfillCenterInFlight = true;
    var btn = document.getElementById("btn-detail-use-center");
    if (btn) btn.disabled = true;
    try {
      await targetWorkspace.save([], [candidate]);
      if (targetWorkspace !== workspace || targetScope !== activeProfileScope || !isLayerAccessible(targetLayerId)) {
        return false;
      }
      var liveList = recordsFor(targetLayerId);
      var liveRec = liveList.find(function (r) { return r && r.entryId === rec.entryId; });
      if (!liveRec) return false;
      remember({ layerId: targetLayerId, before: cloneDeep(liveRec) });
      liveRec.lat = center.lat;
      liveRec.lon = center.lon;
      firstScreenRows.delete(liveRec);
      pinData = null;
      var cachedLayerIdx = crossLayerIndexes.get(targetLayerId);
      if (cachedLayerIdx && cachedLayerIdx.index && cachedLayerIdx.rows === liveList) {
        cachedLayerIdx.index.update(liveRec, false);
      }
      window.dispatchEvent(new CustomEvent("starmap:local-commit"));
      showToast(appState.locale === "en" ? "Location filled from map center" : "已按当前地图中心补齐坐标");
      renderAll();
      return true;
    } catch (err) {
      if (targetWorkspace === workspace && targetScope === activeProfileScope) {
        var msg = (err && err.message) ? err.message : String(err || "写入失败");
        showToast((appState.locale === "en" ? "Failed to save location: " : "补齐坐标失败，记录仍保持待定位：") + msg);
      }
      return false;
    } finally {
      backfillCenterInFlight = false;
      if (btn) btn.disabled = Boolean(failed);
    }
  }

  function toggleSelectedStatus() {
    var rec = getRecordById(appState.selectedEntryId);
    if (!rec) return;
    rememberRow(rec);
    var st = statusMeta(rec);
    var nextStatus = st.key === "visited" ? "queued" : "visited";
    rec.status = nextStatus;
    saveRow(rec,"已保存状态");
    renderAll();
  }

  async function saveDetailEditForm(ev) {
    ev.preventDefault();
    if (detailEditInFlight || failed || !workspace) return false;
    var targetWorkspace = workspace;
    var targetScope = activeProfileScope;
    var targetLayerId = appState.activeLayerId;
    var rec = getRecordById(appState.selectedEntryId);
    if (!rec || rec.layerId !== targetLayerId || !isLayerAccessible(targetLayerId)) return false;

    var errBanner = document.getElementById("edit-error-banner");
    if (errBanner) { errBanner.textContent = ""; errBanner.hidden = true; }

    var title = document.getElementById("edit-title").value.trim() || rec.title;
    var material = normalizeMaterialKey(document.getElementById("edit-material").value, rec.material);
    var yearRaw = document.getElementById("edit-year").value.trim();
    var year = yearRaw ? parseInt(yearRaw, 10) : null;
    if (isNaN(year)) year = null;
    var status = document.getElementById("edit-status").value || "visited";
    var coords = document.getElementById("edit-coord").value.trim();
    var coordParsed = parseCoordInput(coords);
    if (coords && !coordParsed) {
      var badMsg = appState.locale === "en"
        ? "Invalid coordinates. Enter lat, lon or leave blank to locate later."
        : "坐标无效，请输入纬度和经度，或留空待定位";
      if (errBanner) { errBanner.textContent = badMsg; errBanner.hidden = false; }
      showToast(badMsg);
      return false;
    }
    var note = document.getElementById("edit-note").value;
    var nextValues = readFields("edit-fields", rec.values);
    if (status !== undefined && status !== (nextValues.f_status || "visited")) {
      nextValues = Object.assign({}, nextValues, { f_status: status });
    }

    var candidate = cloneDeep(rec);
    candidate.title = title;
    if (hasField("f_material")) candidate.material = material;
    if (hasField("f_year")) candidate.year = year;
    candidate.status = status;
    candidate.lat = coordParsed?.lat ?? null;
    candidate.lon = coordParsed?.lon ?? null;
    candidate.note = note;
    candidate.values = nextValues;

    detailEditInFlight = true;
    var saveBtn = document.getElementById("btn-edit-save");
    if (saveBtn) saveBtn.disabled = true;
    try {
      await targetWorkspace.save([], [candidate]);
      if (targetWorkspace !== workspace || targetScope !== activeProfileScope || !isLayerAccessible(targetLayerId)) {
        return false;
      }
      var liveList = recordsFor(targetLayerId);
      var liveRec = liveList.find(function (r) { return r && r.entryId === rec.entryId; });
      if (!liveRec) return false;
      remember({ layerId: targetLayerId, before: cloneDeep(liveRec) });
      liveRec.title = candidate.title;
      if (hasField("f_material")) liveRec.material = candidate.material;
      if (hasField("f_year")) liveRec.year = candidate.year;
      liveRec.status = candidate.status;
      liveRec.lat = candidate.lat;
      liveRec.lon = candidate.lon;
      liveRec.note = candidate.note;
      liveRec.values = candidate.values;
      firstScreenRows.delete(liveRec);
      pinData = null;
      var cachedLayerIdx = crossLayerIndexes.get(targetLayerId);
      if (cachedLayerIdx && cachedLayerIdx.index && cachedLayerIdx.rows === liveList) {
        cachedLayerIdx.index.update(liveRec, false);
      }
      appState.editDrawerOpen = false;
      var savedEditForm = el("detail-edit-form");
      if (savedEditForm) delete savedEditForm.dataset.entryId;
      window.dispatchEvent(new CustomEvent("starmap:local-commit"));
      showToast(appState.locale === "en" ? "Record saved" : "记录已保存");
      renderAll();
      return true;
    } catch (err) {
      if (targetWorkspace === workspace && targetScope === activeProfileScope) {
        var errMsg = (err && err.message) ? err.message : String(err || "写入失败");
        var failText = (appState.locale === "en" ? "Save failed (draft kept): " : "保存失败，草稿已保留：") + errMsg;
        if (errBanner) { errBanner.textContent = failText; errBanner.hidden = false; }
        showToast(failText);
      }
      return false;
    } finally {
      detailEditInFlight = false;
      if (saveBtn) saveBtn.disabled = Boolean(failed);
    }
  }

  function formatStorageLocationLabel(scope) {
    var isEn = appState.locale === "en";
    var sc = scope || activeProfileScope || "local";
    if (sc === "local") {
      if (isNativeHost) return isEn ? "Local offline SQLite library (no account)" : "本机离线 SQLite 资料库（无需登录）";
      return isEn ? "Local offline library (no account)" : "本机离线资料库（无需登录）";
    }
    return isEn ? ("Account local library (" + sc + ")") : ("独立账号本机资料库（" + sc + "）");
  }

  function setCheckinError(message) {
    var banner = document.getElementById("checkin-error-banner");
    if (!banner) return;
    if (message) {
      banner.textContent = message;
      banner.hidden = false;
    } else {
      banner.textContent = "";
      banner.hidden = true;
    }
  }

  function syncCheckinContextUi(opts) {
    var isEn = appState.locale === "en";
    if (opts && typeof opts.fromMapCenter === "boolean") {
      checkinState.fromMapCenter = opts.fromMapCenter;
    }
    var targetId = checkinState.targetLayerId || appState.activeLayerId;
    var targetLayer = appState.layers.find(function (l) { return l.layerId === targetId; }) || getActiveLayer();
    var layerMismatch = Boolean(
      checkinState.targetLayerId &&
      (checkinState.targetLayerId !== appState.activeLayerId ||
        checkinState.targetScope !== activeProfileScope ||
        checkinState.workspaceRef !== workspace ||
        !isLayerAccessible(checkinState.targetLayerId))
    );

    var layerValEl = document.getElementById("checkin-target-layer-val");
    if (layerValEl) {
      var layerName = (targetLayer && targetLayer.displayName) || (isEn ? "My Map" : "我的地图");
      layerValEl.textContent = layerMismatch
        ? (layerName + (isEn ? " (Layer changed)" : "（当前图层已切换）"))
        : layerName;
    }

    var storageValEl = document.getElementById("checkin-storage-loc-val");
    if (storageValEl) {
      storageValEl.textContent = formatStorageLocationLabel(checkinState.targetScope || activeProfileScope);
    }

    var locValEl = document.getElementById("checkin-location-status-val");
    var coordInput = document.getElementById("new-rec-coord");
    if (locValEl && coordInput) {
      var raw = String(coordInput.value || "").trim();
      if (!raw) {
        locValEl.dataset.locState = "unplaced";
        locValEl.textContent = isEn
          ? "Unplaced (saves without pin; locate later)"
          : "待定位（留空保存，可稍后定位）";
      } else {
        var parsed = parseCoordInput(raw);
        if (parsed) {
          locValEl.dataset.locState = "placed";
          var coordStr = parsed.lat.toFixed(5) + ", " + parsed.lon.toFixed(5);
          locValEl.textContent = checkinState.fromMapCenter
            ? (isEn ? ("Map center filled (" + coordStr + ")") : ("已填入当前地图中心（" + coordStr + "）"))
            : (isEn ? ("Coordinates set (" + coordStr + ")") : ("已填坐标（" + coordStr + "）"));
        } else {
          locValEl.dataset.locState = "invalid";
          locValEl.textContent = isEn
            ? "Invalid coordinates (enter lat, lon or leave blank)"
            : "坐标格式无效（请改为 纬度, 经度 或留空）";
        }
      }
    }

    if (layerMismatch && !checkinState.inFlight && document.getElementById("modal-checkin")?.classList.contains("open")) {
      setCheckinError(isEn
        ? "Active layer or account changed while editing. Reopen the form or switch back before saving."
        : "当前图层或账号已切换，为避免误写已锁定本次保存；请切换回原图层或重新打开录入面板。");
    } else if (!layerMismatch && !checkinState.inFlight) {
      var banner = document.getElementById("checkin-error-banner");
      if (banner && !banner.hidden && /已切换|Active layer or account changed/.test(banner.textContent || "")) {
        setCheckinError("");
      }
    }
  }

  function closeAndResetCheckinModal(force) {
    if (checkinState.inFlight && !force) return false;
    checkinState.sessionSeq++;
    checkinState.targetLayerId = "";
    checkinState.targetScope = "";
    checkinState.workspaceRef = null;
    checkinState.draftEntryId = null;
    checkinState.fromMapCenter = false;
    if (force) checkinState.inFlight = false;
    draftNewRecordPhoto = null;
    setCheckinError("");
    var modal = document.getElementById("modal-checkin");
    if (modal) modal.classList.remove("open");
    ["new-rec-title", "new-rec-material", "new-rec-year", "new-rec-coord", "new-rec-note"].forEach(function (fid) {
      if (el(fid)) el(fid).value = "";
    });
    if (el("new-fields")) el("new-fields").innerHTML = "";
    var submitBtn = document.querySelector("#form-checkin [type=submit]");
    if (submitBtn) {
      submitBtn.disabled = Boolean(failed);
      submitBtn.textContent = tr("btnSaveRecord", "保存记录");
    }
    return true;
  }

  function openCheckinModal(prefillLat, prefillLon) {
    if (checkinState.inFlight) return;
    checkinState.sessionSeq++;
    checkinState.targetLayerId = appState.activeLayerId;
    checkinState.targetScope = activeProfileScope;
    checkinState.workspaceRef = workspace;
    checkinState.draftEntryId = null;
    checkinState.fromMapCenter = false;
    draftNewRecordPhoto = null;
    setCheckinError("");
    renderFields("new-fields");
    var prev = document.getElementById("new-rec-photo-preview");
    var hint = document.getElementById("new-rec-photo-hint");
    if (prev) prev.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path><circle cx="12" cy="13" r="4"></circle></svg>';
    if (hint) hint.textContent = tr("photoCoverHint", "留空将自动匹配专属艺术封面");

    document.getElementById("new-rec-title").value = "";
    document.getElementById("new-rec-material").value = "";
    el("new-rec-year").value = hasField("f_year") && !getActiveLayer().templateKey ? String(new Date().getFullYear()) : "";
    document.getElementById("new-rec-status").value = "visited";
    document.getElementById("new-rec-note").value = "";
    var coordInput = document.getElementById("new-rec-coord");
    if (typeof prefillLat === "number" && typeof prefillLon === "number" && isFinite(prefillLat) && isFinite(prefillLon)) {
      coordInput.value = prefillLat.toFixed(5) + ", " + prefillLon.toFixed(5);
    } else {
      coordInput.value = "";
    }
    var submitBtn = document.querySelector("#form-checkin [type=submit]");
    if (submitBtn) {
      submitBtn.disabled = Boolean(failed);
      submitBtn.textContent = tr("btnSaveRecord", "保存记录");
    }
    document.getElementById("modal-checkin").classList.add("open");
    syncCheckinContextUi({ fromMapCenter: false });
    document.getElementById("new-rec-title").focus();
  }

  async function submitCheckinModal(ev) {
    ev.preventDefault();
    if (checkinState.inFlight) return false;
    var isEn = appState.locale === "en";
    if (failed || !workspace) {
      var wsMsg = isEn ? "Local storage is unavailable; draft kept." : "本地资料库暂不可用，草稿已保留";
      setCheckinError(wsMsg);
      showToast(wsMsg);
      return false;
    }

    var targetLayerId = checkinState.targetLayerId || appState.activeLayerId;
    var targetScope = checkinState.targetScope || activeProfileScope;
    var targetWorkspace = checkinState.workspaceRef || workspace;

    if (!targetLayerId ||
        targetWorkspace !== workspace ||
        targetScope !== activeProfileScope ||
        targetLayerId !== appState.activeLayerId ||
        !isLayerAccessible(targetLayerId) ||
        !workspace.rows.layers.has(targetLayerId)) {
      var mismatchMsg = isEn
        ? "Target layer or account changed; save blocked to prevent writing to the wrong destination."
        : "目标图层或账号已变更，为避免误写已中止本次保存（草稿已保留）。";
      setCheckinError(mismatchMsg);
      showToast(mismatchMsg);
      return false;
    }

    var title = document.getElementById("new-rec-title").value.trim();
    if (!title) return false;
    var material = normalizeMaterialKey(document.getElementById("new-rec-material").value, "");
    var yearRaw = document.getElementById("new-rec-year").value.trim();
    var year = yearRaw ? Number(yearRaw) : null;
    if (year != null && isNaN(year)) year = null;
    var status = document.getElementById("new-rec-status").value || "visited";
    var coords = document.getElementById("new-rec-coord").value.trim();
    var coord = parseCoordInput(coords);
    if (coords && !coord) {
      var badCoordMsg = isEn
        ? "Invalid coordinates. Enter lat, lon or leave blank to locate later."
        : "坐标无效，请输入纬度和经度，或留空待定位";
      setCheckinError(badCoordMsg);
      showToast(badCoordMsg);
      return false;
    }
    var note = document.getElementById("new-rec-note").value;

    setCheckinError("");
    var entryId = checkinState.draftEntryId || generateUuidV4();
    checkinState.draftEntryId = entryId;
    var newRec = {
      entryId: entryId,
      layerId: targetLayerId,
      title: title,
      material: material,
      year: year,
      status: status,
      lat: coord ? coord.lat : null,
      lon: coord ? coord.lon : null,
      values: Object.assign({}, readFields("new-fields"), { f_status: status }),
      note: note
    };
    var media = draftNewRecordPhoto;
    var submitSessionSeq = checkinState.sessionSeq;
    var submitBtn = document.querySelector("#form-checkin [type=submit]");

    checkinState.inFlight = true;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = isEn ? "Saving…" : "正在保存…";
    }

    try {
      await targetWorkspace.save([], [newRec]);
      // Never mutate another account's or revoked layer's state after async save settles.
      if (targetWorkspace !== workspace || targetScope !== activeProfileScope || !isLayerAccessible(targetLayerId)) {
        return false;
      }

      var targetList = recordsFor(targetLayerId);
      if (!appState.recordsByLayer[targetLayerId]) {
        appState.recordsByLayer[targetLayerId] = targetList;
      }
      if (!targetList.some(function (r) { return r && r.entryId === entryId; })) {
        targetList.unshift(newRec);
      }
      firstScreenRows.delete(newRec);
      pinData = null;
      var cachedLayerIdx = crossLayerIndexes.get(targetLayerId);
      if (cachedLayerIdx && cachedLayerIdx.index && cachedLayerIdx.rows === targetList) {
        cachedLayerIdx.index.update(newRec, false);
      }
      remember({ layerId: targetLayerId, created: entryId });

      draftNewRecordPhoto = null;
      checkinState.draftEntryId = null;
      checkinState.fromMapCenter = false;
      setCheckinError("");
      if (checkinState.sessionSeq === submitSessionSeq) {
        document.getElementById("modal-checkin").classList.remove("open");
      }

      showToast(isEn ? "Record saved" : "记录已保存");
      window.dispatchEvent(new CustomEvent("starmap:local-commit"));
      if (media) {
        persistMedia(entryId, media, targetWorkspace, targetScope);
      }

      if (appState.activeLayerId === targetLayerId) {
        if (appState.view === "table") {
          resetScope(true);
          appState.detailOpen = false;
          syncActiveLayerSavedFilterAndSelection();
          renderTable();
        } else {
          appState.selectedEntryId = entryId;
          appState.detailOpen = true;
          if (!recordMatchesFilter(newRec, appState.filter) && appState.filter !== "all") {
            appState.filter = "all";
            resetScope(false);
          }
          syncActiveLayerSavedFilterAndSelection();
          setView("map");
          if (isPlaced(newRec)) flyToRecord(newRec);
        }
      } else {
        // User switched to another layer while save was in-flight: do not disturb current layer's view/camera.
        renderRailStatsAndLayers();
        syncWorkspaceChrome();
      }
      return true;
    } catch (err) {
      if (targetWorkspace === workspace && targetScope === activeProfileScope) {
        var errMsg = (err && err.message) ? err.message : String(err || "写入失败");
        var failText = (isEn ? "Save failed (draft kept): " : "保存失败，草稿已保留：") + errMsg;
        setCheckinError(failText);
        showToast(failText);
      }
      return false;
    } finally {
      checkinState.inFlight = false;
      if (submitBtn) {
        submitBtn.disabled = Boolean(failed);
        submitBtn.textContent = tr("btnSaveRecord", "保存记录");
      }
    }
  }

  function openNewLayerModal() {
    document.getElementById("new-layer-name").value = "";
    renderTemplateGrid();
    document.getElementById("modal-layer").classList.add("open");
    document.getElementById("new-layer-name").focus();
  }

  function renderTemplateGrid() {
    var grid = document.getElementById("template-grid");
    grid.innerHTML = LAYER_TEMPLATES.map(function (tpl, idx) {
      var active = tpl.key === appState.selectedTemplateKey ? " active" : "";
      var dotColor = LAYER_COLORS[idx % LAYER_COLORS.length];
      return (
        '<button type="button" class="tpl-card' + active + '" data-tpl="' + tpl.key + '">' +
          '<span style="width:9px;height:9px;border-radius:50%;background:' + dotColor + ';flex-shrink:0;"></span>' +
          '<div><div style="font-size:12.5px;font-weight:700;">' + escapeHtml(tpl.title) + '</div>' +
          '<div style="font-size:10.5px;color:var(--ink-muted);margin-top:2px;">' + escapeHtml(tpl.desc) + '</div></div>' +
        '</button>'
      );
    }).join("");
    const preview=model.instantiateLayers({layerId:"preview",displayName:"预览"},appState.selectedTemplateKey);
    el("template-preview").textContent=(preview.length>1 ? "同时创建观测层和物种层，可关联多次观测。 " : "")+
      preview[0].fields.map(fieldLabel).join(" · ");
    grid.querySelectorAll(".tpl-card").forEach(function (btn) {
      btn.addEventListener("click", function () {
        appState.selectedTemplateKey = btn.getAttribute("data-tpl");
        renderTemplateGrid();
      });
    });
  }

  function submitNewLayerModal(ev) {
    ev.preventDefault();
    var displayName = document.getElementById("new-layer-name").value.trim();
    if (!displayName) return;
    var tplKey = appState.selectedTemplateKey || "architecture";
    var layerId="custom:"+generateUuidV4();
    var color = LAYER_COLORS[appState.layers.length % LAYER_COLORS.length];

    if (appState.activeLayerId) captureLayerViewState(appState.activeLayerId);
    const created=model.instantiateLayers({layerId,displayName,color},tplKey);
    appState.layers.push(...created);
    resetScope(true);
    for (const item of created) appState.recordsByLayer[item.layerId]=[];
    appState.activeLayerId = layerId;
    appState.selectedEntryId = null;
    appState.detailOpen = false;
    cameraOwnerLayerId = null;
    pendingCameraRestoreLayerId = null;
    appState.hasAutoFitted = false;

    document.getElementById("modal-layer").classList.remove("open");
    persist(created,[],created.length>1 ? "已创建观测层和物种层" : "图层已创建");
    if (appState.view==="table") renderTable();
    else setView(created[0].views.find(v=>v.default).id);
  }

  function clonePlazaPack(packId, opts) {
    var pack = null;
    for (var i = 0; i < activePlazaPacks.length; i++) {
      if (activePlazaPacks[i].id === packId) { pack = activePlazaPacks[i]; break; }
    }
    if (!pack) return;
    var mode = (opts && opts.mode) || "independent";
    var templateKey = pack.templateKey || "blank";
    var layerId = (mode === "overlay" ? "overlay:" : "custom:") + templateKey + "_" + Math.random().toString(16).slice(2, 10);
    var color = LAYER_COLORS[appState.layers.length % LAYER_COLORS.length];
    var clonedRecords = (pack.pins || []).map(function (p) {
      var id = generateUuidV4();
      return {
        entryId: id,
        layerId: layerId,
        title: p.title,
        material: p.material,
        year: p.year,
        status: mode === "overlay" ? "queued" : p.status,
        lat: p.lat,
        lon: p.lon,
        city: p.city,
        artKey: pack.artKey,
        note: mode === "overlay" ? "" : p.note
      };
    });

    var layerDef = model.instantiate({
      layerId: layerId,
      displayName: (mode === "overlay" ? "叠加 · " : "") + pack.title.slice(0, 14),
      color: color,
      kind: mode === "overlay" ? "personal_overlay" : "creation"
    }, ["blank", "architecture", "cinema", "travel", "birding"].includes(templateKey) ? templateKey : "blank");
    if (appState.activeLayerId) captureLayerViewState(appState.activeLayerId);
    appState.layers.push(layerDef);
    appState.recordsByLayer[layerId] = clonedRecords;
    resetScope(true);
    appState.activeLayerId = layerId;
    appState.selectedEntryId = clonedRecords[0] ? clonedRecords[0].entryId : null;
    appState.detailOpen = Boolean(clonedRecords[0]);
    cameraOwnerLayerId = null;
    pendingCameraRestoreLayerId = null;
    appState.hasAutoFitted = false;

    persist([getActiveLayer()], clonedRecords, mode === "overlay" ? "已创建个人叠加记录层" : "已保存独立图层");

    setView("map");
    renderAll();
    fitGlobeToPlaced(true);
  }

  function getBatchCandidateRows(fieldKey, targetValue) {
    const visible = getTableRows();
    const scoped = selectedRows.size ? visible.filter(r => selectedRows.has(r.entryId)) : visible;
    if (fieldKey === "f_status") {
      return scoped.filter(r => r.status !== targetValue);
    }
    return scoped.filter(r => String(r.values?.[fieldKey] ?? "") !== String(targetValue));
  }

  function refreshBatchTargetValues() {
    const fieldSel = el("batch-target-field");
    const valSel = el("batch-target-value");
    if (!fieldSel || !valSel) return;
    const fk = fieldSel.value || "f_status";
    if (fk === "f_status") {
      valSel.innerHTML =
        '<option value="visited">' + escapeHtml(tr("stDocumented", "已记录")) + '</option>' +
        '<option value="revisit">' + escapeHtml(tr("stPriority", "重点关注")) + '</option>' +
        '<option value="queued">' + escapeHtml(tr("stFollowup", "待跟进")) + '</option>' +
        '<option value="draft">' + escapeHtml(appState.locale === "en" ? "Draft" : "草稿") + '</option>';
      valSel.value = "visited";
    } else {
      const f = custom().find(c => c.key === fk);
      const opts = (f && Array.isArray(f.options)) ? f.options : [];
      valSel.innerHTML = opts.map(o => '<option value="' + escapeHtml(model.optionId(o)) + '">' + escapeHtml(model.optionLabel(o)) + '</option>').join("");
    }
    updateBatchDialogSummary();
  }

  function updateBatchDialogSummary() {
    const fieldSel = el("batch-target-field");
    const valSel = el("batch-target-value");
    const fk = fieldSel ? fieldSel.value : "f_status";
    const val = valSel ? valSel.value : "visited";
    const visible = getTableRows();
    const rows = getBatchCandidateRows(fk, val);
    pendingBatch = { layer: appState.activeLayerId, rows, fieldKey: fk, targetValue: val };
    const scope = selectedRows.size ? "已选 " + selectedRows.size + " 条" :
      isFiltered() ? "筛选结果 " + visible.length + " 条" : "整个图层 " + visible.length + " 条";
    const fieldName = fk === "f_status" ? "状态" : (fieldSel?.selectedOptions[0]?.textContent || fk);
    const valLabel = valSel?.selectedOptions[0]?.textContent || val;
    el("batch-description").textContent = "「" + getActiveLayer().displayName + "」" + scope +
      "，将其中 " + rows.length + " 条的「" + fieldName + "」更新为「" + valLabel + "」。其他记录保持原样。";
    el("batch-apply").textContent = "确认修改 " + rows.length + " 条";
    el("batch-apply").disabled = rows.length === 0;
  }

  function batchMarkVisited() {
    if (failed) return;
    const fieldSel = el("batch-target-field");
    if (fieldSel) {
      const selectFields = custom().filter(f => f.type === "select" && Array.isArray(f.options) && f.options.length);
      fieldSel.innerHTML = '<option value="f_status">' + escapeHtml(appState.locale === "en" ? "Status" : "记录状态") + '</option>' +
        selectFields.map(f => '<option value="' + escapeHtml(f.key) + '">' + escapeHtml(fieldLabel(f)) + '</option>').join("");
      fieldSel.value = "f_status";
      refreshBatchTargetValues();
    } else {
      const visible = getFilteredRecords();
      const rows = model.batchTargets(visible, selectedRows);
      if (!rows.length) return;
      pendingBatch = { layer: appState.activeLayerId, rows, fieldKey: "f_status", targetValue: "visited" };
      el("batch-apply").textContent = "确认修改 " + rows.length + " 条";
    }
    if (!pendingBatch || (!pendingBatch.rows.length && !selectedRows.size)) return;
    el("batch-confirm").showModal();
  }
  function commitBatch() {
    const plan = pendingBatch;
    if (!plan) return;
    const fk = plan.fieldKey || "f_status";
    const val = plan.targetValue ?? "visited";
    const live = getBatchCandidateRows(fk, val);
    clearSelection();
    if (failed || plan.layer !== appState.activeLayerId ||
        live.length !== plan.rows.length || live.some((row, i) => row !== plan.rows[i])) {
      renderTable();
      return showToast("记录已变化，请重新确认");
    }
    if (!live.length) return;
    if (fk === "f_status") {
      remember({ statuses: live.map(row => [row.entryId, row.status]) });
      for (const row of live) {
        row.status = val;
        row.values = Object.assign({}, row.values || {}, { f_status: val });
      }
    } else {
      remember({ fieldBatch: { key: fk, prev: live.map(row => [row.entryId, row.values?.[fk]]) } });
      for (const row of live) {
        row.values = Object.assign({}, row.values || {}, { [fk]: val });
      }
    }
    persist([], live, "已修改 " + live.length + " 条 · 可撤销");
    renderAll();
  }

  // Retain only touched records. Never replay a stale full layer as a write.
  function remember(change) {
    appState.undoStack.push({layerId:appState.activeLayerId,...change});
    if (appState.undoStack.length>20) appState.undoStack.shift();
  }
  function rememberRow(row) {
    remember({before:cloneDeep(row)});
  }
  function undoIndex() {
    for (let i=appState.undoStack.length-1; i>=0; i--) {
      if (appState.undoStack[i].layerId===appState.activeLayerId) return i;
    }
    return -1;
  }
  function triggerUndo() {
    if (failed || pendingBatch) return;
    const i = undoIndex();
    if (i<0) return showToast("本层暂无可撤销操作");
    const [step] = appState.undoStack.splice(i,1);
    const rows=getActiveRecords(), changed=[];
    if (step.statuses) {
      for (const [id,status] of step.statuses) {
        const row=getRecordById(id);
        if (!row) continue;
        row.status=status;
        row.values=Object.assign({}, row.values || {}, { f_status: status });
        changed.push(row);
      }
    } else if (step.fieldBatch) {
      for (const [id, prevVal] of step.fieldBatch.prev) {
        const row = getRecordById(id);
        if (!row) continue;
        row.values = Object.assign({}, row.values || {});
        if (prevVal === undefined) delete row.values[step.fieldBatch.key];
        else row.values[step.fieldBatch.key] = prevVal;
        changed.push(row);
      }
    } else if (step.created) {
      const at=rows.findIndex(row=>row.entryId===step.created);
      if (at<0) return;
      rows.splice(at,1);
      changed.push({entryId:step.created,layerId:step.layerId,deleted:true});
      clearEntryFromLayerViewStates(step.layerId, step.created);
      if (appState.selectedEntryId===step.created) {
        appState.detailOpen=false;
        appState.selectedEntryId=null;
      }
    } else if (step.removed) {
      rows.splice(step.at,0,step.removed);
      changed.push(step.removed);
    } else {
      const row=getRecordById(step.before.entryId);
      Object.assign(row,step.before);
      changed.push(row);
    }
    if (!appState.editDrawerOpen && el("detail-edit-form")) {
      delete el("detail-edit-form").dataset.entryId;
    }
    persist([],changed,"已撤销 "+changed.length+" 条记录的修改");
    renderAll();
  }

  function parseCoordInput(str) {
    if (!str) return null;
    var parts = str.replace(/[()]/g, "").split(/[,，\s]+/).filter(Boolean);
    if (parts.length !== 2) return null;
    var lat = Number(parts[0]);
    var lon = Number(parts[1]);
    if (isNaN(lat) || isNaN(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
    return { lat: lat, lon: lon };
  }

  /* ========================================================================
     Native Host Hydration API (window.StarMapApp + legacy StarMapCanvas)
     ======================================================================== */
  const model = window.StarMapWorkspace;
  const calls = new Map();
  let workspace, ready, failed = false, lastPhoto = null;
  function nativeStorage(scope, change, page) {
    return nativeRequest({type:"workspace",scope,change,page});
  }

  // Only consume replies to a request that this document still owns.
  function receiveMessage(data) {
    if (typeof data!=="string") return;
    const cut=data.indexOf("\n");
    if (cut<1 || cut>64) return;
    const token=data.slice(0,cut);
    if (!calls.has(token)) return;
    let result;
    try { result=JSON.parse(data.slice(cut+1)); }
    catch (_) { result={ok:false}; }
    receiveStorage(token,result);
  }
  if (window.chrome?.webview?.addEventListener) {
    window.chrome.webview.addEventListener("message",event=>receiveMessage(event.data));
  } else if (window.StarMapAndroidBridge) {
    window.addEventListener("message",event=>{
      if (!event.isTrusted || event.source!==null) return;
      if (event.data==="starmap.workspace.v1" && event.ports.length===1) {
        storagePort?.close();
        editKey=null;
        nativeTable=false;
        const port=storagePort=event.ports[0];
        port.onmessage=({data})=>{
          if (port!==storagePort) return;
          if (typeof data==="string" && /^starmap\.edit\.[0-9a-f-]{36}$/.test(data)) {
            editKey=data.slice("starmap.edit.".length);
          } else if (data==="starmap.table.v2") nativeTable=true;
          else if (tableStream && typeof data==="string" && data.startsWith(tableStream.prefix)) {
            const page=Number(data.slice(tableStream.prefix.length));
            // Keep at most three pages in flight. Preparation in V8 overlaps
            // native decoding without queueing an entire library in the port.
            while (!tableStream.done && tableStream.next < page+3) {
              const seq=tableStream.next++;
              let chunk="!";
              try {
                if (workspace===tableStream.source && calls.has(tableStream.id))
                  chunk=tableStream.pages.next(seq);
              } catch (_) { /* The native reader will discard partial data. */ }
              tableStream.done=chunk[0]!=="0";
              port.postMessage(tableStream.prefix+seq+"\n"+chunk);
            }
          }
          else receiveMessage(data);
        };
      } else receiveMessage(event.data);
    });
  }
  let exporting = false;
  async function exportDocument(file, check) {
    if (exporting) throw Error("已有导出任务");
    exporting = true;
    try {
      const id = generateUuidV4();
      return await model.writeDocument(file, msg => nativeRequest({type:"document",id,...msg}), check);
    } finally { exporting=false; }
  }
  function nativeRequest(payload,pages) {
    return new Promise((resolve,reject)=>{
      const requestId = generateUuidV4();
      if (pages) tableStream={pages,next:0,done:false,source:workspace,id:requestId,prefix:"starmap.rows."+requestId+"."};
      const timer = payload.action==="open" || payload.type==="native_table" ? null : setTimeout(()=>{
        calls.delete(requestId);
        reject(Error("未收到本机存储确认，请重新打开核对"));
      },30000);
      calls.set(requestId, result=>{
        clearTimeout(timer);
        if (result.ok) resolve(result.data);
        else reject(Error(payload.page ? "资料库读取中断或版本已变化，请重新打开" : "本机写入未确认，请检查空间或重新打开"));
      });
      postToHost({...payload,requestId});
    });
  }
  function receiveStorage(token,result) {
    const listener = calls.get(token);
    calls.delete(token);
    if (listener) listener(result);
  }
  function failedWrite(err) {
    failed = true;
    appState.runtimeLabel = "未保存";
    appState.runtimeTooltip = String(err.message);
    document.querySelectorAll("form input, form button, form select, form textarea").forEach(el=>el.disabled=true);
    if (el("btn-imp-file-commit")) el("btn-imp-file-commit").disabled = true;
    if (el("btn-imp-photos-commit")) el("btn-imp-photos-commit").disabled = true;
    if (el("btn-bak-restore-commit")) el("btn-bak-restore-commit").disabled = true;
    if (el("modal-import") && el("modal-import").classList.contains("open")) {
      renderImportPreviewForKind("file");
      renderImportPreviewForKind("photos");
      syncBackupRestoreButtonA11y();
    }
    if (appState.view==="map") renderRailStatsAndLayers();
    if (appState.view==="table" && el("select-results")) updateSelection();
    showToast("未保存 · "+err.message);
  }
  function groupEntries(buckets,entries) {
    let lastLayer,bucket;
    for (const entry of entries) {
      if (lastLayer!==entry.layerId) {
        lastLayer=entry.layerId;
        bucket=buckets.get(lastLayer);
        if (!bucket) buckets.set(lastLayer,bucket=[]);
      }
      bucket.push(entry);
    }
  }

  function refreshCommandMatches() {
    if (el("modal-cmd")?.classList.contains("open")) {
      renderCommandPalette(el("cmd-input")?.value || "");
    } else if (el("cmd-results")) {
      el("cmd-results").innerHTML = "";
    }
  }

  function clearAllStaleDomSurfaces(opts) {
    var options = opts && typeof opts === "object" ? opts : {};
    var fullReset = Boolean(options.fullAccountReset);
    if (el("place-list")) el("place-list").innerHTML = "";
    if (el("pro-table-body")) el("pro-table-body").innerHTML = "";
    if (el("table-sub")) el("table-sub").textContent = "共 0 条记录";
    if (el("gallery-grid")) el("gallery-grid").innerHTML = "";
    if (el("gallery-sub")) el("gallery-sub").textContent = "";
    if (el("timeline-list")) el("timeline-list").innerHTML = "";
    if (el("timeline-sub")) el("timeline-sub").textContent = "";
    if (el("kanban-board")) el("kanban-board").innerHTML = "";
    if (el("kanban-sub")) el("kanban-sub").textContent = "";
    if (el("calendar-grid")) el("calendar-grid").innerHTML = "";
    if (el("calendar-sub")) el("calendar-sub").textContent = "";
    if (el("active-layer-popover")) {
      el("active-layer-popover").classList.remove("open");
      el("active-layer-popover").innerHTML = "";
    }
    if (el("modal-layer-settings")) el("modal-layer-settings").classList.remove("open");
    if (el("ls-name-input")) el("ls-name-input").value = "";
    if (el("ls-fields-list")) el("ls-fields-list").innerHTML = "";
    if (el("ls-summary-field")) el("ls-summary-field").innerHTML = "";
    if (el("modal-compare")) el("modal-compare").classList.remove("open");
    if (el("cmp-stats-bar")) el("cmp-stats-bar").innerHTML = "";
    if (el("cmp-columns")) el("cmp-columns").innerHTML = "";
    if (el("modal-share-local")) el("modal-share-local").classList.remove("open");
    if (el("share-preview-box")) el("share-preview-box").innerHTML = "";
    if (el("share-layer-sub")) el("share-layer-sub").textContent = "";
    if (typeof clearPendingTemplateUpgrade === "function") clearPendingTemplateUpgrade("STARMAP_CONTEXT_CHANGED");
    if (el("modal-template-center")) el("modal-template-center").classList.remove("open");
    if (el("tc-grid")) el("tc-grid").innerHTML = "";
    if (el("tc-upgrade-target-layer")) el("tc-upgrade-target-layer").innerHTML = "";
    if (typeof closeCopyBlockModal === "function") closeCopyBlockModal("STARMAP_CONTEXT_CHANGED");
    if (el("modal-csv-export-warn")) closeCsvExportWarningModal("reset", { restoreFocus: false });
    if (el("csv-warn-summary")) el("csv-warn-summary").textContent = "";
    if (el("csv-warn-list")) el("csv-warn-list").innerHTML = "";
    if (el("toast")) {
      el("toast").classList.remove("visible");
      el("toast").textContent = "";
    }
    if (el("map-readout")) el("map-readout").textContent = "";
    if (fullReset) {
      if (el("search-input")) el("search-input").value = "";
      if (el("cmd-input")) el("cmd-input").value = "";
      if (el("rep-search-input")) el("rep-search-input").value = "";
      if (el("modal-cmd")) el("modal-cmd").classList.remove("open");
      if (el("cmd-results")) el("cmd-results").innerHTML = "";
    } else {
      refreshCommandMatches();
    }
    if (!appState.placeFullEntryId || !getRecordById(appState.placeFullEntryId)) {
      clearPlaceFullPageDom();
    }
  }

  function clearPlaceFullPageDom() {
    if (el("place-full-layer-pill")) el("place-full-layer-pill").textContent = "";
    if (el("place-full-cover-media")) el("place-full-cover-media").innerHTML = "";
    if (el("place-full-title-input")) el("place-full-title-input").value = "";
    if (el("place-full-coord-pill")) el("place-full-coord-pill").textContent = "";
    if (el("own-public-val")) el("own-public-val").textContent = "";
    if (el("own-layer-val")) el("own-layer-val").textContent = "";
    if (el("own-mine-val")) el("own-mine-val").textContent = "";
    if (el("pf-blocks-badge")) el("pf-blocks-badge").textContent = "0";
    if (el("pf-rep-badge")) el("pf-rep-badge").textContent = "0";
    ["pf-material", "pf-year", "pf-city", "pf-date", "pf-coord", "pf-note"].forEach(function (fid) {
      if (el(fid)) el(fid).value = "";
    });
    if (el("pf-custom-fields-list")) el("pf-custom-fields-list").innerHTML = "";
    if (el("place-blocks-list")) el("place-blocks-list").innerHTML = "";
    if (el("rep-records-list")) el("rep-records-list").innerHTML = "";
    if (el("rep-count-badge")) el("rep-count-badge").textContent = "0";
    if (el("pf-media-preview")) el("pf-media-preview").innerHTML = "";
  }

  function purgeInaccessibleEntriesFromMemory() {
    // Materialize the ID set only when local media references need pruning.
    const photoKeys = Object.keys(localPhotos);
    const trackMedia = photoKeys.length || photoMediaRecoveryItems.length ||
      photoExpectedOriginals.length || activeSessionPhotoFiles.size;
    const visibleEntryIds = trackMedia ? new Set() : null;
    appState.layers = appState.layers.filter(function (l) { return l && isLayerAccessible(l.layerId); });
    var allowedLayerSet = new Set(appState.layers.map(function (l) { return l.layerId; }));
    Object.keys(appState.recordsByLayer).forEach(function (lid) {
      if (!allowedLayerSet.has(lid)) {
        delete appState.recordsByLayer[lid];
      } else if (trackMedia) {
        (appState.recordsByLayer[lid] || []).forEach(function (r) {
          if (r && r.entryId) visibleEntryIds.add(r.entryId);
        });
      }
    });
    for (const lid of Array.from(unopened.keys())) {
      if (!allowedLayerSet.has(lid)) {
        unopened.delete(lid);
      } else if (trackMedia) {
        (unopened.get(lid) || []).forEach(function (r) {
          if (r && r.entryId) visibleEntryIds.add(r.entryId);
        });
      }
    }
    photoKeys.forEach(function (eid) {
      if (!visibleEntryIds.has(eid)) delete localPhotos[eid];
    });
    appState.undoStack = appState.undoStack.filter(function (step) {
      return step && allowedLayerSet.has(step.layerId);
    });
    photoMediaRecoveryItems = photoMediaRecoveryItems.filter(function (it) {
      return it && allowedLayerSet.has(it.layerId) && visibleEntryIds.has(it.entryId);
    });
    photoExpectedOriginals = photoExpectedOriginals.filter(function (it) {
      return it && allowedLayerSet.has(it.layerId) && visibleEntryIds.has(it.entryId);
    });
    if (lastOfflineReadinessReport && lastOfflineReadinessReport.scope &&
        lastOfflineReadinessReport.scope.layerId && !allowedLayerSet.has(lastOfflineReadinessReport.scope.layerId)) {
      lastOfflineReadinessReport = null;
    }
    for (const eid of Array.from(activeSessionPhotoFiles.keys())) {
      if (!visibleEntryIds.has(eid)) activeSessionPhotoFiles.delete(eid);
    }
  }

  function applyWorkspace(prepared) {
    firstScreenRows.clear();
    coordinates.clear();
    clearSelection();
    pinData=null;
    clearAllIndexes();
    appState.layers=Array.from(workspace.rows.layers.values())
      .filter(l => isLayerAccessible(l.layerId))
      .map(cloneDeep);
    var accessibleLayerSet = new Set(appState.layers.map(l => l.layerId));
    appState.recordsByLayer = Object.create(null);
    for (const layer of appState.layers) appState.recordsByLayer[layer.layerId]=[];
    unopened = new Map();
    if (prepared?.buckets) {
      for (const [lid, list] of prepared.buckets.entries()) {
        if (accessibleLayerSet.has(lid)) unopened.set(lid, list);
      }
    } else {
      // Group directly into authorized buckets without an intermediate library-sized array.
      for (const id of accessibleLayerSet) unopened.set(id, []);
      workspace.rows.entries.forEach(function (entry) {
        const bucket = unopened.get(entry.layerId);
        if (bucket) bucket.push(entry);
      });
      for (const [id, rows] of unopened) if (!rows.length) unopened.delete(id);
    }
    preparedIndex = (prepared?.index && accessibleLayerSet.has(prepared.layerId)) ? prepared.index : null;
    if (preparedIndex) {
      appState.recordsByLayer[prepared.layerId]=preparedIndex.rows;
      unopened.delete(prepared.layerId);
    }
    if (!accessibleLayerSet.has(appState.activeLayerId)) {
      appState.activeLayerId=appState.layers[0]?.layerId || "";
      resetScope(true);
    }
    purgeInaccessibleEntriesFromMemory();
    pruneLayerViewStates();
    if (!getRecordById(appState.selectedEntryId) || !recordMatchesFilter(getRecordById(appState.selectedEntryId), appState.filter)) {
      appState.selectedEntryId = null;
      appState.detailOpen = false;
      appState.editDrawerOpen = false;
    }
    if (appState.activeLayerId && appState.view === "map" && map && appState.mapReady && !cameraOwnerLayerId) {
      cameraOwnerLayerId = appState.activeLayerId;
    }
    if (!getRecordById(appState.placeFullEntryId)) {
      appState.placeFullEntryId = null;
      if (appState.view === "place_full") appState.view = "map";
    }
    appState.undoStack = [];
    if (typeof onWorkspaceAppliedForImport === "function") onWorkspaceAppliedForImport();
    clearAllStaleDomSurfaces();
    renderAll();
    prepareTextSummaries();
  }
  // A committed cover can be displayed without scanning every other photo.
  function applySavedPhotos(source, rows) {
    if (source !== workspace || !workspace) return;
    var changed = false;
    for (const row of rows) {
      const entry = workspace.rows.entries.get(row.entryId);
      if (!entry || !isLayerAccessible(entry.layerId) || !/^data:image\/(?:jpeg|png|webp|avif);base64,/i.test(row.dataUrl)) continue;
      if ((localPhotos[row.entryId] || null) !== row.previous) continue;
      localPhotos[row.entryId] = row.dataUrl;
      changed = true;
    }
    if (changed && !appState.editDrawerOpen && !document.querySelector("#modal-checkin.open, #modal-field.open, #modal-layer.open")) renderAll();
  }
  async function loadPhotos(redraw=true) {
    const rows = await workspace.photos();
    localPhotos = Object.create(null);
    for (const row of rows) {
      const entry = workspace.rows.entries.get(row.entryId);
      if (entry && isLayerAccessible(entry.layerId)) localPhotos[row.entryId] = row.dataUrl;
    }
    if (redraw) renderAll();
  }
  async function openWorkspace(scopeOverride) {
    const scope = scopeOverride || (typeof window.StarMapProfile === "function" && window.StarMapProfile()) || "local";
    activeProfileScope = scope;
    workspace = new model.Workspace(scope, isNativeHost ? nativeStorage : null);
    const local = scope === "local";
    STORAGE_FAVS_KEY = local ? STORAGE_FAVS_KEY_BASE : (STORAGE_FAVS_KEY_BASE + ":" + scope);
    STORAGE_PHOTO_RECOVERY_KEY = local ? STORAGE_PHOTO_RECOVERY_KEY_BASE : (STORAGE_PHOTO_RECOVERY_KEY_BASE + ":" + scope);
    STORAGE_PHOTO_EXPECTED_KEY = local ? STORAGE_PHOTO_EXPECTED_KEY_BASE : (STORAGE_PHOTO_EXPECTED_KEY_BASE + ":" + scope);
    localFavs = loadJsonStorage(STORAGE_FAVS_KEY, {});
    performance.mark("workspace-open");
    let prepared, lastUpdate=performance.now();
    const progress=el("workspace-progress");
    const timer=setTimeout(()=>{ progress.hidden=false; },350);
    try {
      await workspace.open(false,(batch,layers,total)=>{
        if (performance.now()-lastUpdate>=250) {
          progress.textContent="正在读取本机资料库 · "+formatIntCount(total)+" 条";
          lastUpdate=performance.now();
        }
        prepared ||= {buckets:new Map()};
        groupEntries(prepared.buckets,batch);
        // Only warm one large layer. Relations must wait for their targets,
        // and other layers remain plain records until first opened.
        if (!prepared.index) {
          for (const [id,entries] of prepared.buckets) {
            if (entries.length<16384) continue;
            const def=layers.get(id);
            if (def.fields.some(field=>field.type==="relation" || field.type==="bidirectional_relation")) continue;
            prepared.layerId=id;
            prepared.index=new model.LayerIndex(def,[],createLayerDescriber(def,null),displayedSearchValue,{fastNonRelation:true});
            break;
          }
        }
        if (prepared.index) {
          const source=prepared.buckets.get(prepared.layerId);
          const rows=prepared.index.rows, start=rows.length;
          for (let i=start;i<source.length;i++) rows.push(model.display(source[i]));
          prepared.index.appendRange(start);
        }
      });
    } finally {
      clearTimeout(timer);
      progress.hidden=true;
    }
    performance.mark("workspace-loaded");
    if (!workspace.rows.layers.size) {
      // R1: Always initialize a clean empty user map instead of seeding 3 demo buildings.
      await workspace.save([{layerId:"custom:private",displayName:"我的地图"}],[]);
    }
    const legacy=local ? loadJsonStorage(STORAGE_PHOTOS_KEY,{}) : null;
    if (legacy && Object.keys(legacy).length) {
      const present = new Set((await workspace.photos()).map(p=>p.entryId));
      for (const [key,dataUrl] of Object.entries(legacy)) {
        if (!present.has(key) && workspace.rows.entries.has(key)) await workspace.saveMedia(key,{dataUrl});
      }
    }
    // Only one initial photo scan and paint when there is no legacy media.
    await loadPhotos(false);
    if (typeof reconcilePhotoRecoveryOnBoot === "function") {
      await reconcilePhotoRecoveryOnBoot();
    }
    await engineReady;
    // Avoid GPU/worker startup competing with SQLite and index construction
    // on Android. Initialize before publishing the workspace to the user.
    if (window.StarMapAndroidBridge && !map) startMap();
    appState.nativeHydrated = isNativeHost;
    appState.runtimeLabel = isNativeHost ? "SQLite · 离线可用" : "本地资料库";
    appState.runtimeTooltip = local ? "仅本机" : "独立账号资料库";
    applyWorkspace(prepared);
    document.body.inert = false;
    performance.mark("workspace-ready");
    return workspace;
  }

  async function switchAccount(nextScope) {
    const targetScope = String(nextScope || "local").trim() || "local";
    accessState.epoch++;
    layerSwitchSeq++;
    accessState.authorizedLayerIds = null;
    accessState.revokedLayerIds.clear();
    accessState.readableFieldsByLayer.clear();
    layerViewStates.clear();
    resetMapCameraToNeutral();
    closeAndResetCheckinModal(true);
    detailEditInFlight = false;
    backfillCenterInFlight = false;
    clearAllIndexes();
    firstScreenRows.clear();
    coordinates.clear();
    clearSelection();
    pinData = null;
    clearMarkers();
    localPhotos = Object.create(null);
    localFavs = {};
    photoMediaRecoveryItems = [];
    photoExpectedOriginals = [];
    lastOfflineReadinessReport = null;
    offlineReadinessRenderSeq++;
    activeSessionPhotoFiles.clear();
    lastPhotoImportReport = null;
    draftNewRecordPhoto = null;
    pendingPhotoTarget = null;
    lastCsvExportNotice = null;
    pendingCsvExportLayerId = null;
    appState.layers = [];
    appState.activeLayerId = "";
    appState.recordsByLayer = Object.create(null);
    unopened = new Map();
    appState.selectedEntryId = null;
    appState.detailOpen = false;
    appState.editDrawerOpen = false;
    appState.placeFullEntryId = null;
    appState.search = "";
    appState.filter = "all";
    appState.viewFilterPredicate = null;
    appState.repSearch = "";
    appState.undoStack = [];
    appState.view = "map";
    if (typeof closeImportModal === "function") closeImportModal("account_switched");
    clearAllStaleDomSurfaces({ fullAccountReset: true });
    ready = openWorkspace(targetScope);
    await ready;
    window.dispatchEvent(new CustomEvent("starmap:account-switched", { detail: { scope: targetScope } }));
    return workspace;
  }

  function applyAccessChangeAndPurge() {
    var prevActiveId = appState.activeLayerId;
    var activeRevoked = Boolean(prevActiveId && !isLayerAccessible(prevActiveId));
    accessState.epoch++;
    layerSwitchSeq++;
    for (const lid of Array.from(layerViewStates.keys())) {
      if (!isLayerAccessible(lid)) layerViewStates.delete(lid);
    }
    if (checkinState.targetLayerId && !isLayerAccessible(checkinState.targetLayerId)) {
      closeAndResetCheckinModal(true);
    }
    if (activeRevoked) {
      resetMapCameraToNeutral();
    }
    clearAllIndexes();
    firstScreenRows.clear();
    coordinates.clear();
    clearSelection();
    pinData = null;
    clearMarkers();
    lastCsvExportNotice = null;
    pendingCsvExportLayerId = null;
    if (workspace) {
      applyWorkspace();
    } else {
      purgeInaccessibleEntriesFromMemory();
      pruneLayerViewStates();
      clearAllStaleDomSurfaces();
      renderAll();
    }
    if (activeRevoked && appState.activeLayerId && isLayerAccessible(appState.activeLayerId)) {
      var fallbackSaved = layerViewStates.get(appState.activeLayerId);
      if (fallbackSaved) {
        appState.filter = isValidFilterKey(fallbackSaved.filter) ? fallbackSaved.filter : "all";
        resetScope(false);
        var fbRec = fallbackSaved.selectedEntryId ? getRecordById(fallbackSaved.selectedEntryId) : null;
        if (fbRec && fbRec.layerId === appState.activeLayerId && recordMatchesFilter(fbRec, appState.filter)) {
          appState.selectedEntryId = fbRec.entryId;
          appState.detailOpen = Boolean(fallbackSaved.detailOpen);
        }
        if (fallbackSaved.camera && appState.view === "map" && map && appState.mapReady) {
          applyCameraState(fallbackSaved.camera, appState.activeLayerId);
        } else if (fallbackSaved.camera) {
          pendingCameraRestoreLayerId = appState.activeLayerId;
        }
        renderAll();
      } else if (appState.view === "map" && map && appState.mapReady) {
        fitGlobeToPlaced(false);
      }
    }
    if (typeof onImportTargetLayerChanged === "function") onImportTargetLayerChanged("layer_changed");
  }

  function revokeLayerAccess(layerIdOrIds) {
    var ids = Array.isArray(layerIdOrIds) ? layerIdOrIds : [layerIdOrIds];
    ids.forEach(function (lid) {
      if (lid) {
        accessState.revokedLayerIds.add(String(lid));
        if (accessState.authorizedLayerIds) accessState.authorizedLayerIds.delete(String(lid));
      }
    });
    applyAccessChangeAndPurge();
    return appState.layers.map(function (l) { return l.layerId; });
  }

  function setAuthorizedLayers(layerIds) {
    if (layerIds == null) {
      accessState.authorizedLayerIds = null;
      accessState.revokedLayerIds.clear();
    } else {
      accessState.authorizedLayerIds = new Set(Array.from(layerIds, String));
      accessState.revokedLayerIds.clear();
    }
    applyAccessChangeAndPurge();
    return appState.layers.map(function (l) { return l.layerId; });
  }

  function setReadableFields(layerId, fieldKeys) {
    if (!layerId) return;
    if (fieldKeys == null) accessState.readableFieldsByLayer.delete(layerId);
    else accessState.readableFieldsByLayer.set(layerId, new Set(Array.from(fieldKeys, String)));
    accessState.epoch++;
    clearAllIndexes();
    firstScreenRows.clear();
    clearAllStaleDomSurfaces();
    renderAll();
  }

  async function setFieldSearchable(layerId, fieldKey, searchable) {
    var targetId = layerId || appState.activeLayerId;
    var l = appState.layers.find(function (x) { return x.layerId === targetId; });
    if (!l) return false;
    var def = model.layer(l);
    var field = def.fields.find(function (f) { return f.key === fieldKey; });
    if (!field) return false;
    field.searchable = Boolean(searchable);
    def.definitionRevision = (def.definitionRevision || 1) + 1;
    Object.assign(l, def);
    clearAllIndexes();
    refreshCommandMatches();
    await persist([l], [], searchable ? "字段已开启搜索" : "字段已关闭搜索");
    renderAll();
    return true;
  }

  function persist(layers,entries,message) {
    clearSelection();
    pinData=null;
    if (layers.length) {
      clearAllIndexes();
      firstScreenRows.clear();
    } else {
      for (const row of entries) firstScreenRows.delete(row);
    }
    if (preparedIndex && (layers.length || entries.some(r=>r.layerId===preparedIndex.rows[0]?.layerId))) preparedIndex=null;
    if (!layers.length) {
      cmdLastCompleted = null;
      resetTextSummaries();
      const touchedLayerIds = new Set();
      for (const row of entries) {
        if (row && row.layerId) touchedLayerIds.add(row.layerId);
        const cached = crossLayerIndexes.get(row.layerId);
        if (cached && cached.index && cached.rows === recordsFor(row.layerId)) {
          cached.index.update(row, row.deleted);
        }
      }
      if (touchedLayerIds.size) {
        let relationAffected = false;
        for (const l of appState.layers) {
          if (!l || !Array.isArray(l.fields)) continue;
          const dependsOnTouched = l.fields.some(f =>
            f && (f.type === "relation" || f.type === "bidirectional_relation") && touchedLayerIds.has(f.targetLayerId)
          );
          if (dependsOnTouched) {
            relationAffected = true;
            const depCached = crossLayerIndexes.get(l.layerId);
            if (depCached && depCached.index && typeof depCached.index.clear === "function") depCached.index.clear();
            crossLayerIndexes.delete(l.layerId);
            if (l.layerId === appState.activeLayerId) index = null;
          }
        }
        if (relationAffected) relationDataEpoch++;
        if (railCrossSession) cancelPendingRailSearch();
        if (isCmdModalOpen() && cmdSearchSession) {
          renderCommandPalette((el("cmd-input") && el("cmd-input").value) || "", {
            viewAll: cmdSearchSession.viewAll,
            page: cmdSearchSession.page
          });
        }
      }
    }
    // Compare later edits against what this save sends, not the original
    // display defaults. A status reset before reopening must be explicit.
    for (const row of entries) {
      if (!row.deleted && row.values && row.status!==undefined && row.status!==(row.values.f_status || "visited")) {
        row.values={...row.values,f_status:row.status};
      }
    }
    const targetWorkspace = workspace;
    const targetScope = activeProfileScope;
    const saved = targetWorkspace.save(layers,entries);
    saved.then(()=>{
      if (targetWorkspace !== workspace || targetScope !== activeProfileScope) return;
      if (message && !failed) showToast(message);
      window.dispatchEvent(new CustomEvent("starmap:local-commit"));
    }, err => {
      if (targetWorkspace !== workspace || targetScope !== activeProfileScope) return;
      failedWrite(err);
    });
    return saved;
  }
  function saveRow(row,message) { return persist([], [row],message); }
  async function getWorkspace() {
    await ready;
    await workspace.tail;
    if (failed) throw Error("本机存在未确认的数据，请先重新打开核对");
    return workspace;
  }
  function exportLocalSyncSnapshot() {
    const data = workspace.snapshot();
    data.activeLayerId = appState.activeLayerId;
    for (const [entryId, item] of Object.entries(workspace.dirty.entries)) {
      if (!workspace.rows.entries.has(entryId)) data.entries.push({entryId,layerId:item.layerId,deleted:true});
    }
    return data;
  }

  const custom = () => {
    const l = getActiveLayer();
    return model.fields(l).filter(f => isFieldVisibleOnLayer(l, f));
  };
  const fieldLabel = f => model.name(f.label) || f.key;
  function configureFields(prefix) {
    for (const suffix of ["title","material","year"]) {
      const key="f_"+suffix;
      const input=el(prefix+suffix);
      const column=getActiveLayer().fields?.find(f=>f.key===key);
      const visible=!!column || suffix==="title";
      input.parentElement.hidden=!visible;
      input.disabled=!visible;
      if (column) input.parentElement.querySelector("label").textContent=fieldLabel(column);
    }
    el(prefix+"year").parentElement.parentElement.hidden=!hasField("f_year") && !hasField("f_material");
  }

  // A field editor only materializes one page of linked choices, including
  // the saved ID even when its target is missing or outside the page.
  function relationPicker(f,val) {
    const input=document.createElement("select");
    input.className="field-select";
    input.dataset.fieldKey=f.key;
    input.dataset.initial=val || "";
    input.required=!!f.required;
    const rows=mayUseLinkedTitle(f, false) ? recordsFor(f.targetLayerId) : [];
    let page=0, chosen=val || "";
    function paint() {
      const start=page*80;
      input.replaceChildren(new Option(rows.length ? "选择物种" : "请先在物种层添加物种",""));
      const nav=(title,delta)=>{
        const option=new Option(title,"");
        option.dataset.page=String(delta);
        input.add(option);
      };
      if (start>0) nav("↑ 上一页",-1);
      const slice=rows.slice(start,start+80);
      const targetDef=appState.layers.find(l=>l.layerId===f.targetLayerId);
      const targetReadable=getReadableFieldsForLayer(f.targetLayerId);
      const targetTitleVisible=Boolean(targetDef && isLayerAccessible(f.targetLayerId) && model.isBuiltinKeyVisible(targetDef,"f_title",targetReadable));
      if (chosen && !slice.some(row=>row.entryId===chosen)) input.add(new Option(displayedValue(f,chosen),chosen));
      for (const row of slice) input.add(new Option(targetTitleVisible ? (row.title || "未命名记录") : "关联记录不可用",row.entryId));
      if (start+80<rows.length) nav("↓ 下一页",1);
      input.value=chosen;
    }
    input.onchange=()=>{
      const delta=Number(input.selectedOptions[0]?.dataset.page);
      if (delta) { page+=delta; paint(); }
      else chosen=input.value;
    };
    paint();
    return input;
  }
  function fieldInput(f,val) {
    if (f.type==="relation" && f.targetLayerId && (val==null || typeof val==="string")) return relationPicker(f,val);
    const kind=f.type;
    const isObjVal = val != null && typeof val === "object";
    const choices = isObjVal ? null : (
      kind==="boolean" ? [["true","是"],["false","否"]] :
      kind==="select" && Array.isArray(f.options) ? f.options.map(o=>[model.optionId(o),model.optionLabel(o)]) : null
    );
    const input=document.createElement(choices ? "select" : "input");
    input.className=choices ? "field-select" : "field-input";
    input.dataset.fieldKey=f.key;
    if (choices) {
      input.add(new Option("请选择",""));
      for (const [k,l] of choices) input.add(new Option(l,k));
      if (val!=null && !choices.some(c=>String(c[0])===String(val))) input.add(new Option(String(val),String(val)));
    } else {
      input.type=kind==="integer" ? "number" : ["number","currency","percent","rating","elevation"].includes(kind) ? "number" : ["url","date","email"].includes(kind) ? kind : "text";
      if (input.type==="number") input.step=kind==="integer" ? "1" : "any";
      if (!editableKinds.has(kind) || kind==="select" || kind==="relation" || isObjVal) {
        input.readOnly=true;
        input.setAttribute("readonly", "");
        input.setAttribute("aria-readonly", "true");
        input.dataset.readonlyLegacy = "1";
        var roReason = tr("legacyReadonlyReason", "只读保留：当前版本暂不支持编辑此旧字段，原值将完整保留");
        var lblName = fieldLabel(f);
        input.setAttribute("title", roReason);
        input.setAttribute("aria-label", appState.locale === "en" ? (lblName + " (" + roReason + ")") : (lblName + "（" + roReason + "）"));
      }
    }
    input.required=!!f.required;
    input.value=val==null ? "" : isObjVal ? JSON.stringify(val) : String(val);
    input.dataset.initial=input.value;
    return input;
  }

  function renderFields(target,rec) {
    const host=el(target);
    host.replaceChildren();
    configureFields(rec ? "edit-" : "new-rec-");
    for (const f of custom()) {
      const label=document.createElement("label");
      label.className="field-lbl";
      const inp = fieldInput(f, rec?.values?.[f.key]);
      const header = document.createElement("span");
      header.className = "field-lbl-row";
      header.textContent = fieldLabel(f) + (f.required ? " *" : "");
      if (inp.readOnly) {
        const badge = document.createElement("span");
        badge.className = "field-readonly-badge";
        badge.setAttribute("data-i18n", "legacyReadonlyTag");
        badge.textContent = tr("legacyReadonlyTag", "只读保留");
        header.appendChild(badge);
      }
      label.appendChild(header);
      label.appendChild(inp);
      if (inp.readOnly) {
        const hintId = target + "-ro-" + String(f.key).replace(/[^a-zA-Z0-9_-]/g, "_");
        const hint = document.createElement("span");
        hint.id = hintId;
        hint.className = "field-readonly-note";
        hint.dataset.readonlyHint = "1";
        hint.setAttribute("data-i18n", "legacyReadonlyReason");
        hint.textContent = tr("legacyReadonlyReason", "只读保留：当前版本暂不支持编辑此旧字段，原值将完整保留");
        inp.setAttribute("aria-describedby", hintId);
        label.appendChild(hint);
      }
      host.appendChild(label);
    }
  }
  function readValue(kind,value) {
    return value==="" ? null : kind==="boolean" ? value==="true" :
      (["number","integer","currency","percent","rating","elevation"].includes(kind)) ? Number(value) : value;
  }
  function readFields(target,previous) {
    const values={...previous};
    for (const input of el(target).querySelectorAll("[data-field-key]")) {
      if (input.readOnly || input.value===input.dataset.initial) continue;
      const key=input.dataset.fieldKey;
      values[key]=readValue(custom().find(f=>f.key===key).type,input.value);
    }
    return values;
  }
  function editField(f) {
    const box = document.getElementById("modal-field");
    const form = document.getElementById("form-field");
    form.reset();
    form.dataset.key = f?.key || "";
    form.dataset.deleteArmed = "";
    form.elements.fieldName.value = f ? fieldLabel(f) : "";
    form.elements.kind.value = f?.type || "text";
    form.elements.kind.disabled = !!f;
    form.elements.choices.value = (f?.options||[]).map(model.optionLabel).join(", ");
    const toggleOptions=()=>{form.elements.choices.parentElement.hidden=form.elements.kind.value!=="select";};
    form.elements.kind.onchange=toggleOptions;
    toggleOptions();
    form.elements.mandatory.checked = !!f?.required;
    form.elements.searchable.checked=f?.searchable!==false;
    const keys=getActiveLayer().panels?.find(p=>p.id==="place")?.fieldKeys;
    form.elements.onCard.checked=!f || !keys || keys.includes(f.key);
    const previewEl = document.getElementById("field-impact-preview");
    const deleteBtn = document.getElementById("btn-delete-field");
    if (previewEl) { previewEl.hidden = true; previewEl.textContent = ""; }
    if (deleteBtn) {
      const canDelete = Boolean(f && !String(f.key || "").startsWith("f_"));
      deleteBtn.hidden = !canDelete;
      deleteBtn.textContent = "删除字段";
    }
    box.classList.add("open");
    form.elements.fieldName.focus();
  }

  /* ========================================================================
     Public Beta P1 (N9–N12): Field Blocks, Reusable Block Group Templates & Safe Schema Ops
     ======================================================================== */
  var betaEditApi = window.StarMapBetaEdit || null;
  var savedBlockTemplatesScope = null;
  var savedBlockTemplates = [];

  function getScopedBlockTemplatesKey() {
    var sc = activeProfileScope || "local";
    return sc === "local" ? STORAGE_BLOCK_TEMPLATES_KEY : (STORAGE_BLOCK_TEMPLATES_KEY + ":" + sc);
  }

  function getSavedBlockTemplates() {
    var sc = activeProfileScope || "local";
    if (savedBlockTemplatesScope !== sc) {
      savedBlockTemplatesScope = sc;
      try {
        var raw = localStorage.getItem(getScopedBlockTemplatesKey());
        var parsed = raw ? JSON.parse(raw) : [];
        savedBlockTemplates = Array.isArray(parsed) ? parsed : [];
      } catch (_) {
        savedBlockTemplates = [];
      }
    }
    return savedBlockTemplates;
  }

  function persistBlockTemplates() {
    try { localStorage.setItem(getScopedBlockTemplatesKey(), JSON.stringify(getSavedBlockTemplates())); } catch (_) {}
  }

  function hasNonOwnerRole(obj) {
    if (!obj || typeof obj !== "object") return false;
    var roles = [obj.role, obj.actorRole, obj.accessRole, obj.permission, obj._role, obj._actorRole, obj._accessRole];
    for (var i = 0; i < roles.length; i++) {
      if (roles[i] != null && roles[i] !== "" && roles[i] !== "owner") return true;
    }
    return false;
  }

  function isReadOnlyFlagged(obj) {
    if (!obj || typeof obj !== "object") return false;
    return obj.readOnly === true || obj._readOnly === true || obj.editable === false || obj._editable === false;
  }

  function extractExplicitOwnerFromObject(obj, keys) {
    if (!obj || typeof obj !== "object") return { present: false, ownerId: null };
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (Object.prototype.hasOwnProperty.call(obj, k)) {
        var raw = obj[k];
        var cleaned = typeof raw === "string" ? raw.trim() : "";
        return { present: true, ownerId: cleaned || null };
      }
    }
    return { present: false, ownerId: null };
  }

  function resolveLayerOwnerId(layer) {
    if (!layer || typeof layer !== "object") return null;
    var canonical = (workspace && workspace.rows && workspace.rows.layers && layer.layerId)
      ? workspace.rows.layers.get(layer.layerId)
      : null;
    var sources = canonical && canonical !== layer ? [layer, canonical] : [layer];
    var explicitOwner = null;
    var sawExplicitOwner = false;
    for (var i = 0; i < sources.length; i++) {
      var s = sources[i];
      if (isReadOnlyFlagged(s) || hasNonOwnerRole(s)) return null;
      var exp = extractExplicitOwnerFromObject(s, ["ownerId", "_ownerId"]);
      if (exp.present) {
        if (!exp.ownerId) return null;
        if (sawExplicitOwner && explicitOwner !== exp.ownerId) return null;
        sawExplicitOwner = true;
        explicitOwner = exp.ownerId;
      }
    }
    if (sawExplicitOwner) return explicitOwner;
    for (var j = 0; j < sources.length; j++) {
      var src = sources[j];
      if (
        src.shared === true || src.isShared === true || src.sharedBy || src.sourceOwnerId ||
        src.collaborative === true || src.isCollaborative === true || src.coCreated === true
      ) {
        return null;
      }
    }
    if (/^(?:shared|external|public|remote):/i.test(String(layer.layerId || ""))) {
      return null;
    }
    return activeProfileScope || null;
  }

  function resolveEntryOwnerId(layer, rec) {
    if (!layer || !rec || typeof rec !== "object") return null;
    var canonical = (workspace && workspace.rows && workspace.rows.entries && rec.entryId)
      ? workspace.rows.entries.get(rec.entryId)
      : null;
    var sources = canonical && canonical !== rec ? [rec, canonical] : [rec];
    var explicitOwner = null;
    var sawExplicitOwner = false;
    for (var i = 0; i < sources.length; i++) {
      var s = sources[i];
      var v = s && s.values && typeof s.values === "object" ? s.values : null;
      if (isReadOnlyFlagged(s) || isReadOnlyFlagged(v) || hasNonOwnerRole(s) || hasNonOwnerRole(v)) return null;
      if (s.shared === true || s.isShared === true || (v && (v._shared === true || v.shared === true))) return null;
      var expTop = extractExplicitOwnerFromObject(s, ["ownerId", "_ownerId"]);
      if (expTop.present) {
        if (!expTop.ownerId) return null;
        if (sawExplicitOwner && explicitOwner !== expTop.ownerId) return null;
        sawExplicitOwner = true;
        explicitOwner = expTop.ownerId;
      }
      var expVal = extractExplicitOwnerFromObject(v, ["_ownerId", "ownerId"]);
      if (expVal.present) {
        if (!expVal.ownerId) return null;
        if (sawExplicitOwner && explicitOwner !== expVal.ownerId) return null;
        sawExplicitOwner = true;
        explicitOwner = expVal.ownerId;
      }
    }
    var layerOwner = resolveLayerOwnerId(layer);
    if (!layerOwner) return null;
    if (sawExplicitOwner) return explicitOwner;
    return layerOwner;
  }

  function isLayerOwnedByActor(layer, actorId) {
    var actor = typeof actorId === "string" && actorId.trim() ? actorId.trim() : null;
    if (!actor || !layer || !isLayerAccessible(layer.layerId)) return false;
    var owner = resolveLayerOwnerId(layer);
    return Boolean(owner && owner === actor);
  }

  function isEntryOwnedByActor(layer, rec, actorId) {
    var actor = typeof actorId === "string" && actorId.trim() ? actorId.trim() : null;
    if (!actor || !layer || !rec || !isLayerAccessible(layer.layerId)) return false;
    var layerOwner = resolveLayerOwnerId(layer);
    var entryOwner = resolveEntryOwnerId(layer, rec);
    return Boolean(layerOwner && entryOwner && layerOwner === actor && entryOwner === actor);
  }

  function findAccessibleLayer(layerId) {
    if (!layerId || !isLayerAccessible(layerId)) return null;
    return (appState.layers || []).find(function (l) { return l && l.layerId === layerId; }) || null;
  }

  function findAccessibleEntry(layerId, entryId) {
    if (!layerId || !entryId || !isLayerAccessible(layerId)) return null;
    var list = recordsFor(layerId);
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].entryId === entryId) return list[i];
    }
    return null;
  }

  function normalizeBlocksForBeta(rec) {
    var rawBlocks = ensureEntryBlocks(rec);
    return rawBlocks.map(function (b, idx) {
      var copyBlk = cloneDeep(b || {});
      var bid = copyBlk.blockId || copyBlk.id || ("blk_idx_" + idx);
      copyBlk.blockId = bid;
      if (!copyBlk.id) copyBlk.id = bid;
      return copyBlk;
    });
  }

  function getAccessibleLayerIdSet() {
    var set = new Set();
    for (const l of (appState.layers || [])) {
      if (l && l.layerId && isLayerAccessible(l.layerId)) set.add(l.layerId);
    }
    return set;
  }

  function resolveLockedActor(providedActorId) {
    var current = typeof activeProfileScope === "string" && activeProfileScope.trim() ? activeProfileScope.trim() : null;
    if (!current) return { ok: false, actorId: null };
    if (providedActorId !== undefined) {
      var supplied = typeof providedActorId === "string" ? providedActorId.trim() : "";
      if (!supplied || supplied !== current) return { ok: false, actorId: null };
    }
    return { ok: true, actorId: current };
  }

  function peekAccessibleLayerEntries(layerId) {
    if (!layerId || !isLayerAccessible(layerId)) return [];
    if (unopened.has(layerId)) return unopened.get(layerId) || [];
    return appState.recordsByLayer[layerId] || [];
  }

  function buildBetaSnapshotRuntime(opts) {
    if (!betaEditApi) return null;
    const cfg = opts && typeof opts === "object" ? opts : {};
    const rt = betaEditApi.createEditRuntime();
    const layerFilter = Array.isArray(cfg.layerIds) ? new Set(cfg.layerIds) : null;
    const entryLayerFilter = Array.isArray(cfg.entryLayerIds) ? new Set(cfg.entryLayerIds) : null;
    const entryPairsByLayer = Array.isArray(cfg.entryPairs) ? new Map() : null;
    if (entryPairsByLayer) {
      for (const pair of cfg.entryPairs) {
        if (!pair || !pair.layerId || !pair.entryId) continue;
        let ids = entryPairsByLayer.get(pair.layerId);
        if (!ids) { ids = new Set(); entryPairsByLayer.set(pair.layerId, ids); }
        ids.add(pair.entryId);
      }
    }
    for (const layer of (appState.layers || [])) {
      if (!layer || !isLayerAccessible(layer.layerId)) continue;
      if (layerFilter && !layerFilter.has(layer.layerId)) continue;
      const layerOwner = resolveLayerOwnerId(layer);
      const canonical = (workspace && workspace.rows && workspace.rows.layers && layer.layerId)
        ? workspace.rows.layers.get(layer.layerId)
        : null;
      betaEditApi.registerLayer(rt, {
        layerId: layer.layerId,
        ownerId: layerOwner,
        readOnly: isReadOnlyFlagged(layer) || isReadOnlyFlagged(canonical),
        editable: layer.editable !== false && layer._editable !== false && (!canonical || (canonical.editable !== false && canonical._editable !== false)),
        role: layer.role || (canonical && canonical.role) || null,
        actorRole: layer.actorRole || (canonical && canonical.actorRole) || null,
        accessRole: layer.accessRole || (canonical && canonical.accessRole) || null,
        permission: layer.permission || (canonical && canonical.permission) || null,
        displayName: layer.displayName || layer.layerId,
        templateKey: layer.templateKey || "blank",
        templateVersion: layer.templateVersion || 1,
        definitionRevision: layer.definitionRevision || 1,
        fields: layer.fields || [],
        views: layer.views || [],
        panels: layer.panels || [],
        labelStyle: layer.labelStyle || undefined,
      });

      const upsertEntryIntoRt = rec => {
        const entryOwner = resolveEntryOwnerId(layer, rec);
        const canonicalRec = (workspace && workspace.rows && workspace.rows.entries && rec.entryId)
          ? workspace.rows.entries.get(rec.entryId)
          : null;
        betaEditApi.upsertEntry(rt, {
          layerId: layer.layerId,
          entryId: rec.entryId,
          ownerId: entryOwner,
          readOnly: isReadOnlyFlagged(rec) || isReadOnlyFlagged(rec.values) || isReadOnlyFlagged(canonicalRec) || isReadOnlyFlagged(canonicalRec && canonicalRec.values),
          values: cfg.minimalValues ? {} : (rec.values || {}),
          blocks: normalizeBlocksForBeta(rec),
        });
      };

      if (entryPairsByLayer) {
        const wantedIds = entryPairsByLayer.get(layer.layerId);
        if (!wantedIds || !wantedIds.size) continue;
        const list = peekAccessibleLayerEntries(layer.layerId);
        for (let i = 0; i < list.length; i++) {
          const rec = list[i];
          if (rec && wantedIds.has(rec.entryId)) upsertEntryIntoRt(rec);
        }
        continue;
      }
      if (entryLayerFilter && !entryLayerFilter.has(layer.layerId)) continue;
      const list = peekAccessibleLayerEntries(layer.layerId);
      for (let i = 0; i < list.length; i++) {
        if (list[i]) upsertEntryIntoRt(list[i]);
      }
    }
    if (cfg.includeTemplates !== false) {
      for (const tpl of getSavedBlockTemplates()) {
        rt.blockGroupTemplates.set(tpl.templateId, cloneDeep(tpl));
      }
    }
    return rt;
  }

  var copyBlockModalState = {
    fromLayerId: "",
    fromEntryId: "",
    blockId: "",
    workspaceRef: null,
    scope: "",
    accessEpoch: 0,
    inFlight: false
  };
  var lastCopyBlockInvalidationReason = null;

  function formatCopyBlockError(errorCode, fallbackMsg) {
    var isEn = appState.locale === "en";
    if (errorCode === "STARMAP_UNAUTHORIZED_LAYER_ACCESS") {
      return isEn
        ? "Copy rejected: source or target layer is unauthorized. Existing data was preserved."
        : "已拒绝复制：来源或目标图层未授权，原有数据已完整保留。";
    }
    if (errorCode === "STARMAP_COPY_BLOCK_FORBIDDEN") {
      return isEn
        ? "Copy rejected: only your own content blocks can be copied into your own target records. Existing data was preserved."
        : "已拒绝复制：仅支持从本人自有记录复制内容块到本人自有目标，原有数据已完整保留。";
    }
    if (errorCode === "STARMAP_UNAUTHORIZED_BLOCK_ACCESS") {
      return isEn
        ? "Copy rejected: current permissions do not allow reading this block or bound field. Existing data was preserved."
        : "已拒绝复制：当前权限不允许读取该内容块或受限字段，原有数据已完整保留。";
    }
    if (errorCode === "STARMAP_TEMPLATE_PREVIEW_STALE") {
      return isEn
        ? "Layer version or affected records changed since preview. Impact preview was refreshed—please review and confirm again."
        : "预览后图层版本或涉及记录已发生变化，已刷新最新影响范围，请重新核对后再确认升级。";
    }
    if (errorCode === "STARMAP_CONTEXT_CHANGED") {
      return isEn
        ? "Copy cancelled: account or layer access changed. Existing data was preserved."
        : "已自动取消复制：当前账号或图层权限已变更，原有数据已完整保留。";
    }
    if (errorCode === "STARMAP_BLOCK_NOT_FOUND") {
      return isEn ? "Source content block no longer exists." : "来源内容块不存在，未写入任何变更。";
    }
    if (errorCode === "STARMAP_ENTRY_NOT_FOUND" || errorCode === "STARMAP_LAYER_NOT_FOUND") {
      return isEn ? "Source or target record is unavailable." : "来源或目标记录不可用，未写入任何变更。";
    }
    if (errorCode === "STARMAP_PERSIST_FAILED") {
      return (isEn ? "Local save failed (existing data preserved): " : "本机写入失败，原有数据已保留：") + (fallbackMsg || "");
    }
    return fallbackMsg || (isEn ? "Copy content block failed." : "复制内容块失败，原有数据已保留。");
  }

  function setCopyBlockError(msg) {
    var node = el("copy-block-error");
    if (!node) return;
    if (msg) {
      node.textContent = msg;
      node.hidden = false;
    } else {
      node.textContent = "";
      node.hidden = true;
    }
  }

  function closeCopyBlockModal(invalidationReason) {
    lastCopyBlockInvalidationReason = typeof invalidationReason === "string" ? invalidationReason : null;
    copyBlockModalState.fromLayerId = "";
    copyBlockModalState.fromEntryId = "";
    copyBlockModalState.blockId = "";
    copyBlockModalState.workspaceRef = null;
    copyBlockModalState.scope = "";
    copyBlockModalState.accessEpoch = 0;
    setCopyBlockError("");
    if (el("copy-block-source-info")) el("copy-block-source-info").textContent = "";
    if (el("copy-block-target-layer")) el("copy-block-target-layer").innerHTML = "";
    if (el("copy-block-target-entry")) el("copy-block-target-entry").innerHTML = "";
    var modal = el("modal-copy-block");
    if (modal) modal.classList.remove("open");
  }

  function populateCopyBlockTargetEntries(selectedLayerId) {
    var entrySel = el("copy-block-target-entry");
    var confirmBtn = el("btn-copy-block-confirm");
    if (!entrySel) return;
    var isEn = appState.locale === "en";
    var actorId = activeProfileScope;
    var targetLayer = findAccessibleLayer(selectedLayerId);
    entrySel.innerHTML = "";
    if (!targetLayer || !isLayerOwnedByActor(targetLayer, actorId)) {
      entrySel.add(new Option(isEn ? "No owned writable records in this layer" : "该图层暂无可写入的自有记录", ""));
      entrySel.disabled = true;
      if (confirmBtn) confirmBtn.disabled = true;
      return;
    }
    var ownedRecs = recordsFor(targetLayer.layerId).filter(function (r) {
      return isEntryOwnedByActor(targetLayer, r, actorId);
    });
    if (!ownedRecs.length) {
      entrySel.add(new Option(isEn ? "No owned records in this layer" : "该图层暂无自有地点记录", ""));
      entrySel.disabled = true;
      if (confirmBtn) confirmBtn.disabled = true;
      return;
    }
    entrySel.disabled = false;
    var preferredEntryId = "";
    ownedRecs.forEach(function (r) {
      var isSame = r.layerId === copyBlockModalState.fromLayerId && r.entryId === copyBlockModalState.fromEntryId;
      var label = (r.title || r.entryId) + (isSame ? (isEn ? " (Current Place)" : "（当前地点）") : "");
      entrySel.add(new Option(label, r.entryId));
      if (!preferredEntryId && !isSame) preferredEntryId = r.entryId;
    });
    entrySel.value = preferredEntryId || ownedRecs[0].entryId;
    if (confirmBtn) {
      var srcLayer = findAccessibleLayer(copyBlockModalState.fromLayerId);
      var srcRec = findAccessibleEntry(copyBlockModalState.fromLayerId, copyBlockModalState.fromEntryId);
      confirmBtn.disabled = Boolean(failed || copyBlockModalState.inFlight || !isEntryOwnedByActor(srcLayer, srcRec, actorId));
    }
  }

  function openCopyBlockModal(fromLayerId, fromEntryId, blockId) {
    var layerId = fromLayerId || appState.activeLayerId;
    var entryId = fromEntryId || appState.placeFullEntryId || appState.selectedEntryId;
    var srcLayer = findAccessibleLayer(layerId);
    var srcRec = findAccessibleEntry(layerId, entryId);
    var srcBlocks = srcRec ? ensureEntryBlocks(srcRec) : [];
    var srcBlock = srcBlocks.find(function (b) { return b && (b.id === blockId || b.blockId === blockId); }) || null;
    var isEn = appState.locale === "en";

    lastCopyBlockInvalidationReason = null;
    copyBlockModalState = {
      fromLayerId: layerId || "",
      fromEntryId: entryId || "",
      blockId: blockId || "",
      workspaceRef: workspace,
      scope: activeProfileScope,
      accessEpoch: accessState.epoch,
      inFlight: false
    };
    setCopyBlockError("");

    var infoEl = el("copy-block-source-info");
    if (infoEl) {
      var snippet = srcBlock ? String(srcBlock.text || srcBlock.heading || srcBlock.fieldKey || srcBlock.type || "").trim().slice(0, 60) : "";
      infoEl.textContent = (isEn ? "Source: " : "来源：") +
        (srcLayer ? (srcLayer.displayName || srcLayer.layerId) : layerId) + " / " +
        (srcRec ? (srcRec.title || srcRec.entryId) : entryId) +
        (srcBlock ? (" · [" + srcBlock.type + "]" + (snippet ? (" " + snippet) : "")) : "");
    }

    var layerSel = el("copy-block-target-layer");
    var confirmBtn = el("btn-copy-block-confirm");
    if (layerSel) {
      layerSel.innerHTML = "";
      var actorId = activeProfileScope;
      var ownedLayers = (appState.layers || []).filter(function (l) {
        return l && isLayerOwnedByActor(l, actorId);
      });
      if (!ownedLayers.length) {
        layerSel.add(new Option(isEn ? "No owned writable layers" : "暂无可写入的自有图层", ""));
        layerSel.disabled = true;
      } else {
        layerSel.disabled = false;
        ownedLayers.forEach(function (l) {
          layerSel.add(new Option((l.displayName || l.layerId) + " (" + layerRecordCount(l.layerId) + ")", l.layerId));
        });
        layerSel.value = ownedLayers.some(function (l) { return l.layerId === layerId; }) ? layerId : ownedLayers[0].layerId;
      }
      populateCopyBlockTargetEntries(layerSel.value);
    }

    if (!srcLayer || !srcRec || !srcBlock) {
      setCopyBlockError(formatCopyBlockError(!srcBlock ? "STARMAP_BLOCK_NOT_FOUND" : "STARMAP_ENTRY_NOT_FOUND"));
      if (confirmBtn) confirmBtn.disabled = true;
    } else if (!isEntryOwnedByActor(srcLayer, srcRec, activeProfileScope)) {
      setCopyBlockError(formatCopyBlockError("STARMAP_COPY_BLOCK_FORBIDDEN"));
      if (confirmBtn) confirmBtn.disabled = true;
    } else {
      var srcReadable = getReadableFieldsForLayer(layerId);
      if (srcReadable && (!srcReadable.has("_blocks") || (srcBlock.type === "field_block" && srcBlock.fieldKey && !srcReadable.has(srcBlock.fieldKey)))) {
        setCopyBlockError(formatCopyBlockError("STARMAP_UNAUTHORIZED_BLOCK_ACCESS"));
        if (confirmBtn) confirmBtn.disabled = true;
      }
    }

    var modal = el("modal-copy-block");
    if (modal) modal.classList.add("open");
    var focusTarget = (confirmBtn && !confirmBtn.disabled)
      ? (el("copy-block-target-entry") || el("copy-block-target-layer") || confirmBtn)
      : el("btn-copy-block-cancel");
    if (focusTarget && typeof focusTarget.focus === "function") focusTarget.focus();
    return true;
  }

  async function copyContentBlockToEntry(opts) {
    var cfg = opts || {};
    var fromLayerId = String(cfg.fromLayerId || "");
    var fromEntryId = String(cfg.fromEntryId || "");
    var blockId = String(cfg.blockId || "");
    var toLayerId = String(cfg.toLayerId || "");
    var toEntryId = String(cfg.toEntryId || "");
    var actorCheck = resolveLockedActor(cfg.actorId);
    var isEn = appState.locale === "en";

    if (!betaEditApi || typeof betaEditApi.copyBlockToEntry !== "function") {
      return { ok: false, errorCode: "STARMAP_BETA_EDIT_UNAVAILABLE" };
    }
    if (!actorCheck.ok) {
      return { ok: false, errorCode: "STARMAP_COPY_BLOCK_FORBIDDEN" };
    }
    var effectiveActorId = actorCheck.actorId;
    if (!isLayerAccessible(fromLayerId) || !isLayerAccessible(toLayerId)) {
      return { ok: false, errorCode: "STARMAP_UNAUTHORIZED_LAYER_ACCESS" };
    }
    var srcLayer = findAccessibleLayer(fromLayerId);
    var dstLayer = findAccessibleLayer(toLayerId);
    var srcRec = findAccessibleEntry(fromLayerId, fromEntryId);
    var dstRec = findAccessibleEntry(toLayerId, toEntryId);
    if (!srcLayer || !dstLayer) {
      return { ok: false, errorCode: "STARMAP_LAYER_NOT_FOUND" };
    }
    if (!srcRec || !dstRec) {
      return { ok: false, errorCode: "STARMAP_ENTRY_NOT_FOUND" };
    }
    if (!isEntryOwnedByActor(srcLayer, srcRec, effectiveActorId) || !isEntryOwnedByActor(dstLayer, dstRec, effectiveActorId)) {
      return { ok: false, errorCode: "STARMAP_COPY_BLOCK_FORBIDDEN" };
    }

    var targetWorkspace = workspace;
    var targetScope = activeProfileScope;
    var startEpoch = accessState.epoch;
    if (!targetWorkspace) {
      return { ok: false, errorCode: "STARMAP_WORKSPACE_UNAVAILABLE" };
    }

    var rt = buildBetaSnapshotRuntime({
      layerIds: fromLayerId === toLayerId ? [fromLayerId] : [fromLayerId, toLayerId],
      entryPairs: [
        { layerId: fromLayerId, entryId: fromEntryId },
        { layerId: toLayerId, entryId: toEntryId }
      ],
      includeTemplates: false,
      minimalValues: true
    });
    var res = betaEditApi.copyBlockToEntry(rt, {
      fromLayerId: fromLayerId,
      fromEntryId: fromEntryId,
      blockId: blockId,
      toLayerId: toLayerId,
      toEntryId: toEntryId,
      actorId: effectiveActorId,
      authorizedLayerIds: getAccessibleLayerIdSet(),
      readableFieldsByLayer: accessState.readableFieldsByLayer
    });
    if (!res || !res.ok) {
      return res || { ok: false, errorCode: "STARMAP_COPY_BLOCK_FORBIDDEN" };
    }

    var existingTargetBlocks = cloneDeep(ensureEntryBlocks(dstRec));
    var usedIds = new Set();
    ensureEntryBlocks(srcRec).forEach(function (b) {
      if (b && b.id) usedIds.add(String(b.id));
      if (b && b.blockId) usedIds.add(String(b.blockId));
    });
    existingTargetBlocks.forEach(function (b) {
      if (b && b.id) usedIds.add(String(b.id));
      if (b && b.blockId) usedIds.add(String(b.blockId));
    });
    var freshId = "blk_" + generateUuidV4().slice(0, 8);
    while (usedIds.has(freshId)) freshId = "blk_" + generateUuidV4().slice(0, 8);

    var copiedBlock = cloneDeep(res.copiedBlock);
    copiedBlock.id = freshId;
    copiedBlock.blockId = freshId;
    existingTargetBlocks.push(copiedBlock);

    var nextDstValues = Object.assign({}, cloneDeep(dstRec.values || {}), { _blocks: existingTargetBlocks });
    var candidateDstRec = Object.assign({}, dstRec, { values: nextDstValues });
    if (candidateDstRec.status !== undefined && candidateDstRec.status !== (candidateDstRec.values.f_status || "visited")) {
      candidateDstRec.values.f_status = candidateDstRec.status;
    }

    try {
      await targetWorkspace.save([], [candidateDstRec]);
      if (
        targetWorkspace !== workspace ||
        targetScope !== activeProfileScope ||
        startEpoch !== accessState.epoch ||
        !isLayerAccessible(toLayerId)
      ) {
        return { ok: false, errorCode: "STARMAP_CONTEXT_CHANGED" };
      }

      var persistedRow = targetWorkspace.rows.entries.get(dstRec.entryId);
      dstRec.values = persistedRow ? cloneDeep(persistedRow.values) : nextDstValues;
      if (persistedRow && persistedRow.revision) dstRec.revision = persistedRow.revision;
      firstScreenRows.delete(dstRec);
      pinData = null;
      var cachedLayerIdx = crossLayerIndexes.get(toLayerId);
      if (cachedLayerIdx && cachedLayerIdx.index && cachedLayerIdx.rows === recordsFor(toLayerId)) {
        cachedLayerIdx.index.update(dstRec, false);
      }

      showToast(isEn
        ? ("Copied block to \"" + (dstRec.title || dstRec.entryId) + "\" (independent · 0 extra layers)")
        : ("已复制内容块到「" + (dstRec.title || dstRec.entryId) + "」（互相独立 · 0 额外图层）"));
      window.dispatchEvent(new CustomEvent("starmap:local-commit"));
      if (appState.view === "place_full") renderPlaceFullPage();
      else renderAll();

      return {
        ok: true,
        copiedBlock: cloneDeep(copiedBlock),
        independent: true,
        consumesLayerSlot: false,
        layerCount: appState.layers.length,
        fromLayerId: fromLayerId,
        fromEntryId: fromEntryId,
        toLayerId: toLayerId,
        toEntryId: toEntryId
      };
    } catch (err) {
      var errMsg = (err && err.message) ? err.message : String(err || "写入失败");
      return { ok: false, errorCode: "STARMAP_PERSIST_FAILED", message: errMsg };
    }
  }

  async function confirmCopyBlockModal() {
    if (copyBlockModalState.inFlight) return { ok: false, errorCode: "STARMAP_IN_FLIGHT" };
    if (!copyBlockModalState.blockId || !copyBlockModalState.fromEntryId) {
      var noPendingCode = lastCopyBlockInvalidationReason || "STARMAP_NO_PENDING_COPY";
      var noPendingMsg = formatCopyBlockError(noPendingCode);
      if (el("modal-copy-block")?.classList.contains("open")) setCopyBlockError(noPendingMsg);
      return { ok: false, errorCode: noPendingCode };
    }
    if (
      copyBlockModalState.workspaceRef !== workspace ||
      copyBlockModalState.scope !== activeProfileScope ||
      copyBlockModalState.accessEpoch !== accessState.epoch
    ) {
      var ctxMsg = formatCopyBlockError("STARMAP_CONTEXT_CHANGED");
      setCopyBlockError(ctxMsg);
      showToast(ctxMsg);
      return { ok: false, errorCode: "STARMAP_CONTEXT_CHANGED" };
    }
    var toLayerId = el("copy-block-target-layer")?.value || "";
    var toEntryId = el("copy-block-target-entry")?.value || "";
    var confirmBtn = el("btn-copy-block-confirm");
    copyBlockModalState.inFlight = true;
    if (confirmBtn) confirmBtn.disabled = true;
    try {
      var res = await copyContentBlockToEntry({
        fromLayerId: copyBlockModalState.fromLayerId,
        fromEntryId: copyBlockModalState.fromEntryId,
        blockId: copyBlockModalState.blockId,
        toLayerId: toLayerId,
        toEntryId: toEntryId
      });
      if (!res.ok) {
        var msg = formatCopyBlockError(res.errorCode, res.message);
        setCopyBlockError(msg);
        showToast(msg);
        return res;
      }
      closeCopyBlockModal();
      return res;
    } finally {
      copyBlockModalState.inFlight = false;
      if (confirmBtn) confirmBtn.disabled = Boolean(failed);
    }
  }

  function removePanelFieldBlock(fieldKey) {
    const l = getActiveLayer();
    if (!l || !l.layerId || !fieldKey) return { ok: false, errorCode: "STARMAP_LAYER_NOT_FOUND" };
    const def = model.layer(l);
    const panels = def.panels = (def.panels || []).slice();
    let idx = panels.findIndex(p => p.id === "place");
    const existingKeys = idx >= 0 && Array.isArray(panels[idx].fieldKeys)
      ? panels[idx].fieldKeys.slice()
      : custom().map(c => c.key);
    const nextKeys = existingKeys.filter(k => k !== fieldKey);
    if (idx >= 0) panels[idx] = { ...panels[idx], fieldKeys: nextKeys };
    else panels.push({ id: "place", titleField: "f_title", fieldKeys: nextKeys });
    def.definitionRevision++;
    Object.assign(l, def);
    persist([l], [], "已从面板移出字段块（表格与原值已保留）");
    renderAll();
    return { ok: true, removedFromPanel: fieldKey, fieldValuePreserved: true };
  }

  function renderDetailFieldBlocks(layer, rec) {
    const host = document.getElementById("detail-field-blocks");
    if (!host || !layer || !rec) return;
    host.textContent = "";
    const panelKeys = layer.panels?.find(p => p.id === "place")?.fieldKeys;
    const fields = custom().filter(f => !panelKeys || panelKeys.includes(f.key));
    for (const f of fields) {
      const row = document.createElement("div");
      row.className = "detail-field-block";
      row.dataset.fieldBlockKey = f.key;

      const meta = document.createElement("div");
      meta.className = "detail-field-block-meta";

      const lbl = document.createElement("label");
      lbl.className = "detail-field-block-label";
      lbl.textContent = fieldLabel(f);
      meta.appendChild(lbl);

      const input = document.createElement(f.type === "select" ? "select" : "input");
      input.className = "detail-field-block-input";
      input.dataset.panelFieldKey = f.key;
      input.setAttribute("aria-label", fieldLabel(f));
      const curVal = rec.values?.[f.key];
      if (f.type === "select") {
        const emptyOpt = document.createElement("option");
        emptyOpt.value = "";
        emptyOpt.textContent = "—";
        input.appendChild(emptyOpt);
        for (const opt of (f.options || [])) {
          const o = document.createElement("option");
          o.value = opt.id || opt;
          o.textContent = model.optionLabel(opt);
          input.appendChild(o);
        }
        input.value = curVal == null ? "" : String(curVal);
      } else {
        input.type = (f.type === "number" || f.type === "integer") ? "number" : "text";
        input.value = curVal == null ? "" : String(curVal);
      }
      input.addEventListener("change", function () {
        const raw = input.value;
        let nextVal = raw === "" ? null : raw;
        if (nextVal !== null && (f.type === "integer" || f.type === "number")) {
          const num = Number(raw);
          if (!Number.isFinite(num) || (f.type === "integer" && !Number.isInteger(num))) {
            showToast("请输入有效的数值");
            input.value = curVal == null ? "" : String(curVal);
            return;
          }
          nextVal = num;
        }
        rememberRow(rec);
        rec.values = Object.assign({}, rec.values || {});
        if (nextVal === null) delete rec.values[f.key];
        else rec.values[f.key] = nextVal;
        saveRow(rec, "字段块已同步更新");
        renderAll();
      });
      meta.appendChild(input);
      row.appendChild(meta);

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "mini-action-btn";
      removeBtn.textContent = "移出面板";
      removeBtn.dataset.removePanelField = f.key;
      removeBtn.addEventListener("click", function () {
        removePanelFieldBlock(f.key);
      });
      row.appendChild(removeBtn);
      host.appendChild(row);
    }
  }

  function saveBlockGroupTemplate(customName) {
    const l = getActiveLayer();
    if (!l || !l.layerId) return { ok: false, errorCode: "STARMAP_LAYER_NOT_FOUND" };
    const panelKeys = l.panels?.find(p => p.id === "place")?.fieldKeys;
    const activeCustom = custom().filter(f => !panelKeys || panelKeys.includes(f.key));
    const sourceBlocks = activeCustom.map(f => ({
      type: "field_block",
      heading: fieldLabel(f),
      fieldKey: f.key,
      value: "PRIVATE_STRIPPED",
      attachments: ["PRIVATE_STRIPPED"],
    }));
    const name = String(customName || (l.displayName + " 组合块模板")).trim();
    const list = getSavedBlockTemplates();
    if (betaEditApi) {
      const rt = buildBetaSnapshotRuntime();
      const res = betaEditApi.saveBlockGroupTemplate(rt, {
        templateId: "bgt-" + Date.now() + "-" + (list.length + 1),
        name,
        blocks: sourceBlocks,
      });
      if (!res.ok) return res;
      const savedTpl = Object.assign({ consumesLayerSlot: false }, rt.blockGroupTemplates.get(res.templateId));
      list.push(savedTpl);
      persistBlockTemplates();
      showToast("已保存组合块模板「" + savedTpl.name + "」（0 图层占用）");
      return { ok: true, template: cloneDeep(savedTpl), consumesLayerSlot: false };
    }
    const tpl = {
      templateId: "bgt-" + Date.now(),
      name,
      consumesLayerSlot: false,
      blocks: sourceBlocks.map(b => ({ type: b.type, heading: b.heading, fieldKey: b.fieldKey })),
    };
    list.push(tpl);
    persistBlockTemplates();
    showToast("已保存组合块模板「" + tpl.name + "」（0 图层占用）");
    return { ok: true, template: cloneDeep(tpl), consumesLayerSlot: false };
  }

  function insertBlockGroupTemplate(templateId) {
    const list = getSavedBlockTemplates();
    const tpl = templateId
      ? list.find(t => t.templateId === templateId)
      : list[list.length - 1];
    if (!tpl) {
      showToast("暂无已保存的组合块模板");
      return { ok: false, errorCode: "STARMAP_TEMPLATE_NOT_FOUND" };
    }
    const l = getActiveLayer();
    if (!l || !l.layerId) return { ok: false, errorCode: "STARMAP_LAYER_NOT_FOUND" };
    const fieldSet = new Set((l.fields || []).map(f => f.key));
    const missingFields = [];
    const matchedKeys = [];
    for (const blk of (tpl.blocks || [])) {
      if (blk.fieldKey) {
        if (fieldSet.has(blk.fieldKey)) matchedKeys.push(blk.fieldKey);
        else missingFields.push(blk.fieldKey);
      }
    }
    const def = model.layer(l);
    const panels = def.panels = (def.panels || []).slice();
    let idx = panels.findIndex(p => p.id === "place");
    const existingKeys = idx >= 0 && Array.isArray(panels[idx].fieldKeys)
      ? panels[idx].fieldKeys.slice()
      : custom().map(c => c.key);
    for (const key of matchedKeys) {
      if (!existingKeys.includes(key)) existingKeys.push(key);
    }
    if (idx >= 0) panels[idx] = { ...panels[idx], fieldKeys: existingKeys };
    else panels.push({ id: "place", titleField: "f_title", fieldKeys: existingKeys });
    def.definitionRevision++;
    Object.assign(l, def);
    const msg = missingFields.length
      ? ("已插入组合块（0 新图层），缺少字段：" + missingFields.join("、"))
      : "已插入组合块模板（0 新图层）";
    persist([l], [], msg);
    renderAll();
    return { ok: true, templateId: tpl.templateId, consumesLayerSlot: false, matchedKeys, missingFields };
  }

  function previewFieldDelete(fieldKey) {
    const l = getActiveLayer();
    if (!l || !l.layerId) return { ok: false, errorCode: "STARMAP_LAYER_NOT_FOUND" };
    if (betaEditApi) {
      const rt = buildBetaSnapshotRuntime();
      return betaEditApi.previewDeleteField(rt, { layerId: l.layerId, fieldKey });
    }
    const affectedRecords = recordsFor(l.layerId).filter(r => r.values && r.values[fieldKey] != null && r.values[fieldKey] !== "").length;
    return { ok: true, fieldKey, affectedRecords, requiresConfirmation: true };
  }

  function handleDeleteFieldClick() {
    const form = document.getElementById("form-field");
    const fieldKey = form?.dataset.key;
    const l = getActiveLayer();
    if (!fieldKey || !l || !l.layerId) return;
    const previewEl = document.getElementById("field-impact-preview");
    const deleteBtn = document.getElementById("btn-delete-field");
    if (form.dataset.deleteArmed !== fieldKey) {
      const impact = previewFieldDelete(fieldKey);
      form.dataset.deleteArmed = fieldKey;
      if (previewEl) {
        previewEl.hidden = false;
        previewEl.textContent = "删除该字段将影响当前图层中 " + (impact.affectedRecords || 0) + " 条已有记录的数据。再次点击「确认删除字段」执行，或点击取消保留原值。";
      }
      if (deleteBtn) deleteBtn.textContent = "确认删除字段";
      return;
    }
    const def = model.layer(l);
    def.fields = (def.fields || []).filter(f => f.key !== fieldKey);
    if (Array.isArray(def.panels)) {
      def.panels = def.panels.map(p => p.id === "place" && Array.isArray(p.fieldKeys)
        ? { ...p, fieldKeys: p.fieldKeys.filter(k => k !== fieldKey) }
        : p);
    }
    if (Array.isArray(def.views)) {
      def.views = def.views.map(v => v.id === "table" && Array.isArray(v.columns)
        ? { ...v, columns: v.columns.filter(k => k !== fieldKey) }
        : v);
    }
    def.definitionRevision++;
    Object.assign(l, def);
    persist([l], [], "字段已删除");
    document.getElementById("modal-field").classList.remove("open");
    renderAll();
  }

  function updateActiveLayerLabelStyle(patch, actorRole) {
    const l = getActiveLayer();
    if (!l || !l.layerId) return { ok: false, errorCode: "STARMAP_LAYER_NOT_FOUND" };
    if (betaEditApi) {
      const rt = buildBetaSnapshotRuntime();
      const res = betaEditApi.updateLabelStyle(rt, {
        layerId: l.layerId,
        actorRole: actorRole || "owner",
        patch: patch || {},
      });
      if (!res.ok) {
        showToast("标签样式校验未通过：" + res.errorCode);
        return res;
      }
      const def = model.layer(l);
      def.labelStyle = res.labelStyle;
      def.definitionRevision++;
      Object.assign(l, def);
      persist([l], [], "标签样式已更新");
      renderAll();
      return res;
    }
    return { ok: false, errorCode: "STARMAP_BETA_EDIT_UNAVAILABLE" };
  }
  function saveField(ev) {
    ev.preventDefault();
    const form=ev.currentTarget, l=getActiveLayer(), label=form.elements.fieldName.value.trim();
    if (!label || !l.layerId) return;
    const def = model.layer(l), old=def.fields.find(f=>f.key===form.dataset.key);
    const f=old || {key:"f_"+generateUuidV4(), type:form.elements.kind.value};
    f.label={...f.label, "zh-Hans":label};
    f.required=form.elements.mandatory.checked;
    f.searchable=form.elements.searchable.checked;
    if (f.type==="select") {
      const choices=[...new Set(form.elements.choices.value.split(/[,，]/).map(s=>s.trim()).filter(Boolean))];
      const previous=f.options || [];
      if (!choices.length) return showToast("请填写至少一个选项");
      if (previous.some(o=>!choices.includes(model.optionLabel(o)))) {
        return showToast("为保留已有记录的选项，请保留原有名称，可追加新选项");
      }
      f.options=choices.map(label=>previous.find(o=>model.optionLabel(o)===label) || {id:generateUuidV4(),label});
    }
    const panels=def.panels=(def.panels || []).slice();
    let card=panels.find(p=>p.id==="place");
    if (!card) {
      card={id:"place",titleField:"f_title",fieldKeys:custom().map(col=>col.key)};
      panels.push(card);
    } else {
      card={...card,fieldKeys:[...(card.fieldKeys || custom().map(col=>col.key))]};
      panels[panels.findIndex(p=>p.id==="place")]=card;
    }
    if (form.elements.onCard.checked) {
      if (!card.fieldKeys.includes(f.key)) card.fieldKeys.push(f.key);
    } else card.fieldKeys=card.fieldKeys.filter(k=>k!==f.key);
    if (!old) {
      def.fields.push(f);
      def.views=def.views?.map(v=>v.id==="table" && Array.isArray(v.columns)
        ? {...v,columns:[...v.columns,f.key]} : v);
    }
    def.definitionRevision++;
    Object.assign(l,def);
    persist([l],[],"图层字段已保存");
    document.getElementById("modal-field").classList.remove("open");
    renderAll();
  }


  function handleLegacySetScene(scenePayload) {
    var scene = typeof scenePayload === "string" ? JSON.parse(scenePayload) : scenePayload;
    if (!scene) return;
    if (scene.projection && scene.projection !== appState.projection) {
      applyProjection(scene.projection);
    }
    if (!appState.nativeHydrated && Array.isArray(scene.features)) {
      var entries = scene.features.map(function (f) {
        var enriched = STORY_ENRICHMENT[f.label] || {};
        return {
          entryId: f.entry_id || f.feature_id,
          layerId: f.layer_id || appState.activeLayerId,
          title: f.label || "未命名地点",
          material: "",
          year: null,
          status: "visited",
          lat: f.lat,
          lon: f.lon,
          city: enriched.city || "",
          artKey: enriched.artKey || null,
          note: enriched.note || ""
        };
      });
      if (entries.length > 0) {
        appState.recordsByLayer[appState.activeLayerId] = entries;
        renderAll();
      }
    }
  }

  /* ========================================================================
     Phase 2 Controllers:
     1) Tier 3 Full Place Information Page + Notion Block Editor + Repeatable Records (N35)
     2) Layer Settings & Map Label Style Drawer
     3) Local Batch Import (Photo EXIF GPS / CSV / GeoJSON) & Portable Backup
     ======================================================================== */
  var slashTargetBlockId = null;

  function ensureEntryBlocks(rec) {
    if (!rec || !rec.values || !Array.isArray(rec.values._blocks)) return [];
    return rec.values._blocks;
  }

  function ensureEntryRepeatable(rec) {
    if (!rec || !rec.values || !Array.isArray(rec.values._repeatable)) return [];
    return rec.values._repeatable;
  }

  function mutateEntryBlocks(rec, mutator, toastMsg) {
    if (!rec) return [];
    rememberRow(rec);
    var nextBlocks = cloneDeep(ensureEntryBlocks(rec));
    mutator(nextBlocks);
    rec.values = Object.assign({}, rec.values || {}, { _blocks: nextBlocks });
    saveRow(rec, toastMsg);
    return nextBlocks;
  }

  function mutateEntryRepeatable(rec, mutator, toastMsg) {
    if (!rec) return [];
    rememberRow(rec);
    var nextList = cloneDeep(ensureEntryRepeatable(rec));
    mutator(nextList);
    rec.values = Object.assign({}, rec.values || {}, { _repeatable: nextList });
    saveRow(rec, toastMsg);
    return nextList;
  }

  function openPlaceFullPage(entryId, tab) {
    var id = entryId || appState.selectedEntryId;
    var rec = getRecordById(id);
    if (!rec) return false;
    if (appState.view !== "place_full") {
      appState.placeFullReturnView = appState.view || "map";
    }
    appState.selectedEntryId = rec.entryId;
    appState.placeFullEntryId = rec.entryId;
    if (tab && ["overview", "blocks", "repeatable", "media"].includes(tab)) {
      appState.placeFullTab = tab;
    } else if (!appState.placeFullTab) {
      appState.placeFullTab = "overview";
    }
    appState.detailOpen = false;
    setView("place_full");
    return true;
  }

  function setPlaceFullTab(tabKey) {
    appState.placeFullTab = ["overview", "blocks", "repeatable", "media"].includes(tabKey) ? tabKey : "overview";
    document.querySelectorAll("#place-full-tabs [data-place-tab]").forEach(function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-place-tab") === appState.placeFullTab);
    });
    ["overview", "blocks", "repeatable", "media"].forEach(function (k) {
      var pane = el("pf-pane-" + k);
      if (pane) pane.classList.toggle("active", k === appState.placeFullTab);
    });
  }

  function addContentBlock(entryId, type, payload) {
    var rec = getRecordById(entryId || appState.placeFullEntryId || appState.selectedEntryId);
    if (!rec) return null;
    var p = payload || {};
    var block = {
      id: "blk_" + generateUuidV4().slice(0, 8),
      type: type || "paragraph",
      text: p.text != null ? String(p.text) : "",
      checked: Boolean(p.checked),
      fieldKey: p.fieldKey || (type === "field_block" ? (custom()[0]?.key || "f_note") : null)
    };
    mutateEntryBlocks(rec, function (arr) { arr.push(block); }, appState.locale === "en" ? "Block added" : "已插入内容块");
    if (appState.view === "place_full") renderPlaceFullPage();
    return block;
  }

  function addRepeatableSubRecord(entryId, data) {
    var rec = getRecordById(entryId || appState.placeFullEntryId || appState.selectedEntryId);
    if (!rec) return null;
    var d = data || {};
    var sub = {
      recordId: "rrec_" + generateUuidV4().slice(0, 8),
      date: d.date || new Date().toISOString().slice(0, 10),
      title: String(d.title || (appState.locale === "en" ? "Follow-up Visit" : "复访记录")).trim(),
      metric: String(d.metric || "").trim(),
      note: String(d.note || "").trim(),
      createdAt: new Date().toISOString()
    };
    mutateEntryRepeatable(rec, function (arr) { arr.unshift(sub); }, appState.locale === "en" ? "Repeatable record saved (0 extra layers)" : "已新增独立重复记录（0 额外图层）");
    if (appState.view === "place_full") renderPlaceFullPage();
    renderDetailCard();
    return sub;
  }

  function renderPlaceFullPage() {
    var rec = getRecordById(appState.placeFullEntryId || appState.selectedEntryId);
    if (!rec) {
      clearPlaceFullPageDom();
      return;
    }
    var layer = getActiveLayer();
    var isEn = appState.locale === "en";
    var blocks = ensureEntryBlocks(rec);
    var reps = ensureEntryRepeatable(rec);

    var layerPill = el("place-full-layer-pill");
    if (layerPill) layerPill.textContent = layer.displayName || "我的地图";
    var saveStateEl = el("place-full-save-state");
    if (saveStateEl) saveStateEl.textContent = isEn ? "Saved Locally" : "本地已同步";
    var coverEl = el("place-full-cover-media");
    if (coverEl) coverEl.innerHTML = renderCoverMedia(rec);
    var titleInp = el("place-full-title-input");
    if (titleInp && document.activeElement !== titleInp) titleInp.value = rec.title || "";
    var stSel = el("place-full-status-select");
    if (stSel) {
      var stOpts = isEn
        ? [["visited", "Documented"], ["revisit", "Priority"], ["queued", "To Follow Up"], ["reviewed", "Verified"], ["draft", "Draft"]]
        : [["visited", "已记录"], ["revisit", "重点关注"], ["queued", "待跟进"], ["reviewed", "已核验"], ["draft", "草稿"]];
      stSel.innerHTML = stOpts.map(function (o) { return '<option value="' + o[0] + '">' + o[1] + '</option>'; }).join("");
      stSel.value = rec.status || "visited";
    }
    var coordPill = el("place-full-coord-pill");
    if (coordPill) coordPill.textContent = isPlaced(rec) ? (rec.lat.toFixed(4) + ", " + rec.lon.toFixed(4)) : tr("stUnplaced", "待定位");
    var favBtn = el("btn-place-full-fav");
    if (favBtn) favBtn.textContent = isFavorite(rec.entryId) ? (isEn ? "★ Favorited" : "★ 已星标") : (isEn ? "☆ Favorite" : "☆ 星标");

    // 3-Ownership Clarity Strip
    var ownPub = el("own-public-val");
    if (ownPub) ownPub.textContent = isPlaced(rec) ? (getRecordCity(rec) + " (" + rec.lat.toFixed(3) + ", " + rec.lon.toFixed(3) + ")") : tr("stUnplaced", "待定位");
    var ownLayer = el("own-layer-val");
    if (ownLayer) ownLayer.textContent = (layer.displayName || "我的地图") + (layer.templateKey ? (" · " + layer.templateKey) : "");
    var ownMine = el("own-mine-val");
    if (ownMine) ownMine.textContent = isEn
      ? ("Local SQLite · " + blocks.length + " blocks · " + reps.length + " records")
      : ("本地离线 · " + blocks.length + " 内容块 · " + reps.length + " 条独立记录");

    var bBadge = el("pf-blocks-badge");
    if (bBadge) bBadge.textContent = String(blocks.length);
    var rBadge = el("pf-rep-badge");
    if (rBadge) rBadge.textContent = String(reps.length);

    setPlaceFullTab(appState.placeFullTab);

    // Tab 1: Overview & Core Fields
    var pfMat = el("pf-material");
    if (pfMat && document.activeElement !== pfMat) pfMat.value = formatTagLabel(rec.material || "");
    var pfYr = el("pf-year");
    if (pfYr && document.activeElement !== pfYr) pfYr.value = rec.year != null ? String(rec.year) : "";
    var pfCity = el("pf-city");
    if (pfCity && document.activeElement !== pfCity) pfCity.value = rec.city || "";
    var pfDate = el("pf-date");
    if (pfDate && document.activeElement !== pfDate) pfDate.value = (rec.values && rec.values.f_date) || "";
    var pfCoord = el("pf-coord");
    if (pfCoord && document.activeElement !== pfCoord) pfCoord.value = isPlaced(rec) ? (rec.lat + ", " + rec.lon) : "";
    var pfNote = el("pf-note");
    if (pfNote && document.activeElement !== pfNote) pfNote.value = getRawRecordNote(rec);

    // Custom fields (single source of truth)
    var cfHost = el("pf-custom-fields-list");
    if (cfHost) {
      cfHost.replaceChildren();
      var fieldsList = custom();
      if (!fieldsList.length) {
        var emptyMsg = document.createElement("div");
        emptyMsg.style.cssText = "font-size:12px;color:var(--ink-muted);padding:10px 0;";
        emptyMsg.textContent = isEn ? "No custom fields on this layer yet. Click \"+ Field\" to add structured columns." : "当前图层暂无自定义字段，点击右上角「＋ 字段」即可扩展结构化属性。";
        cfHost.appendChild(emptyMsg);
      } else {
        fieldsList.forEach(function (f) {
          var wrap = document.createElement("div");
          wrap.className = "notion-prop-row";
          var lbl = document.createElement("label");
          lbl.className = "notion-prop-lbl";
          lbl.textContent = fieldLabel(f);
          lbl.title = f.type;
          var inp = fieldInput(f, rec.values?.[f.key]);
          inp.className = (inp.tagName === "SELECT" ? "notion-prop-select" : "notion-prop-input");
          inp.dataset.pfFieldKey = f.key;
          inp.addEventListener("change", function () {
            if (inp.readOnly) return;
            rememberRow(rec);
            rec.values = Object.assign({}, rec.values || {});
            var val = readValue(f.type, inp.value);
            if (val === null) delete rec.values[f.key];
            else rec.values[f.key] = val;
            saveRow(rec, isEn ? "Field synced" : "字段已同步至多维表");
            renderPlaceFullPage();
          });
          wrap.appendChild(lbl);
          wrap.appendChild(inp);
          cfHost.appendChild(wrap);
        });
      }
      if (rec.values && rec.values._preservedRaw && typeof rec.values._preservedRaw === "object" && !Array.isArray(rec.values._preservedRaw)) {
        var pfRawPairs = Object.entries(rec.values._preservedRaw).filter(function (kv) { return kv[1] != null && kv[1] !== ""; });
        if (pfRawPairs.length) {
          var rawRow = document.createElement("div");
          rawRow.className = "notion-prop-row";
          rawRow.dataset.preservedRaw = "1";
          var rawLbl = document.createElement("label");
          rawLbl.className = "notion-prop-lbl";
          rawLbl.textContent = isEn ? "Preserved Raw" : "保留原文";
          var rawVal = document.createElement("div");
          rawVal.className = "notion-prop-input";
          rawVal.textContent = pfRawPairs.map(function (kv) { return kv[0] + ": " + kv[1]; }).join(" | ");
          rawRow.appendChild(rawLbl);
          rawRow.appendChild(rawVal);
          cfHost.appendChild(rawRow);
        }
      }
    }

    // Tab 2: Notion-Style Content Blocks
    renderPlaceBlocks(rec);

    // Tab 3: Independent Repeatable Records (N35)
    renderRepeatableRecords(rec);

    // Tab 4: Media Preview
    var mediaPrev = el("pf-media-preview");
    if (mediaPrev) mediaPrev.innerHTML = renderCoverMedia(rec);
  }

  function renderPlaceBlocks(rec) {
    var host = el("place-blocks-list");
    if (!host) return;
    var blocks = ensureEntryBlocks(rec);
    var isEn = appState.locale === "en";
    var slashMenu = el("slash-block-menu");
    if (slashMenu) slashMenu.classList.remove("open");

    if (!blocks.length) {
      host.innerHTML = '<div style="padding:28px 14px;text-align:center;color:var(--ink-muted);font-size:12.5px;border:1px dashed var(--border);border-radius:14px;">' +
        escapeHtml(isEn ? "No content blocks yet. Click any block pill above to start writing structured field notes." : "还没有内容块文档，点击上方「+ 小标题 / + 正文 / + 提示卡 / + 清单 / + 嵌入字段」开始自由排版。") + '</div>';
      return;
    }

    var typeNames = {
      heading: isEn ? "Heading" : "小标题",
      paragraph: isEn ? "Paragraph" : "正文段落",
      callout: isEn ? "Callout" : "高亮提示卡",
      quote: isEn ? "Quote" : "引用块",
      checklist: isEn ? "Checklist" : "复访清单",
      divider: isEn ? "Divider" : "分隔线",
      field_block: isEn ? "Field Block" : "嵌入字段块"
    };

    host.replaceChildren();
    blocks.forEach(function (blk, idx) {
      var blkId = blk.id || blk.blockId || ("blk_idx_" + idx);
      var row = document.createElement("div");
      row.className = "doc-block-row type-" + (blk.type || "paragraph");
      row.dataset.docBlockId = blkId;

      var body = document.createElement("div");
      body.className = "doc-block-body";

      var tag = document.createElement("div");
      tag.className = "doc-block-type-tag";
      tag.textContent = typeNames[blk.type] || blk.type;
      body.appendChild(tag);

      if (blk.type === "divider") {
        var hr = document.createElement("div");
        hr.className = "doc-block-divider";
        body.appendChild(hr);
      } else if (blk.type === "field_block") {
        var fieldOpts = custom();
        var pickerRow = document.createElement("div");
        pickerRow.style.cssText = "display:flex;gap:8px;align-items:center;flex-wrap:wrap;";
        var fSel = document.createElement("select");
        fSel.className = "field-select";
        fSel.style.cssText = "width:auto;min-width:140px;";
        var allCandidates = [{ key: "f_note", label: { "zh-Hans": "手记" }, type: "text" }].concat(fieldOpts);
        allCandidates.forEach(function (cf) {
          fSel.add(new Option(fieldLabel(cf), cf.key));
        });
        var missingFieldKey = Boolean(blk.fieldKey && !allCandidates.some(function (cf) { return cf.key === blk.fieldKey; }));
        if (missingFieldKey) {
          fSel.add(new Option((isEn ? "Unmapped: " : "未声明字段：") + blk.fieldKey, blk.fieldKey));
        }
        fSel.value = blk.fieldKey || allCandidates[0].key;
        fSel.onchange = function () {
          mutateEntryBlocks(rec, function (arr) { if (arr[idx]) arr[idx].fieldKey = fSel.value; }, isEn ? "Bound field updated" : "已切换绑定字段");
          renderPlaceBlocks(rec);
        };
        var activeF = allCandidates.find(function (cf) { return cf.key === fSel.value; }) || null;
        if (activeF) {
          var valInput = activeF.key === "f_note"
            ? Object.assign(document.createElement("input"), { className: "field-input", value: getRawRecordNote(rec) })
            : fieldInput(activeF, rec.values?.[activeF.key]);
          valInput.style.flex = "1";
          valInput.onchange = function () {
            rememberRow(rec);
            if (activeF.key === "f_note") rec.note = valInput.value;
            else {
              rec.values = Object.assign({}, rec.values || {});
              rec.values[activeF.key] = readValue(activeF.type, valInput.value);
            }
            saveRow(rec, isEn ? "Field block synced" : "嵌入字段已同步");
          };
          pickerRow.appendChild(fSel);
          pickerRow.appendChild(valInput);
          body.appendChild(pickerRow);
        } else {
          pickerRow.appendChild(fSel);
          body.appendChild(pickerRow);
          var missNote = document.createElement("div");
          missNote.className = "field-missing-note";
          missNote.textContent = isEn
            ? ("Field \"" + blk.fieldKey + "\" is not declared on this layer; binding preserved.")
            : ("当前图层未声明字段「" + blk.fieldKey + "」，原块绑定已保留。");
          body.appendChild(missNote);
        }
      } else if (blk.type === "checklist") {
        var chkWrap = document.createElement("div");
        chkWrap.className = "doc-block-checklist-wrap" + (blk.checked ? " is-done" : "");
        var cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = Boolean(blk.checked);
        cb.onchange = function () {
          chkWrap.classList.toggle("is-done", cb.checked);
          mutateEntryBlocks(rec, function (arr) { if (arr[idx]) arr[idx].checked = cb.checked; });
        };
        var txt = document.createElement("input");
        txt.type = "text";
        txt.className = "doc-block-input";
        txt.placeholder = isEn ? "Checklist item…" : "输入待办或复访检查项…";
        txt.value = blk.text || "";
        txt.onchange = function () {
          mutateEntryBlocks(rec, function (arr) { if (arr[idx]) arr[idx].text = txt.value; });
        };
        chkWrap.appendChild(cb);
        chkWrap.appendChild(txt);
        body.appendChild(chkWrap);
      } else {
        var editor = blk.type === "heading" ? document.createElement("input") : document.createElement("textarea");
        editor.className = "doc-block-input";
        if (blk.type !== "heading") editor.setAttribute("rows", "2");
        editor.value = blk.text || "";
        editor.placeholder = blk.type === "heading"
          ? (isEn ? "Section heading…" : "输入小标题…")
          : (isEn ? "Write notes, or type / to insert a block…" : "输入文字内容，或直接输入 / 呼出块菜单…");
        editor.oninput = function () {
          if (editor.value.trim() === "/") {
            slashTargetBlockId = blk.id;
            var sm = el("slash-block-menu");
            if (sm) sm.classList.add("open");
          }
        };
        editor.onchange = function () {
          mutateEntryBlocks(rec, function (arr) { if (arr[idx]) arr[idx].text = editor.value; });
        };
        body.appendChild(editor);
      }

      var actions = document.createElement("div");
      actions.className = "doc-block-actions";
      var copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "doc-mini-btn";
      copyBtn.dataset.copyBlock = blkId;
      copyBtn.title = isEn ? "Copy this block independently to another owned place" : "将此单个内容块独立复制到本人自有目标记录";
      copyBtn.textContent = isEn ? "Copy" : "复制块";
      copyBtn.onclick = function () {
        openCopyBlockModal(rec.layerId, rec.entryId, blkId);
      };
      actions.appendChild(copyBtn);
      if ((blk.type === "paragraph" || blk.type === "callout" || blk.type === "quote") && (blk.text || "").trim()) {
        var toFieldBtn = document.createElement("button");
        toFieldBtn.type = "button";
        toFieldBtn.className = "doc-mini-btn";
        toFieldBtn.title = isEn ? "Convert text block into a structured layer field" : "将此文本块转为图层结构化字段 (N34)";
        toFieldBtn.textContent = isEn ? "→ Field" : "转字段";
        toFieldBtn.onclick = function () {
          var l = getActiveLayer();
          var def = model.layer(l);
          var fKey = "f_blk_" + generateUuidV4().slice(0, 6);
          var fName = (blk.text || "").trim().slice(0, 10) || "提取字段";
          def.fields.push({ key: fKey, type: "text", label: { "zh-Hans": fName }, required: false, searchable: true });
          def.definitionRevision++;
          Object.assign(l, def);
          rememberRow(rec);
          var nextBlocks = cloneDeep(ensureEntryBlocks(rec));
          if (nextBlocks[idx]) {
            nextBlocks[idx].type = "field_block";
            nextBlocks[idx].fieldKey = fKey;
          }
          rec.values = Object.assign({}, rec.values || {}, { [fKey]: blk.text, _blocks: nextBlocks });
          persist([l], [rec], isEn ? "Converted text block to field" : "已将文本块转为图层字段「" + fName + "」");
          renderPlaceFullPage();
        };
        actions.appendChild(toFieldBtn);
      }
      if (idx > 0) {
        var upBtn = document.createElement("button");
        upBtn.type = "button";
        upBtn.className = "doc-mini-btn";
        upBtn.textContent = "↑";
        upBtn.onclick = function () {
          mutateEntryBlocks(rec, function (arr) {
            var tmp = arr[idx - 1];
            arr[idx - 1] = arr[idx];
            arr[idx] = tmp;
          });
          renderPlaceBlocks(rec);
        };
        actions.appendChild(upBtn);
      }
      if (idx < blocks.length - 1) {
        var dnBtn = document.createElement("button");
        dnBtn.type = "button";
        dnBtn.className = "doc-mini-btn";
        dnBtn.textContent = "↓";
        dnBtn.onclick = function () {
          mutateEntryBlocks(rec, function (arr) {
            var tmp = arr[idx + 1];
            arr[idx + 1] = arr[idx];
            arr[idx] = tmp;
          });
          renderPlaceBlocks(rec);
        };
        actions.appendChild(dnBtn);
      }
      var delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "doc-mini-btn danger";
      delBtn.textContent = "×";
      delBtn.onclick = function () {
        mutateEntryBlocks(rec, function (arr) { arr.splice(idx, 1); }, isEn ? "Block removed" : "已移除内容块");
        renderPlaceFullPage();
      };
      actions.appendChild(delBtn);

      row.appendChild(body);
      row.appendChild(actions);
      host.appendChild(row);
    });
  }

  function renderRepeatableRecords(rec) {
    var host = el("rep-records-list");
    var badge = el("rep-count-badge");
    if (!host) return;
    var list = ensureEntryRepeatable(rec);
    var isEn = appState.locale === "en";
    var q = String(appState.repSearch || "").trim().toLowerCase();
    var filtered = list.filter(function (sub) {
      if (!q) return true;
      var hay = [sub.date, sub.title, sub.metric, sub.note, sub.recordId].join(" ").toLowerCase();
      return hay.includes(q);
    });
    if (badge) {
      badge.textContent = isEn
        ? (filtered.length + " / " + list.length + " records · 0 extra layers")
        : (list.length + " 条独立记录 · 0 额外图层");
    }
    if (!filtered.length) {
      host.innerHTML = '<div style="padding:24px 12px;text-align:center;color:var(--ink-muted);font-size:12.5px;border:1px dashed var(--border);border-radius:14px;">' +
        escapeHtml(q
          ? (isEn ? "No repeatable sub-records match your filter" : "没有匹配当前关键词的独立记录")
          : (isEn ? "No repeatable visits or logs yet. Add your first sub-record above with 0 extra layers." : "暂无独立重复记录。在上方输入日期与主题，即可为同一地点持续追加复访、观测或检修日志。")) + '</div>';
      return;
    }
    host.innerHTML = filtered.map(function (sub) {
      return (
        '<div class="rep-item-card" data-rep-id="' + escapeHtml(sub.recordId) + '">' +
          '<div><div class="rep-item-date">' + escapeHtml(sub.date || "—") + '</div><div class="rep-item-id">' + escapeHtml(sub.recordId) + '</div></div>' +
          '<div>' +
            '<div><strong>' + escapeHtml(sub.title) + '</strong>' + (sub.metric ? ('<span class="rep-item-metric">' + escapeHtml(sub.metric) + '</span>') : '') + '</div>' +
            (sub.note ? ('<div style="font-size:12px;color:var(--ink-muted);margin-top:4px;line-height:1.5;">' + escapeHtml(sub.note) + '</div>') : '') +
          '</div>' +
          '<button type="button" class="doc-mini-btn danger" data-del-rep="' + escapeHtml(sub.recordId) + '">' + escapeHtml(isEn ? "Delete" : "删除") + '</button>' +
        '</div>'
      );
    }).join("");

    host.querySelectorAll("[data-del-rep]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var rid = btn.getAttribute("data-del-rep");
        mutateEntryRepeatable(rec, function (arr) {
          var idx = arr.findIndex(function (it) { return it.recordId === rid; });
          if (idx >= 0) arr.splice(idx, 1);
        }, isEn ? "Sub-record deleted" : "已删除该条独立记录");
        renderPlaceFullPage();
      });
    });
  }

  /* ========================================================================
     Layer Settings & Map Label Style Drawer (#modal-layer-settings)
     ======================================================================== */
  var lsDraft = { layerId: "", color: "#38bdf8", form: "pin", size: "md", summaryField: "" };

  function openLayerSettingsModal(layerId) {
    var targetId = layerId || appState.activeLayerId;
    if (targetId && targetId !== appState.activeLayerId) selectLayer(targetId);
    var l = getActiveLayer();
    if (!l || !l.layerId) return;
    var ls = l.labelStyle || {};
    lsDraft = {
      layerId: l.layerId,
      color: l.color || "#38bdf8",
      form: ls.form || ls.shape || "pin",
      size: ls.size || "md",
      summaryField: ls.summaryField || ""
    };
    renderLayerSettingsModal();
    el("modal-layer-settings").classList.add("open");
  }

  function renderLayerSettingsModal() {
    var l = getActiveLayer();
    var isEn = appState.locale === "en";
    var nameInp = el("ls-name-input");
    if (nameInp) nameInp.value = l.displayName || "";

    var swatches = el("ls-color-swatches");
    if (swatches) {
      swatches.innerHTML = LAYER_COLORS.map(function (c) {
        return '<button type="button" class="ls-swatch-btn' + (c.toLowerCase() === String(lsDraft.color).toLowerCase() ? " active" : "") + '" data-ls-color="' + c + '" style="background:' + c + ';" aria-label="' + c + '"></button>';
      }).join("");
      swatches.querySelectorAll("[data-ls-color]").forEach(function (b) {
        b.onclick = function () {
          lsDraft.color = b.getAttribute("data-ls-color");
          renderLayerSettingsModal();
        };
      });
    }

    document.querySelectorAll("#ls-form-grid [data-ls-form]").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-ls-form") === lsDraft.form);
    });
    document.querySelectorAll("#ls-size-row [data-ls-size]").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-ls-size") === lsDraft.size);
    });

    var sumSel = el("ls-summary-field");
    if (sumSel) {
      sumSel.innerHTML = '<option value="">' + escapeHtml(isEn ? "Default (Status · Year)" : "默认（状态 · 年份）") + '</option>' +
        custom().map(function (f) {
          return '<option value="' + escapeHtml(f.key) + '">' + escapeHtml(fieldLabel(f)) + '</option>';
        }).join("");
      sumSel.value = lsDraft.summaryField || "";
    }

    var fieldsHost = el("ls-fields-list");
    if (fieldsHost) {
      var cFields = custom();
      if (!cFields.length) {
        fieldsHost.innerHTML = '<div style="font-size:12px;color:var(--ink-muted);">' + escapeHtml(isEn ? "No custom fields yet" : "暂无自定义字段") + '</div>';
      } else {
        fieldsHost.innerHTML = cFields.map(function (f) {
          return '<div class="ls-field-row">' +
            '<span><strong>' + escapeHtml(fieldLabel(f)) + '</strong> <span style="color:var(--ink-muted);margin-left:6px;">' + escapeHtml(f.type) + '</span></span>' +
            '<button type="button" class="mini-action-btn" data-ls-edit-field="' + escapeHtml(f.key) + '">' + escapeHtml(isEn ? "Edit" : "编辑") + '</button>' +
          '</div>';
        }).join("");
        fieldsHost.querySelectorAll("[data-ls-edit-field]").forEach(function (b) {
          b.onclick = function () {
            var key = b.getAttribute("data-ls-edit-field");
            el("modal-layer-settings").classList.remove("open");
            editField(custom().find(function (f) { return f.key === key; }));
          };
        });
      }
    }
  }

  function saveLayerSettingsModal() {
    var l = getActiveLayer();
    if (!l || !l.layerId) return;
    var nextName = (el("ls-name-input").value || "").trim() || l.displayName;
    var sumField = el("ls-summary-field") ? el("ls-summary-field").value : "";
    l.displayName = nextName;
    l.color = lsDraft.color;
    var def = model.layer(l);
    def.displayName = nextName;
    def.color = lsDraft.color;
    var styleRes = updateActiveLayerLabelStyle({
      form: lsDraft.form,
      shape: lsDraft.form,
      size: lsDraft.size,
      color: lsDraft.color,
      summaryField: sumField || null
    }, "owner");
    if (!styleRes || !styleRes.ok) {
      def.labelStyle = Object.assign({}, def.labelStyle || {}, {
        form: lsDraft.form,
        shape: lsDraft.form,
        size: lsDraft.size,
        color: lsDraft.color,
        summaryField: sumField || null
      });
      def.definitionRevision++;
      Object.assign(l, def);
      persist([l], [], appState.locale === "en" ? "Layer settings saved" : "图层设置与标注样式已保存");
    }
    el("modal-layer-settings").classList.remove("open");
    renderAll();
  }

  /* ========================================================================
     Local Batch Import (Photo EXIF GPS / CSV / GeoJSON) & Portable Backup
     ======================================================================== */
  var localIO = window.StarMapLocalIO || null;
  var docParsers = window.StarMapLocalDocParsers || null;
  var IMPORT_PREVIEW_PAGE_SIZE = 20;
  var PHOTO_MEDIA_BATCH_SIZE = 8;
  var pendingPhotoImport = [];
  var pendingFileImport = [];
  var pendingPdfInspection = null;
  var photoMediaRecoveryItems = [];
  var photoExpectedOriginals = [];
  var activeSessionPhotoFiles = new Map(); // entryId -> File (held ONLY while incomplete in current session)
  var lastPhotoImportReport = null;
  var lastOfflineReadinessReport = null;
  var offlineReadinessRenderSeq = 0;
  var offlineReselectTargetLayerId = "";
  var photoRecoveryBusy = false;

  var importSessionId = 0;
  var importCommitInFlight = false;
  var suppressImportInvalidationOnApply = false;
  var fileReadSeq = 0;
  var fileInputVersion = 0;
  var photoReadSeq = 0;
  var photoInputVersion = 0;
  var fileColumnDraft = null; // { headers: string[], targetLayerId: string, selectedColumns: string[], plan: ColumnPlanItem[] }
  var backupRestoreDraft = null; // { status, sessionId, readSeq, parsed, rawDigest, workspaceRef }
  var backupReadSeq = 0;
  var lastCsvExportNotice = null;
  var pendingCsvExportLayerId = null;
  var committedImportBatchKeys = new Set();

  /* ========================================================================
     Import / Backup & Nested Dialog Focus Trap + Screen Reader Accessibility
     ======================================================================== */
  var importDialogStack = [];
  var lastFocusedInImportDialog = null;
  var csvWarnOpenSeq = 0;

  function isNodeInside(container, node) {
    if (!container || !node) return false;
    if (typeof container.contains === "function") return container.contains(node);
    var cur = node;
    while (cur) {
      if (cur === container) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function isDialogElementOpen(dialogEl) {
    if (!dialogEl || dialogEl.isConnected === false) return false;
    if (dialogEl.hidden || dialogEl.hasAttribute("hidden") || dialogEl.getAttribute("aria-hidden") === "true") return false;
    if (dialogEl.style && (dialogEl.style.display === "none" || dialogEl.style.visibility === "hidden" || dialogEl.style.visibility === "collapse")) return false;
    if (dialogEl.classList && dialogEl.classList.contains("modal-backdrop")) {
      return dialogEl.classList.contains("open");
    }
    if (dialogEl.tagName === "DIALOG") {
      return Boolean(dialogEl.open || dialogEl.hasAttribute("open"));
    }
    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
      var cs = window.getComputedStyle(dialogEl);
      if (cs && (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse")) return false;
    }
    return true;
  }

  function isElementHiddenForFocus(node, stopAt) {
    if (!node || node.nodeType !== 1 || node.isConnected === false) return true;
    var cur = node;
    while (cur && cur.nodeType === 1) {
      if (cur.hidden || cur.hasAttribute("hidden")) return true;
      if (cur.inert || cur.hasAttribute("inert")) return true;
      if (cur.getAttribute("aria-hidden") === "true") return true;
      if (cur.style && (cur.style.display === "none" || cur.style.visibility === "hidden" || cur.style.visibility === "collapse")) return true;
      if (cur.classList) {
        if (cur.classList.contains("place-tab-pane") && !cur.classList.contains("active")) return true;
        if (cur.classList.contains("modal-backdrop") && !cur.classList.contains("open")) return true;
        if (cur.classList.contains("empty-onboarding") && !cur.classList.contains("visible")) return true;
      }
      if (cur.tagName === "DIALOG" && !cur.open && !cur.hasAttribute("open")) return true;
      if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
        var cs = window.getComputedStyle(cur);
        if (cs && (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse")) return true;
      }
      if (cur === stopAt) break;
      cur = cur.parentElement;
    }
    if (typeof node.getClientRects === "function" && node.getClientRects().length === 0) {
      return true;
    }
    return false;
  }

  function isDisabledForFocus(node, stopAt) {
    if (!node || node.nodeType !== 1) return true;
    if (node.disabled || node.hasAttribute("disabled")) return true;
    var cur = node.parentElement;
    while (cur && cur.nodeType === 1) {
      if (cur.tagName === "FIELDSET" && (cur.disabled || cur.hasAttribute("disabled"))) return true;
      if (cur === stopAt) break;
      cur = cur.parentElement;
    }
    return false;
  }

  function isElementTabFocusable(node, dialogRoot) {
    if (!node || node.nodeType !== 1 || node.isConnected === false) return false;
    if (isDisabledForFocus(node, dialogRoot)) return false;
    if (isElementHiddenForFocus(node, dialogRoot)) return false;
    if (node.hasAttribute("tabindex")) {
      var ti = parseInt(node.getAttribute("tabindex"), 10);
      return !isNaN(ti) && ti >= 0;
    }
    var tag = node.tagName;
    if (tag === "BUTTON" || tag === "SELECT" || tag === "TEXTAREA" || tag === "SUMMARY" || tag === "IFRAME") return true;
    if (tag === "INPUT") return String(node.type || "").toLowerCase() !== "hidden";
    if (tag === "A" || tag === "AREA") return node.hasAttribute("href");
    if (tag === "AUDIO" || tag === "VIDEO") return node.hasAttribute("controls");
    var ce = node.getAttribute("contenteditable");
    if (ce === "" || ce === "true") return true;
    return false;
  }

  function getFocusableElements(dialogRoot) {
    if (!dialogRoot) return [];
    var candidates = dialogRoot.querySelectorAll(
      'a[href], area[href], button, input, select, textarea, summary, iframe, audio[controls], video[controls], [tabindex], [contenteditable=""], [contenteditable="true"]'
    );
    var ordered = [];
    var seenRadioGroups = new Map();
    for (var i = 0; i < candidates.length; i++) {
      var node = candidates[i];
      if (!isElementTabFocusable(node, dialogRoot)) continue;
      if (node.tagName === "INPUT" && String(node.type || "").toLowerCase() === "radio" && node.name) {
        var groupName = node.name;
        if (!seenRadioGroups.has(groupName)) {
          var radios = dialogRoot.querySelectorAll('input[type="radio"][name="' + groupName.replace(/"/g, '\\"') + '"]');
          var chosen = null;
          for (var r = 0; r < radios.length; r++) {
            if (radios[r].checked && isElementTabFocusable(radios[r], dialogRoot)) { chosen = radios[r]; break; }
          }
          if (!chosen) chosen = node;
          seenRadioGroups.set(groupName, chosen);
        }
        if (seenRadioGroups.get(groupName) !== node) continue;
      }
      ordered.push(node);
    }
    var hasPositive = ordered.some(function (n) {
      var v = parseInt(n.getAttribute("tabindex"), 10);
      return !isNaN(v) && v > 0;
    });
    if (hasPositive) {
      ordered = ordered
        .map(function (n, idx) {
          var v = parseInt(n.getAttribute("tabindex"), 10);
          return { n: n, idx: idx, tab: (!isNaN(v) && v > 0) ? v : 0 };
        })
        .sort(function (a, b) {
          if (a.tab === b.tab) return a.idx - b.idx;
          if (a.tab === 0) return 1;
          if (b.tab === 0) return -1;
          return a.tab - b.tab;
        })
        .map(function (item) { return item.n; });
    }
    return ordered;
  }

  function findNestedOpenSubDialog(parentDialog) {
    if (!parentDialog) return null;
    var nested = parentDialog.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog, .modal-backdrop.open');
    var deepest = null;
    for (var i = 0; i < nested.length; i++) {
      var cand = nested[i];
      if (cand === parentDialog) continue;
      if (isDialogElementOpen(cand) && !isElementHiddenForFocus(cand, parentDialog)) {
        deepest = cand;
      }
    }
    return deepest;
  }

  function pruneClosedImportDialogStack() {
    for (var i = importDialogStack.length - 1; i >= 0; i--) {
      if (!isDialogElementOpen(importDialogStack[i].element)) {
        importDialogStack.splice(i, 1);
      }
    }
  }

  function getTopmostImportDialog() {
    pruneClosedImportDialogStack();
    if (!importDialogStack.length) return null;
    var topEntry = importDialogStack[importDialogStack.length - 1];
    // 1. Check for any dynamic nested sub-dialog opened inside the topmost managed dialog
    var nested = findNestedOpenSubDialog(topEntry.element);
    if (nested) {
      var deeper = findNestedOpenSubDialog(nested);
      while (deeper) {
        nested = deeper;
        deeper = findNestedOpenSubDialog(nested);
      }
      return {
        element: nested,
        id: nested.id || "",
        isDynamicNested: true,
        parentEntry: topEntry
      };
    }
    // 2. Check if another sibling .modal-backdrop.open or <dialog open> sits above topEntry in DOM
    var siblingDialogs = document.querySelectorAll(".modal-backdrop.open, dialog[open]");
    var stackedIds = new Set(importDialogStack.map(function (it) { return it.element; }));
    var lastUnstacked = null;
    for (var j = 0; j < siblingDialogs.length; j++) {
      var sib = siblingDialogs[j];
      if (!stackedIds.has(sib) && isDialogElementOpen(sib)) {
        lastUnstacked = sib;
      }
    }
    if (lastUnstacked) {
      return {
        element: lastUnstacked,
        id: lastUnstacked.id || "",
        isDynamicNested: true,
        parentEntry: topEntry
      };
    }
    return topEntry;
  }

  function focusDialogContainer(dialogEl) {
    if (!dialogEl) return;
    if (!dialogEl.hasAttribute("tabindex")) dialogEl.setAttribute("tabindex", "-1");
    if (typeof dialogEl.focus === "function") dialogEl.focus();
  }

  function focusInitialInDialog(dialogEl, preferredSelector) {
    if (!dialogEl) return;
    if (preferredSelector) {
      var pref = dialogEl.querySelector(preferredSelector);
      if (pref && isElementTabFocusable(pref, dialogEl) && typeof pref.focus === "function") {
        pref.focus();
        return;
      }
    }
    var focusables = getFocusableElements(dialogEl);
    if (focusables.length && typeof focusables[0].focus === "function") {
      focusables[0].focus();
      return;
    }
    focusDialogContainer(dialogEl);
  }

  function isElementFocusableNow(node) {
    if (!node || node.nodeType !== 1 || node.isConnected === false) return false;
    if (node === document.body || node === document.documentElement) return false;
    if (typeof node.focus !== "function") return false;
    if (isDisabledForFocus(node)) return false;
    if (isElementHiddenForFocus(node)) return false;
    if (node.hasAttribute("tabindex")) return true;
    return isElementTabFocusable(node);
  }

  function resolveDialogOpener(opts, dialogEl) {
    var explicit = opts && opts.triggerEl ? opts.triggerEl : null;
    if (explicit && !isNodeInside(dialogEl, explicit)) return explicit;
    var active = document.activeElement;
    if (active && active !== document.body && active !== document.documentElement && !isNodeInside(dialogEl, active)) {
      return active;
    }
    return null;
  }

  function restoreFocusAfterDialogClose(opener, parentEntry) {
    if (parentEntry && isDialogElementOpen(parentEntry.element)) {
      if (opener && isNodeInside(parentEntry.element, opener) && isElementFocusableNow(opener)) {
        opener.focus();
        return;
      }
      focusInitialInDialog(parentEntry.element, parentEntry.preferredFocusSelector);
      return;
    }
    if (opener && isElementFocusableNow(opener)) {
      opener.focus();
      return;
    }
    var fallbackIds = ["rail-btn-import", "btn-table-import", "btn-toggle-rail", "btn-top-settings", "btn-active-layer-picker", "search-input"];
    for (var i = 0; i < fallbackIds.length; i++) {
      var cand = el(fallbackIds[i]);
      if (isElementFocusableNow(cand)) {
        cand.focus();
        return;
      }
    }
  }

  function pushManagedImportDialog(entry) {
    pruneClosedImportDialogStack();
    for (var i = importDialogStack.length - 1; i >= 0; i--) {
      if (importDialogStack[i].element === entry.element) {
        if (!entry.opener && importDialogStack[i].opener) entry.opener = importDialogStack[i].opener;
        importDialogStack.splice(i, 1);
      }
    }
    importDialogStack.push(entry);
  }

  function popManagedImportDialog(dialogEl) {
    var removed = null;
    for (var i = importDialogStack.length - 1; i >= 0; i--) {
      if (importDialogStack[i].element === dialogEl) {
        removed = importDialogStack.splice(i, 1)[0];
        break;
      }
    }
    pruneClosedImportDialogStack();
    return removed;
  }

  function closeDynamicNestedSubDialog(subEl, parentEntry) {
    if (!subEl) return;
    if (subEl.id === "modal-csv-export-warn") {
      closeCsvExportWarningModal("escape");
      return;
    }
    if (subEl.tagName === "DIALOG" && typeof subEl.close === "function") {
      subEl.close("escape");
    } else {
      var closeBtn = subEl.querySelector("[data-close-modal], [data-close-dialog], [data-dialog-close]");
      if (closeBtn && !isDisabledForFocus(closeBtn, subEl) && !isElementHiddenForFocus(closeBtn, subEl)) {
        closeBtn.click();
      }
      if (isDialogElementOpen(subEl)) {
        if (subEl.classList && subEl.classList.contains("open")) {
          subEl.classList.remove("open");
        } else {
          subEl.hidden = true;
        }
      }
    }
    var restoreTarget = (lastFocusedInImportDialog && parentEntry && isNodeInside(parentEntry.element, lastFocusedInImportDialog) && isElementFocusableNow(lastFocusedInImportDialog))
      ? lastFocusedInImportDialog
      : null;
    restoreFocusAfterDialogClose(restoreTarget, parentEntry);
  }

  function handleImportDialogKeydown(ev) {
    if (!ev || ev.isComposing) return;
    var top = getTopmostImportDialog();
    if (!top) return;

    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      if (typeof ev.stopImmediatePropagation === "function") ev.stopImmediatePropagation();
      ev._starmapDialogHandled = true;
      if (top.isDynamicNested) {
        closeDynamicNestedSubDialog(top.element, top.parentEntry);
      } else if (typeof top.onClose === "function") {
        top.onClose("escape");
      } else {
        if (top.element.classList) top.element.classList.remove("open");
        var popped = popManagedImportDialog(top.element);
        var nextTop = importDialogStack.length ? importDialogStack[importDialogStack.length - 1] : null;
        restoreFocusAfterDialogClose(popped && popped.opener, nextTop);
      }
      return;
    }

    if (ev.key === "Tab" && !ev.altKey && !ev.ctrlKey && !ev.metaKey) {
      ev.preventDefault();
      ev.stopPropagation();
      ev._starmapDialogHandled = true;
      var focusables = getFocusableElements(top.element);
      if (!focusables.length) {
        focusDialogContainer(top.element);
        return;
      }
      var active = document.activeElement;
      var idx = focusables.indexOf(active);
      if (idx >= 0) {
        var nextIdx = (idx + (ev.shiftKey ? -1 : 1) + focusables.length) % focusables.length;
        focusables[nextIdx].focus();
        return;
      }
      if (active && isNodeInside(top.element, active) && active !== top.element && typeof active.compareDocumentPosition === "function") {
        if (ev.shiftKey) {
          for (var p = focusables.length - 1; p >= 0; p--) {
            if (active.compareDocumentPosition(focusables[p]) & 2) {
              focusables[p].focus();
              return;
            }
          }
          focusables[focusables.length - 1].focus();
          return;
        }
        for (var n = 0; n < focusables.length; n++) {
          if (active.compareDocumentPosition(focusables[n]) & 4) {
            focusables[n].focus();
            return;
          }
        }
        focusables[0].focus();
        return;
      }
      (ev.shiftKey ? focusables[focusables.length - 1] : focusables[0]).focus();
    }
  }

  function handleImportDialogFocusIn(ev) {
    var top = getTopmostImportDialog();
    if (!top) return;
    var target = (ev && ev.target) || document.activeElement;
    if (!target || target === document || target === window) return;
    if (isNodeInside(top.element, target)) {
      if (!top.isDynamicNested && top.id === "modal-import" && target !== top.element) {
        lastFocusedInImportDialog = target;
      }
      return;
    }
    focusInitialInDialog(top.element, top.preferredFocusSelector);
  }

  function sanitizeImportErrorMessage(rawMessage) {
    var text = String(rawMessage || "").trim();
    if (!text) return "";
    var isEn = appState.locale === "en";
    if (text.indexOf("备份 JSON 解析失败") === 0) {
      return isEn
        ? "Backup JSON parse failed. Check the .starmap.json file syntax and retry."
        : "备份 JSON 解析失败，请检查 .starmap.json 文件语法后重试。";
    }
    if (text.indexOf("不支持的备份文件格式") === 0) {
      return isEn
        ? "Unsupported backup file format. Choose a valid StarMap backup file."
        : "不支持的备份文件格式，请确认文件为有效的 StarMap 备份。";
    }
    if (text.indexOf("JSON 格式解析失败") === 0 || /is not valid JSON/i.test(text)) {
      return isEn
        ? "JSON parse failed. Check the file or text syntax and retry."
        : "JSON 格式解析失败，请检查文件或文本语法后重试。";
    }
    // Strip raw cell fragments from CSV structural error notices so failed sources are not echoed
    text = text.replace(/存在非空值「[^」]*」/g, "存在非空值");
    return text;
  }

  function clearImportLiveRegions(opts) {
    var options = opts && typeof opts === "object" ? opts : {};
    var alertNode = el("imp-live-alert");
    var politeNode = el("imp-live-polite");
    if (alertNode && options.alert !== false) alertNode.textContent = "";
    if (politeNode && options.polite !== false) politeNode.textContent = "";
  }

  function announceImportStatus(message, isAlert) {
    var raw = String(message || "").trim();
    var text = isAlert ? sanitizeImportErrorMessage(raw) : raw;
    var alertNode = el("imp-live-alert");
    var politeNode = el("imp-live-polite");
    if (isAlert) {
      if (politeNode) politeNode.textContent = "";
      if (alertNode) alertNode.textContent = text;
    } else {
      if (alertNode) alertNode.textContent = "";
      if (politeNode) politeNode.textContent = text;
    }
  }

  function syncImportA11yLocale() {
    var isEn = appState.locale === "en";
    var closeImp = el("btn-imp-close");
    if (closeImp) closeImp.setAttribute("aria-label", isEn ? "Close import and backup dialog" : "关闭导入与备份弹窗");
    var closeCsv = el("btn-csv-warn-close");
    if (closeCsv) closeCsv.setAttribute("aria-label", isEn ? "Close CSV export notice dialog" : "关闭 CSV 导出前说明");
    var tabs = el("import-tabs");
    if (tabs) tabs.setAttribute("aria-label", isEn ? "Import and backup modes" : "导入与备份方式");
    var targetSel = el("imp-target-layer");
    if (targetSel) targetSel.setAttribute("aria-label", isEn ? "Target import layer" : "导入目标图层");
    var cols = el("imp-file-columns");
    if (cols) cols.setAttribute("aria-label", isEn ? "CSV column import destinations" : "CSV 列导入去向设置");
    var pdfPanel = el("imp-pdf-panel");
    if (pdfPanel) pdfPanel.setAttribute("aria-label", isEn ? "PDF parse result" : "PDF 解析结果");
    var recPanel = el("imp-photo-recovery");
    if (recPanel) recPanel.setAttribute("aria-label", isEn ? "Pending photo media recovery list" : "待补照片恢复清单");
    var photoPrev = el("imp-photo-preview");
    if (photoPrev) photoPrev.setAttribute("aria-label", isEn ? "Parsed photo preview list" : "待导入照片预览列表");
    var filePrev = el("imp-file-preview");
    if (filePrev) filePrev.setAttribute("aria-label", isEn ? "Parsed records preview list" : "待导入记录预览列表");
    var offlineTitle = el("imp-offline-title");
    if (offlineTitle) offlineTitle.textContent = tr("offlineCheckTitle", offlineTitle.textContent);
    var offlineRecheck = el("btn-offline-recheck");
    if (offlineRecheck) offlineRecheck.textContent = tr("offlineRecheckBtn", offlineRecheck.textContent);
  }

  function syncBackupRestoreButtonA11y() {
    var btn = el("btn-bak-restore-commit");
    var reasonEl = el("imp-backup-restore-reason");
    if (!btn) return;
    var isEn = appState.locale === "en";
    var reason = "";
    if (failed) {
      reason = isEn
        ? "Local storage writes are locked; reopen the library before restoring a backup."
        : "本机存储写入已锁定，暂无法恢复备份，请重新打开资料库核对。";
    } else if (backupRestoreDraft && backupRestoreDraft.status === "committing") {
      reason = isEn ? "Backup restore is currently running." : "正在执行无损恢复，请稍候。";
    } else if (!backupRestoreDraft || backupRestoreDraft.status !== "ready") {
      reason = isEn
        ? "Choose and validate a .starmap.json backup file first to enable restore."
        : "请先选择并校验有效的 .starmap.json 备份文件后再确认恢复。";
    }
    if (reasonEl) {
      reasonEl.hidden = !reason;
      reasonEl.textContent = reason;
    }
    if (btn.disabled && reason) {
      btn.setAttribute("aria-describedby", "imp-backup-restore-reason");
      btn.title = reason;
    } else {
      btn.setAttribute("aria-describedby", "imp-backup-restore-summary");
      btn.title = "";
    }
  }

  function createEmptyImportBatch(kind) {
    return {
      kind: kind,
      status: "empty", // "empty" | "ready" | "invalidated" | "committing" | "receipt_unknown" | "failed" | "committed"
      valid: false,
      batchId: null,
      commitKey: null,
      sessionId: importSessionId,
      readSeq: 0,
      inputVersion: 0,
      selectionVersion: 0,
      sourceKind: null,
      sourceKey: "",
      format: "",
      rawText: null,
      rawDigest: "",
      targetLayerId: "",
      headers: [],
      selectedColumns: null,
      columnPlan: null,
      newFieldsToCreate: [],
      columnSignature: "",
      items: [],
      page: 0,
      pageSize: IMPORT_PREVIEW_PAGE_SIZE,
      summaryOverride: "",
      invalidReason: "",
      preparedLayers: null,
      preparedRecords: null,
      workspaceRef: null
    };
  }

  var importState = {
    file: createEmptyImportBatch("file"),
    photos: createEmptyImportBatch("photos")
  };

  function hashStringPair(str) {
    var s = String(str || "");
    var h1 = 2166136261 >>> 0;
    var h2 = 5381 >>> 0;
    for (var i = 0; i < s.length; i++) {
      var code = s.charCodeAt(i);
      h1 ^= code;
      h1 = Math.imul(h1, 16777619) >>> 0;
      h2 = (((h2 << 5) + h2) ^ code) >>> 0;
    }
    return s.length + ":" + h1.toString(16) + ":" + h2.toString(16);
  }

  function describeFileKey(file) {
    if (!file) return "";
    return [
      String(file.name || ""),
      String(file.size != null ? file.size : ""),
      String(file.lastModified != null ? file.lastModified : ""),
      String(file.type || "")
    ].join("|");
  }

  function getImportTargetLayerId() {
    var sel = el("imp-target-layer");
    if (sel && sel.value && appState.layers.some(function (l) { return l.layerId === sel.value; })) {
      return sel.value;
    }
    return appState.activeLayerId || "";
  }

  function getImportTargetLayer(layerId) {
    var tid = layerId || getImportTargetLayerId();
    return appState.layers.find(function (l) { return l.layerId === tid; }) || getActiveLayer();
  }

  function syncImportTargetLayerSelect() {
    var sel = el("imp-target-layer");
    if (!sel) return;
    var prev = sel.value;
    sel.innerHTML = appState.layers.map(function (l) {
      return '<option value="' + escapeHtml(l.layerId) + '">' + escapeHtml(l.displayName || l.layerId) + '</option>';
    }).join("");
    var desired = appState.activeLayerId || prev || (appState.layers[0] && appState.layers[0].layerId) || "";
    if (desired) sel.value = desired;
  }

  function getColumnSignature(headers, selectedColumns, columnPlan) {
    if (Array.isArray(columnPlan) && columnPlan.length) {
      return columnPlan.map(function (p) {
        return [
          p.column || "",
          p.mode || "unassigned",
          p.targetFieldKey || "",
          p.newFieldKey || "",
          p.newFieldLabel || "",
          p.newFieldType || ""
        ].join("\u001e");
      }).join("\u001f");
    }
    if (!Array.isArray(headers) || !headers.length) return "";
    var active = Array.isArray(selectedColumns) ? selectedColumns.slice() : headers.slice();
    return headers.join("\u001f") + "=>" + active.join("\u001f");
  }

  function getLiveFileColumnSignature(batch) {
    if (fileColumnDraft && Array.isArray(fileColumnDraft.plan) && fileColumnDraft.plan.length) {
      return getColumnSignature(fileColumnDraft.headers, fileColumnDraft.selectedColumns, fileColumnDraft.plan);
    }
    if (fileColumnDraft && Array.isArray(fileColumnDraft.headers) && fileColumnDraft.headers.length) {
      return getColumnSignature(fileColumnDraft.headers, fileColumnDraft.selectedColumns);
    }
    if (batch && Array.isArray(batch.columnPlan) && batch.columnPlan.length) {
      return getColumnSignature(batch.headers, batch.selectedColumns, batch.columnPlan);
    }
    if (batch && batch.headers && batch.headers.length) {
      return getColumnSignature(batch.headers, batch.selectedColumns);
    }
    return "";
  }

  function setImportStatusBanner(kind, message, level) {
    var node = el(kind === "photos" ? "imp-photo-status" : "imp-file-status");
    if (!node) return;
    var isError = level === "error";
    var pasteEl = kind === "file" ? el("import-data-paste") : null;
    if (!message) {
      node.hidden = true;
      node.textContent = "";
      node.classList.remove("error");
      node.setAttribute("role", "status");
      node.setAttribute("aria-live", "polite");
      if (pasteEl) {
        pasteEl.removeAttribute("aria-invalid");
        pasteEl.removeAttribute("aria-describedby");
      }
      clearImportLiveRegions({ alert: true, polite: false });
      return;
    }
    var safeMsg = isError ? sanitizeImportErrorMessage(message) : String(message);
    node.hidden = false;
    node.textContent = safeMsg;
    node.classList.toggle("error", isError);
    node.setAttribute("role", isError ? "alert" : "status");
    node.setAttribute("aria-live", isError ? "assertive" : "polite");
    if (pasteEl) {
      if (isError) {
        pasteEl.setAttribute("aria-invalid", "true");
        pasteEl.setAttribute("aria-describedby", "imp-file-status");
      } else {
        pasteEl.removeAttribute("aria-invalid");
        pasteEl.setAttribute("aria-describedby", "imp-file-status");
      }
    }
    announceImportStatus(safeMsg, isError);
  }

  function clearImportFileColumnsUi() {
    var box = el("imp-file-columns");
    if (box) {
      box.hidden = true;
      box.innerHTML = "";
    }
  }

  function getImportColumnPlan() {
    if (fileColumnDraft && Array.isArray(fileColumnDraft.plan)) {
      return cloneDeep(fileColumnDraft.plan);
    }
    if (importState.file && Array.isArray(importState.file.columnPlan)) {
      return cloneDeep(importState.file.columnPlan);
    }
    return [];
  }

  function updateColumnDraftAndInvalidate(columnName, mutator) {
    if (!fileColumnDraft || !Array.isArray(fileColumnDraft.plan)) return false;
    var item = fileColumnDraft.plan.find(function (p) { return p.column === columnName; });
    if (!item) return false;
    mutator(item);
    var targetsByKey = new Map();
    (item.compatibleTargets || []).forEach(function (t) { targetsByKey.set(t.key, t); });
    if (item.mode !== "unassigned") item.error = "";
    if (localIO && typeof localIO.describeColumnDisposition === "function") {
      item.explanation = localIO.describeColumnDisposition(item, targetsByKey);
    }
    fileColumnDraft.selectedColumns = fileColumnDraft.plan
      .filter(function (p) { return p.mode !== "ignore"; })
      .map(function (p) { return p.column; });
    fileReadSeq++;
    renderImportFileColumns(fileColumnDraft.headers, fileColumnDraft.selectedColumns, fileColumnDraft.plan);
    invalidateImportBatch("file", "columns_changed", { keepColumnsUi: true, keepColumnDraft: true });
    return true;
  }

  function setImportColumnDisposition(columnName, patch) {
    if (!patch || typeof patch !== "object") return false;
    return updateColumnDraftAndInvalidate(columnName, function (item) {
      if (typeof patch.mode === "string") {
        if (item.mode !== "ignore" && patch.mode === "ignore") item._prevMode = item.mode;
        item.mode = patch.mode;
      }
      if (patch.targetFieldKey !== undefined) item.targetFieldKey = String(patch.targetFieldKey || "").trim();
      if (patch.newFieldKey !== undefined) item.newFieldKey = String(patch.newFieldKey || "").trim();
      if (patch.newFieldLabel !== undefined) item.newFieldLabel = String(patch.newFieldLabel || "").trim();
      if (patch.newFieldType !== undefined) item.newFieldType = String(patch.newFieldType || "").trim();
      if (item.mode === "map" && !item.targetFieldKey && Array.isArray(item.compatibleTargets) && item.compatibleTargets.length) {
        item.targetFieldKey = item.compatibleTargets[0].key;
      }
    });
  }

  function renderImportFileColumns(headers, selectedColumns, columnPlan) {
    var box = el("imp-file-columns");
    if (!box) return;
    if (!Array.isArray(headers) || !headers.length) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    var isEn = appState.locale === "en";
    var plan = Array.isArray(columnPlan) && columnPlan.length
      ? columnPlan
      : (fileColumnDraft && Array.isArray(fileColumnDraft.plan) ? fileColumnDraft.plan : null);

    box.hidden = false;
    if (!plan) {
      var selectedSet = new Set(Array.isArray(selectedColumns) ? selectedColumns : headers);
      box.innerHTML =
        '<div class="imp-col-plan-head"><span>' +
          (isEn ? "CSV Columns:" : "导入列选择：") +
        '</span></div>' +
        '<div style="display:flex;flex-wrap:wrap;gap:6px;">' +
        headers.map(function (col) {
          var checked = selectedSet.has(col) ? " checked" : "";
          return (
            '<label class="imp-col-chip">' +
              '<input type="checkbox" data-imp-col="' + escapeHtml(col) + '"' + checked + ' />' +
              '<span>' + escapeHtml(col) + '</span>' +
            '</label>'
          );
        }).join("") + '</div>';
      box.querySelectorAll("input[data-imp-col]").forEach(function (cb) {
        cb.onchange = function () {
          var nextCols = [];
          box.querySelectorAll("input[data-imp-col]").forEach(function (item) {
            if (item.checked) nextCols.push(item.getAttribute("data-imp-col"));
          });
          fileColumnDraft = { headers: headers.slice(), targetLayerId: getImportTargetLayerId(), selectedColumns: nextCols, plan: null };
          fileReadSeq++;
          invalidateImportBatch("file", "columns_changed", { keepColumnsUi: true, keepColumnDraft: true });
        };
      });
      return;
    }

    var creatableTypes = [
      ["text", "文本"],
      ["number", "数字"],
      ["integer", "整数"],
      ["date", "日期"],
      ["boolean", "是非"],
      ["url", "网址"],
      ["email", "邮箱"]
    ];

    var headHtml =
      '<div class="imp-col-plan-head">' +
        '<span>' + (isEn ? "CSV Column Destinations (unhandled columns are never silently dropped)" : "逐列导入去向说明（未处理列不会静默舍弃；变更去向后需重新解析预览）") + '</span>' +
        '<span>' + plan.length + (isEn ? " cols" : " 列") + '</span>' +
      '</div>';

    var activeColFocus = null;
    var activeEl = document.activeElement;
    if (activeEl && isNodeInside(box, activeEl)) {
      if (activeEl.hasAttribute("data-imp-col")) activeColFocus = { attr: "data-imp-col", val: activeEl.getAttribute("data-imp-col") };
      else if (activeEl.hasAttribute("data-imp-col-mode")) activeColFocus = { attr: "data-imp-col-mode", val: activeEl.getAttribute("data-imp-col-mode") };
      else if (activeEl.hasAttribute("data-imp-col-target")) activeColFocus = { attr: "data-imp-col-target", val: activeEl.getAttribute("data-imp-col-target") };
      else if (activeEl.hasAttribute("data-imp-col-type")) activeColFocus = { attr: "data-imp-col-type", val: activeEl.getAttribute("data-imp-col-type") };
    }

    var rowsHtml = plan.map(function (item, idx) {
      var col = item.column;
      var descId = "imp-col-desc-" + idx;
      var activeChecked = item.mode !== "ignore" ? " checked" : "";
      var hasErr = Boolean(item.error || item.mode === "unassigned");
      var sampleHint = Array.isArray(item.samples) && item.samples.length
        ? (" · 示例：" + item.samples.slice(0, 2).join(" / "))
        : "";
      var modeOpts =
        (item.mode === "unassigned" ? '<option value="unassigned">未处理（必选去向）</option>' : '') +
        '<option value="create">新建字段</option>' +
        '<option value="map">映射同类型已有字段</option>' +
        '<option value="preserve_raw">保留原文</option>' +
        '<option value="ignore">明确忽略</option>';
      var extraCtrl = "";
      if (item.mode === "map") {
        var targets = Array.isArray(item.compatibleTargets) ? item.compatibleTargets : [];
        var targetOpts = targets.length
          ? '<option value="">请选择同类型字段…</option>' + targets.map(function (t) {
              return '<option value="' + escapeHtml(t.key) + '">' + escapeHtml(t.label + " (" + t.key + ")") + '</option>';
            }).join("")
          : '<option value="">无同类型已有字段</option>';
        extraCtrl = '<select class="imp-col-select" data-imp-col-target="' + escapeHtml(col) + '" aria-label="' + escapeHtml(isEn ? ("Target field for column " + col) : ("列「" + col + "」目标字段")) + '" aria-describedby="' + descId + '"' + (hasErr ? ' aria-invalid="true"' : '') + '>' + targetOpts + '</select>';
      } else if (item.mode === "create") {
        extraCtrl =
          '<select class="imp-col-select" data-imp-col-type="' + escapeHtml(col) + '" aria-label="' + escapeHtml(isEn ? ("New field type for column " + col) : ("列「" + col + "」新建字段类型")) + '" aria-describedby="' + descId + '">' +
            creatableTypes.map(function (pair) {
              return '<option value="' + pair[0] + '">' + pair[1] + '</option>';
            }).join("") +
          '</select>';
      }
      var descText = item.error ? ("⚠ " + item.error) : (item.explanation || "");
      return (
        '<div class="imp-col-row' + (hasErr ? ' has-error' : '') + '" data-imp-col-row="' + escapeHtml(col) + '" data-imp-col-mode-state="' + escapeHtml(item.mode) + '">' +
          '<input type="checkbox" data-imp-col="' + escapeHtml(col) + '" aria-label="' + escapeHtml(isEn ? ("Include column " + col) : ("包含列「" + col + "」")) + '" aria-describedby="' + descId + '"' + activeChecked + ' />' +
          '<div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' +
            '<strong>' + escapeHtml(col) + '</strong>' +
            '<span style="color:var(--ink-muted);font-size:10.5px;">' + escapeHtml(sampleHint) + '</span>' +
          '</div>' +
          '<div class="imp-col-controls">' +
            '<select class="imp-col-select" data-imp-col-mode="' + escapeHtml(col) + '" aria-label="' + escapeHtml(isEn ? ("Destination for column " + col) : ("列「" + col + "」导入去向")) + '" aria-describedby="' + descId + '"' + (hasErr ? ' aria-invalid="true"' : '') + '>' + modeOpts + '</select>' +
            extraCtrl +
          '</div>' +
          '<div id="' + descId + '" class="imp-col-desc' + (hasErr ? ' error' : '') + '" data-imp-col-desc="' + escapeHtml(col) + '"' + (hasErr ? ' role="alert"' : '') + '>' + escapeHtml(descText) + '</div>' +
        '</div>'
      );
    }).join("");

    box.innerHTML = headHtml + rowsHtml;

    // Bind values & handlers explicitly so both real browsers and DOM harnesses stay in sync
    plan.forEach(function (item) {
      var col = item.column;
      var cb = box.querySelector('input[data-imp-col="' + col.replace(/"/g, '\\"') + '"]');
      var modeSel = box.querySelector('select[data-imp-col-mode="' + col.replace(/"/g, '\\"') + '"]');
      var targetSel = box.querySelector('select[data-imp-col-target="' + col.replace(/"/g, '\\"') + '"]');
      var typeSel = box.querySelector('select[data-imp-col-type="' + col.replace(/"/g, '\\"') + '"]');
      if (modeSel) {
        modeSel.value = item.mode;
        modeSel.onchange = function () {
          var nextMode = modeSel.value;
          setImportColumnDisposition(col, { mode: nextMode });
        };
      }
      if (targetSel) {
        targetSel.value = item.targetFieldKey || "";
        targetSel.onchange = function () {
          setImportColumnDisposition(col, { mode: "map", targetFieldKey: targetSel.value });
        };
      }
      if (typeSel) {
        typeSel.value = item.newFieldType || "text";
        typeSel.onchange = function () {
          setImportColumnDisposition(col, { mode: "create", newFieldType: typeSel.value });
        };
      }
      if (cb) {
        cb.checked = item.mode !== "ignore";
        cb.onchange = function () {
          if (!cb.checked) {
            setImportColumnDisposition(col, { mode: "ignore" });
          } else {
            var restored = item._prevMode && item._prevMode !== "ignore"
              ? item._prevMode
              : (item.targetFieldKey ? "map" : "create");
            setImportColumnDisposition(col, { mode: restored });
          }
        };
      }
    });

    if (activeColFocus) {
      var escapedVal = String(activeColFocus.val || "").replace(/"/g, '\\"');
      var restoredCtrl = box.querySelector('[' + activeColFocus.attr + '="' + escapedVal + '"]') ||
        box.querySelector('[data-imp-col-mode="' + escapedVal + '"]');
      if (restoredCtrl && typeof restoredCtrl.focus === "function") restoredCtrl.focus();
    }
  }

  function syncLegacyPendingArrays(kind) {
    if (kind === "photos") pendingPhotoImport = importState.photos.items;
    else pendingFileImport = importState.file.items;
  }

  function describeInvalidReason(reason) {
    var isEn = appState.locale === "en";
    if (reason === "input_changed") return isEn ? "Input changed — re-parse to preview before confirming." : "原始输入已修改，旧预览批次已作废，请重新解析预览后再确认。";
    if (reason === "columns_changed") return isEn ? "Column selection changed — re-parse to refresh preview before confirming." : "CSV 列选择已变更，旧预览批次已作废，请重新点击「解析并预览」后再确认。";
    if (reason === "layer_changed") return isEn ? "Target layer changed — re-parse before confirming." : "目标图层已切换，旧预览批次已作废，请重新解析预览后再确认。";
    if (reason === "source_switched") return isEn ? "Import source switched — previous preview invalidated." : "导入源已切换，旧预览批次已作废。";
    if (reason === "parse_failed") return isEn ? "Parse failed — previous preview cleared." : "解析失败，旧预览批次已立即作废。";
    if (reason === "empty_input") return isEn ? "Input is empty — previous preview cleared." : "输入已清空，旧预览批次已立即作废。";
    if (reason === "workspace_reloaded") return isEn ? "Workspace reloaded — re-parse before confirming." : "资料库已刷新，旧预览批次已作废，请重新解析。";
    if (reason === "session_closed") return "";
    return isEn ? "Preview invalidated — please parse again." : "当前批次已失效，请重新解析后再确认。";
  }

  function invalidateImportBatch(kind, reason, opts) {
    opts = opts || {};
    var prev = importState[kind];
    var hadBatch = prev && (prev.items.length > 0 || prev.valid || prev.status === "receipt_unknown" || prev.status === "failed" || (kind === "file" && pendingPdfInspection));
    var next = createEmptyImportBatch(kind);
    next.status = reason && reason !== "clear" && reason !== "session_closed" ? "invalidated" : "empty";
    next.invalidReason = reason || "";
    importState[kind] = next;
    syncLegacyPendingArrays(kind);

    if (kind === "file") {
      if (!opts.keepPdfPanel) {
        pendingPdfInspection = null;
        renderPdfInspectionPanel(null);
      }
      if (!opts.keepColumnsUi) {
        if (!opts.keepColumnDraft) fileColumnDraft = null;
        clearImportFileColumnsUi();
      }
    }
    renderImportPreviewForKind(kind);
    var bannerText = opts.statusMessage !== undefined
      ? opts.statusMessage
      : (hadBatch && reason && reason !== "clear" && reason !== "session_closed" ? describeInvalidReason(reason) : "");
    setImportStatusBanner(kind, bannerText, opts.level || (reason === "parse_failed" ? "error" : "warn"));
  }

  function onImportTargetLayerChanged(reason) {
    syncImportTargetLayerSelect();
    fileReadSeq++;
    photoReadSeq++;
    var hadAnyBatch = importState.file.items.length > 0 || importState.photos.items.length > 0;
    invalidateImportBatch("file", reason || "layer_changed");
    invalidateImportBatch("photos", reason || "layer_changed");
    renderBackupExportNotice();
    lastOfflineReadinessReport = null;
    var modal = el("modal-import");
    if (modal && modal.classList.contains("open")) {
      refreshOfflineReadinessPanel();
      var targetLayer = getImportTargetLayer();
      var targetName = (targetLayer && targetLayer.displayName) || "";
      if (targetName) {
        var isEn = appState.locale === "en";
        var msg = isEn
          ? ("Import target layer set to \"" + targetName + "\"" + (hadAnyBatch ? ". Previous preview invalidated; re-parse before importing." : "."))
          : ("已切换导入目标图层为「" + targetName + "」" + (hadAnyBatch ? "，旧预览批次已作废，请重新解析预览。" : "。"));
        announceImportStatus(msg, false);
      }
    }
  }

  function onWorkspaceAppliedForImport() {
    syncImportTargetLayerSelect();
    renderBackupExportNotice();
    lastOfflineReadinessReport = null;
    if (el("modal-import")?.classList.contains("open")) {
      refreshOfflineReadinessPanel();
    }
    if (suppressImportInvalidationOnApply) return;
    fileReadSeq++;
    photoReadSeq++;
    backupReadSeq++;
    clearBackupRestoreDraft();
    invalidateImportBatch("file", "workspace_reloaded");
    invalidateImportBatch("photos", "workspace_reloaded");
  }

  function clearImportSourceInputs() {
    if (el("import-data-paste")) el("import-data-paste").value = "";
    if (el("import-data-file")) el("import-data-file").value = "";
    if (el("import-photo-input")) el("import-photo-input").value = "";
    if (el("import-folder-input")) el("import-folder-input").value = "";
    if (el("import-backup-file")) el("import-backup-file").value = "";
  }

  function setBackupStatusBanner(message, level) {
    var node = el("imp-backup-status");
    if (!node) return;
    var isError = level === "error";
    if (!message) {
      node.hidden = true;
      node.textContent = "";
      node.classList.remove("error");
      node.setAttribute("role", "status");
      node.setAttribute("aria-live", "polite");
      clearImportLiveRegions({ alert: true, polite: false });
      return;
    }
    var safeMsg = isError ? sanitizeImportErrorMessage(message) : String(message);
    node.hidden = false;
    node.textContent = safeMsg;
    node.classList.toggle("error", isError);
    node.setAttribute("role", isError ? "alert" : "status");
    node.setAttribute("aria-live", isError ? "assertive" : "polite");
    announceImportStatus(safeMsg, isError);
  }

  function clearBackupRestoreDraft(message, level) {
    backupRestoreDraft = null;
    var panel = el("imp-backup-restore-panel");
    var summary = el("imp-backup-restore-summary");
    var btn = el("btn-bak-restore-commit");
    if (panel) panel.hidden = true;
    if (summary) summary.textContent = "";
    if (btn) btn.disabled = true;
    if (el("import-backup-file")) el("import-backup-file").value = "";
    setBackupStatusBanner(message || "", level);
    syncBackupRestoreButtonA11y();
  }

  function closeCsvExportWarningModal(reason, opts) {
    var options = opts && typeof opts === "object" ? opts : {};
    csvWarnOpenSeq++;
    pendingCsvExportLayerId = null;
    var m = el("modal-csv-export-warn");
    var wasOpen = Boolean(m && m.classList.contains("open"));
    if (m) m.classList.remove("open");
    var popped = popManagedImportDialog(m);
    if (wasOpen && options.restoreFocus !== false) {
      var nextTop = importDialogStack.length ? importDialogStack[importDialogStack.length - 1] : null;
      restoreFocusAfterDialogClose(popped && popped.opener, nextTop);
    }
    return reason || "closed";
  }

  function closeImportModal(reason, opts) {
    var options = opts && typeof opts === "object" ? opts : {};
    var modal = el("modal-import");
    var wasOpen = Boolean(modal && modal.classList.contains("open"));
    // If the CSV warning sub-dialog is stacked above #modal-import, clear it silently first
    if (el("modal-csv-export-warn") && el("modal-csv-export-warn").classList.contains("open")) {
      closeCsvExportWarningModal("parent_closed", { restoreFocus: false });
    }
    importSessionId++;
    fileReadSeq++;
    photoReadSeq++;
    backupReadSeq++;
    offlineReadinessRenderSeq++;
    fileInputVersion++;
    photoInputVersion++;
    fileColumnDraft = null;
    clearBackupRestoreDraft();
    clearImportSourceInputs();
    invalidateImportBatch("file", "session_closed");
    invalidateImportBatch("photos", "session_closed");
    clearImportLiveRegions();
    if (modal) modal.classList.remove("open");
    var popped = popManagedImportDialog(modal);
    lastFocusedInImportDialog = null;
    if (wasOpen && options.restoreFocus !== false) {
      var nextTop = importDialogStack.length ? importDialogStack[importDialogStack.length - 1] : null;
      restoreFocusAfterDialogClose(popped && popped.opener, nextTop);
    }
    return reason || "closed";
  }

  function triggerDownloadFile(filename, content, mimeType) {
    var blob = new Blob([content], { type: mimeType || "application/octet-stream" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function inspectCsvExport(layerId, mediaOverride) {
    if (!localIO || typeof localIO.inspectCsvExportLimitations !== "function") return null;
    var targetLayer = layerId
      ? (appState.layers.find(function (l) { return l.layerId === layerId; }) || getActiveLayer())
      : getActiveLayer();
    var records = targetLayer && targetLayer.layerId ? recordsFor(targetLayer.layerId) : [];
    var mediaInfo = mediaOverride || { photosByEntry: localPhotos };
    var report = localIO.inspectCsvExportLimitations(targetLayer, records, mediaInfo);
    lastCsvExportNotice = report;
    return report;
  }

  async function inspectCsvExportAsync(layerId) {
    var originals = [];
    var photos = [];
    if (workspace && typeof workspace.originals === "function") {
      try { originals = await workspace.originals(); } catch (_) { originals = []; }
    }
    if (workspace && typeof workspace.photos === "function") {
      try { photos = await workspace.photos(); } catch (_) { photos = []; }
    }
    return inspectCsvExport(layerId, {
      photos: photos.length ? photos : Object.keys(localPhotos).map(function (eid) { return { entryId: eid }; }),
      originals: originals
    });
  }

  function renderBackupExportNotice() {
    var node = el("imp-csv-loss-notice");
    if (!node || !localIO) return;
    var report = inspectCsvExport(appState.activeLayerId);
    if (!report) {
      node.textContent = "";
      return;
    }
    node.textContent = "导出前说明：" + report.summary;
  }

  async function openCsvExportWarningModal(layerId, opts) {
    var m = el("modal-csv-export-warn");
    var opener = resolveDialogOpener(opts, m);
    var myOpenSeq = ++csvWarnOpenSeq;
    pendingCsvExportLayerId = layerId || appState.activeLayerId;
    var report = await inspectCsvExportAsync(pendingCsvExportLayerId);
    if (myOpenSeq !== csvWarnOpenSeq) return report;
    syncImportA11yLocale();
    var sumEl = el("csv-warn-summary");
    var listEl = el("csv-warn-list");
    if (sumEl && report) sumEl.textContent = report.summary;
    if (listEl && report) {
      listEl.innerHTML = (report.limitations || []).map(function (item) {
        return '<li><strong>' + escapeHtml(item.label) + '</strong>：' + escapeHtml(item.detail) + '</li>';
      }).join("");
    }
    if (m) {
      m.classList.add("open");
      pushManagedImportDialog({
        element: m,
        id: "modal-csv-export-warn",
        opener: opener,
        preferredFocusSelector: "#btn-csv-warn-cancel",
        onClose: function (reason) { closeCsvExportWarningModal(reason); }
      });
      focusInitialInDialog(m, "#btn-csv-warn-cancel");
    }
    return report;
  }

  function exportActiveLayer(format, opts) {
    if (!localIO) return showToast("本地导入导出模块未加载");
    var options = opts && typeof opts === "object" ? opts : {};
    var layer = options.layerId
      ? (appState.layers.find(function (l) { return l.layerId === options.layerId; }) || getActiveLayer())
      : getActiveLayer();
    var records = layer && layer.layerId ? recordsFor(layer.layerId) : [];
    var safeName = String((layer && layer.displayName) || "starmap-layer").replace(/[\\/:*?"<>|]/g, "_");
    if (format === "csv") {
      inspectCsvExport(layer && layer.layerId);
      if (options.requireConfirm && !options.confirmed) {
        openCsvExportWarningModal(layer && layer.layerId);
        return null;
      }
      var csv = localIO.exportLayerToCsv(layer, records, formatTagLabel, {
        readableFields: getReadableFieldsForLayer(layer && layer.layerId)
      });
      triggerDownloadFile(safeName + ".csv", csv, "text/csv;charset=utf-8");
      showToast(appState.locale === "en" ? ("Exported " + records.length + " rows to CSV") : ("已导出 " + records.length + " 条记录到 CSV"));
      return csv;
    }
    if (format === "geojson") {
      var gj = localIO.exportLayerToGeoJson(layer, records, {
        readableFields: getReadableFieldsForLayer(layer && layer.layerId)
      });
      triggerDownloadFile(safeName + ".geojson", gj, "application/geo+json;charset=utf-8");
      showToast(appState.locale === "en" ? ("Exported " + records.length + " features to GeoJSON") : ("已导出 " + records.length + " 条记录到 GeoJSON"));
      return gj;
    }
    return exportFullBackup();
  }

  function uint8ToBase64(bytes) {
    var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    var binary = "";
    for (var i = 0; i < u8.length; i += 8192) {
      binary += String.fromCharCode.apply(null, u8.subarray(i, Math.min(u8.length, i + 8192)));
    }
    return btoa(binary);
  }

  function base64ToUint8(b64) {
    var binary = atob(String(b64 || ""));
    var out = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  }

  async function readOriginalBytesForBackup(orig) {
    if (!orig) return null;
    var blob = orig.blob;
    if (blob && typeof blob.arrayBuffer === "function") {
      return new Uint8Array(await blob.arrayBuffer());
    }
    if (blob && blob._bytes instanceof Uint8Array) {
      return new Uint8Array(blob._bytes);
    }
    if (typeof orig.dataBase64 === "string" && orig.dataBase64) {
      return base64ToUint8(orig.dataBase64);
    }
    return null;
  }

  async function exportFullBackup() {
    if (!localIO) return null;
    var accessibleLayers = appState.layers.filter(function (l) { return isLayerAccessible(l.layerId); });
    var mapByLayer = Object.create(null);
    accessibleLayers.forEach(function (l) { mapByLayer[l.layerId] = recordsFor(l.layerId); });
    var photos = [];
    var rawOriginals = [];
    if (workspace && typeof workspace.photos === "function") {
      try { photos = await workspace.photos(); } catch (_) { photos = []; }
    }
    if (!photos.length) {
      Object.keys(localPhotos).forEach(function (eid) {
        if (localPhotos[eid]) photos.push({ entryId: eid, dataUrl: localPhotos[eid] });
      });
    }
    if (workspace && typeof workspace.originals === "function") {
      try { rawOriginals = await workspace.originals(); } catch (_) { rawOriginals = []; }
    }
    var serializedOriginals = [];
    for (var i = 0; i < rawOriginals.length; i++) {
      var orig = rawOriginals[i];
      var bytes = await readOriginalBytesForBackup(orig);
      if (!bytes || !bytes.byteLength) continue;
      var digest = orig.sha256 || await computeSha256Hex(bytes);
      serializedOriginals.push({
        mediaId: orig.mediaId,
        entryId: orig.entryId,
        name: orig.name || "attachment.bin",
        type: orig.type || (orig.blob && orig.blob.type) || "application/octet-stream",
        size: bytes.byteLength,
        sha256: digest,
        dataBase64: uint8ToBase64(bytes)
      });
    }
    var json = localIO.exportWorkspaceBackupJson(accessibleLayers, mapByLayer, {
      photos: photos,
      originals: serializedOriginals
    });
    var stamp = new Date().toISOString().slice(0, 10);
    triggerDownloadFile("StarMap-Backup-" + stamp + ".starmap.json", json, "application/json;charset=utf-8");
    showToast(appState.locale === "en"
      ? ("Full local backup exported (" + accessibleLayers.length + " layers, " + photos.length + " covers, " + serializedOriginals.length + " originals)")
      : ("已导出完整备份（" + accessibleLayers.length + " 个图层 · " + photos.length + " 张封面 · " + serializedOriginals.length + " 个原始附件）"));
    return json;
  }

  function stageBackupRestoreFromText(text, filename, ctx) {
    if (!localIO || typeof localIO.parseWorkspaceBackupJson !== "function") return { ok: false, error: "备份解析器不可用" };
    var mySession = ctx ? ctx.sessionId : importSessionId;
    var mySeq = ctx ? ctx.readSeq : (++backupReadSeq);
    var wsRef = ctx ? ctx.workspaceRef : workspace;
    var parsed = localIO.parseWorkspaceBackupJson(text);
    if (!parsed.ok) {
      var safeBakErr = sanitizeImportErrorMessage(parsed.error || "无效的备份文件");
      clearBackupRestoreDraft(safeBakErr, "error");
      showToast(safeBakErr);
      return parsed;
    }
    backupRestoreDraft = {
      status: "ready",
      sessionId: mySession,
      readSeq: mySeq,
      workspaceRef: wsRef,
      parsed: parsed,
      rawDigest: hashStringPair(String(text || ""))
    };
    var panel = el("imp-backup-restore-panel");
    var summary = el("imp-backup-restore-summary");
    var btn = el("btn-bak-restore-commit");
    if (panel) panel.hidden = false;
    if (summary) {
      var s = parsed.summary;
      summary.textContent =
        "备份已校验（" + (filename || parsed.backupFormat) + "）：" +
        "图层 " + s.layerCount + " 个 · 记录 " + s.entryCount + " 条 · " +
        "关联关系 " + s.relationCount + " 条 · 封面附件 " + s.photoCount + " 张 · 原始附件 " + s.originalCount + " 个" +
        (s.attachmentFieldItemCount ? (" · 附件字段项 " + s.attachmentFieldItemCount + " 条") : "") +
        "。恢复将保留图层结构、关系引用与附件原件，不保留备份源文件。";
    }
    if (btn) btn.disabled = failed;
    setBackupStatusBanner("");
    syncBackupRestoreButtonA11y();
    if (summary && summary.textContent) announceImportStatus(summary.textContent, false);
    return parsed;
  }

  async function handleBackupRestoreFile(file) {
    if (!file) return null;
    var mySession = importSessionId;
    var mySeq = ++backupReadSeq;
    var wsRef = workspace;
    clearBackupRestoreDraft();
    var txt;
    try {
      txt = await file.text();
    } catch (err) {
      if (mySession !== importSessionId || mySeq !== backupReadSeq || wsRef !== workspace) return { ok: false, stale: true };
      clearBackupRestoreDraft((err && err.message) || "备份文件读取失败", "error");
      return { ok: false, error: err && err.message };
    }
    if (mySession !== importSessionId || mySeq !== backupReadSeq || wsRef !== workspace) {
      return { ok: false, stale: true };
    }
    if (el("import-backup-file")) el("import-backup-file").value = "";
    return stageBackupRestoreFromText(txt, file.name || "backup.starmap.json", {
      sessionId: mySession,
      readSeq: mySeq,
      workspaceRef: wsRef
    });
  }

  async function restoreParsedBackup(parsed) {
    if (!parsed || !parsed.ok || !workspace || failed) return { ok: false, error: "无法执行恢复" };
    var layersToSave = parsed.layers.map(function (l) { return model.layer(l); });
    var entriesToSave = parsed.entries.map(function (e) {
      var vals = e.values ? cloneDeep(e.values) : {};
      delete vals._sourceFile;
      delete vals._rawCsv;
      return {
        entryId: e.entryId,
        layerId: e.layerId,
        entityId: e.entityId ?? null,
        revision: Number(e.revision) || 1,
        values: vals
      };
    });
    await workspace.save(layersToSave, entriesToSave);

    var photosByEntry = new Map();
    for (var p = 0; p < (parsed.attachments.photos || []).length; p++) {
      var ph = parsed.attachments.photos[p];
      photosByEntry.set(ph.entryId, ph);
    }
    var originalsByEntry = new Map();
    for (var o = 0; o < (parsed.attachments.originals || []).length; o++) {
      var og = parsed.attachments.originals[o];
      if (!originalsByEntry.has(og.entryId)) originalsByEntry.set(og.entryId, []);
      originalsByEntry.get(og.entryId).push(og);
    }

    var photosRestored = 0;
    var originalsRestored = 0;
    var restoredExpectedOriginals = [];
    var entryIdsWithMedia = new Set([...photosByEntry.keys(), ...originalsByEntry.keys()]);
    for (const eid of entryIdsWithMedia) {
      if (!workspace.rows.entries.has(eid)) continue;
      var wsEntry = workspace.rows.entries.get(eid);
      var photoObj = photosByEntry.get(eid) || null;
      var origList = originalsByEntry.get(eid) || [];
      if (photoObj && !origList.length) {
        await workspace.saveMedia(eid, { dataUrl: photoObj.dataUrl, width: photoObj.width, height: photoObj.height }, null);
        photosRestored++;
      } else {
        for (var j = 0; j < origList.length; j++) {
          var item = origList[j];
          var bytes = base64ToUint8(item.dataBase64);
          var actualSha = await computeSha256Hex(bytes);
          if (item.sha256 && actualSha !== item.sha256) {
            throw new Error("附件原件校验摘要不匹配：" + (item.name || item.mediaId));
          }
          var blob = new Blob([bytes], { type: item.type || "application/octet-stream" });
          var phPayload = (j === 0 && photoObj) ? { dataUrl: photoObj.dataUrl, width: photoObj.width, height: photoObj.height } : null;
          await workspace.saveMedia(eid, phPayload, {
            mediaId: item.mediaId,
            name: item.name || "attachment.bin",
            type: item.type || "application/octet-stream",
            size: bytes.byteLength,
            sha256: actualSha,
            blob: blob
          });
          if (phPayload) photosRestored++;
          originalsRestored++;
          restoredExpectedOriginals.push({
            mediaId: item.mediaId,
            entryId: eid,
            layerId: wsEntry ? wsEntry.layerId : "",
            title: (wsEntry && wsEntry.values && wsEntry.values.f_title) || "",
            fileName: item.name || "attachment.bin",
            fileSize: bytes.byteLength,
            fileType: item.type || "application/octet-stream",
            expectedSha256: actualSha
          });
        }
      }
    }
    if (restoredExpectedOriginals.length) {
      await upsertExpectedOriginals(restoredExpectedOriginals, workspace);
    }

    await loadPhotos(false);
    layerViewStates.clear();
    cameraOwnerLayerId = null;
    pendingCameraRestoreLayerId = null;
    appState.hasAutoFitted = false;
    var preferredLayerId = layersToSave[0] ? layersToSave[0].layerId : appState.activeLayerId;
    suppressImportInvalidationOnApply = true;
    try {
      applyWorkspace();
      if (preferredLayerId && appState.layers.some(function (l) { return l.layerId === preferredLayerId; })) {
        appState.activeLayerId = preferredLayerId;
        resetScope(true);
        renderAll();
      }
    } finally {
      suppressImportInvalidationOnApply = false;
    }
    window.dispatchEvent(new CustomEvent("starmap:local-commit"));
    return {
      ok: true,
      layersRestored: layersToSave.length,
      entriesRestored: entriesToSave.length,
      relationsRestored: (parsed.relations || []).length,
      photosRestored: photosRestored,
      originalsRestored: originalsRestored
    };
  }

  async function commitBackupRestore() {
    if (!backupRestoreDraft || backupRestoreDraft.status !== "ready" ||
        backupRestoreDraft.sessionId !== importSessionId ||
        backupRestoreDraft.readSeq !== backupReadSeq ||
        backupRestoreDraft.workspaceRef !== workspace) {
      clearBackupRestoreDraft("备份预览已失效，请重新选择备份文件", "error");
      return { ok: false, error: "backup_draft_invalid" };
    }
    var parsed = backupRestoreDraft.parsed;
    backupRestoreDraft.status = "committing";
    if (el("btn-bak-restore-commit")) el("btn-bak-restore-commit").disabled = true;
    syncBackupRestoreButtonA11y();
    try {
      var report = await restoreParsedBackup(parsed);
      closeImportModal("committed");
      showToast(
        "已无损恢复备份：" + report.layersRestored + " 个图层 · " +
        report.entriesRestored + " 条记录 · " + report.relationsRestored + " 条关系 · " +
        report.photosRestored + " 张封面 · " + report.originalsRestored + " 个附件原件"
      );
      if (appState.view === "map") fitGlobeToPlaced(true);
      return report;
    } catch (err) {
      clearBackupRestoreDraft("备份恢复失败：" + ((err && err.message) || err), "error");
      showToast("备份恢复失败：" + ((err && err.message) || err));
      return { ok: false, error: (err && err.message) || String(err) };
    }
  }

  async function restoreFullBackupJson(jsonText, filename) {
    var staged = stageBackupRestoreFromText(jsonText, filename || "backup.starmap.json");
    if (!staged.ok) return staged;
    return commitBackupRestore();
  }

  function openImportModal(tab, opts) {
    var modal = el("modal-import");
    var wasOpen = Boolean(modal && modal.classList.contains("open"));
    var opener = wasOpen ? null : resolveDialogOpener(opts, modal);
    if (!wasOpen) {
      importSessionId++;
      fileReadSeq++;
      photoReadSeq++;
      backupReadSeq++;
      fileInputVersion++;
      photoInputVersion++;
      fileColumnDraft = null;
      clearBackupRestoreDraft();
      clearImportSourceInputs();
      invalidateImportBatch("file", "clear");
      invalidateImportBatch("photos", "clear");
      clearImportLiveRegions();
    }
    syncImportA11yLocale();
    syncImportTargetLayerSelect();
    setImportTab(tab || "photos");
    renderPhotoRecoveryPanel();
    renderBackupExportNotice();
    syncBackupRestoreButtonA11y();
    if (modal) {
      modal.classList.add("open");
      if (!wasOpen) {
        pushManagedImportDialog({
          element: modal,
          id: "modal-import",
          opener: opener,
          preferredFocusSelector: "#import-tabs [data-imp-tab].active",
          onClose: function (reason) { closeImportModal(reason); }
        });
      }
      focusInitialInDialog(modal, "#import-tabs [data-imp-tab].active");
    }
  }

  function setImportTab(tabKey) {
    var k = ["photos", "file", "backup"].includes(tabKey) ? tabKey : "photos";
    var prevBtn = document.querySelector("#import-tabs [data-imp-tab].active");
    var prevKey = prevBtn ? prevBtn.getAttribute("data-imp-tab") : null;
    if (prevKey && prevKey !== k) {
      clearImportLiveRegions();
      if (prevKey === "file" && importState.file.status !== "empty") {
        fileReadSeq++;
        invalidateImportBatch("file", "source_switched");
      } else if (prevKey === "photos" && importState.photos.status !== "empty") {
        photoReadSeq++;
        invalidateImportBatch("photos", "source_switched");
      } else if (prevKey === "backup" && backupRestoreDraft) {
        backupReadSeq++;
        clearBackupRestoreDraft();
      }
    }
    document.querySelectorAll("#import-tabs [data-imp-tab]").forEach(function (b) {
      var isActive = b.getAttribute("data-imp-tab") === k;
      b.classList.toggle("active", isActive);
      b.setAttribute("aria-selected", isActive ? "true" : "false");
    });
    ["photos", "file", "backup"].forEach(function (pane) {
      var node = el("imp-pane-" + pane);
      if (node) {
        var isPaneActive = pane === k;
        node.classList.toggle("active", isPaneActive);
        node.hidden = !isPaneActive;
      }
    });
    var targetBar = el("imp-target-bar");
    if (targetBar) targetBar.hidden = k === "backup";
    if (k === "backup") {
      renderBackupExportNotice();
      syncBackupRestoreButtonA11y();
      refreshOfflineReadinessPanel();
    } else {
      renderImportPreviewForKind(k);
    }
  }

  function normalizeImportCompareTitle(raw) {
    return String(raw || "").trim().toLowerCase().replace(/[\s·\-_,，。()（）]/g, "");
  }

  function formatCoordBucketKey(lat, lon) {
    if (typeof lat !== "number" || typeof lon !== "number" || isNaN(lat) || isNaN(lon)) return "";
    return lat.toFixed(4) + "," + lon.toFixed(4);
  }

  function annotateImportReviewFlags(items, targetLayerId) {
    if (!Array.isArray(items) || !items.length) return;
    var existingRecs = targetLayerId ? recordsFor(targetLayerId) : [];
    var existingByTitle = Object.create(null);
    var existingByCoord = Object.create(null);
    for (var e = 0; e < existingRecs.length; e++) {
      var rec = existingRecs[e];
      var et = normalizeImportCompareTitle(rec && rec.title);
      if (et && !existingByTitle[et]) existingByTitle[et] = rec.title || et;
      var ec = formatCoordBucketKey(rec && rec.lat, rec && rec.lon);
      if (ec && !existingByCoord[ec]) existingByCoord[ec] = rec.title || ec;
    }

    var batchTitleRows = Object.create(null);
    var batchCoordRows = Object.create(null);
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var rowNum = (typeof it.rowIndex === "number" ? it.rowIndex : i) + 1;
      var tKey = normalizeImportCompareTitle(it.title);
      if (tKey) {
        if (!batchTitleRows[tKey]) batchTitleRows[tKey] = [];
        batchTitleRows[tKey].push(rowNum);
      }
      var cKey = formatCoordBucketKey(it.lat, it.lon);
      if (cKey) {
        if (!batchCoordRows[cKey]) batchCoordRows[cKey] = [];
        batchCoordRows[cKey].push(rowNum);
      }
    }

    var isEn = appState.locale === "en";
    for (var j = 0; j < items.length; j++) {
      var item = items[j];
      var myRow = (typeof item.rowIndex === "number" ? item.rowIndex : j) + 1;
      var reasons = [];
      var basisCodes = [];
      var tKey2 = normalizeImportCompareTitle(item.title);
      var cKey2 = formatCoordBucketKey(item.lat, item.lon);

      if (tKey2 && existingByTitle[tKey2]) {
        basisCodes.push("existing_same_title");
        reasons.push(isEn
          ? "Same title as existing record in target layer (title match; kept separate)"
          : "与目标层已有记录重名（判断依据：标题一致；保留独立记录不自动合并）");
      }
      if (cKey2 && existingByCoord[cKey2]) {
        basisCodes.push("existing_same_coord");
        reasons.push(isEn
          ? ("Same coordinates as existing record \"" + existingByCoord[cKey2] + "\" (coord match; kept separate)")
          : ("与目标层已有记录「" + existingByCoord[cKey2] + "」同址（判断依据：坐标重合；同址不同记录不自动合并或剔除）"));
      }
      if (tKey2 && batchTitleRows[tKey2] && batchTitleRows[tKey2].length > 1) {
        var othersT = batchTitleRows[tKey2].filter(function (n) { return n !== myRow; });
        basisCodes.push("batch_same_title");
        reasons.push(isEn
          ? ("Duplicate title in batch with #" + othersT.slice(0, 3).join(", #") + " (title match; kept separate)")
          : ("批内与第 #" + othersT.slice(0, 3).join("、#") + " 行重名（判断依据：标题一致；保留不自动合并）"));
      }
      if (cKey2 && batchCoordRows[cKey2] && batchCoordRows[cKey2].length > 1) {
        var othersC = batchCoordRows[cKey2].filter(function (n) { return n !== myRow; });
        basisCodes.push("batch_same_coord");
        reasons.push(isEn
          ? ("Same coordinates in batch as #" + othersC.slice(0, 3).join(", #") + " (coord match; kept separate)")
          : ("批内与第 #" + othersC.slice(0, 3).join("、#") + " 行同址（判断依据：坐标重合；同址不同记录不自动合并或剔除）"));
      }
      item.reviewReasons = reasons;
      item.reviewBasisCodes = basisCodes;
      item.needsReview = reasons.length > 0;
    }
  }

  function computeBatchSelectionStats(items) {
    var total = items.length;
    var selected = 0;
    var withGps = 0;
    var selectedWithGps = 0;
    var reviewCount = 0;
    var selectedReviewCount = 0;
    var sameCoordCount = 0;
    var sameTitleCount = 0;
    for (var i = 0; i < total; i++) {
      var it = items[i];
      var placed = typeof it.lat === "number" && typeof it.lon === "number";
      var hasReview = Boolean(it.needsReview || (Array.isArray(it.reviewReasons) && it.reviewReasons.length > 0));
      var codes = Array.isArray(it.reviewBasisCodes) ? it.reviewBasisCodes : [];
      if (placed) withGps++;
      if (hasReview) reviewCount++;
      if (codes.indexOf("batch_same_coord") >= 0 || codes.indexOf("existing_same_coord") >= 0) sameCoordCount++;
      if (codes.indexOf("batch_same_title") >= 0 || codes.indexOf("existing_same_title") >= 0) sameTitleCount++;
      if (it.selected !== false) {
        selected++;
        if (placed) selectedWithGps++;
        if (hasReview) selectedReviewCount++;
      }
    }
    return {
      total: total,
      selected: selected,
      unselected: total - selected,
      withGps: withGps,
      unplaced: total - withGps,
      selectedWithGps: selectedWithGps,
      selectedUnplaced: selected - selectedWithGps,
      reviewCount: reviewCount,
      selectedReviewCount: selectedReviewCount,
      sameCoordCount: sameCoordCount,
      sameTitleCount: sameTitleCount
    };
  }

  function describeImportCommitReason(kind, batch, stats) {
    var isEn = appState.locale === "en";
    if (failed) {
      return isEn
        ? "Local storage writes are locked. Reopen the library to verify before importing."
        : "本机存储写入已锁定，暂无法确认导入，请重新打开资料库核对。";
    }
    if (importCommitInFlight || (batch && batch.status === "committing")) {
      return isEn
        ? "Saving this import batch; please wait."
        : "正在保存当前导入批次，请稍候。";
    }
    if (batch && batch.status === "receipt_unknown") {
      return isEn
        ? "Storage receipt unconfirmed. Activate Verify Receipt to check disk rows read-only without duplicating records."
        : "上次写入回执不明，点击「核对写入状态」将先只读检查已落盘记录，避免重复写入。";
    }
    if (batch && batch.status === "failed") {
      return isEn
        ? "Previous write failed. Activate Retry Import to reuse the same batch IDs without duplicating records."
        : "上次保存未成功，可点击「重试导入」沿用原批次 ID 安全重试，不会重复入库。";
    }
    if (!batch || !batch.items || !batch.items.length) {
      if (batch && batch.status === "invalidated" && batch.invalidReason) {
        return describeInvalidReason(batch.invalidReason);
      }
      if (kind === "photos") {
        return isEn
          ? "No photos parsed yet. Choose photos or a photo folder to enable import."
          : "尚未选择并解析照片，请先选择照片或文件夹后再确认导入。";
      }
      return isEn
        ? "No parsed preview ready. Choose a file or paste text and click Parse & Preview first."
        : "尚未解析可导入记录，请先选择文件或粘贴文本并点击「解析并预览」。";
    }
    if (stats.selected === 0) {
      return isEn
        ? "0 items selected. Check at least one record to enable import."
        : "当前已选 0 条记录，请至少勾选 1 条后再确认导入。";
    }
    return "";
  }

  function renderImportPreviewForKind(kind) {
    var batch = importState[kind];
    var isPhoto = kind === "photos";
    var sumEl = el(isPhoto ? "imp-photo-summary" : "imp-file-summary");
    var ctrlEl = el(isPhoto ? "imp-photo-controls" : "imp-file-controls");
    var listEl = el(isPhoto ? "imp-photo-preview" : "imp-file-preview");
    var btn = el(isPhoto ? "btn-imp-photos-commit" : "btn-imp-file-commit");
    var prevBtn = el(isPhoto ? "btn-imp-photo-prev" : "btn-imp-file-prev");
    var nextBtn = el(isPhoto ? "btn-imp-photo-next" : "btn-imp-file-next");
    var pageInfoEl = el(isPhoto ? "imp-photo-page-info" : "imp-file-page-info");
    var reasonEl = el(isPhoto ? "imp-photos-commit-reason" : "imp-file-commit-reason");
    var statusId = isPhoto ? "imp-photo-status" : "imp-file-status";
    var statusEl = el(statusId);
    var reasonId = isPhoto ? "imp-photos-commit-reason" : "imp-file-commit-reason";
    var summaryId = isPhoto ? "imp-photo-summary" : "imp-file-summary";
    if (!listEl || !btn) return;

    var items = batch && Array.isArray(batch.items) ? batch.items : [];
    var isEn = appState.locale === "en";
    var stats = computeBatchSelectionStats(items);
    var targetLayer = getImportTargetLayer(batch.targetLayerId || getImportTargetLayerId());
    var targetName = (targetLayer && targetLayer.displayName) || "";

    var activeRowIdx = null;
    var activeElBefore = document.activeElement;
    if (activeElBefore && isNodeInside(listEl, activeElBefore) && activeElBefore.hasAttribute("data-imp-idx")) {
      activeRowIdx = activeElBefore.getAttribute("data-imp-idx");
    }

    if (!items.length) {
      if (sumEl) { sumEl.hidden = true; sumEl.textContent = ""; }
      if (ctrlEl) ctrlEl.hidden = true;
      listEl.innerHTML = "";
      if (prevBtn) { prevBtn.disabled = true; prevBtn.title = ""; }
      if (nextBtn) { nextBtn.disabled = true; nextBtn.title = ""; }
      if (pageInfoEl) pageInfoEl.textContent = "";
      btn.disabled = true;
      btn.textContent = tr("impCommitBtn", isEn ? "Import into Active Layer" : "确认导入到当前图层");
      var emptyReason = describeImportCommitReason(kind, batch, stats);
      if (reasonEl) {
        reasonEl.hidden = !emptyReason;
        reasonEl.textContent = emptyReason;
      }
      var emptyDescIds = [];
      if (emptyReason && reasonEl) emptyDescIds.push(reasonId);
      if (statusEl && !statusEl.hidden && statusEl.textContent) emptyDescIds.push(statusId);
      if (emptyDescIds.length) btn.setAttribute("aria-describedby", emptyDescIds.join(" "));
      else btn.removeAttribute("aria-describedby");
      btn.title = emptyReason || "";
      return;
    }

    var pageSize = Math.max(1, batch.pageSize || IMPORT_PREVIEW_PAGE_SIZE);
    var totalPages = Math.max(1, Math.ceil(items.length / pageSize));
    if (batch.page < 0) batch.page = 0;
    if (batch.page >= totalPages) batch.page = totalPages - 1;
    var start = batch.page * pageSize;
    var end = Math.min(items.length, start + pageSize);

    if (sumEl) {
      sumEl.hidden = false;
      var baseSummary = batch.summaryOverride || (isEn
        ? ("Parsed " + stats.total + " items · " + stats.withGps + " placed")
        : ("共解析 " + stats.total + " 条记录 · 含精确坐标 " + stats.withGps + " 条"));
      var basisParts = [];
      if (stats.sameTitleCount > 0) basisParts.push(isEn ? "title match" : "重名");
      if (stats.sameCoordCount > 0) basisParts.push(isEn ? "coordinate overlap" : "坐标重合");
      var basisNote = basisParts.length
        ? (isEn
          ? (" (" + basisParts.join(" / ") + "; same-address distinct records are NOT auto-merged or dropped)")
          : ("（依据：" + basisParts.join(" / ") + "；同址不同记录不自动合并或剔除）"))
        : "";
      var selSummary = isEn
        ? (" · Selected " + stats.selected + "/" + stats.total +
           " · Unplaced: " + stats.unplaced + " total / " + stats.selectedUnplaced + " selected" +
           " · Conflicts/Review: " + stats.reviewCount + " total / " + stats.selectedReviewCount + " selected" + basisNote +
           (targetName ? (" · Target: " + targetName) : ""))
        : (" · 已选 " + stats.selected + "/" + stats.total + " 条（未选 " + stats.unselected + " 条）" +
           " · 待定位：全批 " + stats.unplaced + " 条 / 已选 " + stats.selectedUnplaced + " 条" +
           " · 冲突/需检查：全批 " + stats.reviewCount + " 条 / 已选 " + stats.selectedReviewCount + " 条" + basisNote +
           (targetName ? (" · 目标层：" + targetName) : ""));
      sumEl.textContent = baseSummary + selSummary;
    }

    if (ctrlEl) ctrlEl.hidden = false;
    var atFirstPage = batch.page <= 0;
    var atLastPage = batch.page >= totalPages - 1;
    if (prevBtn) {
      prevBtn.disabled = atFirstPage;
      prevBtn.title = atFirstPage ? (isEn ? "Already on first page" : "当前已是第 1 页") : "";
    }
    if (nextBtn) {
      nextBtn.disabled = atLastPage;
      nextBtn.title = atLastPage ? (isEn ? "Already on last page" : "当前已是最后一页") : "";
    }
    if (pageInfoEl) {
      pageInfoEl.textContent = isEn
        ? ("Page " + (batch.page + 1) + "/" + totalPages + " (" + (start + 1) + "–" + end + " of " + items.length + ")")
        : ("第 " + (batch.page + 1) + " / " + totalPages + " 页（第 " + (start + 1) + "–" + end + " / 共 " + items.length + " 条）");
    }

    var slice = items.slice(start, end);
    listEl.innerHTML = slice.map(function (it, localIdx) {
      var globalIdx = start + localIdx;
      var coordStr = (typeof it.lat === "number" && typeof it.lon === "number")
        ? (it.lat.toFixed(4) + ", " + it.lon.toFixed(4))
        : tr("stUnplaced", "待定位");
      var metaBadge = it.camera
        || (typeof it.elevation === "number" ? (it.elevation + "m") : "")
        || (it.extraValues && it.extraValues.f_route_points ? (it.extraValues.f_route_points + (isEn ? " pts" : " 轨迹点")) : "");
      var reviewBadge = (it.needsReview && Array.isArray(it.reviewReasons) && it.reviewReasons.length)
        ? ('<span class="imp-review-badge" title="' + escapeHtml(it.reviewReasons.join("；")) + '">' +
            escapeHtml(isEn ? "Review" : "需核对") + '</span>')
        : "";
      var rowAriaLabel = (isEn ? ("Select item #" + (globalIdx + 1) + ": ") : ("选择第 #" + (globalIdx + 1) + " 条：")) +
        (it.title || "") + "，" + coordStr +
        (it.needsReview && Array.isArray(it.reviewReasons) && it.reviewReasons.length ? ("；" + it.reviewReasons[0]) : "");
      return (
        '<div class="imp-preview-row" data-imp-row="' + globalIdx + '"' + (it.needsReview ? ' data-imp-review="1"' : '') + '>' +
          '<input type="checkbox" data-imp-idx="' + globalIdx + '" aria-label="' + escapeHtml(rowAriaLabel) + '" ' + (it.selected !== false ? "checked" : "") + ' />' +
          '<span class="imp-row-num">#' + (globalIdx + 1) + '</span>' +
          '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><strong>' + escapeHtml(it.title) + '</strong>' +
            (metaBadge ? (' <span style="color:var(--ink-muted);font-size:11px;">' + escapeHtml(metaBadge) + '</span>') : '') +
            reviewBadge + '</span>' +
          '<span class="mono" style="font-size:11px;color:var(--accent-sky);">' + escapeHtml(coordStr) + '</span>' +
          '<span style="font-size:11px;color:var(--ink-muted);">' + escapeHtml(it.date || (it.year ? String(it.year) : "—")) + '</span>' +
        '</div>'
      );
    }).join("");

    listEl.querySelectorAll("[data-imp-idx]").forEach(function (cb) {
      cb.onchange = function () {
        var i = Number(cb.getAttribute("data-imp-idx"));
        if (!Number.isInteger(i) || !items[i]) return;
        items[i].selected = Boolean(cb.checked);
        batch.selectionVersion++;
        if (batch.status === "receipt_unknown") {
          invalidateImportBatch(kind, "input_changed");
          return;
        }
        batch.preparedRecords = null;
        batch.commitKey = null;
        renderImportPreviewForKind(kind);
        var nextSum = el(summaryId);
        if (nextSum && nextSum.textContent) announceImportStatus(nextSum.textContent, false);
      };
    });

    if (activeRowIdx !== null) {
      var restoredCb = listEl.querySelector('input[data-imp-idx="' + activeRowIdx + '"]');
      if (restoredCb && typeof restoredCb.focus === "function") restoredCb.focus();
    }

    var canCommit = !failed && !importCommitInFlight && stats.selected > 0 &&
      (batch.status === "ready" || batch.status === "receipt_unknown" || batch.status === "failed");
    btn.disabled = !canCommit;
    if (batch.status === "committing") {
      btn.textContent = isEn ? "Saving…" : "正在保存…";
    } else if (batch.status === "receipt_unknown") {
      btn.textContent = isEn ? ("Verify Receipt (" + stats.selected + ")") : ("核对写入状态 (" + stats.selected + ")");
    } else if (batch.status === "failed") {
      btn.textContent = isEn ? ("Retry Import (" + stats.selected + ")") : ("重试导入 (" + stats.selected + ")");
    } else if (stats.selected > 0) {
      btn.textContent = isEn
        ? ("Import " + stats.selected + " Selected")
        : ("确认导入 " + stats.selected + " 条到当前图层");
    } else {
      btn.textContent = tr("impCommitBtn", isEn ? "Import into Active Layer" : "确认导入到当前图层");
    }

    var commitReason = describeImportCommitReason(kind, batch, stats);
    if (reasonEl) {
      reasonEl.hidden = !commitReason;
      reasonEl.textContent = commitReason;
    }
    var descIds = [];
    if (statusEl && !statusEl.hidden && statusEl.textContent) descIds.push(statusId);
    if (commitReason && reasonEl) descIds.push(reasonId);
    if (sumEl && !sumEl.hidden && sumEl.textContent) descIds.push(summaryId);
    if (descIds.length) btn.setAttribute("aria-describedby", descIds.join(" "));
    else btn.removeAttribute("aria-describedby");
    btn.title = (!canCommit && commitReason) ? commitReason : "";

    if (sumEl && sumEl.textContent && (batch.status === "ready" || batch.status === "empty")) {
      announceImportStatus(sumEl.textContent, false);
    }
  }

  function mutateImportSelection(kind, mode) {
    var batch = importState[kind];
    if (!batch || !batch.items.length || importCommitInFlight) return;
    if (batch.status === "receipt_unknown") {
      invalidateImportBatch(kind, "input_changed");
      return;
    }
    for (var i = 0; i < batch.items.length; i++) {
      if (mode === "all") batch.items[i].selected = true;
      else if (mode === "none") batch.items[i].selected = false;
      else if (mode === "invert") batch.items[i].selected = batch.items[i].selected === false;
    }
    batch.selectionVersion++;
    batch.preparedRecords = null;
    batch.commitKey = null;
    renderImportPreviewForKind(kind);
    var sumEl = el(kind === "photos" ? "imp-photo-summary" : "imp-file-summary");
    if (sumEl && sumEl.textContent) announceImportStatus(sumEl.textContent, false);
  }

  function stepImportPreviewPage(kind, delta) {
    var batch = importState[kind];
    if (!batch || !batch.items.length) return;
    var pageSize = Math.max(1, batch.pageSize || IMPORT_PREVIEW_PAGE_SIZE);
    var totalPages = Math.max(1, Math.ceil(batch.items.length / pageSize));
    var nextPage = Math.max(0, Math.min(totalPages - 1, batch.page + delta));
    if (nextPage === batch.page) return;
    var prevBtn = el(kind === "photos" ? "btn-imp-photo-prev" : "btn-imp-file-prev");
    var nextBtn = el(kind === "photos" ? "btn-imp-photo-next" : "btn-imp-file-next");
    var wasPrevFocused = document.activeElement === prevBtn;
    var wasNextFocused = document.activeElement === nextBtn;
    batch.page = nextPage;
    renderImportPreviewForKind(kind);
    if (wasPrevFocused && prevBtn && prevBtn.disabled && nextBtn && !nextBtn.disabled) nextBtn.focus();
    else if (wasNextFocused && nextBtn && nextBtn.disabled && prevBtn && !prevBtn.disabled) prevBtn.focus();
    var pageInfoEl = el(kind === "photos" ? "imp-photo-page-info" : "imp-file-page-info");
    if (pageInfoEl && pageInfoEl.textContent) announceImportStatus(pageInfoEl.textContent, false);
  }

  function bytesToHex(bytes) {
    var out = "";
    for (var i = 0; i < bytes.length; i++) {
      var h = bytes[i].toString(16);
      out += h.length === 1 ? ("0" + h) : h;
    }
    return out;
  }

  function sha256PureJs(bytes) {
    var K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var l = bytes.length;
    var bitLenHi = Math.floor(l / 0x20000000);
    var bitLenLo = (l << 3) >>> 0;
    var paddedLen = ((l + 9 + 63) & ~63);
    var padded = new Uint8Array(paddedLen);
    padded.set(bytes);
    padded[l] = 0x80;
    var dv = new DataView(padded.buffer);
    dv.setUint32(paddedLen - 8, bitLenHi, false);
    dv.setUint32(paddedLen - 4, bitLenLo, false);
    var W = new Uint32Array(64);
    for (var off = 0; off < paddedLen; off += 64) {
      for (var t = 0; t < 16; t++) W[t] = dv.getUint32(off + t * 4, false);
      for (var t2 = 16; t2 < 64; t2++) {
        var s0 = ((W[t2 - 15] >>> 7) | (W[t2 - 15] << 25)) ^ ((W[t2 - 15] >>> 18) | (W[t2 - 15] << 14)) ^ (W[t2 - 15] >>> 3);
        var s1 = ((W[t2 - 2] >>> 17) | (W[t2 - 2] << 15)) ^ ((W[t2 - 2] >>> 19) | (W[t2 - 2] << 13)) ^ (W[t2 - 2] >>> 10);
        W[t2] = (W[t2 - 16] + s0 + W[t2 - 7] + s1) >>> 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (var i = 0; i < 64; i++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var ch = (e & f) ^ (~e & g);
        var temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    var out = new Uint8Array(32);
    var odv = new DataView(out.buffer);
    for (var j = 0; j < 8; j++) odv.setUint32(j * 4, H[j], false);
    return bytesToHex(out);
  }

  async function computeSha256Hex(bufferOrBytes) {
    var u8 = bufferOrBytes instanceof Uint8Array
      ? bufferOrBytes
      : new Uint8Array(bufferOrBytes instanceof ArrayBuffer ? bufferOrBytes : bufferOrBytes.buffer);
    if (window.crypto && window.crypto.subtle && typeof window.crypto.subtle.digest === "function") {
      try {
        var digest = await window.crypto.subtle.digest("SHA-256", u8);
        return bytesToHex(new Uint8Array(digest));
      } catch (_) {}
    }
    return sha256PureJs(u8);
  }

  function isDiskFullError(err) {
    var name = String((err && err.name) || "").toLowerCase();
    var msg = String((err && err.message) || err || "").toLowerCase();
    return name.indexOf("quota") >= 0 ||
      msg.indexOf("quotaexceeded") >= 0 ||
      msg.indexOf("disk full") >= 0 ||
      msg.indexOf("no space") >= 0 ||
      msg.indexOf("空间不足") >= 0 ||
      msg.indexOf("满盘") >= 0;
  }

  function serializeRecoveryItem(item) {
    return {
      entryId: item.entryId,
      mediaId: item.mediaId,
      layerId: item.layerId || "",
      title: item.title || "",
      fileName: item.fileName || "",
      fileSize: Number(item.fileSize || 0),
      fileType: item.fileType || "",
      expectedSha256: item.expectedSha256 || "",
      recordStatus: item.recordStatus || "saved",
      thumbnailStatus: item.thumbnailStatus || "pending",
      originalStatus: item.originalStatus || "pending",
      thumbnailError: item.thumbnailError || "",
      originalError: item.originalError || ""
    };
  }

  async function persistRecoveryManifestList(itemsList) {
    var serialized = (Array.isArray(itemsList) ? itemsList : []).map(serializeRecoveryItem);
    var lsOk = false;
    var idbOk = false;
    var lastErr = null;
    try {
      if (serialized.length) window.localStorage.setItem(STORAGE_PHOTO_RECOVERY_KEY, JSON.stringify(serialized));
      else window.localStorage.removeItem(STORAGE_PHOTO_RECOVERY_KEY);
      lsOk = true;
    } catch (lsErr) {
      lastErr = lsErr;
    }
    if (workspace && typeof workspace.saveMediaRecovery === "function") {
      try {
        var res = await workspace.saveMediaRecovery(serialized);
        if (res !== false) idbOk = true;
      } catch (idbErr) {
        lastErr = idbErr;
      }
    }
    return { ok: lsOk || idbOk, lsOk: lsOk, idbOk: idbOk, error: lastErr };
  }

  function getPersistedOriginalBlobSize(orig) {
    if (!orig || !orig.blob) return 0;
    var blob = orig.blob;
    if (typeof blob.size === "number") return blob.size;
    if (blob._bytes && typeof blob._bytes.byteLength === "number") return blob._bytes.byteLength;
    return 0;
  }

  function isPersistedOriginalUsable(orig, expectedFileSize) {
    if (!orig || !orig.entryId || !orig.mediaId) return false;
    var blobSize = getPersistedOriginalBlobSize(orig);
    if (blobSize <= 0) return false;
    var recordedSize = Number(orig.size);
    if (Number.isFinite(recordedSize) && recordedSize > 0 && blobSize !== recordedSize) return false;
    var expectedSize = Number(expectedFileSize);
    if (Number.isFinite(expectedSize) && expectedSize > 0 && blobSize !== expectedSize) return false;
    return true;
  }

  function buildExpectedSizeByMediaMap() {
    var map = new Map();
    for (var i = 0; i < photoExpectedOriginals.length; i++) {
      var exp = photoExpectedOriginals[i];
      if (exp && exp.mediaId && Number(exp.fileSize) > 0) {
        map.set(exp.mediaId, Number(exp.fileSize));
      }
    }
    return map;
  }

  function serializeExpectedOriginalItem(item) {
    return {
      mediaId: String(item.mediaId || ""),
      entryId: String(item.entryId || ""),
      layerId: String(item.layerId || ""),
      title: String(item.title || ""),
      fileName: String(item.fileName || ""),
      fileSize: Number(item.fileSize || 0),
      fileType: String(item.fileType || ""),
      expectedSha256: String(item.expectedSha256 || "")
    };
  }

  function expectedOriginalKey(item) {
    if (!item) return "";
    if (item.mediaId) return "m:" + item.mediaId;
    return "e:" + (item.entryId || "") + ":" + (item.expectedSha256 || item.fileName || "");
  }

  function hasActiveLayerAccessRestrictions() {
    return accessState.revokedLayerIds.size > 0 || accessState.authorizedLayerIds !== null;
  }

  async function loadExpectedOriginalsFromDb(ws) {
    var targetWs = ws || workspace;
    if (!targetWs || !targetWs.db) return [];
    try {
      var db = await targetWs.db;
      if (!db || typeof db.transaction !== "function") return [];
      return await new Promise(function (resolve) {
        try {
          var tx = db.transaction(["metadata"], "readonly");
          var q = tx.objectStore("metadata").get(IDB_PHOTO_EXPECTED_KEY);
          tx.onabort = function () { resolve([]); };
          tx.oncomplete = function () {
            resolve(Array.isArray(q.result && q.result.items) ? cloneDeep(q.result.items) : []);
          };
        } catch (_) {
          resolve([]);
        }
      });
    } catch (_) {
      return [];
    }
  }

  async function saveExpectedOriginalsToDb(ws, serialized) {
    var targetWs = ws || workspace;
    if (!targetWs || !targetWs.db) return false;
    try {
      var db = await targetWs.db;
      if (!db || typeof db.transaction !== "function") return false;
      return await new Promise(function (resolve, reject) {
        try {
          var tx = db.transaction(["metadata"], "readwrite");
          var st = tx.objectStore("metadata");
          if (serialized.length) st.put({ key: IDB_PHOTO_EXPECTED_KEY, items: serialized, updatedAt: Date.now() });
          else st.delete(IDB_PHOTO_EXPECTED_KEY);
          tx.onabort = function () { reject(tx.error || new Error("expected manifest write aborted")); };
          tx.oncomplete = function () { resolve(true); };
        } catch (err) {
          reject(err);
        }
      });
    } catch (_) {
      return false;
    }
  }

  async function persistExpectedOriginalsList(itemsList, ws) {
    var serialized = (Array.isArray(itemsList) ? itemsList : []).map(serializeExpectedOriginalItem);
    var lsOk = false;
    var idbOk = false;
    var lastErr = null;
    try {
      if (serialized.length) window.localStorage.setItem(STORAGE_PHOTO_EXPECTED_KEY, JSON.stringify(serialized));
      else window.localStorage.removeItem(STORAGE_PHOTO_EXPECTED_KEY);
      lsOk = true;
    } catch (lsErr) {
      lastErr = lsErr;
    }
    try {
      idbOk = await saveExpectedOriginalsToDb(ws || workspace, serialized);
    } catch (idbErr) {
      lastErr = idbErr;
    }
    return { ok: lsOk || idbOk, lsOk: lsOk, idbOk: idbOk, error: lastErr };
  }

  async function loadMergedExpectedOriginalsRaw(ws) {
    var targetWs = ws || workspace;
    var fromDb = await loadExpectedOriginalsFromDb(targetWs);
    var fromLs = loadJsonStorage(STORAGE_PHOTO_EXPECTED_KEY, []);
    if (!Array.isArray(fromLs)) fromLs = [];
    var merged = new Map();
    var sources = [fromDb, fromLs, photoExpectedOriginals];
    for (var s = 0; s < sources.length; s++) {
      var list = Array.isArray(sources[s]) ? sources[s] : [];
      for (var i = 0; i < list.length; i++) {
        var row = list[i];
        if (!row || !row.entryId) continue;
        var key = expectedOriginalKey(row);
        if (!key) continue;
        merged.set(key, serializeExpectedOriginalItem(Object.assign({}, merged.get(key) || {}, row)));
      }
    }
    return merged;
  }

  async function upsertExpectedOriginals(newItems, ws, opts) {
    var targetWs = ws || workspace;
    if (!targetWs || !Array.isArray(newItems) || !newItems.length) return { ok: true };
    var writeAhead = Boolean(opts && opts.writeAhead);
    var merged = await loadMergedExpectedOriginalsRaw(targetWs);
    var incomingKeys = new Set();
    for (var i = 0; i < newItems.length; i++) {
      var item = newItems[i];
      if (!item || !item.entryId) continue;
      var ser = serializeExpectedOriginalItem(item);
      var key = expectedOriginalKey(ser);
      if (!key) continue;
      incomingKeys.add(key);
      merged.set(key, ser);
    }
    var diskList = [];
    var accessibleList = [];
    merged.forEach(function (it, key) {
      var wsEntry = targetWs.rows && targetWs.rows.entries ? targetWs.rows.entries.get(it.entryId) : null;
      if (!wsEntry && !(writeAhead && incomingKeys.has(key))) return;
      var canonicalLayerId = wsEntry ? wsEntry.layerId : it.layerId;
      var norm = serializeExpectedOriginalItem(Object.assign({}, it, { layerId: canonicalLayerId }));
      diskList.push(norm);
      if (canonicalLayerId && isLayerAccessible(canonicalLayerId)) {
        accessibleList.push(norm);
      }
    });
    if (targetWs === workspace) {
      photoExpectedOriginals = accessibleList;
    }
    return persistExpectedOriginalsList(diskList, targetWs);
  }

  async function rollbackExpectedOriginals(mediaIdsSet, ws) {
    var targetWs = ws || workspace;
    if (!targetWs || !mediaIdsSet || !mediaIdsSet.size) return;
    var merged = await loadMergedExpectedOriginalsRaw(targetWs);
    var diskList = [];
    var accessibleList = [];
    merged.forEach(function (it) {
      if (it.mediaId && mediaIdsSet.has(it.mediaId)) return;
      var wsEntry = targetWs.rows && targetWs.rows.entries ? targetWs.rows.entries.get(it.entryId) : null;
      if (!wsEntry) return;
      var norm = serializeExpectedOriginalItem(Object.assign({}, it, { layerId: wsEntry.layerId }));
      diskList.push(norm);
      if (isLayerAccessible(norm.layerId)) accessibleList.push(norm);
    });
    if (targetWs === workspace) {
      photoExpectedOriginals = accessibleList;
    }
    await persistExpectedOriginalsList(diskList, targetWs);
  }

  async function registerExpectedOriginalForPersistedMedia(entryId, original, ws) {
    var targetWs = ws || workspace;
    if (!targetWs || !entryId || !original || !original.mediaId) return;
    var wsEntry = targetWs.rows && targetWs.rows.entries ? targetWs.rows.entries.get(entryId) : null;
    if (!wsEntry) return;
    var sha = original.sha256 || "";
    if (!sha && original.blob && typeof original.blob.arrayBuffer === "function") {
      try { sha = await computeSha256Hex(await original.blob.arrayBuffer()); } catch (_) { sha = ""; }
    }
    var fileSize = original.size != null
      ? Number(original.size)
      : (original.blob && typeof original.blob.size === "number" ? original.blob.size : 0);
    await upsertExpectedOriginals([{
      mediaId: original.mediaId,
      entryId: entryId,
      layerId: wsEntry.layerId,
      title: (wsEntry.values && wsEntry.values.f_title) || "",
      fileName: original.name || "",
      fileSize: fileSize,
      fileType: original.type || (original.blob && original.blob.type) || "",
      expectedSha256: sha
    }], targetWs);
    if (el("modal-import")?.classList.contains("open")) {
      refreshOfflineReadinessPanel();
    }
  }

  async function reconcilePhotoExpectedOnBoot() {
    if (!workspace) {
      photoExpectedOriginals = [];
      return [];
    }
    var merged = await loadMergedExpectedOriginalsRaw(workspace);
    var diskNext = [];
    var accessibleNext = [];
    var prunedAny = false;
    merged.forEach(function (it) {
      var wsEntry = workspace.rows.entries.get(it.entryId);
      if (!wsEntry) {
        prunedAny = true;
        return;
      }
      var norm = serializeExpectedOriginalItem(Object.assign({}, it, {
        layerId: wsEntry.layerId,
        title: it.title || (wsEntry.values && wsEntry.values.f_title) || ""
      }));
      diskNext.push(norm);
      if (isLayerAccessible(norm.layerId)) {
        accessibleNext.push(norm);
      }
    });
    photoExpectedOriginals = accessibleNext;
    if (prunedAny) {
      await persistExpectedOriginalsList(diskNext, workspace);
    }
    return photoExpectedOriginals;
  }

  async function persistRecoveryManifestPreservingInaccessible(accessibleItemsList) {
    var list = Array.isArray(accessibleItemsList) ? accessibleItemsList : [];
    if (!hasActiveLayerAccessRestrictions() || !workspace) {
      return persistRecoveryManifestList(list);
    }
    var fromIdb = [];
    if (typeof workspace.loadMediaRecovery === "function") {
      try { fromIdb = await workspace.loadMediaRecovery(); } catch (_) { fromIdb = []; }
    }
    var fromLs = loadJsonStorage(STORAGE_PHOTO_RECOVERY_KEY, []);
    if (!Array.isArray(fromLs)) fromLs = [];
    var preservedByEntry = new Map();
    [fromIdb, fromLs].forEach(function (src) {
      if (!Array.isArray(src)) return;
      for (var i = 0; i < src.length; i++) {
        var row = src[i];
        if (!row || !row.entryId) continue;
        var wsEntry = workspace.rows.entries.get(row.entryId);
        if (!wsEntry || isLayerAccessible(wsEntry.layerId)) continue;
        preservedByEntry.set(row.entryId, serializeRecoveryItem(Object.assign({}, row, { layerId: wsEntry.layerId })));
      }
    });
    for (var j = 0; j < list.length; j++) {
      var it = list[j];
      if (!it || !it.entryId) continue;
      preservedByEntry.set(it.entryId, serializeRecoveryItem(it));
    }
    return persistRecoveryManifestList(Array.from(preservedByEntry.values()));
  }

  async function savePhotoRecoveryManifest() {
    return persistRecoveryManifestPreservingInaccessible(photoMediaRecoveryItems);
  }

  async function reconcilePhotoRecoveryOnBoot() {
    if (!workspace) return [];
    var fromIdb = [];
    if (typeof workspace.loadMediaRecovery === "function") {
      try { fromIdb = await workspace.loadMediaRecovery(); } catch (_) { fromIdb = []; }
    }
    var fromLs = loadJsonStorage(STORAGE_PHOTO_RECOVERY_KEY, []);
    if (!Array.isArray(fromLs)) fromLs = [];

    var mergedByEntry = new Map();
    var sources = [fromIdb, fromLs, photoMediaRecoveryItems];
    for (var s = 0; s < sources.length; s++) {
      var list = Array.isArray(sources[s]) ? sources[s] : [];
      for (var i = 0; i < list.length; i++) {
        var row = list[i];
        if (!row || !row.entryId) continue;
        mergedByEntry.set(row.entryId, Object.assign({}, mergedByEntry.get(row.entryId) || {}, row));
      }
    }

    await reconcilePhotoExpectedOnBoot();

    if (!mergedByEntry.size) {
      photoMediaRecoveryItems = [];
      renderPhotoRecoveryPanel();
      return [];
    }

    var persistedPhotos = new Set();
    var persistedOriginals = new Set();
    try {
      var pRows = await workspace.photos();
      for (var p = 0; p < pRows.length; p++) persistedPhotos.add(pRows[p].entryId);
    } catch (_) {}
    var expectedSizeByMedia = buildExpectedSizeByMediaMap();
    try {
      var oRows = await workspace.originals();
      for (var o = 0; o < oRows.length; o++) {
        var oRow = oRows[o];
        if (isPersistedOriginalUsable(oRow, oRow && expectedSizeByMedia.get(oRow.mediaId))) {
          persistedOriginals.add(oRow.entryId);
        }
      }
    } catch (_) {}

    var diskNext = [];
    var accessibleNext = [];
    mergedByEntry.forEach(function (item) {
      var wsEntry = workspace.rows.entries.get(item.entryId);
      if (!wsEntry) {
        activeSessionPhotoFiles.delete(item.entryId);
        return;
      }
      var canonicalLayerId = wsEntry.layerId;
      var thumbSaved = persistedPhotos.has(item.entryId);
      var origSaved = persistedOriginals.has(item.entryId);
      if (thumbSaved && origSaved) {
        activeSessionPhotoFiles.delete(item.entryId);
        return;
      }
      var hasHandle = isLayerAccessible(canonicalLayerId) && activeSessionPhotoFiles.has(item.entryId);
      var normalized = Object.assign(serializeRecoveryItem(item), {
        layerId: canonicalLayerId,
        recordStatus: "saved",
        thumbnailStatus: thumbSaved ? "saved" : (item.thumbnailStatus === "failed" ? "failed" : "pending"),
        originalStatus: origSaved ? "saved" : (item.originalStatus === "failed" ? "failed" : "pending"),
        hasFileHandle: hasHandle,
        needsReselect: !hasHandle
      });
      diskNext.push(normalized);
      if (isLayerAccessible(canonicalLayerId)) {
        accessibleNext.push(normalized);
      } else {
        activeSessionPhotoFiles.delete(item.entryId);
      }
    });
    photoMediaRecoveryItems = accessibleNext;
    await persistRecoveryManifestList(diskNext);
    renderPhotoRecoveryPanel();
    return photoMediaRecoveryItems;
  }

  async function hydrateMissingExpectedIntoRecovery(scopeLayerId) {
    if (!workspace || !photoExpectedOriginals.length) return 0;
    if (scopeLayerId && !isLayerAccessible(scopeLayerId)) return 0;
    var persistedPhotos = new Set();
    var persistedOriginalsByMedia = new Map();
    var persistedOriginalsByEntry = new Map();
    try {
      var pRows = await workspace.photos();
      for (var p = 0; p < pRows.length; p++) persistedPhotos.add(pRows[p].entryId);
    } catch (_) {}
    var expectedSizeByMedia = buildExpectedSizeByMediaMap();
    try {
      var oRows = await workspace.originals();
      for (var o = 0; o < oRows.length; o++) {
        var oRow = oRows[o];
        if (!isPersistedOriginalUsable(oRow, oRow && expectedSizeByMedia.get(oRow.mediaId))) continue;
        persistedOriginalsByMedia.set(oRow.mediaId, oRow);
        var list = persistedOriginalsByEntry.get(oRow.entryId) || [];
        list.push(oRow);
        persistedOriginalsByEntry.set(oRow.entryId, list);
      }
    } catch (_) {}

    var existingRecoveryEntries = new Set(photoMediaRecoveryItems.map(function (it) { return it.entryId; }));
    var added = 0;
    for (var i = 0; i < photoExpectedOriginals.length; i++) {
      var exp = photoExpectedOriginals[i];
      if (!exp || !exp.entryId || !isLayerAccessible(exp.layerId)) continue;
      if (scopeLayerId && exp.layerId !== scopeLayerId) continue;
      if (!workspace.rows.entries.has(exp.entryId)) continue;
      if (existingRecoveryEntries.has(exp.entryId)) continue;

      var matched = exp.mediaId ? persistedOriginalsByMedia.get(exp.mediaId) : null;
      var present = false;
      if (matched && matched.entryId === exp.entryId && isPersistedOriginalUsable(matched, exp.fileSize) &&
          (!exp.expectedSha256 || !matched.sha256 || matched.sha256 === exp.expectedSha256)) {
        present = true;
      } else {
        var cands = persistedOriginalsByEntry.get(exp.entryId) || [];
        for (var c = 0; c < cands.length; c++) {
          if (isPersistedOriginalUsable(cands[c], exp.fileSize) &&
              exp.expectedSha256 && cands[c].sha256 && cands[c].sha256 === exp.expectedSha256) {
            present = true;
            break;
          }
        }
      }
      if (present) continue;

      var hasHandle = activeSessionPhotoFiles.has(exp.entryId);
      photoMediaRecoveryItems.push({
        entryId: exp.entryId,
        mediaId: exp.mediaId || generateUuidV4(),
        layerId: exp.layerId,
        title: exp.title || "",
        fileName: exp.fileName || exp.title || "",
        fileSize: Number(exp.fileSize || 0),
        fileType: exp.fileType || "",
        expectedSha256: exp.expectedSha256 || "",
        recordStatus: "saved",
        thumbnailStatus: persistedPhotos.has(exp.entryId) ? "saved" : "pending",
        originalStatus: "pending",
        thumbnailError: "",
        originalError: "",
        hasFileHandle: hasHandle,
        needsReselect: !hasHandle
      });
      existingRecoveryEntries.add(exp.entryId);
      added++;
    }
    if (added > 0) {
      await savePhotoRecoveryManifest();
    }
    return added;
  }

  function evaluateBasemapOfflineStatus() {
    var isEn = appState.locale === "en";
    var activeBasemap = appState.basemap || "light";
    var bmCfg = getBasemapConfig();
    var l0Countries = window && window.STARMAP_WORLD_COUNTRIES;
    var l0OutlineAvailable = Boolean(
      l0Countries && Array.isArray(l0Countries.features) && l0Countries.features.length > 0
    );
    var pmtilesUrl = bmCfg.pmtilesUrl || "";
    var isRemotePmtiles = /^(?:pmtiles:\/\/)?https?:\/\//i.test(pmtilesUrl);
    var hasLocalPmtiles = Boolean(pmtilesUrl && !isRemotePmtiles);
    var hasRemoteVector = bmCfg.vectorTiles.some(function (u) { return /^https?:\/\//i.test(String(u || "")); });
    var hasRemoteSatellite = activeBasemap === "satellite" && bmCfg.entitledPaidBasemap && bmCfg.satelliteTiles.length > 0;
    var hasConfiguredOnlineSource = Boolean(
      activeBasemap !== "offline" && (isRemotePmtiles || hasRemoteVector || hasRemoteSatellite)
    );
    var activeBasemapLabel = (BASEMAP_SOURCES[activeBasemap] && BASEMAP_SOURCES[activeBasemap].label) || activeBasemap;
    if (isEn) {
      activeBasemapLabel = activeBasemap === "light" ? "Standard Light"
        : activeBasemap === "dark" ? "Standard Dark"
        : activeBasemap === "satellite" ? "Satellite"
        : "L0 Offline Vector";
    }
    var canSwitchToOffline = activeBasemap !== "offline";
    var status = "unverified";
    var badge = "";
    var summary = "";
    var detail = "";

    if (activeBasemap === "offline") {
      if (l0OutlineAvailable) {
        status = "l0_only";
        badge = isEn ? "Country Outlines Only" : "仅国家轮廓";
        summary = isEn
          ? "Only country outlines are available offline; street maps and satellite imagery require internet."
          : "离线只能看国家轮廓，街道和卫星图需要联网。";
      } else {
        status = "unverified";
        badge = isEn ? "Cannot Verify" : "无法确认";
        summary = isEn
          ? "No offline basemap detected; offline availability cannot be confirmed. Street maps and satellite imagery require internet."
          : "未检测到本机离线底图，无法确认离线可用。街道和卫星图需要联网。";
      }
      detail = "";
    } else if (hasConfiguredOnlineSource) {
      status = "online_only_unverified";
      badge = isEn ? "Online Only (Unverified)" : "需联网（未确认）";
      summary = isEn
        ? "Current basemap uses online tiles; offline and cloud availability cannot be confirmed."
        : "当前底图需要联网，无法确认离线或云端底图就绪。";
      detail = l0OutlineAvailable
        ? (isEn
          ? "Offline fallback shows country outlines only; street and satellite views require internet."
          : "断网后只能看国家轮廓，街道和卫星图需要联网。")
        : "";
    } else if (hasLocalPmtiles) {
      status = "unverified";
      badge = isEn ? "Cannot Verify" : "无法确认";
      summary = isEn
        ? "A local map file is configured, but its coverage and readability are unverified."
        : "已配置本地底图文件，但尚未校验覆盖范围与可读性，无法确认离线可用。";
      detail = "";
    } else if (l0OutlineAvailable) {
      status = "l0_only";
      badge = isEn ? "Country Outlines Only" : "仅国家轮廓";
      summary = isEn
        ? "Only country outlines are available offline; street maps and satellite imagery require internet."
        : "离线只能看国家轮廓，街道和卫星图需要联网。";
      detail = "";
    } else {
      status = "unverified";
      badge = isEn ? "Cannot Verify" : "无法确认";
      summary = isEn
        ? "No ready offline basemap detected; offline and cloud availability cannot be confirmed. Street and satellite views require internet."
        : "未检测到已就绪的离线底图，无法确认离线或云端底图可用。街道和卫星图需要联网。";
      detail = "";
    }

    return {
      status: status,
      badge: badge,
      activeBasemap: activeBasemap,
      activeBasemapLabel: activeBasemapLabel,
      l0OutlineAvailable: l0OutlineAvailable,
      hasConfiguredOnlineSource: hasConfiguredOnlineSource,
      hasConfiguredLocalPmtiles: hasLocalPmtiles,
      offlineDetailReady: false,
      cloudReady: false,
      canSwitchToOffline: canSwitchToOffline,
      summary: summary,
      detail: detail
    };
  }

  async function inspectOfflineReadiness(opts) {
    var options = opts && typeof opts === "object" ? opts : {};
    var isEn = appState.locale === "en";
    var specifiedLayerId = typeof options.layerId === "string" && options.layerId.trim() ? options.layerId.trim() : "";
    var targetLayerId = specifiedLayerId || appState.activeLayerId || "";
    var checkEpoch = accessState.epoch;
    var wsRef = workspace;
    var scopeKind = specifiedLayerId ? "specified_layer" : "active_layer";
    var wsScope = activeProfileScope || (wsRef && wsRef.scope) || "local";
    var basemapReport = evaluateBasemapOfflineStatus();

    var layerDef = targetLayerId && isLayerAccessible(targetLayerId)
      ? (appState.layers.find(function (l) { return l.layerId === targetLayerId; }) || null)
      : null;

    if (!wsRef || !targetLayerId || !layerDef || !isLayerAccessible(targetLayerId)) {
      var deniedReport = {
        checkedAt: Date.now(),
        locale: appState.locale,
        scope: {
          kind: scopeKind,
          layerId: "",
          layerName: "",
          workspaceScope: wsScope,
          accessible: false,
          excludesOtherLayers: true,
          excludesInaccessibleLayers: true,
          otherAccessibleLayerCount: appState.layers.filter(function (l) { return l && isLayerAccessible(l.layerId); }).length,
          label: isEn
            ? "No accessible layer selected"
            : "当前无可核对的图层"
        },
        records: {
          status: "inaccessible",
          badge: isEn ? "No Access" : "无权访问",
          savedCount: 0,
          placedCount: 0,
          unplacedCount: 0,
          summary: isEn ? "This layer is inaccessible; no records counted." : "当前图层不可访问，未计入记录。"
        },
        originals: {
          status: "inaccessible",
          badge: isEn ? "No Access" : "无权访问",
          hasExpectedManifest: false,
          expectedCount: null,
          savedCount: 0,
          totalStoredOriginalsCount: 0,
          missingCount: 0,
          thumbnailsCount: 0,
          thumbnailsWithoutOriginalCount: 0,
          retryableHandleCount: 0,
          needsReselectCount: 0,
          thumbnailFailedCount: 0,
          missingItems: [],
          summary: isEn ? "This layer is inaccessible; no photo originals counted." : "当前图层不可访问，未计入照片原件。",
          note: ""
        },
        basemap: basemapReport,
        actions: {
          canRetryOriginals: false,
          canReselectOriginals: false,
          canSwitchBasemapOffline: basemapReport.canSwitchToOffline
        }
      };
      if (options.render !== false) renderOfflineReadinessPanel(deniedReport);
      return deniedReport;
    }

    await reconcilePhotoRecoveryOnBoot();
    if (wsRef !== workspace || checkEpoch !== accessState.epoch || !isLayerAccessible(targetLayerId)) {
      return inspectOfflineReadiness(Object.assign({}, options, { layerId: specifiedLayerId || "" }));
    }

    var layerEntryIds = new Set();
    var placedCount = 0;
    var unplacedCount = 0;
    for (const entry of wsRef.rows.entries.values()) {
      if (!entry || entry.layerId !== targetLayerId) continue;
      layerEntryIds.add(entry.entryId);
      var pt = entry.values && entry.values.f_point;
      if (pt && typeof pt.lat === "number" && typeof pt.lon === "number" && !isNaN(pt.lat) && !isNaN(pt.lon)) {
        placedCount++;
      } else {
        unplacedCount++;
      }
    }
    var recordsSavedCount = layerEntryIds.size;

    var thumbEntryIds = new Set();
    try {
      var allPhotos = await wsRef.photos();
      for (var p = 0; p < allPhotos.length; p++) {
        var ph = allPhotos[p];
        if (ph && layerEntryIds.has(ph.entryId) && typeof ph.dataUrl === "string" && ph.dataUrl) {
          thumbEntryIds.add(ph.entryId);
        }
      }
    } catch (_) {}

    var layerExpected = photoExpectedOriginals.filter(function (it) {
      return it && it.layerId === targetLayerId && layerEntryIds.has(it.entryId);
    });
    var expectedSizeByMedia = new Map();
    var expectedEntryIds = new Set();
    var expectedMediaIds = new Set();
    for (var ex = 0; ex < layerExpected.length; ex++) {
      if (layerExpected[ex].entryId) expectedEntryIds.add(layerExpected[ex].entryId);
      if (layerExpected[ex].mediaId) {
        expectedMediaIds.add(layerExpected[ex].mediaId);
        if (Number(layerExpected[ex].fileSize) > 0) {
          expectedSizeByMedia.set(layerExpected[ex].mediaId, Number(layerExpected[ex].fileSize));
        }
      }
    }

    var layerOriginals = [];
    var origByMediaId = new Map();
    var origEntriesSet = new Set();
    var damagedOriginalEntryIds = new Set();
    var damagedOriginalMediaIds = new Set();
    try {
      var allOriginals = await wsRef.originals();
      for (var o = 0; o < allOriginals.length; o++) {
        var og = allOriginals[o];
        if (!og || !layerEntryIds.has(og.entryId)) continue;
        var expSize = og.mediaId ? expectedSizeByMedia.get(og.mediaId) : null;
        if (!isPersistedOriginalUsable(og, expSize)) {
          damagedOriginalEntryIds.add(og.entryId);
          if (og.mediaId) damagedOriginalMediaIds.add(og.mediaId);
          continue;
        }
        layerOriginals.push(og);
        origByMediaId.set(og.mediaId, og);
        origEntriesSet.add(og.entryId);
      }
    } catch (_) {}

    if (wsRef !== workspace || checkEpoch !== accessState.epoch || !isLayerAccessible(targetLayerId)) {
      return inspectOfflineReadiness(Object.assign({}, options, { layerId: specifiedLayerId || "" }));
    }

    var thumbnailsWithoutOriginalCount = 0;
    var unlistedThumbOnlyCount = 0;
    thumbEntryIds.forEach(function (eid) {
      if (!origEntriesSet.has(eid)) {
        thumbnailsWithoutOriginalCount++;
        if (!expectedEntryIds.has(eid)) unlistedThumbOnlyCount++;
      }
    });
    var unlistedOriginalsCount = 0;
    for (var uo = 0; uo < layerOriginals.length; uo++) {
      var uOg = layerOriginals[uo];
      if (!expectedMediaIds.has(uOg.mediaId) && !expectedEntryIds.has(uOg.entryId)) {
        unlistedOriginalsCount++;
      }
    }
    var damagedUnlistedCount = 0;
    damagedOriginalEntryIds.forEach(function (eid) {
      if (!expectedEntryIds.has(eid)) damagedUnlistedCount++;
    });

    var layerRecovery = photoMediaRecoveryItems.filter(function (it) {
      return it && it.layerId === targetLayerId && layerEntryIds.has(it.entryId);
    });
    var recoveryByEntryId = new Map();
    for (var r = 0; r < layerRecovery.length; r++) {
      recoveryByEntryId.set(layerRecovery[r].entryId, layerRecovery[r]);
    }

    var hasExpectedManifest = layerExpected.length > 0;
    var hasUnlistedMediaGap = unlistedThumbOnlyCount > 0 || unlistedOriginalsCount > 0 || damagedUnlistedCount > 0;
    var listedExpectedCount = hasExpectedManifest ? layerExpected.length : null;
    var verifiedExpectedSavedCount = 0;
    var missingItems = [];
    var missingEntryIdsSeen = new Set();
    var thumbnailFailedCount = 0;

    function isExpectedOriginalPresentOnDisk(expItem) {
      var matched = expItem.mediaId ? origByMediaId.get(expItem.mediaId) : null;
      if (matched && matched.entryId === expItem.entryId && isPersistedOriginalUsable(matched, expItem.fileSize)) {
        if (expItem.expectedSha256 && matched.sha256 && matched.sha256 !== expItem.expectedSha256) return false;
        return true;
      }
      for (var k = 0; k < layerOriginals.length; k++) {
        var cand = layerOriginals[k];
        if (cand.entryId !== expItem.entryId) continue;
        if (!isPersistedOriginalUsable(cand, expItem.fileSize)) continue;
        if (expItem.expectedSha256 && cand.sha256 && cand.sha256 === expItem.expectedSha256) return true;
      }
      return false;
    }

    if (hasExpectedManifest) {
      for (var e = 0; e < layerExpected.length; e++) {
        var exp = layerExpected[e];
        var recItem = recoveryByEntryId.get(exp.entryId) || null;
        if (isExpectedOriginalPresentOnDisk(exp)) {
          verifiedExpectedSavedCount++;
          if (recItem && recItem.thumbnailStatus === "failed") thumbnailFailedCount++;
        } else {
          missingEntryIdsSeen.add(exp.entryId);
          var hasHandle = activeSessionPhotoFiles.has(exp.entryId);
          var isDamaged = Boolean(
            (exp.mediaId && damagedOriginalMediaIds.has(exp.mediaId)) ||
            damagedOriginalEntryIds.has(exp.entryId)
          );
          missingItems.push({
            entryId: exp.entryId,
            mediaId: exp.mediaId,
            layerId: targetLayerId,
            title: exp.title || (recItem && recItem.title) || "",
            fileName: exp.fileName || (recItem && recItem.fileName) || exp.title || exp.entryId,
            fileSize: Number(exp.fileSize || (recItem && recItem.fileSize) || 0),
            expectedSha256: exp.expectedSha256 || (recItem && recItem.expectedSha256) || "",
            hasThumbnail: thumbEntryIds.has(exp.entryId),
            hasFileHandle: hasHandle,
            needsReselect: !hasHandle,
            damagedOnDisk: isDamaged,
            originalStatus: isDamaged ? "damaged" : (recItem ? (recItem.originalStatus || "pending") : "missing"),
            originalError: recItem ? (recItem.originalError || "") : ""
          });
        }
      }
    }

    for (var r2 = 0; r2 < layerRecovery.length; r2++) {
      var recIt = layerRecovery[r2];
      if (missingEntryIdsSeen.has(recIt.entryId)) continue;
      var origAlreadyOnDisk = origEntriesSet.has(recIt.entryId) && recIt.originalStatus === "saved";
      if (origAlreadyOnDisk) {
        if (recIt.thumbnailStatus === "failed") thumbnailFailedCount++;
        continue;
      }
      if (!origEntriesSet.has(recIt.entryId)) {
        missingEntryIdsSeen.add(recIt.entryId);
        var hasH = activeSessionPhotoFiles.has(recIt.entryId);
        var isRecDamaged = damagedOriginalEntryIds.has(recIt.entryId);
        missingItems.push({
          entryId: recIt.entryId,
          mediaId: recIt.mediaId,
          layerId: targetLayerId,
          title: recIt.title || "",
          fileName: recIt.fileName || recIt.title || recIt.entryId,
          fileSize: Number(recIt.fileSize || 0),
          expectedSha256: recIt.expectedSha256 || "",
          hasThumbnail: thumbEntryIds.has(recIt.entryId),
          hasFileHandle: hasH,
          needsReselect: !hasH,
          damagedOnDisk: isRecDamaged,
          originalStatus: isRecDamaged ? "damaged" : (recIt.originalStatus || "pending"),
          originalError: recIt.originalError || ""
        });
      }
    }

    var missingCount = missingItems.length;
    var retryableHandleCount = missingItems.filter(function (it) { return it.hasFileHandle; }).length;
    var needsReselectCount = missingItems.filter(function (it) { return !it.hasFileHandle; }).length;
    var damagedCount = missingItems.filter(function (it) { return it.damagedOnDisk; }).length + damagedUnlistedCount;
    var savedOriginalsCount = hasExpectedManifest ? verifiedExpectedSavedCount : layerOriginals.length;
    var expectedCount = (hasExpectedManifest && !hasUnlistedMediaGap) ? listedExpectedCount : (hasExpectedManifest && missingCount > 0 ? listedExpectedCount : null);

    var recordsStatus = recordsSavedCount > 0 ? "available" : "empty";
    var recordsBadge = recordsSavedCount > 0
      ? (isEn ? (recordsSavedCount + " saved") : ("已存 " + recordsSavedCount + " 条"))
      : (isEn ? "No records" : "暂无记录");
    var recordsSummary = recordsSavedCount > 0
      ? (isEn
        ? (recordsSavedCount + " record(s) saved on this device (" + placedCount + " placed, " + unplacedCount + " unplaced).")
        : ("本机已保存 " + recordsSavedCount + " 条记录（已定位 " + placedCount + "，待定位 " + unplacedCount + "）。"))
      : (isEn
        ? "This layer has no local records yet."
        : "当前图层还没有本机记录。");

    var origStatus = "unverifiable";
    var origBadge = "";
    var origSummary = "";
    var origNote = "";

    if (missingCount > 0) {
      origStatus = "incomplete";
      if (hasExpectedManifest) {
        origBadge = isEn
          ? ("Missing " + missingCount + " (" + savedOriginalsCount + "/" + listedExpectedCount + ")")
          : ("缺 " + missingCount + " 份（" + savedOriginalsCount + "/" + listedExpectedCount + "）");
        if (retryableHandleCount > 0 && needsReselectCount === 0) {
          origSummary = isEn
            ? (savedOriginalsCount + "/" + listedExpectedCount + " originals saved locally; " + missingCount + " missing. Retry to fill missing photos; saved records will not duplicate.")
            : ("已存 " + savedOriginalsCount + "/" + listedExpectedCount + " 份原件，缺 " + missingCount + " 份。可直接重试补齐，已保存的记录不会重复。");
        } else if (retryableHandleCount === 0) {
          origSummary = isEn
            ? (savedOriginalsCount + "/" + listedExpectedCount + " originals saved locally; " + missingCount + " missing. Reselect the original photos to fill gaps; saved records will not duplicate.")
            : ("已存 " + savedOriginalsCount + "/" + listedExpectedCount + " 份原件，缺 " + missingCount + " 份。重新选择原图即可补齐，已保存的记录不会重复。");
        } else {
          origSummary = isEn
            ? (savedOriginalsCount + "/" + listedExpectedCount + " originals saved locally; " + missingCount + " missing (" + retryableHandleCount + " ready to retry, " + needsReselectCount + " need reselecting). Saved records will not duplicate.")
            : ("已存 " + savedOriginalsCount + "/" + listedExpectedCount + " 份原件，缺 " + missingCount + " 份。其中 " + retryableHandleCount + " 份可直接重试，另 " + needsReselectCount + " 份需重新选择原图，已保存的记录不会重复。");
        }
      } else {
        origBadge = isEn
          ? ("Missing " + missingCount)
          : ("缺 " + missingCount + " 份");
        origSummary = isEn
          ? (savedOriginalsCount + " original(s) saved locally and " + missingCount + " known missing; without a full checklist, the total cannot be confirmed.")
          : ("本机已存 " + savedOriginalsCount + " 份原件，已知缺 " + missingCount + " 份；缺少完整清单，无法确认其余照片是否齐备。");
      }
      var missingNotes = [];
      var missingWithThumb = missingItems.filter(function (it) { return it.hasThumbnail; }).length;
      if (damagedCount > 0) {
        missingNotes.push(isEn
          ? (damagedCount + " stored original(s) are incomplete or truncated and must be reselected.")
          : ("其中 " + damagedCount + " 份本机原件文件残缺，需重新选择原图补齐。"));
      }
      if (missingWithThumb > 0) {
        missingNotes.push(isEn
          ? (missingWithThumb + " missing item(s) only have thumbnails; thumbnails do not replace originals.")
          : ("其中 " + missingWithThumb + " 条仅有缩略图，缩略图不等同于原件。"));
      }
      if (unlistedThumbOnlyCount > 0) {
        missingNotes.push(isEn
          ? (unlistedThumbOnlyCount + " additional unlisted record(s) only have thumbnails without an expected checklist.")
          : ("另发现 " + unlistedThumbOnlyCount + " 条无清单记录仅有缩略图，无法确认其原件状态。"));
      }
      origNote = missingNotes.join(" ");
    } else if (hasExpectedManifest && !hasUnlistedMediaGap) {
      origStatus = "ready";
      origBadge = isEn
        ? ("Ready (" + savedOriginalsCount + "/" + listedExpectedCount + ")")
        : ("已齐备（" + savedOriginalsCount + "/" + listedExpectedCount + "）");
      origSummary = isEn
        ? ("All " + savedOriginalsCount + "/" + listedExpectedCount + " expected photo originals are saved on this device.")
        : ("本图层 " + savedOriginalsCount + "/" + listedExpectedCount + " 份照片原件均已保存在本机。");
      if (thumbnailFailedCount > 0) {
        origNote = isEn
          ? (thumbnailFailedCount + " cover thumbnail(s) could not be generated, but all originals are saved.")
          : ("另有 " + thumbnailFailedCount + " 张封面缩略图未生成，但原件已完整保存。");
      }
    } else if (hasExpectedManifest && hasUnlistedMediaGap) {
      origStatus = "unverifiable";
      origBadge = isEn
        ? ("Cannot Verify (" + savedOriginalsCount + "/" + listedExpectedCount + " listed)")
        : ("无法确认（清单 " + savedOriginalsCount + "/" + listedExpectedCount + "）");
      var gapParts = [];
      if (unlistedThumbOnlyCount > 0) {
        gapParts.push(isEn
          ? (unlistedThumbOnlyCount + " unlisted record(s) only have thumbnails without local originals")
          : ("另有 " + unlistedThumbOnlyCount + " 条无清单旧记录仅有缩略图、缺少本机原件"));
      }
      if (damagedUnlistedCount > 0) {
        gapParts.push(isEn
          ? (damagedUnlistedCount + " unlisted original file(s) are incomplete or truncated")
          : ("另有 " + damagedUnlistedCount + " 份无清单原件文件残缺"));
      }
      if (unlistedOriginalsCount > 0) {
        gapParts.push(isEn
          ? (unlistedOriginalsCount + " unlisted local original(s) are outside the checklist")
          : ("另有 " + unlistedOriginalsCount + " 份未纳入清单的本机原件"));
      }
      origSummary = isEn
        ? (savedOriginalsCount + "/" + listedExpectedCount + " listed originals are saved, but " + gapParts.join(" and ") + "; whole-layer completeness cannot be confirmed.")
        : ("清单内 " + savedOriginalsCount + "/" + listedExpectedCount + " 份原件已保存，但本层" + gapParts.join("，且") + "，无法确认整层原件齐备。");
      origNote = isEn
        ? "Thumbnails do not replace originals and are not used to infer a total."
        : "缩略图不等同于原件，不会按缩略图推算应有总数。";
    } else {
      origStatus = "unverifiable";
      origBadge = isEn ? "Cannot Verify" : "无法确认";
      origSummary = isEn
        ? ("No expected photo checklist is available, so original completeness cannot be confirmed (" + savedOriginalsCount + " original(s) and " + thumbEntryIds.size + " thumbnail(s) stored locally).")
        : ("没有预期照片清单，无法确认原件是否齐备（本机已存原件 " + savedOriginalsCount + " 份、缩略图 " + thumbEntryIds.size + " 张）。");
      var unverNotes = [];
      if (damagedUnlistedCount > 0) {
        unverNotes.push(isEn
          ? (damagedUnlistedCount + " stored original file(s) appear incomplete or truncated.")
          : ("检测到 " + damagedUnlistedCount + " 份本机原件文件残缺。"));
      }
      if (thumbnailsWithoutOriginalCount > 0) {
        unverNotes.push(isEn
          ? (thumbnailsWithoutOriginalCount + " record(s) have thumbnails without originals; thumbnails do not count as originals.")
          : ("有 " + thumbnailsWithoutOriginalCount + " 条记录仅有缩略图而无原件，缩略图不等同于原件。"));
      }
      origNote = unverNotes.join(" ");
    }

    var otherAccessibleCount = appState.layers.filter(function (l) {
      return l && l.layerId !== targetLayerId && isLayerAccessible(l.layerId);
    }).length;
    var layerTitle = layerDef.displayName || targetLayerId;
    var scopeLabel = otherAccessibleCount > 0
      ? (isEn
        ? ("Current layer · " + layerTitle + " (this layer only; " + otherAccessibleCount + " other layer(s) not included)")
        : ("当前图层 · " + layerTitle + "（仅核对本层，不含其他 " + otherAccessibleCount + " 个图层）"))
      : (isEn
        ? ("Current layer · " + layerTitle + " (this layer only)")
        : ("当前图层 · " + layerTitle + "（仅核对本层）"));

    var report = {
      checkedAt: Date.now(),
      locale: appState.locale,
      scope: {
        kind: scopeKind,
        layerId: targetLayerId,
        layerName: layerTitle,
        workspaceScope: wsScope,
        accessible: true,
        excludesOtherLayers: true,
        excludesInaccessibleLayers: true,
        otherAccessibleLayerCount: otherAccessibleCount,
        label: scopeLabel
      },
      records: {
        status: recordsStatus,
        badge: recordsBadge,
        savedCount: recordsSavedCount,
        placedCount: placedCount,
        unplacedCount: unplacedCount,
        summary: recordsSummary
      },
      originals: {
        status: origStatus,
        badge: origBadge,
        hasExpectedManifest: hasExpectedManifest,
        hasCompleteExpectedManifest: hasExpectedManifest && !hasUnlistedMediaGap,
        expectedCount: expectedCount,
        listedExpectedCount: listedExpectedCount,
        savedCount: savedOriginalsCount,
        totalStoredOriginalsCount: layerOriginals.length,
        missingCount: missingCount,
        damagedCount: damagedCount,
        unlistedThumbOnlyCount: unlistedThumbOnlyCount,
        unlistedOriginalsCount: unlistedOriginalsCount,
        thumbnailsCount: thumbEntryIds.size,
        thumbnailsWithoutOriginalCount: thumbnailsWithoutOriginalCount,
        retryableHandleCount: retryableHandleCount,
        needsReselectCount: needsReselectCount,
        thumbnailFailedCount: thumbnailFailedCount,
        missingItems: missingItems,
        summary: origSummary,
        note: origNote
      },
      basemap: basemapReport,
      actions: {
        canRetryOriginals: missingCount > 0 && retryableHandleCount > 0,
        canReselectOriginals: missingCount > 0,
        canSwitchBasemapOffline: basemapReport.canSwitchToOffline
      }
    };

    lastOfflineReadinessReport = report;
    if (options.render !== false) renderOfflineReadinessPanel(report);
    return report;
  }

  function renderOfflineReadinessPanel(report) {
    var section = el("imp-offline-readiness");
    var scopeEl = el("offline-check-scope");
    var bodyEl = el("offline-check-body");
    if (!section || !bodyEl || !report) return;

    var isEn = appState.locale === "en";
    var activeFocusId = (document.activeElement && isNodeInside(bodyEl, document.activeElement) && document.activeElement.id)
      ? document.activeElement.id
      : "";

    var titleEl = el("imp-offline-title");
    if (titleEl) titleEl.textContent = tr("offlineCheckTitle", titleEl.textContent);
    var recheckBtn = el("btn-offline-recheck");
    if (recheckBtn) recheckBtn.textContent = tr("offlineRecheckBtn", recheckBtn.textContent);
    if (scopeEl) scopeEl.textContent = report.scope.label || "";

    var recBadgeCls = report.records.status === "available"
      ? "is-ready"
      : (report.records.status === "inaccessible" ? "is-error" : "is-unverifiable");
    var origBadgeCls = report.originals.status === "ready"
      ? "is-ready"
      : (report.originals.status === "incomplete" || report.originals.status === "inaccessible" ? "is-error" : "is-unverifiable");
    var baseBadgeCls = report.basemap.status === "online_only_unverified" ? "is-incomplete" : "is-unverifiable";

    var missingListHtml = "";
    if (report.originals.missingItems && report.originals.missingItems.length) {
      missingListHtml =
        '<div id="offline-missing-list" class="imp-offline-missing-list">' +
        report.originals.missingItems.slice(0, 20).map(function (it) {
          var handleLabel = it.hasFileHandle
            ? (isEn ? "Ready to retry" : "可直接重试")
            : (isEn ? "Reselect photo" : "需重选原图");
          var thumbHint = it.damagedOnDisk
            ? (isEn ? "Incomplete file" : "原件残缺")
            : (it.hasThumbnail
              ? (isEn ? "Thumbnail only" : "仅有缩略图")
              : (isEn ? "Missing original" : "缺原件"));
          return (
            '<div class="imp-recovery-row" data-offline-missing-entry="' + escapeHtml(it.entryId) + '">' +
              '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><strong>' + escapeHtml(it.fileName || it.title) + '</strong></span>' +
              '<span class="mono" style="font-size:10.5px;color:var(--ink-muted);">' + escapeHtml(thumbHint) + '</span>' +
              '<span class="imp-recovery-handle-tag">' + escapeHtml(handleLabel) + '</span>' +
            '</div>'
          );
        }).join("") +
        (report.originals.missingItems.length > 20
          ? ('<div class="imp-offline-note">' + (isEn ? ("… and " + (report.originals.missingItems.length - 20) + " more missing") : ("… 其余 " + (report.originals.missingItems.length - 20) + " 份缺失")) + '</div>')
          : "") +
        '</div>';
    }

    var origActionsHtml = "";
    if (report.actions.canRetryOriginals || report.actions.canReselectOriginals) {
      origActionsHtml =
        '<div class="imp-offline-actions">' +
          (report.actions.canRetryOriginals
            ? ('<button id="btn-offline-retry-originals" class="btn-primary" type="button" style="height:28px;padding:0 10px;font-size:11.5px;">' +
                (isEn ? ("Retry Missing (" + report.originals.retryableHandleCount + ")") : ("重试补齐 (" + report.originals.retryableHandleCount + ")")) +
              '</button>')
            : "") +
          (report.actions.canReselectOriginals
            ? ('<button id="btn-offline-reselect-originals" class="' + (report.actions.canRetryOriginals ? "mini-action-btn" : "btn-primary") + '" type="button"' +
                (report.actions.canRetryOriginals ? "" : ' style="height:28px;padding:0 10px;font-size:11.5px;"') + '>' +
                (isEn ? ("Reselect Photos (" + report.originals.missingCount + ")") : ("重新选择原图 (" + report.originals.missingCount + ")")) +
              '</button>')
            : "") +
        '</div>';
    }

    var basemapActionHtml = report.actions.canSwitchBasemapOffline
      ? ('<div class="imp-offline-actions">' +
          '<button id="btn-offline-switch-basemap" class="mini-action-btn" type="button">' +
            (isEn ? "Switch to Offline Map Preview" : "切换离线底图预览") +
          '</button>' +
        '</div>')
      : "";

    bodyEl.innerHTML =
      '<div id="offline-check-records" class="imp-offline-row" data-offline-status="' + escapeHtml(report.records.status) + '">' +
        '<div class="imp-offline-row-head">' +
          '<span class="imp-offline-row-title">' + (isEn ? "Records" : "地点记录") + '</span>' +
          '<span class="imp-offline-badge ' + recBadgeCls + '">' + escapeHtml(report.records.badge) + '</span>' +
        '</div>' +
        '<div class="imp-offline-detail">' + escapeHtml(report.records.summary) + '</div>' +
      '</div>' +
      '<div id="offline-check-originals" class="imp-offline-row" data-offline-status="' + escapeHtml(report.originals.status) + '" data-offline-missing="' + String(report.originals.missingCount) + '" data-offline-expected="' + (report.originals.expectedCount === null ? "" : String(report.originals.expectedCount)) + '" data-offline-saved="' + String(report.originals.savedCount) + '">' +
        '<div class="imp-offline-row-head">' +
          '<span class="imp-offline-row-title">' + (isEn ? "Photo Originals" : "照片原件") + '</span>' +
          '<span class="imp-offline-badge ' + origBadgeCls + '">' + escapeHtml(report.originals.badge) + '</span>' +
        '</div>' +
        '<div class="imp-offline-detail">' + escapeHtml(report.originals.summary) + '</div>' +
        (report.originals.note ? ('<div class="imp-offline-note">' + escapeHtml(report.originals.note) + '</div>') : "") +
        missingListHtml +
        origActionsHtml +
      '</div>' +
      '<div id="offline-check-basemap" class="imp-offline-row" data-offline-status="' + escapeHtml(report.basemap.status) + '">' +
        '<div class="imp-offline-row-head">' +
          '<span class="imp-offline-row-title">' + (isEn ? "Basemap" : "底图") + '</span>' +
          '<span class="imp-offline-badge ' + baseBadgeCls + '">' + escapeHtml(report.basemap.badge) + '</span>' +
        '</div>' +
        '<div class="imp-offline-detail">' + escapeHtml(report.basemap.summary) + '</div>' +
        (report.basemap.detail ? ('<div class="imp-offline-note">' + escapeHtml(report.basemap.detail) + '</div>') : "") +
        basemapActionHtml +
      '</div>';

    var targetLayerId = report.scope.layerId;
    var retryBtn = el("btn-offline-retry-originals");
    if (retryBtn) {
      retryBtn.onclick = function () {
        retryPendingPhotoMedia({ layerId: targetLayerId, fromOfflineCheck: true });
      };
    }
    var reselectBtn = el("btn-offline-reselect-originals");
    if (reselectBtn) {
      reselectBtn.onclick = function () {
        offlineReselectTargetLayerId = targetLayerId;
        var inp = el("import-offline-reselect-input");
        if (inp) { inp.value = ""; inp.click(); }
      };
    }
    var switchBaseBtn = el("btn-offline-switch-basemap");
    if (switchBaseBtn) {
      switchBaseBtn.onclick = function () {
        applyBasemap("offline");
        refreshOfflineReadinessPanel({ announce: true });
      };
    }

    // Preserve keyboard focus ONLY if it was already inside #offline-check-body before re-render
    if (activeFocusId) {
      var nextFocus = el(activeFocusId);
      if (nextFocus && !nextFocus.disabled && typeof nextFocus.focus === "function") {
        nextFocus.focus();
      } else if (recheckBtn && typeof recheckBtn.focus === "function") {
        recheckBtn.focus();
      }
    }
  }

  function refreshOfflineReadinessPanel(opts) {
    var options = opts && typeof opts === "object" ? opts : {};
    var mySeq = ++offlineReadinessRenderSeq;
    var wsRef = workspace;
    var epoch = accessState.epoch;
    return inspectOfflineReadiness({ layerId: options.layerId, render: false }).then(function (report) {
      if (mySeq !== offlineReadinessRenderSeq || wsRef !== workspace || epoch !== accessState.epoch) return report;
      renderOfflineReadinessPanel(report);
      if (options.announce && el("modal-import")?.classList.contains("open") && el("imp-pane-backup")?.classList.contains("active")) {
        var announceMsg = report.scope.label + " · " + report.records.badge + " · " + report.originals.badge + " · " + report.basemap.badge;
        announceImportStatus(announceMsg, report.originals.missingCount > 0);
      }
      return report;
    }).catch(function () { return null; });
  }

  function formatPhotoTriStateSummary(report) {
    if (!report) return "";
    var isEn = appState.locale === "en";
    if (isEn) {
      return "Records: " + report.records.saved + " saved / " + report.records.pending + " pending / " + report.records.failed + " failed" +
        " · Thumbnails: " + report.thumbnails.saved + " saved / " + report.thumbnails.pending + " pending / " + report.thumbnails.failed + " failed" +
        (report.thumbnails.skipped ? (" / " + report.thumbnails.skipped + " skipped") : "") +
        " · Originals: " + report.originals.saved + " saved / " + report.originals.pending + " pending / " + report.originals.failed + " failed" +
        (report.originals.skipped ? (" / " + report.originals.skipped + " skipped") : "");
    }
    return "记录：" + report.records.saved + " 成功 / " + report.records.pending + " 待处理 / " + report.records.failed + " 失败" +
      " · 缩略图：" + report.thumbnails.saved + " 成功 / " + report.thumbnails.pending + " 待处理 / " + report.thumbnails.failed + " 失败" +
      (report.thumbnails.skipped ? (" / " + report.thumbnails.skipped + " 跳过") : "") +
      " · 原件：" + report.originals.saved + " 成功 / " + report.originals.pending + " 待处理 / " + report.originals.failed + " 失败" +
      (report.originals.skipped ? (" / " + report.originals.skipped + " 跳过") : "");
  }

  function renderPhotoRecoveryPanel(extraNotice) {
    var panel = el("imp-photo-recovery");
    if (!panel) return;
    if (!photoMediaRecoveryItems.length) {
      panel.hidden = true;
      panel.innerHTML = "";
      return;
    }
    var isEn = appState.locale === "en";
    var missingHandles = photoMediaRecoveryItems.filter(function (it) { return !activeSessionPhotoFiles.has(it.entryId); }).length;
    var failedCount = photoMediaRecoveryItems.filter(function (it) { return it.thumbnailStatus === "failed" || it.originalStatus === "failed"; }).length;
    var pendingCount = photoMediaRecoveryItems.length - failedCount;
    var reportLine = lastPhotoImportReport ? ('<div style="font-size:11.5px;color:var(--ink-secondary);">' + escapeHtml(formatPhotoTriStateSummary(lastPhotoImportReport)) + '</div>') : "";
    var handleHint = missingHandles > 0
      ? (isEn
        ? (missingHandles + " photo file handles cannot be restored automatically. Please re-select missing photos; StarMap verifies content digests (SHA-256) and fills ONLY missing media without duplicating records.")
        : ("有 " + missingHandles + " 张待补照片无法自动恢复文件句柄（例如重启后）。请点击「重新选择待补照片」，系统将按内容摘要（SHA-256）严格核对并仅补齐缺项，不会重复写入地点记录。"))
      : (isEn
        ? (photoMediaRecoveryItems.length + " photos have pending/failed thumbnails or originals. Retry fills only missing media without duplicating records.")
        : ("待补照片清单共 " + photoMediaRecoveryItems.length + " 项（失败 " + failedCount + " / 待处理 " + pendingCount + "）。重试仅补齐缺失的缩略图或原件，不会重复写记录。"));
    var rowsHtml = photoMediaRecoveryItems.slice(0, 30).map(function (it) {
      var stLabel = (isEn ? "Thumb:" : "缩略图:") + it.thumbnailStatus + " · " + (isEn ? "Orig:" : "原件:") + it.originalStatus;
      var handleTag = activeSessionPhotoFiles.has(it.entryId)
        ? (isEn ? "Handle ready" : "句柄可用")
        : (isEn ? "Reselect required" : "需重选文件");
      return (
        '<div class="imp-recovery-row" data-recovery-entry="' + escapeHtml(it.entryId) + '">' +
          '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><strong>' + escapeHtml(it.fileName || it.title) + '</strong></span>' +
          '<span class="mono" style="font-size:10.5px;color:var(--ink-muted);">' + escapeHtml(stLabel) + '</span>' +
          '<span class="imp-recovery-handle-tag">' + escapeHtml(handleTag) + '</span>' +
        '</div>'
      );
    }).join("") + (photoMediaRecoveryItems.length > 30
      ? ('<div style="font-size:11px;color:var(--ink-muted);padding:4px 6px;">' + (isEn ? ("… and " + (photoMediaRecoveryItems.length - 30) + " more pending items") : ("… 其余 " + (photoMediaRecoveryItems.length - 30) + " 项待补")) + '</div>')
      : "");

    panel.hidden = false;
    panel.innerHTML =
      '<div class="imp-recovery-head">' +
        '<strong>' + (isEn ? ("Pending Photo Media Recovery (" + photoMediaRecoveryItems.length + ")") : ("待补照片持久化清单（" + photoMediaRecoveryItems.length + " 项）")) + '</strong>' +
        '<div class="imp-recovery-actions">' +
          '<button id="btn-imp-recovery-retry" class="mini-action-btn" type="button" aria-describedby="imp-recovery-hint">' + (isEn ? "Retry Missing" : "重试待补项") + '</button>' +
          '<button id="btn-imp-recovery-reselect" class="btn-primary" type="button" aria-describedby="imp-recovery-hint" style="height:28px;padding:0 10px;font-size:11.5px;">' + (isEn ? "Reselect Missing Photos" : "重新选择待补照片") + '</button>' +
          '<button id="btn-imp-recovery-clear" class="mini-action-btn" type="button">' + (isEn ? "Dismiss List" : "忽略清单") + '</button>' +
        '</div>' +
      '</div>' +
      reportLine +
      '<div id="imp-recovery-hint" role="status" aria-live="polite" style="font-size:11.5px;color:var(--ink-secondary);line-height:1.5;">' + escapeHtml(extraNotice || handleHint) + '</div>' +
      '<div class="imp-recovery-list">' + rowsHtml + '</div>';

    var retryBtn = el("btn-imp-recovery-retry");
    if (retryBtn) retryBtn.onclick = function () { retryPendingPhotoMedia(); };
    var reselectBtn = el("btn-imp-recovery-reselect");
    if (reselectBtn) reselectBtn.onclick = function () {
      var inp = el("import-recovery-photo-input");
      if (inp) { inp.value = ""; inp.click(); }
    };
    var clearBtn = el("btn-imp-recovery-clear");
    if (clearBtn) clearBtn.onclick = function () {
      photoMediaRecoveryItems = [];
      activeSessionPhotoFiles.clear();
      savePhotoRecoveryManifest();
      renderPhotoRecoveryPanel();
      if (el("modal-import")?.classList.contains("open")) refreshOfflineReadinessPanel();
    };
  }

  async function generatePhotoThumbnail(file) {
    var url = URL.createObjectURL(file);
    var canvas = null;
    try {
      var img = new Image();
      img.src = url;
      await img.decode();
      var scale = Math.min(1, 1024 / Math.max(img.width || 1, img.height || 1));
      canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round((img.width || 1) * scale));
      canvas.height = Math.max(1, Math.round((img.height || 1) * scale));
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      var dataUrl = canvas.toDataURL("image/jpeg", 0.82);
      return { dataUrl: dataUrl, width: canvas.width, height: canvas.height };
    } finally {
      URL.revokeObjectURL(url);
      if (canvas) { canvas.width = 0; canvas.height = 0; }
    }
  }

  function tallyPhotoMediaReport(items, recordsTotal, skippedCount, hitDiskFull) {
    var thumbSaved = 0, thumbPending = 0, thumbFailed = 0;
    var origSaved = 0, origPending = 0, origFailed = 0;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.thumbnailStatus === "saved") thumbSaved++;
      else if (it.thumbnailStatus === "failed") thumbFailed++;
      else if (it.thumbnailStatus === "pending") thumbPending++;

      if (it.originalStatus === "saved") origSaved++;
      else if (it.originalStatus === "failed") origFailed++;
      else if (it.originalStatus === "pending") origPending++;
    }
    return {
      batchSize: PHOTO_MEDIA_BATCH_SIZE,
      records: { saved: recordsTotal, pending: 0, failed: 0 },
      thumbnails: { saved: thumbSaved, pending: thumbPending, failed: thumbFailed, skipped: skippedCount || 0 },
      originals: { saved: origSaved, pending: origPending, failed: origFailed, skipped: skippedCount || 0 },
      diskFull: Boolean(hitDiskFull),
      pendingRecoveryCount: photoMediaRecoveryItems.length
    };
  }

  function upsertRecoveryItem(item) {
    var idx = photoMediaRecoveryItems.findIndex(function (x) { return x.entryId === item.entryId; });
    var snap = Object.assign(serializeRecoveryItem(item), {
      hasFileHandle: activeSessionPhotoFiles.has(item.entryId),
      needsReselect: !activeSessionPhotoFiles.has(item.entryId)
    });
    if (idx >= 0) photoMediaRecoveryItems[idx] = snap;
    else photoMediaRecoveryItems.push(snap);
  }

  function removeRecoveryItem(entryId) {
    photoMediaRecoveryItems = photoMediaRecoveryItems.filter(function (x) { return x.entryId !== entryId; });
    activeSessionPhotoFiles.delete(entryId);
  }

  async function persistPhotoMediaItems(items, opts) {
    opts = opts || {};
    var recordsSavedTotal = opts.recordsSavedTotal != null ? opts.recordsSavedTotal : 0;
    var hitDiskFull = false;
    var anyOriginalSaved = false;

    for (var start = 0; start < items.length; start += PHOTO_MEDIA_BATCH_SIZE) {
      if (hitDiskFull) break;
      var end = Math.min(items.length, start + PHOTO_MEDIA_BATCH_SIZE);
      for (var i = start; i < end; i++) {
        var item = items[i];
        if (hitDiskFull) {
          if (item.thumbnailStatus !== "saved") item.thumbnailStatus = "pending";
          if (item.originalStatus !== "saved") item.originalStatus = "pending";
          upsertRecoveryItem(item);
          continue;
        }

        var file = activeSessionPhotoFiles.get(item.entryId) || null;
        if (!file) {
          item.hasFileHandle = false;
          item.needsReselect = true;
          if (item.thumbnailStatus !== "saved") item.thumbnailStatus = "pending";
          if (item.originalStatus !== "saved") item.originalStatus = "pending";
          upsertRecoveryItem(item);
          continue;
        }

        var rawBuf = null;
        var actualSha = "";
        try {
          rawBuf = await file.arrayBuffer();
          actualSha = await computeSha256Hex(rawBuf);
        } catch (readErr) {
          activeSessionPhotoFiles.delete(item.entryId);
          item.hasFileHandle = false;
          item.needsReselect = true;
          var rMsg = String((readErr && readErr.message) || "文件句柄不可读取");
          if (item.thumbnailStatus !== "saved") { item.thumbnailStatus = "failed"; item.thumbnailError = rMsg; }
          if (item.originalStatus !== "saved") { item.originalStatus = "failed"; item.originalError = rMsg; }
          upsertRecoveryItem(item);
          continue;
        }

        if (item.expectedSha256 && actualSha !== item.expectedSha256) {
          activeSessionPhotoFiles.delete(item.entryId);
          item.hasFileHandle = false;
          item.needsReselect = true;
          var mismatchMsg = "文件内容摘要不匹配";
          if (item.thumbnailStatus !== "saved") { item.thumbnailStatus = "failed"; item.thumbnailError = mismatchMsg; }
          if (item.originalStatus !== "saved") { item.originalStatus = "failed"; item.originalError = mismatchMsg; }
          upsertRecoveryItem(item);
          continue;
        }
        if (!item.expectedSha256) item.expectedSha256 = actualSha;

        // 1) Thumbnail generation & persistence (independent of original so corrupt codec still retains original)
        if (item.thumbnailStatus !== "saved") {
          var thumbData = null;
          try {
            thumbData = await generatePhotoThumbnail(file);
          } catch (decodeErr) {
            item.thumbnailStatus = "failed";
            item.thumbnailError = String((decodeErr && decodeErr.message) || "缩略图解码失败");
          }
          if (thumbData) {
            try {
              var thumbSha = await computeSha256Hex(new TextEncoder().encode(thumbData.dataUrl));
              await workspace.saveMedia(item.entryId, {
                dataUrl: thumbData.dataUrl,
                mediaId: item.mediaId,
                sha256: thumbSha,
                width: thumbData.width,
                height: thumbData.height,
                createdAt: Date.now()
              }, null);
              localPhotos[item.entryId] = thumbData.dataUrl;
              item.thumbnailStatus = "saved";
              item.thumbnailError = "";
            } catch (thumbWriteErr) {
              var twMsg = String((thumbWriteErr && thumbWriteErr.message) || "缩略图保存失败");
              item.thumbnailStatus = "failed";
              item.thumbnailError = twMsg;
              if (isDiskFullError(thumbWriteErr)) {
                hitDiskFull = true;
                if (item.originalStatus !== "saved") {
                  item.originalStatus = "failed";
                  item.originalError = twMsg;
                }
                upsertRecoveryItem(item);
                break;
              }
            }
          }
        }

        // 2) Original persistence -> emit starmap:photo-saved ONLY AFTER original truly lands in storage
        if (!hitDiskFull && item.originalStatus !== "saved") {
          try {
            await workspace.saveMedia(item.entryId, null, {
              mediaId: item.mediaId,
              blob: file,
              name: item.fileName || file.name,
              type: item.fileType || file.type,
              size: rawBuf.byteLength,
              sha256: actualSha,
              createdAt: Date.now()
            });
            item.originalStatus = "saved";
            item.originalError = "";
            anyOriginalSaved = true;
            window.dispatchEvent(new CustomEvent("starmap:photo-saved", {
              detail: { entryId: item.entryId, scope: workspace.scope, mediaId: item.mediaId }
            }));
          } catch (origWriteErr) {
            var owMsg = String((origWriteErr && origWriteErr.message) || "原件保存失败");
            item.originalStatus = "failed";
            item.originalError = owMsg;
            if (isDiskFullError(origWriteErr)) {
              hitDiskFull = true;
              upsertRecoveryItem(item);
              break;
            }
          }
        }

        if (item.thumbnailStatus === "saved" && item.originalStatus === "saved") {
          removeRecoveryItem(item.entryId);
        } else {
          upsertRecoveryItem(item);
        }
      }

      // If disk full interrupted mid-batch, ensure all unattempted items stay explicitly pending in recovery manifest
      if (hitDiskFull) {
        for (var rem = start; rem < items.length; rem++) {
          var remItem = items[rem];
          if (remItem.thumbnailStatus === "saved" && remItem.originalStatus === "saved") continue;
          if (remItem.thumbnailStatus !== "saved" && remItem.thumbnailStatus !== "failed") remItem.thumbnailStatus = "pending";
          if (remItem.originalStatus !== "saved" && remItem.originalStatus !== "failed") remItem.originalStatus = "pending";
          upsertRecoveryItem(remItem);
        }
      }

      await savePhotoRecoveryManifest();
      // Yield between bounded batches so UI and timers stay responsive
      if (!hitDiskFull && end < items.length) {
        await new Promise(function (resolve) { setTimeout(resolve, 0); });
      }
    }

    var report = tallyPhotoMediaReport(items, recordsSavedTotal, 0, hitDiskFull);
    lastPhotoImportReport = report;
    return { report: report, anyOriginalSaved: anyOriginalSaved, hitDiskFull: hitDiskFull };
  }

  async function retryPendingPhotoMedia(opts) {
    if (photoRecoveryBusy || importCommitInFlight) return { ok: false, busy: true };
    var options = opts && typeof opts === "object" ? opts : {};
    var scopeLayerId = typeof options.layerId === "string" && options.layerId.trim() ? options.layerId.trim() : "";
    if (scopeLayerId && !isLayerAccessible(scopeLayerId)) {
      return { ok: false, inaccessible: true, needsReselect: false, missingHandleCount: 0, remainingCount: 0 };
    }
    photoRecoveryBusy = true;
    try {
      await reconcilePhotoRecoveryOnBoot();
      if (scopeLayerId) {
        await hydrateMissingExpectedIntoRecovery(scopeLayerId);
      }
      var scopedItems = scopeLayerId
        ? photoMediaRecoveryItems.filter(function (it) { return it && it.layerId === scopeLayerId && isLayerAccessible(it.layerId); })
        : photoMediaRecoveryItems.filter(function (it) { return it && isLayerAccessible(it.layerId); });

      if (!scopedItems.length) {
        var emptyReport = tallyPhotoMediaReport([], 0, 0, false);
        lastPhotoImportReport = emptyReport;
        renderPhotoRecoveryPanel();
        if (options.fromOfflineCheck || el("modal-import")?.classList.contains("open")) {
          await refreshOfflineReadinessPanel({ layerId: scopeLayerId || undefined, announce: Boolean(options.fromOfflineCheck) });
        }
        return Object.assign({ ok: true, needsReselect: false, missingHandleCount: 0, remainingCount: 0 }, emptyReport);
      }

      var withHandles = [];
      var missingHandles = [];
      for (var i = 0; i < scopedItems.length; i++) {
        var it = scopedItems[i];
        if (activeSessionPhotoFiles.has(it.entryId)) withHandles.push(Object.assign({}, it));
        else missingHandles.push(it);
      }

      if (!withHandles.length) {
        var isEn = appState.locale === "en";
        var promptMsg = isEn
          ? ("Cannot restore " + missingHandles.length + " photo file handles after restart. Click \"Reselect Missing Photos\" to fill only missing items without duplicating records.")
          : ("无法恢复 " + missingHandles.length + " 张照片的文件句柄（重启后需重新授权），请点击「重新选择待补照片」仅补齐缺项，不会重复写入记录。");
        setImportStatusBanner("photos", promptMsg, "warn");
        if (options.fromOfflineCheck || el("imp-pane-backup")?.classList.contains("active")) {
          setBackupStatusBanner(promptMsg, "warn");
        }
        renderPhotoRecoveryPanel(promptMsg);
        showToast(promptMsg);
        var pendingOnlyReport = tallyPhotoMediaReport(scopedItems, 0, 0, false);
        lastPhotoImportReport = pendingOnlyReport;
        if (options.fromOfflineCheck || el("modal-import")?.classList.contains("open")) {
          await refreshOfflineReadinessPanel({ layerId: scopeLayerId || undefined, announce: Boolean(options.fromOfflineCheck) });
        }
        return Object.assign({
          ok: false,
          needsReselect: true,
          missingHandleCount: missingHandles.length,
          savedCount: 0,
          remainingCount: scopedItems.length,
          report: pendingOnlyReport
        }, pendingOnlyReport);
      }

      var outcome = await persistPhotoMediaItems(withHandles, { recordsSavedTotal: 0 });
      if (outcome.anyOriginalSaved) {
        window.dispatchEvent(new CustomEvent("starmap:local-commit"));
      }
      renderPhotoRecoveryPanel();
      renderAll();
      var remainingScoped = scopeLayerId
        ? photoMediaRecoveryItems.filter(function (x) { return x && x.layerId === scopeLayerId && isLayerAccessible(x.layerId); })
        : photoMediaRecoveryItems.filter(function (x) { return x && isLayerAccessible(x.layerId); });
      var summary = formatPhotoTriStateSummary(outcome.report);
      setImportStatusBanner("photos", summary, remainingScoped.length > 0 ? "error" : "warn");
      if (options.fromOfflineCheck || el("imp-pane-backup")?.classList.contains("active")) {
        setBackupStatusBanner(summary, remainingScoped.length > 0 ? "error" : "warn");
      }
      showToast(summary);
      if (options.fromOfflineCheck || el("modal-import")?.classList.contains("open")) {
        await refreshOfflineReadinessPanel({ layerId: scopeLayerId || undefined, announce: Boolean(options.fromOfflineCheck) });
      }
      return Object.assign({
        ok: remainingScoped.length === 0,
        needsReselect: remainingScoped.some(function (x) { return !activeSessionPhotoFiles.has(x.entryId); }),
        missingHandleCount: remainingScoped.filter(function (x) { return !activeSessionPhotoFiles.has(x.entryId); }).length,
        remainingCount: remainingScoped.length,
        report: outcome.report
      }, outcome.report);
    } finally {
      photoRecoveryBusy = false;
    }
  }

  async function reselectPendingPhotoMedia(fileList, opts) {
    if (photoRecoveryBusy || importCommitInFlight) return { ok: false, busy: true };
    var options = opts && typeof opts === "object" ? opts : {};
    var scopeLayerId = typeof options.layerId === "string" && options.layerId.trim() ? options.layerId.trim() : "";
    if (scopeLayerId && !isLayerAccessible(scopeLayerId)) {
      return {
        ok: false,
        inaccessible: true,
        matchedCount: 0,
        ignoredAlreadySavedCount: 0,
        mismatchedCount: 0,
        unmatchedCount: 0,
        remainingCount: 0
      };
    }
    photoRecoveryBusy = true;
    try {
      await reconcilePhotoRecoveryOnBoot();
      await hydrateMissingExpectedIntoRecovery(scopeLayerId || "");
      var files = Array.from(fileList || []).filter(Boolean);
      var candidates = scopeLayerId
        ? photoMediaRecoveryItems.filter(function (it) { return it && it.layerId === scopeLayerId && isLayerAccessible(it.layerId); })
        : photoMediaRecoveryItems.filter(function (it) { return it && isLayerAccessible(it.layerId); });

      if (!candidates.length || !files.length) {
        if (options.fromOfflineCheck || el("modal-import")?.classList.contains("open")) {
          await refreshOfflineReadinessPanel({ layerId: scopeLayerId || undefined });
        }
        return {
          ok: candidates.length === 0,
          matchedCount: 0,
          ignoredAlreadySavedCount: 0,
          mismatchedCount: 0,
          unmatchedCount: 0,
          remainingCount: candidates.length
        };
      }

      var alreadySavedShas = new Set();
      var expectedSizeByMedia = buildExpectedSizeByMediaMap();
      try {
        var existingOriginals = await workspace.originals();
        for (var o = 0; o < existingOriginals.length; o++) {
          var og = existingOriginals[o];
          if (!og || !og.sha256 || !isPersistedOriginalUsable(og, og.mediaId ? expectedSizeByMedia.get(og.mediaId) : null)) continue;
          var wsEntry = workspace.rows.entries.get(og.entryId);
          if (!wsEntry || !isLayerAccessible(wsEntry.layerId)) continue;
          if (scopeLayerId && wsEntry.layerId !== scopeLayerId) continue;
          alreadySavedShas.add(og.sha256);
        }
      } catch (_) {}

      var pendingByName = new Map();
      for (var p = 0; p < candidates.length; p++) {
        var pit = candidates[p];
        if (pit.fileName) {
          var arr = pendingByName.get(pit.fileName) || [];
          arr.push(pit);
          pendingByName.set(pit.fileName, arr);
        }
      }

      var matchedItems = [];
      var matchedEntryIds = new Set();
      var ignoredAlreadySavedCount = 0;
      var mismatchedCount = 0;
      var unmatchedCount = 0;

      for (var i = 0; i < files.length; i++) {
        var file = files[i];
        var buf;
        try {
          buf = await file.arrayBuffer();
        } catch (_) {
          unmatchedCount++;
          continue;
        }
        var sha = await computeSha256Hex(buf);
        // Strictly match pending items by exact content SHA-256 digest!
        // Same filename + same byte length with different content MUST NOT match.
        var match = null;
        for (var k = 0; k < candidates.length; k++) {
          var cand = candidates[k];
          if (matchedEntryIds.has(cand.entryId)) continue;
          if (cand.expectedSha256 && cand.expectedSha256 === sha) {
            match = cand;
            break;
          }
        }
        if (match) {
          matchedEntryIds.add(match.entryId);
          activeSessionPhotoFiles.set(match.entryId, file);
          match.hasFileHandle = true;
          match.needsReselect = false;
          matchedItems.push(Object.assign({}, match));
        } else if (file.name && pendingByName.has(file.name)) {
          mismatchedCount++;
        } else if (alreadySavedShas.has(sha)) {
          ignoredAlreadySavedCount++;
        } else {
          unmatchedCount++;
        }
      }

      var outcome = null;
      if (matchedItems.length) {
        outcome = await persistPhotoMediaItems(matchedItems, { recordsSavedTotal: 0 });
        if (outcome.anyOriginalSaved) {
          window.dispatchEvent(new CustomEvent("starmap:local-commit"));
        }
      }

      var remainingScoped = scopeLayerId
        ? photoMediaRecoveryItems.filter(function (it) { return it && it.layerId === scopeLayerId && isLayerAccessible(it.layerId); })
        : photoMediaRecoveryItems.filter(function (it) { return it && isLayerAccessible(it.layerId); });

      var isEn = appState.locale === "en";
      var noticeParts = [];
      if (matchedItems.length) {
        noticeParts.push(isEn
          ? ("Matched & processed " + matchedItems.length + " missing photos (0 duplicate records)")
          : ("已匹配并补齐 " + matchedItems.length + " 项缺失照片（0 重复记录）"));
      }
      if (ignoredAlreadySavedCount > 0) {
        noticeParts.push(isEn
          ? ("Ignored " + ignoredAlreadySavedCount + " already-persisted photos")
          : ("跳过已入库照片 " + ignoredAlreadySavedCount + " 张"));
      }
      if (mismatchedCount > 0) {
        noticeParts.push(isEn
          ? ("Rejected " + mismatchedCount + " file(s) with mismatched SHA-256 content digest")
          : ("拒绝 " + mismatchedCount + " 个内容摘要不匹配的文件（同名同长度但内容不同不予误配）"));
      }
      var notice = noticeParts.join(" · ");
      if (notice) {
        var lvl = mismatchedCount > 0 || remainingScoped.length > 0 ? "error" : "warn";
        setImportStatusBanner("photos", notice, lvl);
        if (options.fromOfflineCheck || el("imp-pane-backup")?.classList.contains("active")) {
          setBackupStatusBanner(notice, lvl);
        }
        showToast(notice);
      }
      renderPhotoRecoveryPanel(notice || undefined);
      renderAll();
      if (options.fromOfflineCheck || el("modal-import")?.classList.contains("open")) {
        await refreshOfflineReadinessPanel({ layerId: scopeLayerId || undefined, announce: Boolean(options.fromOfflineCheck) });
      }
      return {
        ok: remainingScoped.length === 0 && mismatchedCount === 0,
        matchedCount: matchedItems.length,
        ignoredAlreadySavedCount: ignoredAlreadySavedCount,
        mismatchedCount: mismatchedCount,
        unmatchedCount: unmatchedCount,
        remainingCount: remainingScoped.length,
        report: outcome ? outcome.report : null
      };
    } finally {
      photoRecoveryBusy = false;
      if (el("import-recovery-photo-input")) el("import-recovery-photo-input").value = "";
      if (el("import-offline-reselect-input")) el("import-offline-reselect-input").value = "";
    }
  }

  async function handleImportPhotoFiles(fileList) {
    if (!localIO) return null;
    var mySession = importSessionId;
    var mySeq = ++photoReadSeq;
    var myInputVer = ++photoInputVersion;
    var targetLayerId = getImportTargetLayerId();
    var wsRef = workspace;
    invalidateImportBatch("photos", "clear");

    if (!fileList || !fileList.length) {
      invalidateImportBatch("photos", "empty_input");
      return null;
    }
    var files = Array.from(fileList).filter(function (f) { return f && (!f.type || f.type.startsWith("image/")); });
    if (!files.length) {
      invalidateImportBatch("photos", "parse_failed");
      return null;
    }

    var parsedItems = [];
    var fileKeys = [];
    for (var i = 0; i < files.length; i++) {
      var file = files[i];
      var buf;
      try {
        buf = await file.arrayBuffer();
      } catch (err) {
        if (mySession !== importSessionId || mySeq !== photoReadSeq || wsRef !== workspace) {
          return { ok: false, stale: true };
        }
        invalidateImportBatch("photos", "parse_failed", {
          statusMessage: (appState.locale === "en" ? "Failed to read photo: " : "读取照片失败：") + (file.name || ("#" + (i + 1)))
        });
        return { ok: false, error: err && err.message ? err.message : "read_failed" };
      }
      if (mySession !== importSessionId || mySeq !== photoReadSeq || wsRef !== workspace || targetLayerId !== getImportTargetLayerId()) {
        return { ok: false, stale: true };
      }
      var exif = localIO.parseExifFromJpeg(buf);
      var sha256 = await computeSha256Hex(buf);
      if (mySession !== importSessionId || mySeq !== photoReadSeq || wsRef !== workspace || targetLayerId !== getImportTargetLayerId()) {
        return { ok: false, stale: true };
      }
      var baseTitle = String(file.name || ("照片 " + (i + 1))).replace(/\.[^.]+$/, "");
      fileKeys.push(describeFileKey(file) + "|" + sha256);
      parsedItems.push({
        selected: true,
        rowIndex: i,
        plannedEntryId: generateUuidV4(),
        plannedMediaId: generateUuidV4(),
        fileName: String(file.name || (baseTitle + ".jpg")),
        fileSize: buf.byteLength,
        fileType: String(file.type || ""),
        sha256: sha256,
        title: baseTitle,
        lat: exif.hasGps ? exif.lat : null,
        lon: exif.hasGps ? exif.lon : null,
        year: exif.year || (file.lastModified ? new Date(file.lastModified).getFullYear() : new Date().getFullYear()),
        date: exif.capturedDate || null,
        camera: exif.camera || "",
        note: exif.camera ? ("拍摄设备：" + exif.camera + (exif.capturedAt ? (" · " + exif.capturedAt) : "")) : "",
        file: file
      });
    }

    if (mySession !== importSessionId || mySeq !== photoReadSeq || wsRef !== workspace || targetLayerId !== getImportTargetLayerId()) {
      return { ok: false, stale: true };
    }

    annotateImportReviewFlags(parsedItems, targetLayerId);
    var sourceSig = hashStringPair(fileKeys.join("\n"));
    var batch = createEmptyImportBatch("photos");
    batch.status = "ready";
    batch.valid = true;
    batch.batchId = generateUuidV4();
    batch.sessionId = mySession;
    batch.readSeq = mySeq;
    batch.inputVersion = myInputVer;
    batch.sourceKind = "photos";
    batch.sourceKey = sourceSig;
    batch.format = "photos";
    batch.rawDigest = sourceSig;
    batch.targetLayerId = targetLayerId;
    batch.items = parsedItems;
    batch.workspaceRef = wsRef;
    importState.photos = batch;
    syncLegacyPendingArrays("photos");
    setImportStatusBanner("photos", "");
    renderImportPreviewForKind("photos");
    if (el("import-photo-input")) el("import-photo-input").value = "";
    if (el("import-folder-input")) el("import-folder-input").value = "";
    return { ok: true, count: parsedItems.length, batchId: batch.batchId };
  }

  function renderPdfInspectionPanel(pdfRes, filename, extractedCount, bindingMeta) {
    var panel = el("imp-pdf-panel");
    if (!panel) return;
    if (!pdfRes) {
      panel.hidden = true;
      panel.innerHTML = "";
      return;
    }
    var isEn = appState.locale === "en";
    var isScanned = pdfRes.classification === "scanned_pdf";
    var safeName = filename || "document.pdf";
    var badgeText = isScanned
      ? (isEn ? ("Scanned / Image PDF · " + pdfRes.totalPages + " pages (" + pdfRes.charsPerPage + " chars/pg)") : ("扫描型 / 图片型 PDF · 共 " + pdfRes.totalPages + " 页（平均 " + pdfRes.charsPerPage + " 字/页）"))
      : (isEn ? ("Text-Layer PDF · " + pdfRes.totalPages + " pages (" + pdfRes.charsPerPage + " chars/pg)") : ("文本型 PDF · 本机已提取 " + pdfRes.totalPages + " 页（平均 " + pdfRes.charsPerPage + " 字/页）"));
    var descText = isScanned
      ? (isEn
        ? "No embedded text layer detected (< 30 effective chars/page). Offline extraction cannot read rasterized scans directly; save as an unplaced local draft or pass to an optional multimodal OCR plugin."
        : "未检测到可用文字层（平均有效字符 < 30 字/页）。离线文本层解析无法直接读取扫描图片，可先保存为本机未定位档案草稿，或交由可选多模态 OCR 扩展处理。")
      : (extractedCount > 0
        ? (isEn
          ? ("Offline text layer extracted cleanly with " + extractedCount + " coordinate-bearing place candidates ready to import below.")
          : ("本机已无损提取文字层，并自动识别出 " + extractedCount + " 条含坐标的候选地点，可在下方直接勾选导入。"))
        : (isEn
          ? "Offline text layer extracted cleanly (0 explicit lat/lon pairs detected). You can copy the text or save it as an offline guide note in the active layer."
          : "本机已无损提取文字层（未包含显式经纬度坐标）。你可以复制纯文本，或一键存为当前图层的离线攻略笔记记录。"));

    var excerptHtml = !isScanned && pdfRes.text
      ? ('<div class="imp-pdf-excerpt">' + escapeHtml(pdfRes.text.slice(0, 1200)) + (pdfRes.text.length > 1200 ? "\n…" : "") + '</div>')
      : "";

    panel.hidden = false;
    panel.innerHTML =
      '<div class="imp-pdf-head">' +
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
          '<strong style="font-size:12.5px;color:var(--ink);">' + escapeHtml(safeName) + '</strong>' +
          '<span class="imp-pdf-badge ' + (isScanned ? "scanned-pdf" : "text-pdf") + '">' + escapeHtml(badgeText) + '</span>' +
        '</div>' +
        '<span style="font-size:11px;color:var(--ink-muted);">' + (isEn ? "0 bytes uploaded" : "0 字节上传云端") + '</span>' +
      '</div>' +
      '<div style="font-size:12px;color:var(--ink-secondary);line-height:1.55;">' + escapeHtml(descText) + '</div>' +
      excerptHtml +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;">' +
        (!isScanned && pdfRes.text ? '<button id="btn-imp-pdf-copy" class="mini-action-btn" type="button">' + (isEn ? "Copy Extracted Text" : "复制提取文本") + '</button>' : '') +
        '<button id="btn-imp-pdf-save-note" class="btn-ghost" type="button">' +
          (isScanned
            ? (isEn ? "Save Scanned PDF as Unplaced Draft" : "存为未定位 PDF 档案草稿")
            : (isEn ? "Save Extracted Guide as Offline Note" : "存为本机离线攻略笔记")) +
        '</button>' +
      '</div>';

    var copyBtn = el("btn-imp-pdf-copy");
    if (copyBtn) {
      copyBtn.onclick = function () {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(pdfRes.text || "").catch(function () {});
        }
        showToast(isEn ? "Copied extracted PDF text" : "已复制 PDF 提取文本");
      };
    }
    var saveNoteBtn = el("btn-imp-pdf-save-note");
    if (saveNoteBtn) {
      var noteEntryId = generateUuidV4();
      var noteBatchKey = "pdf-note:" + noteEntryId;
      saveNoteBtn.onclick = function () {
        if (!bindingMeta || bindingMeta.sessionId !== importSessionId || bindingMeta.readSeq !== fileReadSeq ||
            bindingMeta.targetLayerId !== getImportTargetLayerId() || bindingMeta.workspaceRef !== workspace) {
          showToast(describeInvalidReason("input_changed"));
          return;
        }
        var baseName = String(safeName).replace(/\.pdf$/i, "") || (isEn ? "PDF Guide" : "PDF 攻略");
        var blocks = isScanned
          ? [{ id: generateUuidV4(), type: "callout", text: (isEn ? "Scanned PDF detected (" : "扫描型 PDF（") + pdfRes.totalPages + (isEn ? " pages, no text layer). Add coordinates or OCR notes manually." : " 页，无文字层）。请手动补录地点或使用多模态 OCR。") }]
          : [
              { id: generateUuidV4(), type: "heading", text: baseName },
              { id: generateUuidV4(), type: "paragraph", text: (pdfRes.text || "").slice(0, 4000) }
            ];
        commitStandaloneRecordBatch(noteBatchKey, bindingMeta.targetLayerId, [{
          selected: true,
          rowIndex: 0,
          plannedEntryId: noteEntryId,
          title: baseName,
          lat: null,
          lon: null,
          status: "queued",
          note: isScanned
            ? (isEn ? ("Scanned PDF (" + pdfRes.totalPages + " pages, OCR required)") : ("扫描型 PDF（" + pdfRes.totalPages + " 页，待识别）"))
            : (pdfRes.text || "").slice(0, 280),
          extraValues: { _blocks: blocks }
        }]);
      };
    }
  }

  async function handleImportPdfBuffer(arrayBuffer, filename, internalCtx) {
    if (!docParsers || typeof docParsers.extractPdfTextLayer !== "function") {
      showToast(appState.locale === "en" ? "Local PDF parser unavailable" : "本地 PDF 解析模块未就绪");
      return null;
    }
    var mySession = internalCtx ? internalCtx.sessionId : importSessionId;
    var mySeq = internalCtx ? internalCtx.readSeq : (++fileReadSeq);
    var myInputVer = internalCtx ? internalCtx.inputVersion : (++fileInputVersion);
    var targetLayerId = internalCtx ? internalCtx.targetLayerId : getImportTargetLayerId();
    var wsRef = internalCtx ? internalCtx.workspaceRef : workspace;
    var sourceKey = internalCtx ? internalCtx.sourceKey : ("pdf:" + String(filename || "document.pdf") + ":" + (arrayBuffer ? arrayBuffer.byteLength : 0));

    if (!internalCtx) {
      fileColumnDraft = null;
      invalidateImportBatch("file", "clear");
    }

    var pdfRes = await docParsers.extractPdfTextLayer(arrayBuffer);
    if (mySession !== importSessionId || mySeq !== fileReadSeq || wsRef !== workspace || targetLayerId !== getImportTargetLayerId()) {
      return { ok: false, stale: true };
    }
    if (!pdfRes || !pdfRes.ok) {
      invalidateImportBatch("file", "parse_failed", {
        statusMessage: (pdfRes && pdfRes.error) || (appState.locale === "en" ? "Invalid PDF file" : "无效的 PDF 文件")
      });
      showToast((pdfRes && pdfRes.error) || (appState.locale === "en" ? "Invalid PDF file" : "无效的 PDF 文件"));
      return pdfRes;
    }

    var safeFilename = filename || "document.pdf";
    pendingPdfInspection = Object.assign({ filename: safeFilename, sessionId: mySession, readSeq: mySeq, targetLayerId: targetLayerId }, pdfRes);
    var extracted = (!pdfRes.needsMultimodalOcr && typeof docParsers.extractGeoLinesFromPdfText === "function")
      ? docParsers.extractGeoLinesFromPdfText(pdfRes.text)
      : [];
    var parsedItems = extracted.map(function (r, idx) {
      return Object.assign({ selected: true, rowIndex: idx, plannedEntryId: generateUuidV4() }, r);
    });
    annotateImportReviewFlags(parsedItems, targetLayerId);
    var isEn = appState.locale === "en";
    var summaryText = parsedItems.length > 0
      ? (isEn
        ? ("PDF text layer · Extracted " + parsedItems.length + " coordinate places · 0 bytes uploaded")
        : ("PDF 文本层预解析 · 自动识别 " + parsedItems.length + " 处含坐标地点 · 0 字节上传"))
      : "";

    var batch = createEmptyImportBatch("file");
    batch.status = parsedItems.length > 0 ? "ready" : "empty";
    batch.valid = parsedItems.length > 0;
    batch.batchId = generateUuidV4();
    batch.sessionId = mySession;
    batch.readSeq = mySeq;
    batch.inputVersion = myInputVer;
    batch.sourceKind = "pdf";
    batch.sourceKey = sourceKey;
    batch.format = "pdf";
    batch.rawText = null;
    batch.rawDigest = hashStringPair(sourceKey + "|" + (pdfRes.text || ""));
    batch.targetLayerId = targetLayerId;
    batch.items = parsedItems;
    batch.summaryOverride = summaryText;
    batch.workspaceRef = wsRef;
    importState.file = batch;
    syncLegacyPendingArrays("file");

    clearImportFileColumnsUi();
    setImportStatusBanner("file", "");
    renderPdfInspectionPanel(pdfRes, safeFilename, parsedItems.length, {
      sessionId: mySession,
      readSeq: mySeq,
      targetLayerId: targetLayerId,
      workspaceRef: wsRef
    });
    renderImportPreviewForKind("file");
    window.dispatchEvent(new CustomEvent("starmap:import-pdf-inspected", {
      detail: { filename: safeFilename, result: pdfRes, extractedCount: parsedItems.length }
    }));
    return pdfRes;
  }

  async function handleImportDataFile(file) {
    if (!file) return null;
    var mySession = importSessionId;
    var mySeq = ++fileReadSeq;
    var myInputVer = ++fileInputVersion;
    var targetLayerId = getImportTargetLayerId();
    var wsRef = workspace;
    var name = String(file.name || "");
    var sourceKey = describeFileKey(file);
    fileColumnDraft = null;
    invalidateImportBatch("file", "clear");

    var isPdf = /\.pdf$/i.test(name) || String(file.type || "").toLowerCase() === "application/pdf";
    if (isPdf) {
      var buf;
      try {
        buf = await file.arrayBuffer();
      } catch (err) {
        if (mySession !== importSessionId || mySeq !== fileReadSeq || wsRef !== workspace) return { ok: false, stale: true };
        invalidateImportBatch("file", "parse_failed", { statusMessage: String((err && err.message) || "PDF 读取失败") });
        return { ok: false, error: err && err.message };
      }
      if (mySession !== importSessionId || mySeq !== fileReadSeq || wsRef !== workspace || targetLayerId !== getImportTargetLayerId()) {
        return { ok: false, stale: true };
      }
      if (el("import-data-file")) el("import-data-file").value = "";
      return handleImportPdfBuffer(buf, name, {
        sessionId: mySession,
        readSeq: mySeq,
        inputVersion: myInputVer,
        targetLayerId: targetLayerId,
        workspaceRef: wsRef,
        sourceKey: sourceKey
      });
    }

    var txt;
    try {
      txt = await file.text();
    } catch (err) {
      if (mySession !== importSessionId || mySeq !== fileReadSeq || wsRef !== workspace) return { ok: false, stale: true };
      invalidateImportBatch("file", "parse_failed", { statusMessage: String((err && err.message) || "文件读取失败") });
      return { ok: false, error: err && err.message };
    }
    if (mySession !== importSessionId || mySeq !== fileReadSeq || wsRef !== workspace || targetLayerId !== getImportTargetLayerId()) {
      return { ok: false, stale: true };
    }
    if (el("import-data-paste")) el("import-data-paste").value = txt;
    if (el("import-data-file")) el("import-data-file").value = "";
    return handleImportDataText(txt, name, {
      sessionId: mySession,
      readSeq: mySeq,
      inputVersion: myInputVer,
      targetLayerId: targetLayerId,
      workspaceRef: wsRef,
      sourceKind: "file",
      sourceKey: sourceKey
    });
  }

  function handleImportDataText(text, filename, internalCtx) {
    if (!localIO && !docParsers) return null;
    var mySession = internalCtx ? internalCtx.sessionId : importSessionId;
    var mySeq = internalCtx ? internalCtx.readSeq : (++fileReadSeq);
    var myInputVer = internalCtx ? internalCtx.inputVersion : (++fileInputVersion);
    var targetLayerId = internalCtx ? internalCtx.targetLayerId : getImportTargetLayerId();
    var wsRef = internalCtx ? internalCtx.workspaceRef : workspace;
    var rawText = String(text == null ? "" : text);
    var trimmed = rawText.trim();

    if (el("import-data-paste") && el("import-data-paste").value !== rawText) {
      el("import-data-paste").value = rawText;
    }

    if (!trimmed) {
      fileColumnDraft = null;
      invalidateImportBatch("file", "empty_input");
      showToast(appState.locale === "en" ? "Select a file or paste GPX / KML / CSV / GeoJSON content first" : "请先选择文件或粘贴 GPX / KML / CSV / GeoJSON 内容");
      return null;
    }

    var fname = String(filename || "");
    var isGpx = /\.gpx$/i.test(fname) || /<gpx\b/i.test(trimmed);
    var isKml = !isGpx && (/\.kml$/i.test(fname) || /<kml\b/i.test(trimmed) || /<Placemark\b/i.test(trimmed));
    var isJson = !isGpx && !isKml && (trimmed[0] === "{" || trimmed[0] === "[" || /\.geo?json$/i.test(fname));
    var parsed;
    var csvSelectedColumns = null;
    if (isGpx && docParsers && typeof docParsers.parseGpxText === "function") {
      fileColumnDraft = null;
      parsed = docParsers.parseGpxText(trimmed);
    } else if (isKml && docParsers && typeof docParsers.parseKmlText === "function") {
      fileColumnDraft = null;
      parsed = docParsers.parseKmlText(trimmed);
    } else if (isJson && localIO) {
      fileColumnDraft = null;
      parsed = localIO.parseGeoJsonText(trimmed);
      if (parsed && parsed.ok && parsed.format === "starmap_backup") {
        // Route StarMap full backup files to the lossless Backup Restore flow so relations & attachments are preserved
        if (el("import-data-paste")) el("import-data-paste").value = "";
        invalidateImportBatch("file", "clear");
        setImportTab("backup");
        return stageBackupRestoreFromText(trimmed, fname || "backup.starmap.json", {
          sessionId: mySession,
          readSeq: ++backupReadSeq,
          workspaceRef: wsRef
        });
      }
    } else if (localIO) {
      var targetLayerForCsv = getImportTargetLayer(targetLayerId);
      var inspected = typeof localIO.inspectCsvColumns === "function"
        ? localIO.inspectCsvColumns(trimmed, targetLayerForCsv)
        : null;
      if (inspected && inspected.ok) {
        var useExistingDraft = Boolean(
          fileColumnDraft &&
          Array.isArray(fileColumnDraft.headers) &&
          fileColumnDraft.headers.join("\u001f") === inspected.headers.join("\u001f") &&
          fileColumnDraft.targetLayerId === targetLayerId &&
          Array.isArray(fileColumnDraft.plan) &&
          fileColumnDraft.plan.length > 0
        );
        var planToUse = useExistingDraft ? fileColumnDraft.plan : inspected.columnPlan;
        parsed = localIO.parseCsvText(trimmed, {
          columnPlan: planToUse,
          targetLayer: targetLayerForCsv
        });
        if (Array.isArray(parsed.columnPlan) && parsed.columnPlan.length) {
          csvSelectedColumns = parsed.columnPlan
            .filter(function (p) { return p.mode !== "ignore"; })
            .map(function (p) { return p.column; });
          fileColumnDraft = {
            headers: inspected.headers.slice(),
            targetLayerId: targetLayerId,
            selectedColumns: csvSelectedColumns.slice(),
            plan: cloneDeep(parsed.columnPlan)
          };
        } else {
          fileColumnDraft = null;
        }
      } else {
        fileColumnDraft = null;
        parsed = inspected ? { ok: false, error: inspected.error, records: [] } : localIO.parseCsvText(trimmed);
      }
    } else {
      fileColumnDraft = null;
      parsed = { ok: false, error: "Parser unavailable", records: [] };
    }

    if (!parsed || !parsed.ok) {
      var keepCols = Boolean(fileColumnDraft && parsed && Array.isArray(parsed.headers) && parsed.headers.length);
      var safeParseErr = sanitizeImportErrorMessage((parsed && parsed.error) || (appState.locale === "en" ? "Parse failed" : "解析失败"));
      if (internalCtx && internalCtx.sourceKind === "file" && el("import-data-paste")) {
        el("import-data-paste").value = "";
      }
      invalidateImportBatch("file", "parse_failed", {
        keepColumnsUi: keepCols,
        keepColumnDraft: keepCols,
        statusMessage: safeParseErr
      });
      if (keepCols) renderImportFileColumns(fileColumnDraft.headers, fileColumnDraft.selectedColumns, fileColumnDraft.plan);
      showToast(safeParseErr);
      return parsed;
    }

    var records = parsed.records || [];
    if (!records.length) {
      invalidateImportBatch("file", "parse_failed", {
        statusMessage: appState.locale === "en" ? "No importable rows found" : "未解析到可导入的有效记录"
      });
      return parsed;
    }

    pendingPdfInspection = null;
    renderPdfInspectionPanel(null);

    var parsedItems = records.map(function (r, idx) {
      return Object.assign({ selected: true, rowIndex: idx, plannedEntryId: generateUuidV4() }, r);
    });
    annotateImportReviewFlags(parsedItems, targetLayerId);

    var isEn = appState.locale === "en";
    var withGps = parsedItems.filter(function (it) { return typeof it.lat === "number" && typeof it.lon === "number"; }).length;
    var summaryOverride = "";
    if (parsed.format === "gpx") {
      var trkCount = (parsed.tracks || []).length;
      var trkPts = (parsed.tracks || []).reduce(function (s, trk) { return s + (trk.pointCount || 0); }, 0);
      summaryOverride = isEn
        ? ("GPX parsed · " + parsedItems.length + " items" + (trkCount ? (" (" + trkCount + " tracks · " + trkPts + " pts)") : "") + " · " + withGps + " placed · 0 AI cost")
        : ("GPX 解析完成 · 共 " + parsedItems.length + " 条记录" + (trkCount ? ("（含 " + trkCount + " 条轨迹 · " + trkPts + " 个轨迹点）") : "") + " · 精确坐标 " + withGps + " 条 · 0 AI 消耗");
    } else if (parsed.format === "kml") {
      summaryOverride = isEn
        ? ("KML parsed · " + parsedItems.length + " placemarks · " + withGps + " placed (auto-centroids) · 0 AI cost")
        : ("KML 解析完成 · 共 " + parsedItems.length + " 处地标 · 含精确坐标 " + withGps + " 条（含质心计算）· 0 AI 消耗");
    }

    var headers = Array.isArray(parsed.headers) ? parsed.headers.slice() : [];
    var parsedPlan = Array.isArray(parsed.columnPlan) ? cloneDeep(parsed.columnPlan) : null;
    var selCols = headers.length ? (csvSelectedColumns || parsed.selectedColumns || headers.slice()) : null;
    if (headers.length) {
      fileColumnDraft = {
        headers: headers.slice(),
        targetLayerId: targetLayerId,
        selectedColumns: selCols.slice(),
        plan: parsedPlan ? cloneDeep(parsedPlan) : null
      };
      renderImportFileColumns(headers, selCols, parsedPlan);
    } else {
      clearImportFileColumnsUi();
    }

    var batch = createEmptyImportBatch("file");
    batch.status = "ready";
    batch.valid = true;
    batch.batchId = generateUuidV4();
    batch.sessionId = mySession;
    batch.readSeq = mySeq;
    batch.inputVersion = myInputVer;
    batch.sourceKind = (internalCtx && internalCtx.sourceKind) || (fname ? "sample" : "text");
    batch.sourceKey = (internalCtx && internalCtx.sourceKey) || (fname || "paste");
    batch.format = parsed.format || "";
    batch.rawText = rawText;
    batch.rawDigest = hashStringPair(rawText);
    batch.targetLayerId = targetLayerId;
    batch.headers = headers;
    batch.selectedColumns = selCols ? selCols.slice() : null;
    batch.columnPlan = parsedPlan;
    batch.newFieldsToCreate = Array.isArray(parsed.newFieldsToCreate) ? cloneDeep(parsed.newFieldsToCreate) : [];
    batch.columnSignature = getColumnSignature(headers, selCols, parsedPlan);
    batch.items = parsedItems;
    batch.summaryOverride = summaryOverride;
    batch.workspaceRef = wsRef;
    importState.file = batch;
    syncLegacyPendingArrays("file");
    setImportStatusBanner("file", "");
    renderImportPreviewForKind("file");
    return parsed;
  }

  function buildPreparedLayerForImport(batch, layerId) {
    var newFields = batch && Array.isArray(batch.newFieldsToCreate) ? batch.newFieldsToCreate : [];
    if (!newFields.length) return [];
    var targetLayer = getImportTargetLayer(layerId);
    if (!targetLayer || targetLayer.layerId !== layerId) return [];
    var def = model.layer(targetLayer);
    var added = [];
    for (var i = 0; i < newFields.length; i++) {
      var nf = newFields[i];
      if (!nf || !nf.key) continue;
      if (def.fields.some(function (f) { return f.key === nf.key; })) continue;
      var fieldObj = {
        key: nf.key,
        label: typeof nf.label === "string" ? { "zh-Hans": nf.label } : cloneDeep(nf.label || { "zh-Hans": nf.key }),
        type: nf.type || "text",
        required: false,
        searchable: nf.searchable !== false
      };
      def.fields.push(fieldObj);
      added.push(fieldObj.key);
    }
    if (!added.length) return [];
    if (Array.isArray(def.views)) {
      def.views = def.views.map(function (v) {
        if (v && v.id === "table" && Array.isArray(v.columns)) {
          var nextCols = v.columns.slice();
          added.forEach(function (k) { if (!nextCols.includes(k)) nextCols.push(k); });
          return Object.assign({}, v, { columns: nextCols });
        }
        return v;
      });
    }
    if (Array.isArray(def.panels)) {
      def.panels = def.panels.map(function (p) {
        if (p && p.id === "place" && Array.isArray(p.fieldKeys)) {
          var nextKeys = p.fieldKeys.slice();
          added.forEach(function (k) { if (!nextKeys.includes(k)) nextKeys.push(k); });
          return Object.assign({}, p, { fieldKeys: nextKeys });
        }
        return p;
      });
    }
    def.definitionRevision = (def.definitionRevision || 1) + 1;
    return [def];
  }

  function buildPreparedRecordsForImport(chosen, layerId) {
    return chosen.map(function (it) {
      var eid = it.plannedEntryId || (it.plannedEntryId = generateUuidV4());
      var vals = Object.assign({}, it.extraValues ? cloneDeep(it.extraValues) : {}, {
        f_title: it.title,
        f_status: it.status || "visited",
        f_date: it.date || undefined
      });
      if (!vals.f_date) delete vals.f_date;
      delete vals._sourceFile;
      delete vals._rawCsv;
      return {
        entryId: eid,
        layerId: layerId,
        title: it.title || "导入地点",
        material: it.material || "",
        year: it.year ?? null,
        status: it.status || "visited",
        lat: typeof it.lat === "number" ? it.lat : null,
        lon: typeof it.lon === "number" ? it.lon : null,
        city: it.city || "",
        note: it.note || "",
        values: vals
      };
    });
  }

  function computeBatchCommitKey(batch, chosen) {
    var indices = chosen.map(function (it) { return it.rowIndex; }).join(",");
    return [
      batch.batchId || "",
      batch.targetLayerId || "",
      batch.rawDigest || "",
      batch.columnSignature || "",
      indices
    ].join("|");
  }

  function revalidateImportBatch(kind, allowRetryStates) {
    var batch = importState[kind];
    if (failed) return { ok: false, reason: "workspace_failed", invalidate: false };
    if (importCommitInFlight) return { ok: false, reason: "already_committing", invalidate: false };
    if (!batch || !batch.items.length) return { ok: false, reason: "empty", invalidate: false };
    var allowedStatus = batch.status === "ready" ||
      (allowRetryStates && (batch.status === "receipt_unknown" || batch.status === "failed"));
    if (!allowedStatus) return { ok: false, reason: batch.status || "invalidated", invalidate: false };
    if (batch.workspaceRef !== workspace) return { ok: false, reason: "workspace_reloaded", invalidate: true };
    if (batch.sessionId !== importSessionId) return { ok: false, reason: "session_closed", invalidate: true };
    var liveReadSeq = kind === "photos" ? photoReadSeq : fileReadSeq;
    var liveInputVer = kind === "photos" ? photoInputVersion : fileInputVersion;
    if (batch.readSeq !== liveReadSeq || batch.inputVersion !== liveInputVer) {
      return { ok: false, reason: "input_changed", invalidate: true };
    }
    var liveTargetLayerId = getImportTargetLayerId();
    if (!batch.targetLayerId || batch.targetLayerId !== liveTargetLayerId || batch.targetLayerId !== appState.activeLayerId ||
        !workspace || !workspace.rows.layers.has(batch.targetLayerId)) {
      return { ok: false, reason: "layer_changed", invalidate: true };
    }
    if (kind === "file") {
      if (batch.sourceKind !== "pdf") {
        var pasteEl = el("import-data-paste");
        if (pasteEl && String(pasteEl.value || "") !== String(batch.rawText || "")) {
          return { ok: false, reason: "input_changed", invalidate: true };
        }
      }
      if (getLiveFileColumnSignature(batch) !== batch.columnSignature) {
        return { ok: false, reason: "columns_changed", invalidate: true };
      }
      if (Array.isArray(batch.columnPlan) && batch.columnPlan.some(function (p) { return !p || p.mode === "unassigned" || Boolean(p.error); })) {
        return { ok: false, reason: "columns_changed", invalidate: true };
      }
    }
    var chosen = batch.items.filter(function (it) { return it.selected !== false; });
    if (!chosen.length) return { ok: false, reason: "no_selection", invalidate: false };
    var commitKey = batch.commitKey || computeBatchCommitKey(batch, chosen);
    if (batch.status === "ready" && committedImportBatchKeys.has(commitKey)) {
      return { ok: false, reason: "already_committed", invalidate: false };
    }
    return { ok: true, batch: batch, chosen: chosen, commitKey: commitKey };
  }

  function isAmbiguousReceiptError(err) {
    var msg = String((err && err.message) || err || "").toLowerCase();
    return msg.indexOf("确认") >= 0 || msg.indexOf("timeout") >= 0 || msg.indexOf("receipt") >= 0 ||
      msg.indexOf("回执") >= 0 || msg.indexOf("version") >= 0 || msg.indexOf("版本") >= 0;
  }

  async function readPersistedEntryIdsReadOnly(ws) {
    var entryIds = new Set();
    var layersById = new Map();
    var page = await ws.storage(undefined, {});
    if (Array.isArray(page.layers)) {
      for (var l = 0; l < page.layers.length; l++) {
        if (page.layers[l] && page.layers[l].layerId) layersById.set(page.layers[l].layerId, page.layers[l]);
      }
    }
    if (Array.isArray(page.entries)) {
      for (var i = 0; i < page.entries.length; i++) {
        if (page.entries[i] && page.entries[i].entryId) entryIds.add(page.entries[i].entryId);
      }
      return { version: page.version, entryIds: entryIds, layersById: layersById };
    }
    var version = page.version;
    for (;;) {
      if (page.version !== version || !Array.isArray(page.records)) {
        throw Error("资料库版本已变化，请重试核对");
      }
      for (var j = 0; j < page.records.length; j++) {
        if (page.records[j] && page.records[j][0]) entryIds.add(page.records[j][0]);
      }
      if (page.next === null) break;
      page = await ws.storage(undefined, { version: version, after: page.next });
    }
    return { version: version, entryIds: entryIds, layersById: layersById };
  }

  function applyConfirmedImportRecordsToState(layerId, records, savedLayers) {
    clearSelection();
    pinData = null;
    var schemaChanged = false;
    if (Array.isArray(savedLayers) && savedLayers.length) {
      savedLayers.forEach(function (nextDef) {
        var idxL = appState.layers.findIndex(function (l) { return l.layerId === nextDef.layerId; });
        if (idxL >= 0) appState.layers[idxL] = cloneDeep(nextDef);
        else appState.layers.push(cloneDeep(nextDef));
      });
      schemaChanged = true;
      clearAllIndexes();
      firstScreenRows.clear();
    }
    if (!appState.recordsByLayer[layerId]) appState.recordsByLayer[layerId] = [];
    var existing = new Set(appState.recordsByLayer[layerId].map(function (r) { return r.entryId; }));
    for (var i = records.length - 1; i >= 0; i--) {
      var rec = records[i];
      firstScreenRows.delete(rec);
      if (!existing.has(rec.entryId)) {
        appState.recordsByLayer[layerId].unshift(rec);
        existing.add(rec.entryId);
      }
    }
    if (preparedIndex && preparedIndex.rows[0] && preparedIndex.rows[0].layerId === layerId) preparedIndex = null;
    if (!schemaChanged) {
      var cachedLayerIdx = crossLayerIndexes.get(layerId);
      if (cachedLayerIdx && cachedLayerIdx.index && cachedLayerIdx.rows === appState.recordsByLayer[layerId]) {
        for (var k = 0; k < records.length; k++) cachedLayerIdx.index.update(records[k], false);
      } else {
        crossLayerIndexes.delete(layerId);
        if (layerId === appState.activeLayerId) index = null;
      }
    }
  }

  async function savePreparedRecordsWithVerification(batch, preparedRecords, preparedLayers) {
    var layersList = Array.isArray(preparedLayers) ? preparedLayers : [];
    if (batch.status === "receipt_unknown" || batch.status === "failed") {
      var probe = await readPersistedEntryIdsReadOnly(workspace);
      var missing = preparedRecords.filter(function (rec) { return !probe.entryIds.has(rec.entryId); });
      var missingLayers = layersList.filter(function (def) {
        var diskLayer = probe.layersById.get(def.layerId);
        if (!diskLayer || !Array.isArray(diskLayer.fields)) return true;
        var diskKeys = new Set(diskLayer.fields.map(function (f) { return f.key; }));
        return (def.fields || []).some(function (f) { return !diskKeys.has(f.key); });
      });
      if (missing.length === 0 && missingLayers.length === 0) {
        // Already committed on disk! Reconcile without issuing a second write.
        await workspace.open(false);
        suppressImportInvalidationOnApply = true;
        try { applyWorkspace(); }
        finally { suppressImportInvalidationOnApply = false; }
        return { written: preparedRecords.length, reconciled: true };
      }
      if (probe.version !== workspace.version) {
        await workspace.open(false);
        suppressImportInvalidationOnApply = true;
        try { applyWorkspace(); }
        finally { suppressImportInvalidationOnApply = false; }
      }
      await workspace.save(missingLayers, missing);
      return { written: preparedRecords.length, reconciled: false };
    }
    await workspace.save(layersList, preparedRecords);
    return { written: preparedRecords.length, reconciled: false };
  }

  async function commitStandaloneRecordBatch(batchKey, targetLayerId, items) {
    if (failed || importCommitInFlight || committedImportBatchKeys.has(batchKey)) return 0;
    if (!items || !items.length || !targetLayerId || targetLayerId !== appState.activeLayerId || !workspace.rows.layers.has(targetLayerId)) return 0;
    importCommitInFlight = true;
    try {
      var prepared = buildPreparedRecordsForImport(items, targetLayerId);
      await workspace.save([], prepared);
      committedImportBatchKeys.add(batchKey);
      applyConfirmedImportRecordsToState(targetLayerId, prepared);
      window.dispatchEvent(new CustomEvent("starmap:local-commit"));
      var targetLayer = getImportTargetLayer(targetLayerId);
      showToast(appState.locale === "en"
        ? ("Imported " + prepared.length + " records into \"" + targetLayer.displayName + "\"")
        : ("已批量导入 " + prepared.length + " 条记录到「" + targetLayer.displayName + "」"));
      closeImportModal("committed");
      renderAll();
      if (appState.view === "map") fitGlobeToPlaced(true);
      return prepared.length;
    } catch (err) {
      showToast((appState.locale === "en" ? "Import save failed: " : "导入保存未确认：") + ((err && err.message) || err));
      return 0;
    } finally {
      importCommitInFlight = false;
    }
  }

  async function commitImportBatch(kind, attachCovers) {
    var check = revalidateImportBatch(kind, true);
    if (!check.ok) {
      if (check.invalidate) {
        invalidateImportBatch(kind, check.reason);
      }
      if (check.reason !== "already_committing" && check.reason !== "already_committed") {
        var msg = describeInvalidReason(check.reason);
        if (msg) showToast(msg);
      }
      return 0;
    }

    var batch = check.batch;
    var chosen = check.chosen;
    var layerId = batch.targetLayerId;
    var commitKey = check.commitKey;
    batch.commitKey = commitKey;
    var prepared = batch.preparedRecords || buildPreparedRecordsForImport(chosen, layerId);
    batch.preparedRecords = prepared;
    var preparedLayers = batch.preparedLayers || buildPreparedLayerForImport(batch, layerId);
    batch.preparedLayers = preparedLayers;

    var prevStatus = batch.status;
    var coverJobs = [];
    if (kind === "photos" && attachCovers) {
      for (var i = 0; i < chosen.length; i++) {
        if (chosen[i].file) {
          coverJobs.push({
            entryId: prepared[i].entryId,
            mediaId: chosen[i].plannedMediaId || generateUuidV4(),
            layerId: layerId,
            title: chosen[i].title || prepared[i].title,
            fileName: chosen[i].fileName || chosen[i].file.name || "",
            fileSize: chosen[i].fileSize || chosen[i].file.size || 0,
            fileType: chosen[i].fileType || chosen[i].file.type || "",
            expectedSha256: chosen[i].sha256 || "",
            recordStatus: "saved",
            thumbnailStatus: "pending",
            originalStatus: "pending",
            thumbnailError: "",
            originalError: "",
            file: chosen[i].file
          });
        }
      }
    }

    importCommitInFlight = true;
    batch.status = "committing";
    renderImportPreviewForKind(kind);

    // Write-ahead recovery intent: BEFORE writing records for a photo batch with covers/originals,
    // durably persist pending recovery intents (with stable entryId, mediaId, content SHA-256) merged
    // with any pre-existing pending recovery items. At least one store (IndexedDB metadata or
    // localStorage) MUST succeed before records may be written; if both fail, refuse commit!
    var prevRecoverySnapshot = photoMediaRecoveryItems.slice();
    var addedIntentEntryIds = new Set();
    var addedExpectedMediaIds = new Set();
    if (kind === "photos" && attachCovers && coverJobs.length > 0) {
      var mergedIntentByEntry = new Map();
      for (var pIdx = 0; pIdx < prevRecoverySnapshot.length; pIdx++) {
        mergedIntentByEntry.set(prevRecoverySnapshot[pIdx].entryId, prevRecoverySnapshot[pIdx]);
      }
      for (var cIdx = 0; cIdx < coverJobs.length; cIdx++) {
        var cj = coverJobs[cIdx];
        addedIntentEntryIds.add(cj.entryId);
        if (cj.mediaId) addedExpectedMediaIds.add(cj.mediaId);
        mergedIntentByEntry.set(cj.entryId, Object.assign(serializeRecoveryItem(cj), {
          hasFileHandle: true,
          needsReselect: false
        }));
      }
      var plannedRecoveryList = Array.from(mergedIntentByEntry.values());
      var intentOutcome = await persistRecoveryManifestPreservingInaccessible(plannedRecoveryList);
      if (!intentOutcome.ok) {
        var isEnIntent = appState.locale === "en";
        var intentErrMsg = isEnIntent
          ? "Storage full: unable to persist photo recovery manifest in IndexedDB or localStorage. Record write blocked to prevent losing pending media."
          : "存储空间不足，无法持久化待补照片恢复清单（IndexedDB 与 localStorage 均写入失败）。已阻止本次记录写入以避免丢失待补项，请清理空间后重试。";
        batch.status = "failed";
        lastPhotoImportReport = {
          batchSize: PHOTO_MEDIA_BATCH_SIZE,
          records: { saved: 0, pending: 0, failed: prepared.length },
          thumbnails: { saved: 0, pending: 0, failed: coverJobs.length, skipped: 0 },
          originals: { saved: 0, pending: 0, failed: coverJobs.length, skipped: 0 },
          diskFull: isDiskFullError(intentOutcome.error),
          pendingRecoveryCount: prevRecoverySnapshot.length,
          blockedReason: "recovery_manifest_unwritable"
        };
        setImportStatusBanner(kind, intentErrMsg, "error");
        renderPhotoRecoveryPanel(intentErrMsg);
        showToast(intentErrMsg);
        importCommitInFlight = false;
        renderImportPreviewForKind(kind);
        return 0;
      }
      photoMediaRecoveryItems = plannedRecoveryList;
      await upsertExpectedOriginals(coverJobs, workspace, { writeAhead: true });
      for (var hIdx = 0; hIdx < coverJobs.length; hIdx++) {
        activeSessionPhotoFiles.set(coverJobs[hIdx].entryId, coverJobs[hIdx].file);
      }
    }

    var saveOutcome = null;
    try {
      saveOutcome = await savePreparedRecordsWithVerification(
        Object.assign({}, batch, { status: prevStatus }),
        prepared,
        preparedLayers
      );
      batch.status = "committed";
      batch.valid = false;
      committedImportBatchKeys.add(commitKey);
      if (!saveOutcome.reconciled) {
        applyConfirmedImportRecordsToState(layerId, prepared, preparedLayers);
      }
      if (kind !== "photos" || !coverJobs.length) {
        window.dispatchEvent(new CustomEvent("starmap:local-commit"));
      }
    } catch (err) {
      var ambiguous = prevStatus === "receipt_unknown" || isAmbiguousReceiptError(err);
      // On definite pre-commit failure (records definitely not persisted), roll back ONLY this batch's
      // newly added intents while preserving any pre-existing recovery items. On ambiguous receipt,
      // keep the persisted intents so a restart reconciles against whichever records actually landed.
      if (!ambiguous && addedIntentEntryIds.size > 0) {
        photoMediaRecoveryItems = prevRecoverySnapshot.slice();
        addedIntentEntryIds.forEach(function (eid) { activeSessionPhotoFiles.delete(eid); });
        await persistRecoveryManifestPreservingInaccessible(photoMediaRecoveryItems);
        if (addedExpectedMediaIds.size > 0) {
          await rollbackExpectedOriginals(addedExpectedMediaIds, workspace);
        }
      }
      batch.status = ambiguous ? "receipt_unknown" : "failed";
      var isEn = appState.locale === "en";
      var errText = ambiguous
        ? (isEn
          ? "Storage receipt unconfirmed. Click Verify Receipt to check persisted rows without duplicating records."
          : "本机存储回执不明，暂未重复写入。请点击「核对写入状态」先检查已落盘记录，避免重复入库。")
        : ((isEn ? "Import write failed: " : "导入保存失败，可点击重试（保留原批次 ID，不会重复入库）：") + ((err && err.message) || err));
      setImportStatusBanner(kind, errText, "error");
      showToast(errText);
      importCommitInFlight = false;
      renderImportPreviewForKind(kind);
      var retryCommitBtn = el(kind === "photos" ? "btn-imp-photos-commit" : "btn-imp-file-commit");
      var impModalErr = el("modal-import");
      if (impModalErr && impModalErr.classList.contains("open") && retryCommitBtn && !retryCommitBtn.disabled &&
          !isNodeInside(impModalErr, document.activeElement)) {
        retryCommitBtn.focus();
      }
      return 0;
    }

    // Post-commit phase: record save is already confirmed on disk.
    try {
      var targetLayer = getImportTargetLayer(layerId);
      if (kind === "photos") {
        if (!attachCovers || !coverJobs.length) {
          lastPhotoImportReport = {
            batchSize: PHOTO_MEDIA_BATCH_SIZE,
            records: { saved: prepared.length, pending: 0, failed: 0 },
            thumbnails: { saved: 0, pending: 0, failed: 0, skipped: prepared.length },
            originals: { saved: 0, pending: 0, failed: 0, skipped: prepared.length },
            diskFull: false,
            pendingRecoveryCount: photoMediaRecoveryItems.length
          };
          showToast(formatPhotoTriStateSummary(lastPhotoImportReport));
          closeImportModal("committed");
          renderAll();
          if (appState.view === "map") fitGlobeToPlaced(true);
        } else {
          // Recovery intents were already persisted write-ahead before workspace.save!
          // Release committed preview source references while bounded media batches run.
          invalidateImportBatch("photos", "clear");
          var mediaOutcome = await persistPhotoMediaItems(coverJobs, { recordsSavedTotal: prepared.length });
          window.dispatchEvent(new CustomEvent("starmap:local-commit"));
          var summaryText = formatPhotoTriStateSummary(mediaOutcome.report);
          var hasIncomplete = mediaOutcome.report.thumbnails.pending > 0 || mediaOutcome.report.thumbnails.failed > 0 ||
            mediaOutcome.report.originals.pending > 0 || mediaOutcome.report.originals.failed > 0;
          if (!hasIncomplete && photoMediaRecoveryItems.length === 0) {
            showToast(summaryText);
            closeImportModal("committed");
          } else {
            setImportStatusBanner("photos", summaryText, "error");
            renderPhotoRecoveryPanel();
            showToast(summaryText);
            var impModalRec = el("modal-import");
            if (impModalRec && impModalRec.classList.contains("open") && !isNodeInside(impModalRec, document.activeElement)) {
              var recFocusBtn = el("btn-imp-recovery-retry") || el("btn-imp-recovery-reselect");
              if (recFocusBtn && typeof recFocusBtn.focus === "function") recFocusBtn.focus();
            }
          }
          renderAll();
          if (appState.view === "map") fitGlobeToPlaced(true);
        }
      } else {
        showToast(appState.locale === "en"
          ? ((saveOutcome.reconciled ? "Verified existing commit: " : "Imported ") + prepared.length + " records into \"" + targetLayer.displayName + "\"")
          : ((saveOutcome.reconciled ? "已核对到上次写入已入库：" : "已批量导入 ") + prepared.length + " 条记录到「" + targetLayer.displayName + "」"));
        closeImportModal("committed");
        renderAll();
        if (appState.view === "map") fitGlobeToPlaced(true);
      }
    } finally {
      importCommitInFlight = false;
    }
    return prepared.length;
  }

  async function commitImportedRecords(items, attachCovers) {
    if (items === importState.photos.items || items === pendingPhotoImport) {
      return commitImportBatch("photos", Boolean(attachCovers));
    }
    if (items === importState.file.items || items === pendingFileImport) {
      return commitImportBatch("file", false);
    }
    return commitStandaloneRecordBatch("adhoc:" + generateUuidV4(), appState.activeLayerId, items || []);
  }

  /* ========================================================================
     Phase 3 Core Controllers:
     1) 4-Tier Template Center (N36: Layer / Place Panel / Block Group / Label Style)
     2) Discovery Plaza Pack Detail Inspector
     3) Offline Dual-Layer / Two-Person Spatial Compare
     4) Privacy-Clamped Local Share & Export Studio
     ======================================================================== */
  var customLayerTemplatesScope = null;
  var customLayerTemplates = [];

  function getScopedCustomLayerTemplatesKey() {
    var sc = activeProfileScope || "local";
    return sc === "local" ? STORAGE_CUSTOM_LAYER_TPLS_KEY : (STORAGE_CUSTOM_LAYER_TPLS_KEY + ":" + sc);
  }

  function getCustomLayerTemplates() {
    var sc = activeProfileScope || "local";
    if (customLayerTemplatesScope !== sc) {
      customLayerTemplatesScope = sc;
      var loaded = loadJsonStorage(getScopedCustomLayerTemplatesKey(), []);
      customLayerTemplates = Array.isArray(loaded) ? loaded : [];
    }
    return customLayerTemplates;
  }

  function saveCustomLayerTemplates() {
    saveJsonStorage(getScopedCustomLayerTemplatesKey(), getCustomLayerTemplates());
  }

  var tcUpgradeTargetLayerId = "";
  var pendingTemplateUpgrade = null; // { layerId, nextTemplate, preview, workspaceRef, scope, accessEpoch, inFlight }
  var lastTemplateUpgradeCancelReason = null;

  var PLACE_PANEL_BLUEPRINTS = [
    {
      id: "pp-arch-field",
      name: "建筑田野深度档案",
      desc: "包含空间光影小标题、最佳拍摄时段提示卡、现场引用与复访清单",
      tags: ["建筑", "摄影", "4 内容块"],
      blocks: [
        { type: "heading", text: "空间结构与自然光影" },
        { type: "callout", text: "最佳观察时段与机位提示：记录太阳高度角、材料质感与避峰时段。" },
        { type: "quote", text: "摘录建筑师访谈或现场第一印象…" },
        { type: "checklist", checked: false, text: "核实预约方式与允许拍摄区域" }
      ]
    },
    {
      id: "pp-birding-log",
      name: "生态湿地观鸟日志",
      desc: "生境潮汐提示、观测要点与器材焦段核对清单",
      tags: ["观鸟", "自然", "3 内容块"],
      blocks: [
        { type: "heading", text: "生境特征与潮汐窗口" },
        { type: "callout", text: "隐蔽机位提示：保持静默距离，避免惊扰涉禽群落。" },
        { type: "checklist", checked: false, text: "记录风向、光线方向与主要活动水层" }
      ]
    },
    {
      id: "pp-city-guide",
      name: "城市空间速记卡",
      desc: "简洁轻量的空间氛围手记与二刷待办清单",
      tags: ["咖啡", "书店", "2 内容块"],
      blocks: [
        { type: "heading", text: "空间氛围与推荐座位" },
        { type: "checklist", checked: false, text: "记录招牌风味 / 推荐时段 / 周边顺路路线" }
      ]
    }
  ];

  var BUILTIN_BLOCK_KITS = [
    {
      templateId: "kit-light-camera",
      name: "光影与机位观察组",
      desc: "适合建筑与影视取景地：机位朝向提示卡 + 器材焦段清单（0 图层占用）",
      blocks: [
        { type: "callout", text: "推荐机位与光线：上午逆光 / 蓝调时刻侧光" },
        { type: "checklist", checked: false, text: "核对镜头焦段（24mm / 35mm / 70-200mm）" }
      ]
    },
    {
      templateId: "kit-revisit-check",
      name: "复访行前检查清单",
      desc: "插入即生成独立未勾选清单，反复复访不串状态（0 图层占用）",
      blocks: [
        { type: "heading", text: "行前复核" },
        { type: "checklist", checked: false, text: "确认开放时间与预约凭证" },
        { type: "checklist", checked: false, text: "查看天气与光线窗口" }
      ]
    },
    {
      templateId: "kit-field-citation",
      name: "田野文献与人物引用卡",
      desc: "引用块 + 分隔线 + 延伸研究笔记段落（0 图层占用）",
      blocks: [
        { type: "quote", text: "在此摘录相关文献、设计自述或当地口述史…" },
        { type: "divider", text: "" },
        { type: "paragraph", text: "补充关联地点与延伸线索…" }
      ]
    }
  ];

  var LABEL_STYLE_PRESETS = [
    { id: "lsp-night-dot", name: "夜航微光圆点", desc: "极简高密度圆点，适合上百个跨洲坐标全局俯瞰", form: "dot", size: "md", color: "#7dd3fc", prevCls: "ls-prev-dot" },
    { id: "lsp-editorial-pill", name: "编辑部图鉴胶囊", desc: "清爽无头像文字胶囊，文字辨识度最高", form: "pill", size: "md", color: "#38bdf8", prevCls: "ls-prev-pill" },
    { id: "lsp-photo-pin", name: "实拍图鉴气泡", desc: "带封面缩略图与年份副标题的经典空间气泡", form: "pin", size: "md", color: "#34d399", prevCls: "ls-prev-pin" },
    { id: "lsp-arch-card", name: "建筑档案小卡", desc: "微方角信息卡片，适合精选少点位深度展示", form: "card", size: "lg", color: "#f59e0b", prevCls: "ls-prev-card" },
    { id: "lsp-minimal-text", name: "星图纯地名", desc: "零边框轻盈地名标注，最大程度保留底图画面", form: "minimal_text", size: "sm", color: "#e2e8f0", prevCls: "ls-prev-text" }
  ];

  function formatTemplateUpgradeError(errorCode, fallbackMsg) {
    var isEn = appState.locale === "en";
    if (errorCode === "STARMAP_UNAUTHORIZED_LAYER_ACCESS") {
      return isEn
        ? "Upgrade rejected: target layer is unauthorized. No changes were written."
        : "已拒绝模板升级：目标图层未授权，未写入任何变更。";
    }
    if (errorCode === "STARMAP_TEMPLATE_UPGRADE_FORBIDDEN") {
      return isEn
        ? "Upgrade rejected: only the owner of a writable layer can upgrade its template. Existing schema and records are preserved."
        : "已拒绝模板升级：仅图层所有者可对可写图层执行整层升级，非本人或只读图层已保留原数据。";
    }
    if (errorCode === "STARMAP_TEMPLATE_PREVIEW_STALE") {
      return isEn
        ? "Layer version or affected records changed since preview. Impact preview was refreshed—please review and confirm again."
        : "预览后图层版本或涉及记录已发生变化，已刷新最新影响范围，请重新核对后再确认升级。";
    }
    if (errorCode === "STARMAP_CONTEXT_CHANGED") {
      return isEn
        ? "Upgrade cancelled: account or layer access changed. No changes were written."
        : "已自动取消模板升级：当前账号或图层访问权限已变更，未写入任何变更。";
    }
    if (errorCode === "STARMAP_INVALID_TEMPLATE") {
      return isEn ? "Invalid template definition." : "无效的图层模板定义。";
    }
    if (errorCode === "STARMAP_LAYER_NOT_FOUND") {
      return isEn ? "Target layer not found." : "未找到目标图层。";
    }
    if (errorCode === "STARMAP_PERSIST_FAILED") {
      return (isEn ? "Local save failed (existing layer preserved): " : "本机写入失败，原图层已保留：") + (fallbackMsg || "");
    }
    return fallbackMsg || (isEn ? "Template upgrade rejected." : "模板升级未执行，原图层已保留。");
  }

  function setTemplateUpgradeError(msg) {
    var errEl = el("tc-upgrade-error");
    if (!errEl) return;
    if (msg) {
      errEl.textContent = msg;
      errEl.hidden = false;
    } else {
      errEl.textContent = "";
      errEl.hidden = true;
    }
  }

  function clearPendingTemplateUpgrade(invalidationReason) {
    lastTemplateUpgradeCancelReason = typeof invalidationReason === "string" ? invalidationReason : null;
    pendingTemplateUpgrade = null;
    var box = el("tc-upgrade-preview");
    if (box) box.hidden = true;
    if (el("tc-upgrade-scope")) el("tc-upgrade-scope").textContent = "";
    if (el("tc-upgrade-details")) el("tc-upgrade-details").innerHTML = "";
    if (el("tc-upgrade-version-pill")) el("tc-upgrade-version-pill").textContent = "";
    setTemplateUpgradeError("");
  }

  function resolveUpgradeTemplateSpec(opts) {
    var cfg = opts || {};
    if (cfg.nextTemplate && typeof cfg.nextTemplate === "object") {
      return cloneDeep(cfg.nextTemplate);
    }
    if (cfg.templateId) {
      var ct = getCustomLayerTemplates().find(function (x) { return x && x.id === cfg.templateId; });
      if (!ct) return null;
      return {
        templateId: ct.id,
        templateKey: ct.baseTemplateKey || ct.templateKey || null,
        templateVersion: ct.templateVersion || undefined,
        name: ct.title || ct.id,
        fields: cloneDeep(ct.fields || [])
      };
    }
    if (cfg.templateKey) {
      var meta = LAYER_TEMPLATES.find(function (x) { return x.key === cfg.templateKey; });
      try {
        var inst = model.instantiate({ layerId: "tpl_upgrade_spec", displayName: meta ? meta.title : cfg.templateKey }, cfg.templateKey);
        return {
          templateKey: cfg.templateKey,
          templateVersion: inst.templateVersion || 1,
          name: meta ? meta.title : cfg.templateKey,
          fields: cloneDeep(inst.fields || [])
        };
      } catch (_) {
        return null;
      }
    }
    return null;
  }

  function renderTemplateUpgradePreview(opts) {
    var box = el("tc-upgrade-preview");
    if (!box) return;
    if (!pendingTemplateUpgrade || !pendingTemplateUpgrade.preview) {
      box.hidden = true;
      return;
    }
    var p = pendingTemplateUpgrade.preview;
    var isEn = appState.locale === "en";
    var targetLayer = findAccessibleLayer(p.layerId);
    var fieldMap = new Map();
    (targetLayer && targetLayer.fields ? targetLayer.fields : []).forEach(function (f) { fieldMap.set(f.key, fieldLabel(f)); });
    (p.addedFieldDefs || []).forEach(function (f) { fieldMap.set(f.key, fieldLabel(f)); });

    var titleEl = el("tc-upgrade-title");
    if (titleEl) {
      titleEl.textContent = isEn
        ? ("Preview Layer Template Upgrade · " + (p.templateName || "Template"))
        : ("整层模板升级预览 · " + (p.templateName || "图层模板"));
    }
    var verEl = el("tc-upgrade-version-pill");
    if (verEl) verEl.textContent = "v" + p.fromVersion + " → v" + p.toVersion;

    var scopeEl = el("tc-upgrade-scope");
    if (scopeEl) {
      scopeEl.textContent = isEn
        ? ("Scope: only layer \"" + p.layerName + "\" (" + p.affectedEntryCount + " records affected). " + p.unaffectedLayerCount + " other layers will NOT be modified.")
        : ("影响范围：仅限图层「" + p.layerName + "」（涉及该层 " + p.affectedEntryCount + " 条记录），其他 " + p.unaffectedLayerCount + " 个图层不联动变更。");
    }

    var detailsEl = el("tc-upgrade-details");
    if (detailsEl) {
      var addedLabels = (p.addedFields || []).map(function (k) { return fieldMap.get(k) || k; });
      var preservedLabels = (p.preservedInstanceFields || []).map(function (k) { return fieldMap.get(k) || k; });
      var rows = [];
      rows.push(
        '<div class="tc-upgrade-detail-row"><span class="tc-upgrade-detail-lbl">' +
          escapeHtml(isEn ? "New fields to add:" : "将新增字段：") + '</span><span>' +
          escapeHtml(addedLabels.length ? addedLabels.join("、") : (isEn ? "None (schema already includes these keys)" : "无新增字段（当前层已包含对应键）")) +
        '</span></div>'
      );
      rows.push(
        '<div class="tc-upgrade-detail-row"><span class="tc-upgrade-detail-lbl">' +
          escapeHtml(isEn ? "Preserved old fields:" : "保留已有旧字段：") + '</span><span>' +
          escapeHtml(preservedLabels.length
            ? (preservedLabels.length + (isEn ? " preserved (" : " 项完整保留（") + preservedLabels.join("、") + (isEn ? ")" : "）"))
            : (isEn ? "All existing fields and values preserved" : "全部既有字段与记录值完整保留")) +
        '</span></div>'
      );
      rows.push(
        '<div class="tc-upgrade-detail-row"><span class="tc-upgrade-detail-lbl">' +
          escapeHtml(isEn ? "Preserved content blocks:" : "保留内容块：") + '</span><span>' +
          escapeHtml(isEn
            ? (p.totalPreservedBlocks + " content blocks across " + p.entriesWithBlocksCount + " records stay intact")
            : ("完整保留 " + p.entriesWithBlocksCount + " 条记录中的 " + p.totalPreservedBlocks + " 个现有内容块")) +
        '</span></div>'
      );
      if (Array.isArray(p.conflicts) && p.conflicts.length) {
        var conflictSummary = p.conflicts.map(function (c) {
          return (fieldMap.get(c.fieldKey) || c.fieldKey) + " (" + c.currentType + " vs " + c.incomingType + ")";
        }).join("、");
        rows.push(
          '<div class="tc-upgrade-detail-row tc-upgrade-conflict"><span class="tc-upgrade-detail-lbl">' +
            escapeHtml(isEn ? "Type conflicts (kept as-is):" : "类型冲突（保留原类型不覆盖）：") + '</span><span>' +
            escapeHtml(conflictSummary) +
          '</span></div>'
        );
      }
      detailsEl.innerHTML = rows.join("");
    }

    var confirmBtn = el("btn-tc-upgrade-confirm");
    if (confirmBtn) confirmBtn.disabled = Boolean(failed || pendingTemplateUpgrade.inFlight);
    box.hidden = false;
    if (opts && opts.focusPreview) {
      var focusNode = el("btn-tc-upgrade-cancel") || confirmBtn;
      if (focusNode && typeof focusNode.focus === "function") focusNode.focus();
    }
  }

  function computeUpgradePreviewFingerprint(layer, preview) {
    return {
      definitionRevision: Number(layer && layer.definitionRevision) || 1,
      templateVersion: Number(layer && layer.templateVersion) || 1,
      affectedEntryCount: Number(preview && preview.affectedEntryCount) || 0,
      affectedEntryIdsSig: Array.isArray(preview && preview.affectedEntryIds)
        ? preview.affectedEntryIds.slice().sort().join("\0")
        : "",
      addedFieldsSig: Array.isArray(preview && preview.addedFields) ? preview.addedFields.join("\0") : "",
      conflictsSig: JSON.stringify((preview && preview.conflicts) || []),
      totalPreservedBlocks: Number(preview && preview.totalPreservedBlocks) || 0
    };
  }

  function isUpgradeFingerprintEqual(a, b) {
    if (!a || !b) return false;
    return (
      a.definitionRevision === b.definitionRevision &&
      a.templateVersion === b.templateVersion &&
      a.affectedEntryCount === b.affectedEntryCount &&
      a.affectedEntryIdsSig === b.affectedEntryIdsSig &&
      a.addedFieldsSig === b.addedFieldsSig &&
      a.conflictsSig === b.conflictsSig &&
      a.totalPreservedBlocks === b.totalPreservedBlocks
    );
  }

  function previewLayerTemplateUpgrade(opts) {
    var cfg = opts || {};
    var layerId = String(cfg.layerId || tcUpgradeTargetLayerId || appState.activeLayerId || "");
    var actorCheck = resolveLockedActor(cfg.actorId);
    setTemplateUpgradeError("");

    if (!betaEditApi || typeof betaEditApi.previewTemplateUpgrade !== "function") {
      return { ok: false, errorCode: "STARMAP_BETA_EDIT_UNAVAILABLE" };
    }
    if (!actorCheck.ok) {
      pendingTemplateUpgrade = null;
      renderTemplateUpgradePreview();
      setTemplateUpgradeError(formatTemplateUpgradeError("STARMAP_TEMPLATE_UPGRADE_FORBIDDEN"));
      return { ok: false, errorCode: "STARMAP_TEMPLATE_UPGRADE_FORBIDDEN" };
    }
    var effectiveActorId = actorCheck.actorId;
    var nextTemplate = resolveUpgradeTemplateSpec(cfg);
    if (!nextTemplate) {
      var badTpl = { ok: false, errorCode: "STARMAP_INVALID_TEMPLATE" };
      setTemplateUpgradeError(formatTemplateUpgradeError(badTpl.errorCode));
      return badTpl;
    }
    if (!isLayerAccessible(layerId)) {
      var unauth = { ok: false, errorCode: "STARMAP_UNAUTHORIZED_LAYER_ACCESS" };
      pendingTemplateUpgrade = null;
      renderTemplateUpgradePreview();
      setTemplateUpgradeError(formatTemplateUpgradeError(unauth.errorCode));
      return unauth;
    }

    var targetLayer = findAccessibleLayer(layerId);
    var rt = buildBetaSnapshotRuntime({
      entryLayerIds: [layerId],
      includeTemplates: false,
      minimalValues: true
    });
    var preview = betaEditApi.previewTemplateUpgrade(rt, {
      layerId: layerId,
      nextTemplate: nextTemplate,
      actorId: effectiveActorId,
      authorizedLayerIds: getAccessibleLayerIdSet()
    });
    if (!preview || !preview.ok) {
      pendingTemplateUpgrade = null;
      renderTemplateUpgradePreview();
      var errCode = preview ? preview.errorCode : "STARMAP_TEMPLATE_UPGRADE_FORBIDDEN";
      setTemplateUpgradeError(formatTemplateUpgradeError(errCode));
      return preview || { ok: false, errorCode: errCode };
    }

    tcUpgradeTargetLayerId = layerId;
    lastTemplateUpgradeCancelReason = null;
    pendingTemplateUpgrade = {
      layerId: layerId,
      nextTemplate: nextTemplate,
      preview: preview,
      fingerprint: computeUpgradePreviewFingerprint(targetLayer, preview),
      actorId: effectiveActorId,
      workspaceRef: workspace,
      scope: activeProfileScope,
      accessEpoch: accessState.epoch,
      inFlight: false
    };
    renderTemplateUpgradePreview({ focusPreview: true });
    return cloneDeep(preview);
  }

  function cancelLayerTemplateUpgrade() {
    var active = pendingTemplateUpgrade;
    var res = { ok: false, cancelled: true, errorCode: "STARMAP_TEMPLATE_UPGRADE_CANCELLED", preview: active ? cloneDeep(active.preview) : null };
    if (active && betaEditApi && typeof betaEditApi.applyTemplateUpgrade === "function" && isLayerAccessible(active.layerId)) {
      var rt = buildBetaSnapshotRuntime({
        layerIds: [active.layerId],
        entryLayerIds: [],
        includeTemplates: false,
        minimalValues: true
      });
      res = betaEditApi.applyTemplateUpgrade(rt, {
        layerId: active.layerId,
        nextTemplate: active.nextTemplate,
        confirmed: false,
        actorId: active.actorId,
        authorizedLayerIds: getAccessibleLayerIdSet()
      });
    }
    clearPendingTemplateUpgrade();
    if (el("modal-template-center")?.classList.contains("open")) {
      var returnFocus = el("tc-upgrade-target-layer") || el("tc-new-layer-name");
      if (returnFocus && typeof returnFocus.focus === "function") returnFocus.focus();
    }
    showToast(appState.locale === "en" ? "Template upgrade cancelled (no changes written)" : "已取消整层模板升级，未写入任何变更");
    return res;
  }

  async function applyLayerTemplateUpgrade(opts) {
    var cfg = opts || {};
    var isEn = appState.locale === "en";
    var actorCheck = resolveLockedActor(cfg.actorId);
    if (!actorCheck.ok) {
      var spoofMsg = formatTemplateUpgradeError("STARMAP_TEMPLATE_UPGRADE_FORBIDDEN");
      setTemplateUpgradeError(spoofMsg);
      showToast(spoofMsg);
      return { ok: false, errorCode: "STARMAP_TEMPLATE_UPGRADE_FORBIDDEN" };
    }
    var effectiveActorId = actorCheck.actorId;
    var hasExplicitOpts = Boolean(cfg.layerId || cfg.templateKey || cfg.templateId || cfg.nextTemplate);
    var draft = hasExplicitOpts ? null : pendingTemplateUpgrade;

    if (!draft) {
      if (!hasExplicitOpts) {
        var missingCode = lastTemplateUpgradeCancelReason || "STARMAP_NO_PENDING_UPGRADE";
        var missingMsg = formatTemplateUpgradeError(missingCode);
        if (el("modal-template-center")?.classList.contains("open")) setTemplateUpgradeError(missingMsg);
        return { ok: false, errorCode: missingCode };
      }
      var previewRes = previewLayerTemplateUpgrade(cfg);
      if (!previewRes || !previewRes.ok) return previewRes;
      draft = pendingTemplateUpgrade;
    }

    if (cfg.confirmed !== true) {
      return cancelLayerTemplateUpgrade();
    }
    if (!draft) return { ok: false, errorCode: "STARMAP_INVALID_TEMPLATE" };
    if (draft.inFlight) return { ok: false, errorCode: "STARMAP_IN_FLIGHT" };

    if (
      draft.workspaceRef !== workspace ||
      draft.scope !== activeProfileScope ||
      draft.accessEpoch !== accessState.epoch ||
      !isLayerAccessible(draft.layerId)
    ) {
      clearPendingTemplateUpgrade();
      var ctxMsg = formatTemplateUpgradeError("STARMAP_CONTEXT_CHANGED");
      setTemplateUpgradeError(ctxMsg);
      showToast(ctxMsg);
      return { ok: false, errorCode: "STARMAP_CONTEXT_CHANGED" };
    }

    var targetLayer = findAccessibleLayer(draft.layerId);
    if (!targetLayer || !isLayerOwnedByActor(targetLayer, effectiveActorId)) {
      var forbMsg = formatTemplateUpgradeError("STARMAP_TEMPLATE_UPGRADE_FORBIDDEN");
      setTemplateUpgradeError(forbMsg);
      showToast(forbMsg);
      return { ok: false, errorCode: "STARMAP_TEMPLATE_UPGRADE_FORBIDDEN" };
    }

    var rt = buildBetaSnapshotRuntime({
      entryLayerIds: [draft.layerId],
      includeTemplates: false,
      minimalValues: true
    });
    var authorizedSet = getAccessibleLayerIdSet();
    var livePreview = betaEditApi.previewTemplateUpgrade(rt, {
      layerId: draft.layerId,
      nextTemplate: draft.nextTemplate,
      actorId: effectiveActorId,
      authorizedLayerIds: authorizedSet
    });
    if (!livePreview || !livePreview.ok) {
      var liveErrCode = livePreview ? livePreview.errorCode : "STARMAP_TEMPLATE_UPGRADE_FORBIDDEN";
      var liveErrText = formatTemplateUpgradeError(liveErrCode);
      setTemplateUpgradeError(liveErrText);
      showToast(liveErrText);
      return livePreview || { ok: false, errorCode: liveErrCode };
    }

    var liveFingerprint = computeUpgradePreviewFingerprint(targetLayer, livePreview);
    if (!hasExplicitOpts && draft.fingerprint && !isUpgradeFingerprintEqual(draft.fingerprint, liveFingerprint)) {
      draft.preview = livePreview;
      draft.fingerprint = liveFingerprint;
      renderTemplateUpgradePreview({ focusPreview: true });
      var staleMsg = formatTemplateUpgradeError("STARMAP_TEMPLATE_PREVIEW_STALE");
      setTemplateUpgradeError(staleMsg);
      showToast(staleMsg);
      return { ok: false, stale: true, errorCode: "STARMAP_TEMPLATE_PREVIEW_STALE", preview: cloneDeep(livePreview) };
    }

    var applied = betaEditApi.applyTemplateUpgrade(rt, {
      layerId: draft.layerId,
      nextTemplate: draft.nextTemplate,
      confirmed: true,
      actorId: effectiveActorId,
      authorizedLayerIds: authorizedSet
    });
    if (!applied || !applied.ok) {
      var errCode = applied ? applied.errorCode : "STARMAP_TEMPLATE_UPGRADE_FORBIDDEN";
      var errText = formatTemplateUpgradeError(errCode);
      setTemplateUpgradeError(errText);
      showToast(errText);
      return applied || { ok: false, errorCode: errCode };
    }

    var upgradedBetaLayer = rt.layers.get(draft.layerId);
    var rawNextLayer = cloneDeep(targetLayer);
    rawNextLayer.fields = cloneDeep(upgradedBetaLayer.fields);
    if (Array.isArray(targetLayer.panels)) {
      rawNextLayer.panels = cloneDeep(upgradedBetaLayer.panels);
    }
    if (Array.isArray(targetLayer.views)) {
      rawNextLayer.views = cloneDeep(upgradedBetaLayer.views);
    }
    if (upgradedBetaLayer.templateKey) rawNextLayer.templateKey = upgradedBetaLayer.templateKey;
    rawNextLayer.templateVersion = upgradedBetaLayer.templateVersion;
    rawNextLayer.definitionRevision = upgradedBetaLayer.definitionRevision;
    var nextLayerDef = model.layer(rawNextLayer);

    var targetWorkspace = workspace;
    var targetScope = activeProfileScope;
    var startEpoch = accessState.epoch;
    var confirmBtn = el("btn-tc-upgrade-confirm");
    draft.inFlight = true;
    if (confirmBtn) confirmBtn.disabled = true;

    try {
      await targetWorkspace.save([nextLayerDef], []);
      if (
        targetWorkspace !== workspace ||
        targetScope !== activeProfileScope ||
        startEpoch !== accessState.epoch ||
        !isLayerAccessible(draft.layerId)
      ) {
        clearPendingTemplateUpgrade();
        return { ok: false, errorCode: "STARMAP_CONTEXT_CHANGED" };
      }

      var persistedLayer = targetWorkspace.rows.layers.get(draft.layerId);
      Object.assign(targetLayer, persistedLayer ? cloneDeep(persistedLayer) : nextLayerDef);
      clearAllIndexes();
      firstScreenRows.clear();
      pinData = null;
      clearPendingTemplateUpgrade();

      showToast(isEn
        ? ("Upgraded \"" + targetLayer.displayName + "\" to v" + targetLayer.templateVersion + " (" + applied.affectedEntryCount + " records kept intact)")
        : ("已升级图层「" + targetLayer.displayName + "」至 v" + targetLayer.templateVersion + "（" + applied.affectedEntryCount + " 条记录旧字段与块完整保留）"));
      window.dispatchEvent(new CustomEvent("starmap:local-commit"));
      renderAll();
      if (el("modal-template-center")?.classList.contains("open")) {
        renderTemplateCenter();
      }
      return applied;
    } catch (err) {
      var errMsg = (err && err.message) ? err.message : String(err || "写入失败");
      var failText = formatTemplateUpgradeError("STARMAP_PERSIST_FAILED", errMsg);
      setTemplateUpgradeError(failText);
      showToast(failText);
      return { ok: false, errorCode: "STARMAP_PERSIST_FAILED", message: errMsg };
    } finally {
      if (draft) draft.inFlight = false;
      if (confirmBtn) confirmBtn.disabled = Boolean(failed);
    }
  }

  function confirmLayerTemplateUpgrade() {
    return applyLayerTemplateUpgrade({ confirmed: true });
  }

  function openTemplateCenter(tab) {
    appState.templateCenterTab = ["layer", "place_panel", "content_block", "label_style"].includes(tab) ? tab : "layer";
    tcUpgradeTargetLayerId = isLayerAccessible(appState.activeLayerId)
      ? appState.activeLayerId
      : (appState.layers[0]?.layerId || "");
    clearPendingTemplateUpgrade();
    renderTemplateCenter();
    el("modal-template-center").classList.add("open");
    var initialTcFocus = appState.templateCenterTab === "layer"
      ? (el("tc-upgrade-target-layer") || el("tc-new-layer-name"))
      : document.querySelector("#tc-tabs .place-tab-btn.active");
    if (initialTcFocus && typeof initialTcFocus.focus === "function") initialTcFocus.focus();
  }

  function saveCurrentLayerAsTemplate() {
    var l = getActiveLayer();
    if (!l || !l.layerId || !isLayerAccessible(l.layerId)) return null;
    var tpl = {
      id: "ctpl-" + generateUuidV4().slice(0, 8),
      title: (l.displayName || "自定义图层") + " 模板",
      desc: "由当前图层结构提取（已剥离全部私有记录与照片）",
      baseTemplateKey: l.templateKey || "blank",
      templateVersion: (Number(l.templateVersion) || 1) + 1,
      fields: cloneDeep(l.fields || []),
      labelStyle: l.labelStyle ? cloneDeep(l.labelStyle) : null
    };
    var list = getCustomLayerTemplates();
    list.unshift(tpl);
    saveCustomLayerTemplates();
    showToast(appState.locale === "en" ? ("Saved layer template \"" + tpl.title + "\" (0 private entries)") : ("已将当前图层存为模板「" + tpl.title + "」（已剥离私有记录）"));
    renderTemplateCenter();
    return tpl;
  }

  function renderTemplateCenter() {
    var tab = appState.templateCenterTab || "layer";
    var grid = el("tc-grid");
    var toolbar = el("tc-toolbar");
    if (!grid) return;
    var isEn = appState.locale === "en";
    document.querySelectorAll("#tc-tabs [data-tc-tab]").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-tc-tab") === tab);
    });
    if (toolbar) toolbar.style.display = tab === "layer" ? "flex" : "none";
    if (tab !== "layer") clearPendingTemplateUpgrade();

    if (tab === "layer") {
      var targetSel = el("tc-upgrade-target-layer");
      if (targetSel) {
        var accessibleLayers = (appState.layers || []).filter(function (l) { return l && isLayerAccessible(l.layerId); });
        targetSel.innerHTML = "";
        accessibleLayers.forEach(function (l) {
          var owned = isLayerOwnedByActor(l, activeProfileScope);
          var count = layerRecordCount(l.layerId);
          var label = (l.displayName || l.layerId) + " (" + count + (isEn ? " rec" : " 条") + ")" + (owned ? "" : (isEn ? " [Read-Only]" : "（非本人/只读）"));
          targetSel.add(new Option(label, l.layerId));
        });
        if (!accessibleLayers.some(function (l) { return l.layerId === tcUpgradeTargetLayerId; })) {
          tcUpgradeTargetLayerId = isLayerAccessible(appState.activeLayerId)
            ? appState.activeLayerId
            : (accessibleLayers[0]?.layerId || "");
        }
        targetSel.value = tcUpgradeTargetLayerId;
      }

      var builtIns = LAYER_TEMPLATES.map(function (t, idx) {
        var preview = model.instantiateLayers({ layerId: "p", displayName: "p" }, t.key);
        return {
          kind: "builtin",
          key: t.key,
          title: t.title,
          desc: t.desc,
          color: LAYER_COLORS[idx % LAYER_COLORS.length],
          tags: preview[0].fields.filter(function (f) { return !f.key.startsWith("f_") || f.key === "f_material" || f.key === "f_year"; }).slice(0, 4).map(fieldLabel)
        };
      });
      var customs = getCustomLayerTemplates().map(function (ct) {
        return {
          kind: "custom",
          id: ct.id,
          title: ct.title,
          desc: ct.desc,
          color: "#a78bfa",
          tags: (ct.fields || []).filter(function (f) { return !String(f.key).startsWith("f_"); }).slice(0, 4).map(fieldLabel)
        };
      });
      var all = customs.concat(builtIns);
      grid.innerHTML = all.map(function (item) {
        var attr = item.kind === "custom" ? ('data-tc-use-custom="' + escapeHtml(item.id) + '"') : ('data-tc-use-layer="' + escapeHtml(item.key) + '"');
        var upgradeAttr = item.kind === "custom" ? ('data-tc-upgrade-custom="' + escapeHtml(item.id) + '"') : ('data-tc-upgrade-layer="' + escapeHtml(item.key) + '"');
        return (
          '<div class="tc-card">' +
            '<div>' +
              '<div class="tc-card-head"><span class="tc-card-title">' + escapeHtml(item.title) + '</span><span class="layer-dot" style="background:' + item.color + ';"></span></div>' +
              '<div class="tc-card-desc">' + escapeHtml(item.desc) + '</div>' +
            '</div>' +
            '<div class="tc-meta-pills">' + (item.tags.length ? item.tags.map(function (tg) { return '<span class="tc-pill">' + escapeHtml(tg) + '</span>'; }).join("") : '<span class="tc-pill">自由自定义</span>') + '</div>' +
            '<div class="tc-card-foot">' +
              '<span style="font-size:11px;color:var(--ink-muted);">' + escapeHtml(item.kind === "custom" ? "我的模板" : "官方内置") + '</span>' +
              '<div class="tc-card-actions">' +
                '<button type="button" class="btn-ghost" style="padding:5px 10px;font-size:11.5px;" ' + upgradeAttr + '>' + escapeHtml(isEn ? "Upgrade Layer" : "升级目标图层") + '</button>' +
                '<button type="button" class="btn-primary" style="padding:5px 11px;font-size:11.5px;" ' + attr + '>' + escapeHtml(isEn ? "Use Template" : "创建图层") + '</button>' +
              '</div>' +
            '</div>' +
          '</div>'
        );
      }).join("");

      grid.querySelectorAll("[data-tc-upgrade-layer]").forEach(function (btn) {
        btn.onclick = function () {
          var key = btn.getAttribute("data-tc-upgrade-layer");
          var targetId = el("tc-upgrade-target-layer")?.value || tcUpgradeTargetLayerId || appState.activeLayerId;
          previewLayerTemplateUpgrade({ layerId: targetId, templateKey: key });
        };
      });
      grid.querySelectorAll("[data-tc-upgrade-custom]").forEach(function (btn) {
        btn.onclick = function () {
          var cid = btn.getAttribute("data-tc-upgrade-custom");
          var targetId = el("tc-upgrade-target-layer")?.value || tcUpgradeTargetLayerId || appState.activeLayerId;
          previewLayerTemplateUpgrade({ layerId: targetId, templateId: cid });
        };
      });

      grid.querySelectorAll("[data-tc-use-layer]").forEach(function (btn) {
        btn.onclick = function () {
          var key = btn.getAttribute("data-tc-use-layer");
          var tplMeta = LAYER_TEMPLATES.find(function (x) { return x.key === key; });
          var customName = (el("tc-new-layer-name")?.value || "").trim() || (tplMeta ? tplMeta.title : "新图层");
          var layerId = "custom:" + generateUuidV4();
          var color = LAYER_COLORS[appState.layers.length % LAYER_COLORS.length];
          var created = model.instantiateLayers({ layerId: layerId, displayName: customName, color: color }, key);
          appState.layers.push.apply(appState.layers, created);
          resetScope(true);
          created.forEach(function (item) { appState.recordsByLayer[item.layerId] = []; });
          appState.activeLayerId = layerId;
          appState.selectedEntryId = null;
          appState.detailOpen = false;
          if (el("tc-new-layer-name")) el("tc-new-layer-name").value = "";
          clearPendingTemplateUpgrade();
          el("modal-template-center").classList.remove("open");
          persist(created, [], created.length > 1 ? "已从模板创建观测层与物种层" : "已从模板创建图层「" + customName + "」");
          setView("map");
        };
      });
      grid.querySelectorAll("[data-tc-use-custom]").forEach(function (btn) {
        btn.onclick = function () {
          var cid = btn.getAttribute("data-tc-use-custom");
          var ct = getCustomLayerTemplates().find(function (x) { return x.id === cid; });
          if (!ct) return;
          var customName = (el("tc-new-layer-name")?.value || "").trim() || ct.title.replace(/\s*模板$/, "");
          var layerId = "custom:" + generateUuidV4();
          var def = model.layer({
            layerId: layerId,
            displayName: customName,
            color: LAYER_COLORS[appState.layers.length % LAYER_COLORS.length],
            templateKey: ct.baseTemplateKey || "blank",
            fields: cloneDeep(ct.fields || []),
            labelStyle: ct.labelStyle ? cloneDeep(ct.labelStyle) : undefined
          });
          appState.layers.push(def);
          appState.recordsByLayer[layerId] = [];
          resetScope(true);
          appState.activeLayerId = layerId;
          clearPendingTemplateUpgrade();
          el("modal-template-center").classList.remove("open");
          persist([def], [], "已从自定义模板创建图层「" + customName + "」");
          setView("map");
        };
      });
      renderTemplateUpgradePreview();
      return;
    }

    if (tab === "place_panel") {
      grid.innerHTML = PLACE_PANEL_BLUEPRINTS.map(function (bp) {
        return (
          '<div class="tc-card">' +
            '<div>' +
              '<div class="tc-card-title">' + escapeHtml(bp.name) + '</div>' +
              '<div class="tc-card-desc">' + escapeHtml(bp.desc) + '</div>' +
            '</div>' +
            '<div class="tc-meta-pills">' + bp.tags.map(function (tg) { return '<span class="tc-pill">' + escapeHtml(tg) + '</span>'; }).join("") + '</div>' +
            '<div class="tc-card-foot">' +
              '<span style="font-size:11px;color:var(--ink-muted);">0 额外图层</span>' +
              '<button type="button" class="btn-primary" style="padding:5px 11px;font-size:11.5px;" data-tc-apply-pp="' + escapeHtml(bp.id) + '">' + escapeHtml(isEn ? "Apply to Active Place" : "应用到当前地点") + '</button>' +
            '</div>' +
          '</div>'
        );
      }).join("");
      grid.querySelectorAll("[data-tc-apply-pp]").forEach(function (btn) {
        btn.onclick = function () {
          var bp = PLACE_PANEL_BLUEPRINTS.find(function (x) { return x.id === btn.getAttribute("data-tc-apply-pp"); });
          var rec = getRecordById(appState.selectedEntryId || appState.placeFullEntryId) || getActiveRecords()[0];
          if (!bp) return;
          if (!rec) return showToast("当前图层暂无地点，请先新建一条地点记录");
          mutateEntryBlocks(rec, function (arr) {
            bp.blocks.forEach(function (b) {
              arr.push({ id: "blk_" + generateUuidV4().slice(0, 8), type: b.type, text: b.text || "", checked: Boolean(b.checked), fieldKey: b.fieldKey || null });
            });
          }, "已套用地点页模板「" + bp.name + "」");
          el("modal-template-center").classList.remove("open");
          openPlaceFullPage(rec.entryId, "blocks");
        };
      });
      return;
    }

    if (tab === "content_block") {
      var userKits = getSavedBlockTemplates().map(function (t) {
        return {
          templateId: t.templateId,
          name: t.name || "自定义组合块",
          desc: "你保存的个人可复用组合块（0 图层消耗）",
          isUser: true,
          blocks: t.blocks || []
        };
      });
      var kits = userKits.concat(BUILTIN_BLOCK_KITS);
      grid.innerHTML = kits.map(function (kit) {
        return (
          '<div class="tc-card">' +
            '<div>' +
              '<div class="tc-card-title">' + escapeHtml(kit.name) + '</div>' +
              '<div class="tc-card-desc">' + escapeHtml(kit.desc) + '</div>' +
            '</div>' +
            '<div class="tc-meta-pills"><span class="tc-pill">' + (kit.blocks || []).length + ' 个结构块</span><span class="tc-pill">0 额外图层</span></div>' +
            '<div class="tc-card-foot">' +
              '<span style="font-size:11px;color:var(--ink-muted);">' + (kit.isUser ? "我的组合块" : "内置组合块") + '</span>' +
              '<button type="button" class="btn-primary" style="padding:5px 11px;font-size:11.5px;" data-tc-insert-kit="' + escapeHtml(kit.templateId) + '" data-tc-kit-user="' + (kit.isUser ? "1" : "0") + '">' + escapeHtml(isEn ? "Insert Kit" : "插入当前地点") + '</button>' +
            '</div>' +
          '</div>'
        );
      }).join("");
      grid.querySelectorAll("[data-tc-insert-kit]").forEach(function (btn) {
        btn.onclick = function () {
          var tid = btn.getAttribute("data-tc-insert-kit");
          if (btn.getAttribute("data-tc-kit-user") === "1") {
            insertBlockGroupTemplate(tid);
            el("modal-template-center").classList.remove("open");
            return;
          }
          var kit = BUILTIN_BLOCK_KITS.find(function (k) { return k.templateId === tid; });
          var rec = getRecordById(appState.selectedEntryId || appState.placeFullEntryId) || getActiveRecords()[0];
          if (!kit) return;
          if (!rec) return showToast("当前图层暂无地点，请先新建一条地点记录");
          mutateEntryBlocks(rec, function (arr) {
            kit.blocks.forEach(function (b) {
              arr.push({ id: "blk_" + generateUuidV4().slice(0, 8), type: b.type, text: b.text || "", checked: false, fieldKey: null });
            });
          }, "已插入组合块「" + kit.name + "」（0 图层消耗）");
          el("modal-template-center").classList.remove("open");
          openPlaceFullPage(rec.entryId, "blocks");
        };
      });
      return;
    }

    // Tab 4: Label Style Presets
    grid.innerHTML = LABEL_STYLE_PRESETS.map(function (lsp) {
      return (
        '<div class="tc-card">' +
          '<div class="tc-card-head">' +
            '<div><div class="tc-card-title">' + escapeHtml(lsp.name) + '</div><div class="tc-card-desc">' + escapeHtml(lsp.desc) + '</div></div>' +
            '<span class="ls-prev ' + lsp.prevCls + '" style="flex-shrink:0;">' + (lsp.form === "minimal_text" ? '<em>Aa</em>' : (lsp.form === "pill" ? '<em></em>' : '<i style="background:' + lsp.color + ';"></i>' + (lsp.form === "dot" ? '' : '<em></em>'))) + '</span>' +
          '</div>' +
          '<div class="tc-card-foot">' +
            '<span style="font-size:11px;color:var(--ink-muted);">样式：' + escapeHtml(lsp.form) + ' · ' + escapeHtml(lsp.size) + '</span>' +
            '<button type="button" class="btn-primary" style="padding:5px 11px;font-size:11.5px;" data-tc-apply-ls="' + escapeHtml(lsp.id) + '">' + escapeHtml(isEn ? "Apply Style" : "应用到当前图层") + '</button>' +
          '</div>' +
        '</div>'
      );
    }).join("");
    grid.querySelectorAll("[data-tc-apply-ls]").forEach(function (btn) {
      btn.onclick = function () {
        var lsp = LABEL_STYLE_PRESETS.find(function (x) { return x.id === btn.getAttribute("data-tc-apply-ls"); });
        if (!lsp) return;
        updateActiveLayerLabelStyle({ form: lsp.form, shape: lsp.form, size: lsp.size, color: lsp.color }, "owner");
        el("modal-template-center").classList.remove("open");
      };
    });
  }

  /* Discovery Plaza Pack Detail Inspector (#modal-plaza-detail) */
  var activeInspectedPackId = null;
  function openPlazaDetailModal(packId) {
    var pack = activePlazaPacks.find(function (p) { return p.id === packId; });
    if (!pack) return false;
    activeInspectedPackId = pack.id;
    el("pd-cover").innerHTML = renderCoverSvg(pack.artKey);
    el("pd-title").textContent = pack.title;
    el("pd-creator").textContent = pack.creator + " · " + pack.saves;
    el("pd-badges").innerHTML =
      '<span class="polaroid-badge">' + escapeHtml(pack.category) + '</span>' +
      '<span class="polaroid-badge">' + escapeHtml((pack.pins || []).length + " 处坐标") + '</span>' +
      '<span class="polaroid-badge">' + escapeHtml(pack.templateKey || "blank") + '</span>';
    el("pd-desc").textContent = pack.subtitle || "";
    el("pd-pins-list").innerHTML = (pack.pins || []).map(function (p) {
      var coord = (typeof p.lat === "number" && typeof p.lon === "number") ? (p.lat.toFixed(3) + ", " + p.lon.toFixed(3)) : "待定位";
      return (
        '<div class="pd-pin-row">' +
          '<div style="min-width:0;"><strong>' + escapeHtml(p.title) + '</strong>' +
            '<div style="font-size:11px;color:var(--ink-muted);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:410px;">' + escapeHtml(p.note || p.city || "") + '</div></div>' +
          '<span class="mono" style="font-size:11px;color:var(--accent-sky);flex-shrink:0;">' + escapeHtml(coord) + '</span>' +
        '</div>'
      );
    }).join("");
    el("modal-plaza-detail").classList.add("open");
    return true;
  }

  /* Offline Dual-Layer / Two-Person Spatial Compare (#modal-compare) */
  var lastCompareResult = null;
  function resolveCompareSource(token) {
    if (!token) return { id: "", name: "", records: [] };
    if (token.indexOf("pack:") === 0) {
      var pid = token.slice(5);
      var pack = activePlazaPacks.find(function (p) { return p.id === pid; });
      return pack ? { id: token, name: pack.title, records: pack.pins || [] } : { id: token, name: pid, records: [] };
    }
    var layer = appState.layers.find(function (l) { return l.layerId === token; });
    return layer ? { id: token, name: layer.displayName, records: recordsFor(layer.layerId) } : { id: token, name: token, records: [] };
  }

  function openCompareModal(leftToken, rightToken) {
    var selA = el("cmp-source-a");
    var selB = el("cmp-source-b");
    if (!selA || !selB) return false;
    var layerOpts = appState.layers.map(function (l) {
      return '<option value="' + escapeHtml(l.layerId) + '">图层 · ' + escapeHtml(l.displayName) + ' (' + recordsFor(l.layerId).length + ')</option>';
    }).join("");
    var packOpts = activePlazaPacks.map(function (p) {
      return '<option value="pack:' + escapeHtml(p.id) + '">广场包 · ' + escapeHtml(p.title) + ' (' + (p.pins || []).length + ')</option>';
    }).join("");

    selA.innerHTML = layerOpts;
    selB.innerHTML = '<optgroup label="我的本地图层">' + layerOpts + '</optgroup><optgroup label="发现广场主题包">' + packOpts + '</optgroup>';
    selA.value = leftToken || appState.activeLayerId || (appState.layers[0] && appState.layers[0].layerId) || "";
    if (rightToken) {
      selB.value = rightToken;
    } else {
      var altLayer = appState.layers.find(function (l) { return l.layerId !== selA.value; });
      selB.value = altLayer ? altLayer.layerId : (activePlazaPacks[0] ? ("pack:" + activePlazaPacks[0].id) : selA.value);
    }
    renderCompareModal();
    el("modal-compare").classList.add("open");
    window.dispatchEvent(new CustomEvent("starmap:compare-modal-open", { detail: { slot: el("compare-cloud-slot") } }));
    return true;
  }

  function renderCompareModal() {
    if (!localIO) return;
    var srcA = resolveCompareSource(el("cmp-source-a")?.value);
    var srcB = resolveCompareSource(el("cmp-source-b")?.value);
    var res = localIO.comparePlaceCollections(srcA.records, srcB.records, { thresholdMeters: 250 });
    lastCompareResult = { srcA: srcA, srcB: srcB, res: res };
    var pct = Math.round((res.overlapRatio || 0) * 100);
    var statsEl = el("cmp-stats-bar");
    if (statsEl) {
      statsEl.innerHTML =
        '<div class="cmp-stats-row">' +
          '<span><strong>共同足迹 ' + res.shared.length + ' 处</strong> · 空间重合率 ' + pct + '%</span>' +
          '<span style="color:var(--ink-muted);">左侧独有 ' + res.onlyA.length + ' · 右侧独有 ' + res.onlyB.length + '</span>' +
        '</div>' +
        '<div class="cmp-bar-track"><div class="cmp-bar-fill" style="width:' + Math.max(4, pct) + '%;"></div></div>';
    }
    var colsEl = el("cmp-columns");
    if (colsEl) {
      function renderList(items, emptyTxt) {
        if (!items.length) return '<div style="font-size:11.5px;color:var(--ink-muted);padding:8px 0;">' + emptyTxt + '</div>';
        return items.map(function (it) {
          var title = it.left ? it.left.title : it.title;
          var sub = it.left
            ? (it.reason === "proximity" ? ("距离 " + it.distanceMeters + "m 命中") : "同名匹配")
            : (it.city || (typeof it.lat === "number" ? (it.lat.toFixed(2) + ", " + it.lon.toFixed(2)) : "待定位"));
          return '<div class="cmp-item"><strong>' + escapeHtml(title) + '</strong><div style="font-size:11px;color:var(--ink-muted);margin-top:2px;">' + escapeHtml(sub) + '</div></div>';
        }).join("");
      }
      colsEl.innerHTML =
        '<div class="cmp-col"><div class="cmp-col-head"><span style="color:var(--emerald);">● 共同足迹</span><span>' + res.shared.length + '</span></div>' + renderList(res.shared, "暂无重合地点") + '</div>' +
        '<div class="cmp-col"><div class="cmp-col-head"><span style="color:var(--accent-sky);">● 仅左侧独有</span><span>' + res.onlyA.length + '</span></div>' + renderList(res.onlyA, "左侧已全部重合") + '</div>' +
        '<div class="cmp-col"><div class="cmp-col-head"><span style="color:var(--amber);">● 仅右侧独有</span><span>' + res.onlyB.length + '</span></div>' + renderList(res.onlyB, "右侧已全部重合") + '</div>';
    }
    var mergeBtn = el("btn-cmp-merge-missing");
    if (mergeBtn) {
      mergeBtn.disabled = res.onlyB.length === 0 || !srcA.id || srcA.id.indexOf("pack:") === 0;
      mergeBtn.textContent = "将右侧独有 " + res.onlyB.length + " 处地点加入左侧「待跟进」";
    }
  }

  function mergeMissingFromCompare() {
    if (!lastCompareResult || !lastCompareResult.res.onlyB.length) return 0;
    var targetLayerId = lastCompareResult.srcA.id;
    if (!targetLayerId || targetLayerId.indexOf("pack:") === 0) return 0;
    if (!appState.recordsByLayer[targetLayerId]) appState.recordsByLayer[targetLayerId] = [];
    var created = lastCompareResult.res.onlyB.map(function (p) {
      var rec = {
        entryId: generateUuidV4(),
        layerId: targetLayerId,
        title: p.title || "对比导入地点",
        material: p.material || "",
        year: p.year ?? null,
        status: "queued",
        lat: typeof p.lat === "number" ? p.lat : null,
        lon: typeof p.lon === "number" ? p.lon : null,
        city: p.city || "",
        note: p.note || "",
        values: { f_title: p.title || "对比导入地点", f_status: "queued" }
      };
      appState.recordsByLayer[targetLayerId].unshift(rec);
      return rec;
    });
    persist([], created, "已合并 " + created.length + " 处新地点到「" + lastCompareResult.srcA.name + "」待跟进");
    renderCompareModal();
    renderAll();
    return created.length;
  }

  /* Privacy-Clamped Local Share Studio (#modal-share-local) */
  function openShareModal(layerId) {
    if (layerId && layerId !== appState.activeLayerId) selectLayer(layerId);
    renderShareModal();
    el("modal-share-local").classList.add("open");
    window.dispatchEvent(new CustomEvent("starmap:share-modal-open", {
      detail: { layer: getActiveLayer(), slot: el("share-cloud-slot") }
    }));
    return true;
  }

  function getShareSanitizeOptions() {
    return {
      precision: appState.sharePrecision || "city",
      stripNotes: Boolean(el("share-strip-notes")?.checked),
      stripRepeatable: Boolean(el("share-strip-rep")?.checked),
      stripBlocks: Boolean(el("share-strip-blocks")?.checked)
    };
  }

  function renderShareModal() {
    if (!localIO) return;
    var isEn = appState.locale === "en";
    var layer = getActiveLayer();
    var records = getActiveRecords();
    var opts = getShareSanitizeOptions();
    var precMeta = {
      exact: isEn ? ["Exact Coords", "Full lat / lon"] : ["精确坐标", "完整经纬度"],
      city: isEn ? ["City (Recommended)", "Clamped ±0.05°"] : ["城市级 (推荐)", "收口至 ±0.05°"],
      region: isEn ? ["Region", "Clamped ±0.5°"] : ["大区级", "收口至 ±0.5°"],
      hidden: isEn ? ["Hidden", "List only"] : ["隐藏坐标", "仅分享名录"]
    };
    document.querySelectorAll("#share-precision-grid [data-share-prec]").forEach(function (b) {
      var pKey = b.getAttribute("data-share-prec");
      b.classList.toggle("active", pKey === opts.precision);
      if (precMeta[pKey]) {
        b.innerHTML = "<strong>" + escapeHtml(precMeta[pKey][0]) + "</strong><span>" + escapeHtml(precMeta[pKey][1]) + "</span>";
      }
    });
    var pkg = localIO.buildSanitizedSharePackage(layer, records, opts);
    var sampleOrig = records.find(isPlaced);
    var sampleOut = sampleOrig ? pkg.entries.find(function (e) { return e.entryId === sampleOrig.entryId; }) : null;
    var sampleLine = sampleOrig
      ? (sampleOrig.title + (isEn ? ": " : "：") + sampleOrig.lat.toFixed(4) + ", " + sampleOrig.lon.toFixed(4) + "  →  " +
        (sampleOut && sampleOut.values.f_point
          ? (sampleOut.values.f_point.lat + ", " + sampleOut.values.f_point.lon + " (" + sampleOut.values.f_point.precision + ")")
          : (isEn ? "Coordinates hidden (null)" : "已隐藏坐标 (null)")))
      : (isEn ? "No placed coordinates yet; schema and list metadata will be exported." : "当前图层暂无已定位坐标，将导出结构与名录");
    var sub = el("share-layer-sub");
    if (sub) {
      sub.textContent = isEn
        ? ('Active layer "' + layer.displayName + '" (' + records.length + " records) · Strictly clamped before export")
        : ("当前图层「" + layer.displayName + "」（" + records.length + " 条记录）· 严格按精度收口后导出");
    }
    var prev = el("share-preview-box");
    if (prev) {
      prev.innerHTML = isEn
        ? ('<div><strong>Sanitization Preview</strong> · Precision: <code>' + escapeHtml(opts.precision) + '</code> · Stripped private items: <strong>' + pkg.privacy.strippedPrivateItems + '</strong></div>' +
          '<div class="mono" style="font-size:11.5px;color:var(--accent-sky);margin-top:6px;">' + escapeHtml(sampleLine) + '</div>')
        : ('<div><strong>脱敏校验预览</strong> · 精度边界：<code>' + escapeHtml(opts.precision) + '</code> · 已剥离私有项：<strong>' + pkg.privacy.strippedPrivateItems + '</strong> 处</div>' +
          '<div class="mono" style="font-size:11.5px;color:var(--accent-sky);margin-top:6px;">' + escapeHtml(sampleLine) + '</div>');
    }
    return pkg;
  }

  function exportSanitizedShare(format) {
    if (!localIO) return null;
    var layer = getActiveLayer();
    var records = getActiveRecords();
    var opts = getShareSanitizeOptions();
    var pkg = localIO.buildSanitizedSharePackage(layer, records, opts);
    var safeName = String(layer.displayName || "starmap-share").replace(/[\\/:*?"<>|]/g, "_") + "-" + opts.precision;
    if (format === "geojson") {
      var clampedRecs = pkg.entries.map(function (e) { return model.display(e); });
      var gj = localIO.exportLayerToGeoJson(layer, clampedRecs);
      triggerDownloadFile(safeName + ".geojson", gj, "application/geo+json;charset=utf-8");
      showToast("已导出脱敏 GeoJSON（精度：" + opts.precision + "）");
      return gj;
    }
    var json = JSON.stringify(pkg, null, 2);
    triggerDownloadFile(safeName + ".starmap.json", json, "application/json;charset=utf-8");
    showToast("已导出脱敏分享包（精度：" + opts.precision + "）");
    return json;
  }

  /* ========================================================================
     Event Binding & Initialization
     ======================================================================== */
  function bindEvents() {
    document.getElementById("btn-add-field").onclick=()=>editField(null);
    document.getElementById("btn-cancel-field").onclick=()=>document.getElementById("modal-field").classList.remove("open");
    document.getElementById("form-field").onsubmit=saveField;
    var btnDeleteField = document.getElementById("btn-delete-field");
    if (btnDeleteField) btnDeleteField.onclick = handleDeleteFieldClick;
    var btnSaveTpl = document.getElementById("btn-save-block-template");
    if (btnSaveTpl) btnSaveTpl.onclick = function () { saveBlockGroupTemplate(); };
    var btnInsertTpl = document.getElementById("btn-insert-block-template");
    if (btnInsertTpl) btnInsertTpl.onclick = function () { insertBlockGroupTemplate(); };
    var btnKanbanNew = document.getElementById("btn-kanban-new");
    if (btnKanbanNew) btnKanbanNew.addEventListener("click", openCheckinModal);
    var btnCalendarNew = document.getElementById("btn-calendar-new");
    if (btnCalendarNew) btnCalendarNew.addEventListener("click", openCheckinModal);
    var searchScopeEl = document.getElementById("search-scope");
    if (searchScopeEl) {
      searchScopeEl.addEventListener("change", function () {
        cancelPendingRailSearch();
        appState.searchScope = searchScopeEl.value || "current_layer";
        if (appState.searchScope === "my_library" && appState.search.trim()) {
          openCommandPalette(appState.search.trim());
        }
        if (appState.view === "map") {
          el("place-list").scrollTop = 0;
          renderPlaceList();
          renderMapMarkers();
        } else {
          renderAll();
        }
      });
    }
    var btnOpenCmd = document.getElementById("btn-open-cmd");
    if (btnOpenCmd) btnOpenCmd.addEventListener("click", function () { openCommandPalette(appState.search || ""); });
    var railBtnCmd = document.getElementById("rail-btn-cmd");
    if (railBtnCmd) railBtnCmd.addEventListener("click", function () { openCommandPalette(""); });
    var railBtnNewLayer = document.getElementById("rail-btn-new-layer");
    if (railBtnNewLayer) railBtnNewLayer.addEventListener("click", function () { openTemplateCenter("layer"); });
    var railBtnCompare = document.getElementById("rail-btn-compare");
    if (railBtnCompare) railBtnCompare.addEventListener("click", function () { openCompareModal(); });
    var railBtnImport = document.getElementById("rail-btn-import");
    if (railBtnImport) railBtnImport.addEventListener("click", function () { openImportModal("photos", { triggerEl: railBtnImport }); });
    var railBtnSettings = document.getElementById("rail-btn-settings");
    if (railBtnSettings) railBtnSettings.addEventListener("click", openSettingsModal);
    var btnTopShare = el("btn-top-share");
    if (btnTopShare) btnTopShare.addEventListener("click", function () { openShareModal(); });

    // Phase 3: 4-Tier Template Center, Plaza Search/Detail, Spatial Compare & Privacy Share
    var btnLayerOpenTc = el("btn-layer-open-tpl-center");
    if (btnLayerOpenTc) btnLayerOpenTc.onclick = function () {
      el("modal-layer").classList.remove("open");
      openTemplateCenter("layer");
    };
    document.querySelectorAll("#tc-tabs [data-tc-tab]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        appState.templateCenterTab = btn.getAttribute("data-tc-tab");
        renderTemplateCenter();
      });
    });
    if (el("btn-tc-save-current-layer")) el("btn-tc-save-current-layer").onclick = saveCurrentLayerAsTemplate;
    if (el("tc-upgrade-target-layer")) el("tc-upgrade-target-layer").onchange = function () {
      tcUpgradeTargetLayerId = el("tc-upgrade-target-layer").value || "";
      clearPendingTemplateUpgrade();
    };
    if (el("btn-tc-upgrade-cancel")) el("btn-tc-upgrade-cancel").onclick = function () {
      cancelLayerTemplateUpgrade();
    };
    if (el("btn-tc-upgrade-confirm")) el("btn-tc-upgrade-confirm").onclick = function () {
      confirmLayerTemplateUpgrade();
    };
    if (el("copy-block-target-layer")) el("copy-block-target-layer").onchange = function () {
      setCopyBlockError("");
      populateCopyBlockTargetEntries(el("copy-block-target-layer").value);
    };
    if (el("btn-copy-block-cancel")) el("btn-copy-block-cancel").onclick = closeCopyBlockModal;
    if (el("btn-copy-block-confirm")) el("btn-copy-block-confirm").onclick = function () {
      confirmCopyBlockModal();
    };

    var plazaSearchEl = el("plaza-search-input");
    if (plazaSearchEl) plazaSearchEl.addEventListener("input", function () {
      appState.plazaSearch = plazaSearchEl.value || "";
      renderPlaza();
    });
    if (el("btn-plaza-compare")) el("btn-plaza-compare").onclick = function () { openCompareModal(); };
    if (el("btn-plaza-templates")) el("btn-plaza-templates").onclick = function () { openTemplateCenter("layer"); };
    if (el("btn-pd-clone")) el("btn-pd-clone").onclick = function () {
      var modeNode = document.querySelector('input[name="pd-copy-mode"]:checked');
      var mode = modeNode ? modeNode.value : "independent";
      el("modal-plaza-detail").classList.remove("open");
      if (activeInspectedPackId) clonePlazaPack(activeInspectedPackId, { mode: mode });
    };
    if (el("btn-pd-compare")) el("btn-pd-compare").onclick = function () {
      el("modal-plaza-detail").classList.remove("open");
      if (activeInspectedPackId) openCompareModal(appState.activeLayerId, "pack:" + activeInspectedPackId);
    };

    if (el("cmp-source-a")) el("cmp-source-a").onchange = renderCompareModal;
    if (el("cmp-source-b")) el("cmp-source-b").onchange = renderCompareModal;
    if (el("btn-cmp-merge-missing")) el("btn-cmp-merge-missing").onclick = mergeMissingFromCompare;
    if (el("ctx-compare-layer")) el("ctx-compare-layer").onclick = function () {
      el("layer-ctx-menu").classList.remove("open");
      openCompareModal(pendingLayerCtxId || appState.activeLayerId);
    };
    if (el("ctx-share-layer")) el("ctx-share-layer").onclick = function () {
      el("layer-ctx-menu").classList.remove("open");
      openShareModal(pendingLayerCtxId || appState.activeLayerId);
    };

    document.querySelectorAll("#share-precision-grid [data-share-prec]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        appState.sharePrecision = btn.getAttribute("data-share-prec");
        renderShareModal();
      });
    });
    ["share-strip-notes", "share-strip-rep", "share-strip-blocks"].forEach(function (cid) {
      if (el(cid)) el(cid).onchange = renderShareModal;
    });
    if (el("btn-share-export-pkg")) el("btn-share-export-pkg").onclick = function () { exportSanitizedShare("json"); };
    if (el("btn-share-export-geojson")) el("btn-share-export-geojson").onclick = function () { exportSanitizedShare("geojson"); };

    // Phase 2: Full Place Page, Kanban Group-By, Calendar Nav, Layer Settings, Local Import & Export
    var btnDetailFull = el("btn-detail-fullpage");
    if (btnDetailFull) btnDetailFull.addEventListener("click", function () { openPlaceFullPage(appState.selectedEntryId, "overview"); });
    var btnDetailRep = el("btn-detail-open-rep");
    if (btnDetailRep) btnDetailRep.addEventListener("click", function () { openPlaceFullPage(appState.selectedEntryId, "repeatable"); });
    var btnPfBack = el("btn-place-full-back");
    if (btnPfBack) btnPfBack.addEventListener("click", function () { setView(appState.placeFullReturnView || "map"); });
    var btnPfFav = el("btn-place-full-fav");
    if (btnPfFav) btnPfFav.addEventListener("click", function () { toggleFavorite(appState.placeFullEntryId); });
    var btnPfFly = el("btn-place-full-fly");
    if (btnPfFly) btnPfFly.addEventListener("click", function () {
      var id = appState.placeFullEntryId;
      setView("map");
      selectEntry(id, { openDetail: true, fly: true });
    });
    var btnPfPoster = el("btn-place-full-poster");
    if (btnPfPoster) btnPfPoster.addEventListener("click", function () { openPosterModal(getRecordById(appState.placeFullEntryId)); });
    var btnPfPhoto = el("btn-place-full-photo");
    if (btnPfPhoto) btnPfPhoto.addEventListener("click", function () { triggerPhotoPicker(appState.placeFullEntryId); });
    var btnPfMediaUpload = el("btn-pf-media-upload");
    if (btnPfMediaUpload) btnPfMediaUpload.addEventListener("click", function () { triggerPhotoPicker(appState.placeFullEntryId); });
    var btnPfMediaPoster = el("btn-pf-media-poster");
    if (btnPfMediaPoster) btnPfMediaPoster.addEventListener("click", function () { openPosterModal(getRecordById(appState.placeFullEntryId)); });
    var btnPfRelocate = el("btn-place-full-relocate");
    if (btnPfRelocate) btnPfRelocate.addEventListener("click", function () {
      var id = appState.placeFullEntryId;
      setView("map");
      selectEntry(id, { openDetail: true, fly: false });
      setPickLocationMode(true);
    });
    var btnPfUseCenter = el("btn-pf-use-center");
    if (btnPfUseCenter) btnPfUseCenter.addEventListener("click", function () {
      var center = readMapCenterPoint();
      if (!center) {
        showToast(appState.locale === "en"
          ? "Map center is unavailable; enter coordinates manually"
          : "当前无法读取地图中心，请手动输入坐标");
        return;
      }
      if (el("pf-coord")) el("pf-coord").value = center.text;
      commitPlaceFullCore(false);
    });
    var pfTitleInp = el("place-full-title-input");
    if (pfTitleInp) pfTitleInp.addEventListener("change", function () {
      var rec = getRecordById(appState.placeFullEntryId);
      if (!rec || !pfTitleInp.value.trim()) return;
      rememberRow(rec);
      rec.title = pfTitleInp.value.trim();
      saveRow(rec, appState.locale === "en" ? "Title updated" : "名称已保存");
      renderAll();
    });
    var pfStatusSel = el("place-full-status-select");
    if (pfStatusSel) pfStatusSel.addEventListener("change", function () {
      var rec = getRecordById(appState.placeFullEntryId);
      if (!rec) return;
      rememberRow(rec);
      rec.status = pfStatusSel.value;
      rec.values = Object.assign({}, rec.values || {}, { f_status: rec.status });
      saveRow(rec, appState.locale === "en" ? "Status updated" : "状态已更新");
      renderAll();
    });
    function commitPlaceFullCore(silent) {
      var rec = getRecordById(appState.placeFullEntryId);
      if (!rec) return;
      var coordStr = el("pf-coord").value.trim();
      var coord = parseCoordInput(coordStr);
      if (coordStr && !coord) {
        if (!silent) showToast("坐标无效，请输入纬度和经度，或留空待定位");
        return;
      }
      rememberRow(rec);
      rec.title = el("place-full-title-input").value.trim() || rec.title;
      rec.material = normalizeMaterialKey(el("pf-material").value, rec.material);
      var yr = el("pf-year").value.trim();
      rec.year = yr ? Number(yr) : null;
      rec.city = el("pf-city").value.trim();
      rec.note = el("pf-note").value;
      rec.lat = coord ? coord.lat : null;
      rec.lon = coord ? coord.lon : null;
      rec.values = Object.assign({}, rec.values || {});
      var dVal = el("pf-date").value.trim();
      if (dVal) rec.values.f_date = dVal;
      else delete rec.values.f_date;
      saveRow(rec, silent ? null : (appState.locale === "en" ? "Place profile saved" : "地点完整档案已保存"));
      renderAll();
    }
    var btnPfSaveCore = el("btn-pf-save-core");
    if (btnPfSaveCore) btnPfSaveCore.addEventListener("click", function () { commitPlaceFullCore(false); });
    ["pf-material", "pf-year", "pf-city", "pf-date", "pf-coord", "pf-note"].forEach(function (fid) {
      var node = el(fid);
      if (node) node.addEventListener("change", function () { commitPlaceFullCore(true); });
    });
    var btnPfAddField = el("btn-pf-add-field");
    if (btnPfAddField) btnPfAddField.addEventListener("click", function () { editField(null); });
    var btnPfSaveTpl = el("btn-pf-save-tpl");
    if (btnPfSaveTpl) btnPfSaveTpl.addEventListener("click", function () { saveBlockGroupTemplate(); });
    var btnPfInsTpl = el("btn-pf-insert-tpl");
    if (btnPfInsTpl) btnPfInsTpl.addEventListener("click", function () { insertBlockGroupTemplate(); });

    document.querySelectorAll("#place-full-tabs [data-place-tab]").forEach(function (btn) {
      btn.addEventListener("click", function () { setPlaceFullTab(btn.getAttribute("data-place-tab")); });
    });
    document.querySelectorAll("[data-add-block]").forEach(function (btn) {
      btn.addEventListener("click", function () { addContentBlock(appState.placeFullEntryId, btn.getAttribute("data-add-block")); });
    });
    document.querySelectorAll("#slash-block-menu [data-slash-type]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var t = btn.getAttribute("data-slash-type");
        var rec = getRecordById(appState.placeFullEntryId);
        el("slash-block-menu").classList.remove("open");
        if (rec && slashTargetBlockId) {
          var targetId = slashTargetBlockId;
          slashTargetBlockId = null;
          var found = false;
          mutateEntryBlocks(rec, function (arr) {
            var hit = arr.find(function (b) { return b.id === targetId; });
            if (hit) {
              hit.type = t;
              hit.text = "";
              if (t === "field_block") hit.fieldKey = custom()[0]?.key || "f_note";
              found = true;
            }
          });
          if (found) {
            renderPlaceFullPage();
            return;
          }
        }
        addContentBlock(appState.placeFullEntryId, t);
      });
    });

    var formRepAdd = el("form-rep-add");
    if (formRepAdd) formRepAdd.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var title = el("rep-title").value.trim();
      if (!title) return;
      addRepeatableSubRecord(appState.placeFullEntryId, {
        date: el("rep-date").value || new Date().toISOString().slice(0, 10),
        title: title,
        metric: el("rep-metric").value.trim(),
        note: el("rep-note").value.trim()
      });
      el("rep-title").value = "";
      el("rep-metric").value = "";
      el("rep-note").value = "";
    });
    var repSearchEl = el("rep-search-input");
    if (repSearchEl) repSearchEl.addEventListener("input", function () {
      appState.repSearch = repSearchEl.value || "";
      renderRepeatableRecords(getRecordById(appState.placeFullEntryId));
    });

    // Kanban Group By
    var kbGroup = el("kanban-group-by");
    if (kbGroup) kbGroup.addEventListener("change", function () {
      appState.kanbanGroupBy = kbGroup.value || "f_status";
      renderKanban();
    });

    // Calendar Navigation & Mode Switcher
    var btnCalPrev = el("btn-cal-prev");
    if (btnCalPrev) btnCalPrev.addEventListener("click", function () {
      appState.calendarMonth--;
      if (appState.calendarMonth < 0) { appState.calendarMonth = 11; appState.calendarYear--; }
      renderCalendar();
    });
    var btnCalNext = el("btn-cal-next");
    if (btnCalNext) btnCalNext.addEventListener("click", function () {
      appState.calendarMonth++;
      if (appState.calendarMonth > 11) { appState.calendarMonth = 0; appState.calendarYear++; }
      renderCalendar();
    });
    var btnCalToday = el("btn-cal-today");
    if (btnCalToday) btnCalToday.addEventListener("click", function () {
      var now = new Date();
      appState.calendarYear = now.getFullYear();
      appState.calendarMonth = now.getMonth();
      renderCalendar();
    });
    document.querySelectorAll("#cal-mode-tabs [data-cal-mode]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        appState.calendarMode = btn.getAttribute("data-cal-mode");
        renderCalendar();
      });
    });

    // Table Batch Target Picker, Layer Style, Import & Export Popover
    var batchFieldSel = el("batch-target-field");
    if (batchFieldSel) batchFieldSel.addEventListener("change", refreshBatchTargetValues);
    var batchValSel = el("batch-target-value");
    if (batchValSel) batchValSel.addEventListener("change", updateBatchDialogSummary);
    var btnTblLs = el("btn-table-layer-settings");
    if (btnTblLs) btnTblLs.addEventListener("click", function () { openLayerSettingsModal(); });
    var btnTblImp = el("btn-table-import");
    if (btnTblImp) btnTblImp.addEventListener("click", function () { openImportModal("file", { triggerEl: btnTblImp }); });
    var btnTblExp = el("btn-table-export");
    var expPop = el("export-layer-popover");
    if (btnTblExp && expPop) btnTblExp.addEventListener("click", function (ev) {
      ev.stopPropagation();
      var rect = btnTblExp.getBoundingClientRect();
      var maxLeft = Math.max(8, window.innerWidth - 260);
      var maxTop = Math.max(8, window.innerHeight - 160);
      expPop.style.left = Math.max(8, Math.min(rect.left, maxLeft)) + "px";
      expPop.style.top = Math.max(8, Math.min(rect.bottom + 6, maxTop)) + "px";
      expPop.classList.toggle("open");
    });
    if (el("exp-layer-csv")) el("exp-layer-csv").onclick = function () { expPop.classList.remove("open"); openCsvExportWarningModal(undefined, { triggerEl: btnTblExp }); };
    if (el("exp-layer-geojson")) el("exp-layer-geojson").onclick = function () { expPop.classList.remove("open"); exportActiveLayer("geojson"); };
    if (el("exp-workspace-json")) el("exp-workspace-json").onclick = function () { expPop.classList.remove("open"); exportFullBackup(); };

    // Layer Context Menu extra items & Settings modal shortcuts
    if (el("ctx-layer-settings")) el("ctx-layer-settings").onclick = function () {
      el("layer-ctx-menu").classList.remove("open");
      openLayerSettingsModal(pendingLayerCtxId);
    };
    if (el("ctx-export-layer")) el("ctx-export-layer").onclick = function () {
      el("layer-ctx-menu").classList.remove("open");
      if (pendingLayerCtxId) selectLayer(pendingLayerCtxId);
      openImportModal("backup", { triggerEl: el("btn-active-layer-picker") || el("rail-btn-import") });
    };
    if (el("btn-settings-open-import")) el("btn-settings-open-import").onclick = function () {
      el("modal-settings").classList.remove("open");
      openImportModal("photos", { triggerEl: el("btn-top-settings") || el("rail-btn-settings") });
    };
    if (el("btn-settings-open-layer-style")) el("btn-settings-open-layer-style").onclick = function () {
      el("modal-settings").classList.remove("open");
      openLayerSettingsModal();
    };

    // Layer Settings Modal controls
    document.querySelectorAll("#ls-form-grid [data-ls-form]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        lsDraft.form = btn.getAttribute("data-ls-form");
        renderLayerSettingsModal();
      });
    });
    document.querySelectorAll("#ls-size-row [data-ls-size]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        lsDraft.size = btn.getAttribute("data-ls-size");
        renderLayerSettingsModal();
      });
    });
    if (el("ls-summary-field")) el("ls-summary-field").onchange = function () { lsDraft.summaryField = el("ls-summary-field").value; };
    if (el("btn-ls-add-field")) el("btn-ls-add-field").onclick = function () { el("modal-layer-settings").classList.remove("open"); editField(null); };
    if (el("btn-ls-export-csv")) el("btn-ls-export-csv").onclick = function () { openCsvExportWarningModal(undefined, { triggerEl: el("btn-ls-export-csv") }); };
    if (el("btn-ls-export-geojson")) el("btn-ls-export-geojson").onclick = function () { exportActiveLayer("geojson"); };
    if (el("btn-ls-save")) el("btn-ls-save").onclick = saveLayerSettingsModal;

    // Import & Backup Modal controls
    var impTabsList = Array.from(document.querySelectorAll("#import-tabs [data-imp-tab]"));
    impTabsList.forEach(function (btn, tabIdx) {
      btn.addEventListener("click", function () { setImportTab(btn.getAttribute("data-imp-tab")); });
      btn.addEventListener("keydown", function (ev) {
        if (!impTabsList.length) return;
        var nextIdx = -1;
        if (ev.key === "ArrowRight") nextIdx = (tabIdx + 1) % impTabsList.length;
        else if (ev.key === "ArrowLeft") nextIdx = (tabIdx - 1 + impTabsList.length) % impTabsList.length;
        else if (ev.key === "Home") nextIdx = 0;
        else if (ev.key === "End") nextIdx = impTabsList.length - 1;
        if (nextIdx >= 0) {
          ev.preventDefault();
          var targetTabBtn = impTabsList[nextIdx];
          setImportTab(targetTabBtn.getAttribute("data-imp-tab"));
          if (typeof targetTabBtn.focus === "function") targetTabBtn.focus();
        }
      });
    });
    if (el("imp-target-layer")) el("imp-target-layer").onchange = function () {
      var nextLayerId = el("imp-target-layer").value;
      if (nextLayerId && nextLayerId !== appState.activeLayerId) {
        selectLayer(nextLayerId);
      } else {
        onImportTargetLayerChanged("layer_changed");
      }
    };
    if (el("btn-imp-pick-photos")) el("btn-imp-pick-photos").onclick = function () { el("import-photo-input").value = ""; el("import-photo-input").click(); };
    if (el("btn-imp-pick-folder")) el("btn-imp-pick-folder").onclick = function () { el("import-folder-input").value = ""; el("import-folder-input").click(); };
    if (el("import-photo-input")) el("import-photo-input").onchange = function (ev) { handleImportPhotoFiles(ev.target.files); };
    if (el("import-folder-input")) el("import-folder-input").onchange = function (ev) { handleImportPhotoFiles(ev.target.files); };
    if (el("import-recovery-photo-input")) el("import-recovery-photo-input").onchange = function (ev) { reselectPendingPhotoMedia(ev.target.files); };
    if (el("btn-imp-photo-select-all")) el("btn-imp-photo-select-all").onclick = function () { mutateImportSelection("photos", "all"); };
    if (el("btn-imp-photo-invert")) el("btn-imp-photo-invert").onclick = function () { mutateImportSelection("photos", "invert"); };
    if (el("btn-imp-photo-select-none")) el("btn-imp-photo-select-none").onclick = function () { mutateImportSelection("photos", "none"); };
    if (el("btn-imp-photo-prev")) el("btn-imp-photo-prev").onclick = function () { stepImportPreviewPage("photos", -1); };
    if (el("btn-imp-photo-next")) el("btn-imp-photo-next").onclick = function () { stepImportPreviewPage("photos", 1); };
    if (el("btn-imp-photos-cancel")) el("btn-imp-photos-cancel").onclick = function () { closeImportModal("cancel"); };
    if (el("btn-imp-photos-commit")) el("btn-imp-photos-commit").onclick = function () {
      commitImportBatch("photos", Boolean(el("imp-attach-cover")?.checked));
    };
    if (el("btn-imp-pick-data")) el("btn-imp-pick-data").onclick = function () { el("import-data-file").value = ""; el("import-data-file").click(); };
    if (el("import-data-file")) el("import-data-file").onchange = function (ev) {
      var file = ev.target.files && ev.target.files[0];
      if (!file) return;
      handleImportDataFile(file);
    };
    var fileDropzone = el("import-file-dropzone");
    if (fileDropzone) {
      fileDropzone.addEventListener("dragover", function (ev) {
        ev.preventDefault();
        fileDropzone.classList.add("drag-over");
      });
      fileDropzone.addEventListener("dragleave", function () {
        fileDropzone.classList.remove("drag-over");
      });
      fileDropzone.addEventListener("drop", function (ev) {
        ev.preventDefault();
        fileDropzone.classList.remove("drag-over");
        var f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
        if (f) handleImportDataFile(f);
      });
    }
    var pasteEl = el("import-data-paste");
    if (pasteEl) {
      pasteEl.addEventListener("input", function () {
        fileInputVersion++;
        fileReadSeq++;
        var trimmedNow = String(pasteEl.value || "").trim();
        fileColumnDraft = null;
        invalidateImportBatch("file", trimmedNow ? "input_changed" : "empty_input");
      });
    }
    document.querySelectorAll("[data-imp-sample]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var kind = btn.getAttribute("data-imp-sample");
        var sampleText = "";
        var sampleName = "";
        if (kind === "gpx") {
          sampleName = "kyoto-trail.gpx";
          sampleText = '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1">\n  <wpt lat="35.0268" lon="135.7955"><ele>58.4</ele><time>2026-04-06T07:45:00Z</time><name>哲学之道北口</name><desc>晨间樱花运河步道</desc></wpt>\n  <trk><name>岚山竹林环线</name><trkseg><trkpt lat="35.0168" lon="135.6713"/><trkpt lat="35.0184" lon="135.6745"/><trkpt lat="35.0201" lon="135.6778"/></trkseg></trk>\n</gpx>';
        } else if (kind === "kml") {
          sampleName = "tokyo-art.kml";
          sampleText = '<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document>\n  <Placemark><name>国立新美术馆</name><description>黑川纪章波浪玻璃幕墙</description><Point><coordinates>139.7264,35.6653,24</coordinates></Point></Placemark>\n  <Placemark><name>青山建筑散步区</name><Polygon><outerBoundaryIs><LinearRing><coordinates>139.710,35.662,0 139.718,35.662,0 139.718,35.668,0 139.710,35.668,0</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>\n</Document></kml>';
        } else {
          sampleName = "spots.geojson";
          sampleText = JSON.stringify({
            type: "FeatureCollection",
            features: [
              { type: "Feature", geometry: { type: "Point", coordinates: [135.5321, 34.8188] }, properties: { title: "大阪光之教堂", year: 1989, material: "concrete", city: "大阪 · 日本" } },
              { type: "Feature", geometry: { type: "Point", coordinates: [139.7264, 35.6652] }, properties: { title: "21_21 Design Sight", year: 2007, material: "steel", city: "东京 · 日本" } }
            ]
          }, null, 2);
        }
        fileColumnDraft = null;
        if (el("import-data-paste")) el("import-data-paste").value = sampleText;
        handleImportDataText(sampleText, sampleName);
      });
    });
    if (el("btn-imp-parse-text")) el("btn-imp-parse-text").onclick = function () { handleImportDataText(el("import-data-paste").value, ""); };
    if (el("btn-imp-file-select-all")) el("btn-imp-file-select-all").onclick = function () { mutateImportSelection("file", "all"); };
    if (el("btn-imp-file-invert")) el("btn-imp-file-invert").onclick = function () { mutateImportSelection("file", "invert"); };
    if (el("btn-imp-file-select-none")) el("btn-imp-file-select-none").onclick = function () { mutateImportSelection("file", "none"); };
    if (el("btn-imp-file-prev")) el("btn-imp-file-prev").onclick = function () { stepImportPreviewPage("file", -1); };
    if (el("btn-imp-file-next")) el("btn-imp-file-next").onclick = function () { stepImportPreviewPage("file", 1); };
    if (el("btn-imp-file-cancel")) el("btn-imp-file-cancel").onclick = function () { closeImportModal("cancel"); };
    if (el("btn-imp-file-commit")) el("btn-imp-file-commit").onclick = function () { commitImportBatch("file", false); };
    if (el("btn-bak-csv")) el("btn-bak-csv").onclick = function () { openCsvExportWarningModal(undefined, { triggerEl: el("btn-bak-csv") }); };
    if (el("btn-bak-geojson")) el("btn-bak-geojson").onclick = function () { exportActiveLayer("geojson"); };
    if (el("btn-bak-full-export")) el("btn-bak-full-export").onclick = function () { exportFullBackup(); };
    if (el("btn-bak-restore")) el("btn-bak-restore").onclick = function () { el("import-backup-file").value = ""; el("import-backup-file").click(); };
    if (el("btn-bak-restore-cancel")) el("btn-bak-restore-cancel").onclick = function () { clearBackupRestoreDraft(); };
    if (el("btn-bak-restore-commit")) el("btn-bak-restore-commit").onclick = function () { commitBackupRestore(); };
    if (el("btn-offline-recheck")) el("btn-offline-recheck").onclick = function () {
      refreshOfflineReadinessPanel({ announce: true });
    };
    if (el("import-offline-reselect-input")) el("import-offline-reselect-input").onchange = function (ev) {
      reselectPendingPhotoMedia(ev.target.files, {
        layerId: offlineReselectTargetLayerId || appState.activeLayerId,
        fromOfflineCheck: true
      });
    };
    if (el("import-backup-file")) el("import-backup-file").onchange = function (ev) {
      var file = ev.target.files && ev.target.files[0];
      if (!file) return;
      setImportTab("backup");
      handleBackupRestoreFile(file);
    };
    if (el("btn-csv-warn-cancel")) el("btn-csv-warn-cancel").onclick = function () {
      closeCsvExportWarningModal("cancel");
    };
    if (el("btn-csv-warn-confirm")) el("btn-csv-warn-confirm").onclick = function () {
      var lid = pendingCsvExportLayerId || appState.activeLayerId;
      closeCsvExportWarningModal("confirm");
      exportActiveLayer("csv", { layerId: lid, confirmed: true });
    };
    if (el("btn-csv-warn-backup")) el("btn-csv-warn-backup").onclick = function () {
      closeCsvExportWarningModal("backup");
      exportFullBackup();
    };
    var topBtnSettings = document.getElementById("btn-top-settings");
    if (topBtnSettings) topBtnSettings.addEventListener("click", openSettingsModal);
    var topBtnCheckin = document.getElementById("btn-top-checkin");
    if (topBtnCheckin) topBtnCheckin.addEventListener("click", function () { openCheckinModal(); });
    var langToggle = document.getElementById("btn-lang-toggle");
    if (langToggle) langToggle.addEventListener("click", function () { applyLocale(appState.locale === "en" ? "zh-Hans" : "en"); });

    var cmdInput = document.getElementById("cmd-input");
    if (cmdInput) {
      cmdInput.addEventListener("input", onCommandInput);
      cmdInput.addEventListener("compositionend", function () {
        if (pendingCmdComposition && isCmdModalOpen()) renderCommandPalette(cmdInput.value);
      });
    }

    document.querySelectorAll("#top-view-tabs [data-view]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var v = btn.getAttribute("data-view");
        if (v === "table") openTable();
        else setView(v);
      });
    });
    document.querySelectorAll("[data-global-nav]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var nav = btn.getAttribute("data-global-nav");
        if (nav === "plaza") setView("plaza");
        else setView(appState.lastWorkspaceView || "map");
      });
    });

    // Active Layer Switcher Dropdown (usable across ALL 6 views)
    var layerPickerBtn = document.getElementById("btn-active-layer-picker");
    var layerPop = document.getElementById("active-layer-popover");
    if (layerPickerBtn && layerPop) {
      layerPickerBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var rect = layerPickerBtn.getBoundingClientRect();
        var maxLeft = Math.max(8, window.innerWidth - 290);
        var maxTop = Math.max(8, window.innerHeight - 180);
        layerPop.style.left = Math.max(8, Math.min(rect.left, maxLeft)) + "px";
        layerPop.style.top = Math.max(8, Math.min(rect.bottom + 6, maxTop)) + "px";
        layerPop.innerHTML = appState.layers.map(function (layer, idx) {
          var color = layer.color || LAYER_COLORS[idx % LAYER_COLORS.length];
          var active = layer.layerId === appState.activeLayerId ? " active" : "";
          return '<button class="ctx-menu-item' + active + '" type="button" data-pick-layer="' + escapeHtml(layer.layerId) + '">' +
            '<span class="layer-chip-main"><span class="layer-dot" style="background:' + color + ';"></span><span class="layer-chip-title">' + escapeHtml(layer.displayName) + '</span></span>' +
            '<span class="layer-chip-count">' + layerRecordCount(layer.layerId) + '</span>' +
          '</button>';
        }).join("") + '<div class="ctx-menu-sep"></div><button class="ctx-menu-item" type="button" data-pick-new-layer="1">+ ' + escapeHtml(tr("newLayerTitle", "新建图层")) + '</button>';
        layerPop.querySelectorAll("[data-pick-layer]").forEach(function (item) {
          item.addEventListener("click", function () {
            layerPop.classList.remove("open");
            selectLayer(item.getAttribute("data-pick-layer"));
          });
        });
        var newBtn = layerPop.querySelector("[data-pick-new-layer]");
        if (newBtn) newBtn.addEventListener("click", function () { layerPop.classList.remove("open"); openNewLayerModal(); });
        layerPop.classList.toggle("open");
      });
    }

    // Per-Layer Context Menu Actions (Rename / Open Table / Delete Empty Layer)
    var ctxRename = document.getElementById("ctx-rename-layer");
    if (ctxRename) {
      ctxRename.addEventListener("click", function () {
        document.getElementById("layer-ctx-menu").classList.remove("open");
        var target = appState.layers.find(function (l) { return l.layerId === pendingLayerCtxId; });
        if (!target) return;
        var nextName = typeof window.prompt === "function" ? window.prompt(tr("layerNameLbl", "图层名称"), target.displayName || "") : null;
        if (!nextName || !nextName.trim() || nextName.trim() === target.displayName) return;
        target.displayName = nextName.trim();
        var rawLayer = workspace?.rows.layers.get(target.layerId);
        if (rawLayer) {
          rawLayer.displayName = target.displayName;
          persist([rawLayer], [], appState.locale === "en" ? "Layer renamed" : "图层已重命名");
        }
        renderAll();
      });
    }
    var ctxOpenTable = document.getElementById("ctx-open-table");
    if (ctxOpenTable) {
      ctxOpenTable.addEventListener("click", function () {
        document.getElementById("layer-ctx-menu").classList.remove("open");
        if (pendingLayerCtxId) selectLayer(pendingLayerCtxId);
        openTable();
      });
    }
    var ctxDelete = document.getElementById("ctx-delete-layer");
    if (ctxDelete) {
      ctxDelete.addEventListener("click", function () {
        document.getElementById("layer-ctx-menu").classList.remove("open");
        if (!pendingLayerCtxId || appState.layers.length <= 1 || recordsFor(pendingLayerCtxId).length > 0) return;
        var removedId = pendingLayerCtxId;
        layerViewStates.delete(removedId);
        if (checkinState.targetLayerId === removedId) closeAndResetCheckinModal(false);
        appState.layers = appState.layers.filter(function (l) { return l.layerId !== removedId; });
        delete appState.recordsByLayer[removedId];
        if (workspace?.rows.layers.has(removedId)) {
          workspace.rows.layers.delete(removedId);
          workspace.save([], []).catch(function () {});
        }
        if (appState.activeLayerId === removedId && appState.layers[0]) {
          var nextId = appState.layers[0].layerId;
          appState.activeLayerId = "";
          selectLayer(nextId);
        } else {
          renderAll();
        }
        showToast(appState.locale === "en" ? "Empty layer deleted" : "空图层已删除");
      });
    }

    // Settings Modal Controls (Layout A/B/C, Theme, Language, Basemap Preferences)
    document.querySelectorAll("[data-layout-opt]").forEach(function (btn) {
      btn.addEventListener("click", function () { applyLayoutMode(btn.getAttribute("data-layout-opt")); });
    });
    document.querySelectorAll("[data-set-theme]").forEach(function (btn) {
      btn.addEventListener("click", function () { applyTheme(btn.getAttribute("data-set-theme"), true); });
    });
    document.querySelectorAll("[data-set-lang]").forEach(function (btn) {
      btn.addEventListener("click", function () { applyLocale(btn.getAttribute("data-set-lang")); });
    });
    document.querySelectorAll("[data-set-density]").forEach(function (btn) {
      btn.addEventListener("click", function () { applyBasemapDensity(btn.getAttribute("data-set-density")); syncSettingsModalUi(); });
    });
    var setV3d = document.getElementById("btn-set-vector3d");
    if (setV3d) {
      setV3d.addEventListener("click", function () {
        setVector3dBuildings(!appState.vector3dBuildings);
        syncSettingsModalUi();
      });
    }

    // Cold-Start Empty Onboarding Buttons
    document.getElementById("btn-fallback-table")?.addEventListener("click", function () {
      setView("table");
      document.getElementById("btn-table-new")?.focus({ preventScroll: true });
    });
    var btnDismissOnb = document.getElementById("btn-dismiss-onboarding");
    if (btnDismissOnb) btnDismissOnb.addEventListener("click", function () { appState.onboardingDismissed = true; syncWorkspaceChrome(); });
    var onbNewLayer = document.getElementById("onb-new-layer");
    if (onbNewLayer) onbNewLayer.addEventListener("click", openNewLayerModal);
    var onbNewRec = document.getElementById("onb-new-record");
    if (onbNewRec) onbNewRec.addEventListener("click", function () { openCheckinModal(); });
    var onbOpenPlaza = document.getElementById("onb-open-plaza");
    if (onbOpenPlaza) onbOpenPlaza.addEventListener("click", function () { setView("plaza"); });
    var onbOpenSettings = document.getElementById("onb-open-settings");
    if (onbOpenSettings) onbOpenSettings.addEventListener("click", function () { openImportModal("photos", { triggerEl: onbOpenSettings }); });

    document.addEventListener("click", function () {
      if (layerPop) layerPop.classList.remove("open");
      var ctxMenu = document.getElementById("layer-ctx-menu");
      if (ctxMenu) ctxMenu.classList.remove("open");
      var expPopMenu = document.getElementById("export-layer-popover");
      if (expPopMenu) expPopMenu.classList.remove("open");
      closeMobileMenu();
    });
    var brandHomeBtn = document.getElementById("btn-brand-home");
    function goBrandHome() {
      setView("map");
      appState.detailOpen = false;
      renderDetailCard();
      fitGlobeToPlaced(true);
    }
    brandHomeBtn.addEventListener("click", goBrandHome);
    brandHomeBtn.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        goBrandHome();
      }
    });

    bindTable();
    let nextSearchNotice=0;
    el("search-input").addEventListener("input",ev=>{
      appState.search=ev.target.value;
      // IME text commits need not dispatch a touch or key to the Activity.
      // Keep background attachment reads paced without sending the query.
      if (storagePort && performance.now()>=nextSearchNotice) {
        nextSearchNotice=performance.now()+350;
        try { storagePort.postMessage("starmap.search"); } catch (_) { /* local search is independent */ }
      }
      if (appState.view==="table") {
        clearSelection();
        el("table-scroll").scrollTop=0;
        // The rail is hidden and has no scroll box. Restore its origin
        // on return to the map, before calculating its virtual window.
        resetRailOnShow=true;
        renderTable(true);
      } else if (appState.view==="map") {
        clearSelection();
        el("place-list").scrollTop=0;
        renderPlaceList();
        renderMapMarkers();
      } else {
        resetScope();
        renderAll();
      }
    });

    function setRailDrawerOpen(nextOpen) {
      appState.railOpen = Boolean(nextOpen);
      showRailWithCompactDetail = detailLayout === "compact" && appState.railOpen;
      railAutoCollapsedOnNarrow = false;
      closeMobileMenu();
      syncRailVisibility();
      syncWorkspaceChrome();
      if (appState.railOpen && isMobileViewport()) {
        renderRailStatsAndLayers();
        renderPlaceList();
      }
    }

    document.getElementById("btn-toggle-rail").addEventListener("click", function () {
      setRailDrawerOpen(!isRailVisible());
    });

    var btnCloseRailMobile = document.getElementById("btn-close-rail-mobile");
    if (btnCloseRailMobile) {
      btnCloseRailMobile.addEventListener("click", function () {
        setRailDrawerOpen(false);
      });
    }

    document.getElementById("mobile-scrim").addEventListener("click", function () {
      setRailDrawerOpen(false);
    });

    var mobileMapPopover = document.getElementById("mobile-map-popover");
    if (mobileMapPopover) {
      mobileMapPopover.addEventListener("click", function (ev) {
        ev.stopPropagation();
      });
    }

    document.getElementById("btn-mobile-map-menu").addEventListener("click", function (ev) {
      ev.stopPropagation();
      appState.mobileMenuOpen = !appState.mobileMenuOpen;
      if (mobileMapPopover) mobileMapPopover.classList.toggle("open", appState.mobileMenuOpen);
      syncMobileMenuUi();
      syncTopChromeOffset();
    });

    var btnMobLayers = document.getElementById("btn-mobile-nav-layers");
    if (btnMobLayers) {
      btnMobLayers.addEventListener("click", function () {
        setRailDrawerOpen(true);
      });
    }
    var btnMobImport = document.getElementById("btn-mobile-nav-import");
    if (btnMobImport) {
      btnMobImport.addEventListener("click", function () {
        closeMobileMenu();
        openImportModal("photos", { triggerEl: document.getElementById("btn-mobile-map-menu") });
      });
    }
    var btnMobSync = document.getElementById("btn-mobile-nav-sync");
    if (btnMobSync) {
      btnMobSync.addEventListener("click", function () {
        closeMobileMenu();
        openImportModal("backup", { triggerEl: document.getElementById("btn-mobile-map-menu") });
      });
    }
    var btnMobShare = document.getElementById("btn-mobile-nav-share");
    if (btnMobShare) {
      btnMobShare.addEventListener("click", function () {
        closeMobileMenu();
        openShareModal();
      });
    }
    var btnMobTheme = document.getElementById("btn-mobile-nav-theme");
    if (btnMobTheme) {
      btnMobTheme.addEventListener("click", function () {
        applyTheme(appState.theme === "dark" ? "light" : "dark", true);
        showToast(appState.theme === "light"
          ? tr("themeSwitchedLight", "已切换至浅色主题")
          : tr("themeSwitchedDark", "已切换至深色主题"));
      });
    }
    var btnMobSettings = document.getElementById("btn-mobile-nav-settings");
    if (btnMobSettings) {
      btnMobSettings.addEventListener("click", function () {
        closeMobileMenu();
        openSettingsModal();
      });
    }
    var btnMobBack = document.getElementById("btn-mobile-nav-back");
    if (btnMobBack) {
      btnMobBack.addEventListener("click", function () {
        closeMobileMenu();
        if (appState.view === "place_full") setView(appState.placeFullReturnView || "map");
        else setView("map");
      });
    }

    document.querySelectorAll("[data-m-proj]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        applyProjection(btn.getAttribute("data-m-proj"));
        closeMobileMenu();
      });
    });

    document.querySelectorAll("[data-m-base]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        applyBasemap(btn.getAttribute("data-m-base"));
        closeMobileMenu();
      });
    });

    document.getElementById("btn-mobile-sat-labels").addEventListener("click", function () {
      toggleSatelliteLabels();
      closeMobileMenu();
    });
    var btnMobileDensity = document.getElementById("btn-mobile-map-density");
    if (btnMobileDensity) {
      btnMobileDensity.addEventListener("click", function () {
        cycleBasemapDensity();
        closeMobileMenu();
      });
    }
    var btnMobileV3d = document.getElementById("btn-mobile-vector-3d");
    if (btnMobileV3d) {
      btnMobileV3d.addEventListener("click", function () {
        setVector3dBuildings(!appState.vector3dBuildings);
        closeMobileMenu();
      });
    }
    var btnDensity = document.getElementById("btn-map-density");
    if (btnDensity) {
      btnDensity.addEventListener("click", function () { cycleBasemapDensity(); });
    }
    var btnV3d = document.getElementById("btn-vector-3d");
    if (btnV3d) {
      btnV3d.addEventListener("click", function () {
        setVector3dBuildings(!appState.vector3dBuildings);
        showToast(appState.vector3dBuildings ? "已开启免费矢量 3D 建筑" : "已关闭矢量 3D 建筑");
      });
    }

    document.getElementById("btn-proj-3d").addEventListener("click", function () { applyProjection("globe3d"); });
    document.getElementById("btn-proj-2d").addEventListener("click", function () { applyProjection("planar2d"); });

    ["satellite", "dark", "light", "offline"].forEach(function (k) {
      document.getElementById("btn-base-" + k).addEventListener("click", function () { applyBasemap(k); });
    });

    document.getElementById("btn-theme-toggle").addEventListener("click", function () {
      applyTheme(appState.theme === "dark" ? "light" : "dark", true);
      showToast(appState.theme === "light"
        ? tr("themeSwitchedLight", "已切换至浅色主题")
        : tr("themeSwitchedDark", "已切换至深色主题"));
    });

    document.querySelectorAll(".filter-pill").forEach(function (btn) {
      btn.addEventListener("click", function () {
        appState.filter = btn.getAttribute("data-filter");
        resetScope();
        invalidateSelectionIfFilteredOut();
        syncActiveLayerSavedFilterAndSelection();
        renderAll();
      });
    });

    document.getElementById("btn-open-new-layer").addEventListener("click", openNewLayerModal);
    document.getElementById("btn-zoom-in").addEventListener("click", function () { if (map) map.zoomIn({ duration: 240 }); });
    document.getElementById("btn-zoom-out").addEventListener("click", function () { if (map) map.zoomOut({ duration: 240 }); });
    document.getElementById("btn-fit-all").addEventListener("click", function () { fitGlobeToPlaced(true); });
    document.getElementById("btn-toggle-labels").addEventListener("click", toggleSatelliteLabels);
    document.getElementById("btn-pick-mode").addEventListener("click", function () { setPickLocationMode(!appState.pickLocationMode); });
    document.getElementById("btn-cancel-pick").addEventListener("click", function () { setPickLocationMode(false); });
    document.getElementById("btn-undo").addEventListener("click", triggerUndo);

    document.getElementById("btn-close-detail").addEventListener("click", function () {
      appState.detailOpen = false;
      appState.editDrawerOpen = false;
      syncActiveLayerSavedFilterAndSelection();
      renderDetailCard();
    });
    document.getElementById("btn-detail-fav").addEventListener("click", function () {
      toggleFavorite(appState.selectedEntryId);
    });
    document.getElementById("btn-detail-photo").addEventListener("click", function () {
      triggerPhotoPicker(appState.selectedEntryId);
    });
    document.getElementById("btn-detail-poster").addEventListener("click", function () {
      openPosterModal(getRecordById(appState.selectedEntryId));
    });
    document.getElementById("btn-download-poster").addEventListener("click", downloadPosterPng);
    document.getElementById("btn-detail-toggle-status").addEventListener("click", toggleSelectedStatus);
    document.getElementById("detail-status-pill").addEventListener("click", toggleSelectedStatus);
    document.getElementById("btn-detail-place").addEventListener("click", function () { setPickLocationMode(true); });
    document.getElementById("btn-detail-edit-toggle").addEventListener("click", function () {
      appState.editDrawerOpen = !appState.editDrawerOpen;
      renderDetailCard();
    });
    document.getElementById("btn-edit-cancel").addEventListener("click", function () {
      appState.editDrawerOpen = false;
      renderDetailCard();
    });
    document.getElementById("btn-edit-delete").addEventListener("click", deleteSelectedRecord);
    document.getElementById("detail-edit-form").addEventListener("submit", saveDetailEditForm);
    document.getElementById("btn-detail-fly").addEventListener("click", function () {
      var rec = getRecordById(appState.selectedEntryId);
      if (rec && isPlaced(rec)) flyToRecord(rec);
    });
    var btnDetailUseCenter = document.getElementById("btn-detail-use-center");
    if (btnDetailUseCenter) {
      btnDetailUseCenter.addEventListener("click", function () {
        fillSelectedRecordWithMapCenter();
      });
    }
    var btnEditUseCenter = document.getElementById("btn-edit-use-center");
    if (btnEditUseCenter) {
      btnEditUseCenter.addEventListener("click", function () {
        var center = readMapCenterPoint();
        if (!center) {
          showToast(appState.locale === "en"
            ? "Map center is unavailable; enter coordinates manually"
            : "当前无法读取地图中心，请手动输入坐标");
          return;
        }
        document.getElementById("edit-coord").value = center.text;
      });
    }

    document.getElementById("btn-new-rec-pick-photo").addEventListener("click", function () {
      triggerPhotoPicker("new_record");
    });

    document.getElementById("photo-file-input").addEventListener("change", function (ev) {
      var file = ev.target.files && ev.target.files[0];
      const token = ev.target.dataset.pickerToken;
      delete ev.target.dataset.pickerToken;
      if (file) handleSelectedPhotoFile(file, token).catch(e=>showToast("原件未保存 · "+e.message));
    });

    document.querySelectorAll(".dock-item").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const view=btn.getAttribute("data-view");
        if (view==="table") openTable();
        else setView(view);
      });
    });
    document.getElementById("btn-dock-checkin").addEventListener("click", function () { openCheckinModal(); });
    document.getElementById("btn-gallery-new").addEventListener("click", function () { openCheckinModal(); });
    document.getElementById("btn-table-new").addEventListener("click", function () { openCheckinModal(); });
    document.getElementById("btn-table-batch").addEventListener("click", batchMarkVisited);
    document.getElementById("btn-timeline-map").addEventListener("click", function () { setView("map"); });

    var newRecCoordInput = document.getElementById("new-rec-coord");
    if (newRecCoordInput) {
      newRecCoordInput.addEventListener("input", function () {
        syncCheckinContextUi({ fromMapCenter: false });
      });
      newRecCoordInput.addEventListener("change", function () {
        syncCheckinContextUi({ fromMapCenter: false });
      });
    }
    document.getElementById("btn-use-map-center").addEventListener("click", function () {
      if (checkinState.inFlight) return;
      var center = readMapCenterPoint();
      if (!center) {
        showToast(appState.locale === "en"
          ? "Map center is unavailable; leave blank to locate later or enter manually"
          : "当前无法读取地图中心，可留空稍后定位或手动输入");
        return;
      }
      document.getElementById("new-rec-coord").value = center.text;
      syncCheckinContextUi({ fromMapCenter: true });
    });

    document.getElementById("form-checkin").addEventListener("submit", submitCheckinModal);
    document.getElementById("form-layer").addEventListener("submit", submitNewLayerModal);

    document.querySelectorAll("[data-close-modal]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var id = btn.getAttribute("data-close-modal");
        if (id === "modal-import") { closeImportModal("close"); return; }
        if (id === "modal-checkin") { closeAndResetCheckinModal(false); return; }
        if (id === "modal-csv-export-warn") { closeCsvExportWarningModal("close"); return; }
        if (id === "modal-template-center") clearPendingTemplateUpgrade();
        if (id === "modal-copy-block") { closeCopyBlockModal(); return; }
        if (id === "modal-cmd") cancelPendingCommandSearch();
        var modal = document.getElementById(id);
        if (modal) modal.classList.remove("open");
      });
    });

    document.querySelectorAll(".modal-backdrop").forEach(function (backdrop) {
      backdrop.addEventListener("click", function (ev) {
        if (ev.target === backdrop) {
          if (backdrop.id === "modal-import") closeImportModal("backdrop");
          else if (backdrop.id === "modal-checkin") closeAndResetCheckinModal(false);
          else if (backdrop.id === "modal-csv-export-warn") closeCsvExportWarningModal("backdrop");
          else if (backdrop.id === "modal-copy-block") closeCopyBlockModal();
          else {
            if (backdrop.id === "modal-template-center") clearPendingTemplateUpgrade();
            if (backdrop.id === "modal-cmd") cancelPendingCommandSearch();
            backdrop.classList.remove("open");
          }
        }
      });
    });

    // The opaque Android phone sheet hides the map while the keyboard
    // animates. Keep viewport controls live but size the canvas only once
    // the sheet closes, including dismissals by Escape or a result jump.
    function handleViewportResize() {
      if (window.StarMapAndroidBridge) syncCommandCover(isMobileViewport());
      var wasMobileDetail = detailLayout === "mobile";
      var wasParked = window.StarMapAndroidBridge && lastKnownMobileViewport && !appState.railOpen;
      handleViewportWidthChange();
      syncRailVisibility();
      syncWorkspaceChrome();
      if (wasParked && !lastKnownMobileViewport && appState.view !== "plaza") {
        renderRailStatsAndLayers();
        renderPlaceList();
      }
      syncDetailLayoutOffsets(document.getElementById("detail-card").classList.contains("open"));
      syncTopChromeOffset();
      if (appState.view==="table" && !document.querySelector(".cell-input") &&
          el("pro-table-body").closest("table").titleWidth!==tableColumns()[0].size) renderTable();
      if (map && appState.view==="map" && commandCover) {
        commandCover.restore = handleViewportResize;
      } else if (map && appState.view==="map") {
        map.resize();
        if (wasMobileDetail && detailLayout === "mobile" && map.getPadding && map.setPadding) {
          var padding = getCameraPadding();
          if (map.getPadding().bottom !== padding.bottom) map.setPadding(padding);
        }
        renderMapMarkers();
      }
    }

    if (narrowScreen && typeof narrowScreen.addEventListener === "function") {
      narrowScreen.addEventListener("change", handleViewportResize);
    }

    window.addEventListener("resize", handleViewportResize);
    window.addEventListener("orientationchange", handleViewportResize);
    if (typeof ResizeObserver === "function") {
      var topHeaderEl = document.querySelector(".top-floating");
      if (topHeaderEl) {
        try {
          new ResizeObserver(function () { syncTopChromeOffset(); }).observe(topHeaderEl);
        } catch (_) {}
      }
    }

    window.addEventListener("starmap:localechange", syncImportA11yLocale);
    document.addEventListener("keydown", handleImportDialogKeydown, true);
    document.addEventListener("focusin", handleImportDialogFocusIn, true);

    document.addEventListener("keydown", function (ev) {
      if (ev.defaultPrevented || ev._starmapDialogHandled) return;
      if (ev.key === "Escape") {
        var openModals = document.querySelectorAll(".modal-backdrop.open");
        if (openModals.length) {
          var topModal = openModals[openModals.length - 1];
          ev.preventDefault();
          if (topModal.id === "modal-import") closeImportModal("escape");
          else if (topModal.id === "modal-csv-export-warn") closeCsvExportWarningModal("escape");
          else if (topModal.id === "modal-checkin") closeAndResetCheckinModal(false);
          else if (topModal.id === "modal-copy-block") closeCopyBlockModal();
          else {
            if (topModal.id === "modal-template-center") clearPendingTemplateUpgrade();
            if (topModal.id === "modal-cmd") cancelPendingCommandSearch();
            topModal.classList.remove("open");
          }
          return;
        }
        setPickLocationMode(false);
        closeMobileMenu();
        if (isMobileViewport() && appState.railOpen) {
          setRailDrawerOpen(false);
        }
        var pop = document.getElementById("active-layer-popover");
        if (pop) pop.classList.remove("open");
        var ctx = document.getElementById("layer-ctx-menu");
        if (ctx) ctx.classList.remove("open");
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "k") {
        if (getTopmostImportDialog()) return;
        ev.preventDefault();
        openCommandPalette(appState.search || "");
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "z" && document.activeElement.tagName !== "INPUT" && document.activeElement.tagName !== "TEXTAREA") {
        if (getTopmostImportDialog()) return;
        ev.preventDefault();
        triggerUndo();
      }
    });
  }


  window.StarMapApp = {
    receiveStorage, getWorkspace, applyWorkspace, loadPhotos, applySavedPhotos, exportDocument,
    undo: function () {
      if (document.activeElement?.matches("input,textarea,[contenteditable]")) document.execCommand("undo");
      else triggerUndo();
    },
    hasOpenDraft: () => !!pendingBatch || !!document.querySelector(".cell-input") || appState.editDrawerOpen || !!document.querySelector("#modal-checkin.open, #modal-field.open, #modal-layer.open"),
    exportSyncSnapshot: exportLocalSyncSnapshot,
    setPlazaPacks: setPlazaPacks,
    getPlazaPacks: getPlazaPacks,
    clonePlazaPack: clonePlazaPack,
    getLocalPhoto: function (entryId) { return entryId ? (localPhotos[entryId] || null) : null; },
    listLocalPhotos: function () { return Object.assign({}, localPhotos); },
    getSelectedEntryId: function () { return appState.selectedEntryId || null; },
    setView: setView,
    searchScopedRecords: searchScopedRecords,
    setSearchScope: function (scope) {
      appState.searchScope = ["current_layer", "current_view", "my_library"].includes(scope) ? scope : "current_layer";
      var sel = document.getElementById("search-scope");
      if (sel) sel.value = appState.searchScope;
      return appState.searchScope;
    },
    setFilter: function (filterKey) {
      appState.filter = ["all", "visited", "wishlist", "unplaced"].includes(filterKey) ? filterKey : "all";
      resetScope(false);
      invalidateSelectionIfFilteredOut();
      syncActiveLayerSavedFilterAndSelection();
      renderAll();
      return appState.filter;
    },
    getFilter: function () { return appState.filter; },
    getLayerViewState: function (layerId) {
      var targetId = layerId || appState.activeLayerId;
      if (!targetId || !isLayerAccessible(targetId)) return null;
      var st = layerViewStates.get(targetId);
      if (!st) return null;
      return {
        filter: st.filter,
        selectedEntryId: st.selectedEntryId || null,
        detailOpen: Boolean(st.detailOpen),
        camera: cloneCameraState(st.camera)
      };
    },
    setViewFilterPredicate: function (fn) {
      appState.viewFilterPredicate = typeof fn === "function" ? fn : null;
      invalidateSelectionIfFilteredOut();
      syncActiveLayerSavedFilterAndSelection();
      renderAll();
    },
    setFieldSearchable: setFieldSearchable,
    switchAccount: switchAccount,
    getAccountScope: function () { return activeProfileScope; },
    revokeLayerAccess: revokeLayerAccess,
    setAuthorizedLayers: setAuthorizedLayers,
    setReadableFields: setReadableFields,
    setTheme: function (t) { applyTheme(t, true); },
    setLayoutMode: applyLayoutMode,
    getLayoutMode: function () { return appState.layoutMode; },
    setLocale: applyLocale,
    getLocale: function () { return appState.locale; },
    openCommandPalette: openCommandPalette,
    getCommandPaletteState: getCommandPaletteState,
    setCommandPaletteViewAll: setCommandPaletteViewAll,
    setCommandPalettePage: setCommandPalettePage,
    whenCommandSearchIdle: whenCommandSearchIdle,
    openSettingsModal: openSettingsModal,
    setBasemap: applyBasemap,
    setBasemapConfig: setBasemapConfig,
    setBasemapDensity: applyBasemapDensity,
    setVector3dBuildings: setVector3dBuildings,
    buildMapStyle: buildMapStyle,
    getBasemapState: function () {
      return {
        basemap: appState.basemap,
        basemapDensity: appState.basemapDensity,
        vector3dBuildings: appState.vector3dBuildings,
        showSatLabels: appState.showSatLabels
      };
    },
    setProjection: applyProjection,
    setSatelliteLabels: function (enabled) { appState.showSatLabels = Boolean(enabled); syncMapControlsUi(); rebuildMapStylePreserveCamera(); },
    selectEntry: function (id, openDetail) { selectEntry(id, { openDetail: openDetail !== false, fly: true }); },
    openPoster: function (id) { openPosterModal(getRecordById(id || appState.selectedEntryId)); },
    openCheckinModal: openCheckinModal,
    openNewLayerModal: openNewLayerModal,
    setPickLocationMode: setPickLocationMode,
    fitAll: function () { fitGlobeToPlaced(true); },
    showToast: showToast,
    saveBlockGroupTemplate: saveBlockGroupTemplate,
    listBlockGroupTemplates: function () { return cloneDeep(getSavedBlockTemplates()); },
    insertBlockGroupTemplate: insertBlockGroupTemplate,
    copyContentBlockToEntry: copyContentBlockToEntry,
    openCopyBlockModal: openCopyBlockModal,
    removePanelFieldBlock: removePanelFieldBlock,
    previewFieldDelete: previewFieldDelete,
    updateLabelStyle: updateActiveLayerLabelStyle,
    getBetaEditApi: function () { return betaEditApi; },
    openPlaceFullPage: openPlaceFullPage,
    setPlaceFullTab: setPlaceFullTab,
    addContentBlock: addContentBlock,
    addRepeatableSubRecord: addRepeatableSubRecord,
    openLayerSettingsModal: openLayerSettingsModal,
    openImportModal: openImportModal,
    closeImportModal: closeImportModal,
    getImportColumnPlan: getImportColumnPlan,
    setImportColumnDisposition: setImportColumnDisposition,
    inspectCsvExport: inspectCsvExport,
    inspectCsvExportAsync: inspectCsvExportAsync,
    openCsvExportWarningModal: openCsvExportWarningModal,
    getLastCsvExportNotice: function () { return lastCsvExportNotice ? cloneDeep(lastCsvExportNotice) : null; },
    exportActiveLayer: exportActiveLayer,
    exportFullBackup: exportFullBackup,
    handleBackupRestoreFile: handleBackupRestoreFile,
    commitBackupRestore: commitBackupRestore,
    restoreFullBackupJson: restoreFullBackupJson,
    setTableSort: setTableSort,
    setKanbanGroupBy: function (fk) { appState.kanbanGroupBy = fk || "f_status"; if (appState.view === "kanban") renderKanban(); },
    setCalendarMode: function (mode) { appState.calendarMode = mode || "split"; if (appState.view === "calendar") renderCalendar(); },
    handleImportDataText: handleImportDataText,
    handleImportDataFile: handleImportDataFile,
    handleImportPdfBuffer: handleImportPdfBuffer,
    handleImportPhotoFiles: handleImportPhotoFiles,
    commitImportedFilePreview: function () { return commitImportBatch("file", false); },
    commitImportedPhotoPreview: function (attachCovers) {
      var attach = attachCovers !== undefined ? Boolean(attachCovers) : Boolean(el("imp-attach-cover")?.checked);
      return commitImportBatch("photos", attach);
    },
    getLastPhotoImportReport: function () { return lastPhotoImportReport ? cloneDeep(lastPhotoImportReport) : null; },
    getPendingPhotoRecovery: function () {
      return photoMediaRecoveryItems
        .filter(function (it) { return it && isLayerAccessible(it.layerId); })
        .map(function (it) {
          return Object.assign(serializeRecoveryItem(it), {
            hasFileHandle: activeSessionPhotoFiles.has(it.entryId),
            needsReselect: !activeSessionPhotoFiles.has(it.entryId)
          });
        });
    },
    getExpectedPhotoOriginals: function (layerId) {
      var targetId = typeof layerId === "string" && layerId.trim() ? layerId.trim() : "";
      if (targetId && !isLayerAccessible(targetId)) return [];
      return photoExpectedOriginals
        .filter(function (it) {
          return it && isLayerAccessible(it.layerId) && (!targetId || it.layerId === targetId);
        })
        .map(serializeExpectedOriginalItem);
    },
    inspectOfflineReadiness: inspectOfflineReadiness,
    getLastOfflineReadinessReport: function () {
      return lastOfflineReadinessReport ? cloneDeep(lastOfflineReadinessReport) : null;
    },
    retryPendingPhotoMedia: retryPendingPhotoMedia,
    reselectPendingPhotoMedia: reselectPendingPhotoMedia,
    getImportState: function (kind) {
      var b = importState[kind || "file"];
      if (!b) return null;
      var st = computeBatchSelectionStats(b.items);
      return {
        kind: b.kind,
        status: b.status,
        valid: b.valid,
        batchId: b.batchId,
        sessionId: b.sessionId,
        targetLayerId: b.targetLayerId,
        total: st.total,
        selected: st.selected,
        unselected: st.unselected,
        withGps: st.withGps,
        unplaced: st.unplaced,
        selectedWithGps: st.selectedWithGps,
        selectedUnplaced: st.selectedUnplaced,
        reviewCount: st.reviewCount,
        selectedReviewCount: st.selectedReviewCount,
        sameCoordCount: st.sameCoordCount,
        sameTitleCount: st.sameTitleCount,
        page: b.page,
        pageSize: b.pageSize,
        headers: b.headers.slice(),
        selectedColumns: b.selectedColumns ? b.selectedColumns.slice() : null,
        columnPlan: Array.isArray(b.columnPlan) ? cloneDeep(b.columnPlan) : null,
        newFieldsToCreate: Array.isArray(b.newFieldsToCreate) ? cloneDeep(b.newFieldsToCreate) : []
      };
    },
    openTemplateCenter: openTemplateCenter,
    saveCurrentLayerAsTemplate: saveCurrentLayerAsTemplate,
    listCustomLayerTemplates: function () { return cloneDeep(getCustomLayerTemplates()); },
    previewLayerTemplateUpgrade: previewLayerTemplateUpgrade,
    applyLayerTemplateUpgrade: applyLayerTemplateUpgrade,
    cancelLayerTemplateUpgrade: cancelLayerTemplateUpgrade,
    confirmLayerTemplateUpgrade: confirmLayerTemplateUpgrade,
    openPlazaDetailModal: openPlazaDetailModal,
    openCompareModal: openCompareModal,
    mergeMissingFromCompare: mergeMissingFromCompare,
    openShareModal: openShareModal,
    exportSanitizedShare: exportSanitizedShare,
    getLayers: function () { return appState.layers.slice(); },
    getActiveLayer: getActiveLayer,
    getLayerRecords: function (layerId) {
      return recordsFor(layerId || appState.activeLayerId).slice();
    },
    setActiveLayer: selectLayer
  };

  window.StarMapCanvas = {
    setScene: handleLegacySetScene,
    setSelected: function (entryId) {
      if (entryId) selectEntry(entryId, { openDetail: true, fly: true });
    },
    setPickLocationMode: setPickLocationMode,
    setBasemap: applyBasemap,
    fitToFeatures: function () { fitGlobeToPlaced(true); }
  };

  function boot() {
    applyTheme(appState.theme, false);
    applyLayoutMode(appState.layoutMode);
    syncRailVisibility();
    applyLocale(appState.locale, true);
    appState.basemap = appState.theme === "light" ? "light" : "dark";
    syncMapControlsUi();
    bindEvents();
    syncTopChromeOffset();
    document.body.inert = true;
    postToHost({type:"ready", viewport: getCurrentViewport()});
    ready = openWorkspace();
    ready.catch(e=>{ failedWrite(e); document.body.inert=true; });
    if (!window.StarMapAndroidBridge) startBrowserMap();
  }

  // This script follows all the host markup. On Android start the first
  // storage request while the deferred map bundles are still being parsed.
  const engineReady=document.readyState==="loading" ?
    new Promise(resolve=>document.addEventListener("DOMContentLoaded",resolve,{once:true})) :
    Promise.resolve();
  if (window.StarMapAndroidBridge) boot();
  else engineReady.then(boot);
})();

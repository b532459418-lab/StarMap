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
  var STORAGE_NOTES_KEY = "starmap_2026_notes_v1";
  var STORAGE_PHOTOS_KEY = "starmap_2026_photos_v1";
  var STORAGE_FAVS_KEY = "starmap_2026_favs_v1";
  var PHOTO_DB_NAME = "starmap_photos_db_v1";
  var PHOTO_STORE_NAME = "photos";
  var PHOTO_DB_VERSION = 1;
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

  var BASEMAP_SOURCES = {
    satellite: {
      label: "卫星",
      tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
      overlay: ["https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}"],
      attribution: "© Esri · Maxar · Earthstar Geographics"
    },
    dark: {
      label: "暗夜",
      tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}"],
      overlay: ["https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}"],
      attribution: "© Esri · HERE · Garmin"
    },
    light: {
      label: "浅色",
      tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}"],
      overlay: null,
      attribution: "© Esri · HERE · Garmin"
    }
  };

  var LAYER_COLORS = [
    "#38bdf8", "#f59e0b", "#34d399", "#fb7185", "#a78bfa", "#f97316", "#2dd4bf"
  ];

  var LAYER_TEMPLATES = [
    { key: "architecture", title: "建筑观察", desc: "材质、年份与空间光线" },
    { key: "birding", title: "湿地观鸟", desc: "迁徙季、生境与观测点" },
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

  var STORY_ENRICHMENT = {
    "河湾图书馆": {
      city: "东京 · 日本",
      artKey: "concrete",
      note: "临水悬挑的清水混凝土阅读大厅，黄昏时河面波光折射到二层通高书架上，极适合安静读完一本书。"
    },
    "木屋展亭": {
      city: "苏黎世 · 瑞士",
      artKey: "timber",
      note: "全榫卯原木结构轻盈落在湖岸草坡，午后阳光穿过木格栅投下细密几何影，散发淡淡雪松木香。"
    },
    "北岸旧仓": {
      city: "待定 · 工业遗产",
      artKey: "brick",
      note: "1954 年红砖锯齿天窗货仓，保留完整铸铁立柱与码头吊轨，待现场踏勘后补充精确坐标。"
    }
  };

  var STANDALONE_LAYERS = [
    { layerId: "custom:architecture", displayName: "建筑观察", color: "#38bdf8" },
    { layerId: "custom:coffee_walk", displayName: "城市咖啡漫游", color: "#f59e0b" },
    { layerId: "custom:wetland_birds", displayName: "湿地观鸟手账", color: "#34d399" }
  ];

  var STANDALONE_RECORDS = {
    "custom:architecture": [
      { entryId: "rec-arch-1", layerId: "custom:architecture", title: "河湾图书馆", material: "concrete", year: 2018, status: "revisit", lat: 35.6812, lon: 139.7671, city: "东京 · 日本", artKey: "concrete", note: "临水悬挑的清水混凝土阅读大厅，黄昏时河面波光折射到二层通高书架上，极适合安静读完一本书。" },
      { entryId: "rec-arch-2", layerId: "custom:architecture", title: "木屋展亭", material: "timber", year: 2021, status: "visited", lat: 47.3769, lon: 8.5417, city: "苏黎世 · 瑞士", artKey: "timber", note: "全榫卯原木结构轻盈落在湖岸草坡，午后阳光穿过木格栅投下细密几何影，散发淡淡雪松木香。" },
      { entryId: "rec-arch-3", layerId: "custom:architecture", title: "滨江美术馆", material: "steel", year: 2023, status: "visited", lat: 31.1862, lon: 121.4648, city: "上海 · 中国", artKey: "gallery", note: "西岸工业煤斗与极简玻璃幕墙对话，傍晚江风和落日余晖让露台成为绝佳打卡机位。" },
      { entryId: "rec-arch-4", layerId: "custom:architecture", title: "京都山林光影堂", material: "stone", year: 2020, status: "visited", lat: 35.0116, lon: 135.7681, city: "京都 · 日本", artKey: "alpine", note: "隐于北山杉林间的石砌静思空间，雨天屋檐水帘像天然幕布，氛围感拉满。" },
      { entryId: "rec-arch-5", layerId: "custom:architecture", title: "港湾歌剧穹顶", material: "shell", year: 2024, status: "queued", lat: 22.3019, lon: 114.1560, city: "香港 · 中国", artKey: "cinema", note: "海滨流线曲面屋顶，夜晚维港灯火倒映在金属曲面，已列入今年秋日必去清单。" },
      { entryId: "rec-arch-6", layerId: "custom:architecture", title: "北岸旧仓", material: "brick", year: 1954, status: "queued", lat: null, lon: null, city: "待定位 · 工业遗产", artKey: "brick", note: "1954 年红砖锯齿天窗货仓，保留完整铸铁立柱与码头吊轨，待点图落点。" }
    ],
    "custom:coffee_walk": [
      { entryId: "rec-cof-1", layerId: "custom:coffee_walk", title: "代官山蓝调烘豆所", material: "roastery", year: 2025, status: "visited", lat: 35.6489, lon: 139.7031, city: "东京 · 日本", artKey: "cafe", note: "浅烘埃塞俄比亚瑰夏带着清澈柑橘与茉莉香，窗边刚好能看街角银杏。" },
      { entryId: "rec-cof-2", layerId: "custom:coffee_walk", title: "武康路老洋房手冲", material: "roastery", year: 2026, status: "revisit", lat: 31.2063, lon: 121.4382, city: "上海 · 中国", artKey: "cafe", note: "红砖拱门里的小院子，周末九点前人最少，澳白奶泡绵密如丝。" },
      { entryId: "rec-cof-3", layerId: "custom:coffee_walk", title: "哥本哈根港湾烘焙馆", material: "bakery", year: 2024, status: "queued", lat: 55.6798, lon: 12.5914, city: "哥本哈根 · 丹麦", artKey: "timber", note: "现烤肉桂卷搭配北欧极浅烘手冲，木栈道旁吹着海风发呆。" }
    ],
    "custom:wetland_birds": [
      { entryId: "rec-bird-1", layerId: "custom:wetland_birds", title: "东滩日出观鸟塔", material: "wetland", year: 2025, status: "visited", lat: 31.5018, lon: 121.9642, city: "上海 · 中国", artKey: "wetland", note: "清晨五点半守到黑脸琵鹭与反嘴鹬同框，金色潮汐线美到失语。" },
      { entryId: "rec-bird-2", layerId: "custom:wetland_birds", title: "西溪秋芦飞雪水道", material: "wetland", year: 2025, status: "visited", lat: 30.2681, lon: 120.0628, city: "杭州 · 中国", artKey: "wetland", note: "摇橹船缓缓滑过芦苇深处，翠鸟停在枯枝上等待水面涟漪。" }
    ]
  };

  function isMobileViewport() {
    return window.innerWidth <= 720;
  }

  var localNotes = loadJsonStorage(STORAGE_NOTES_KEY, {});
  var photoDb = null;
  var photoDbOpening = false;
  var photoDbUnavailable = false;
  var photoDbReadyCallbacks = [];
  var photoDbErrorCallbacks = [];
  var pendingPhotoOps = {};
  var sessionPhotoOverrides = {};
  var localPhotos = hasIndexedDb() ? {} : loadJsonStorage(STORAGE_PHOTOS_KEY, {});
  var localFavs = loadJsonStorage(STORAGE_FAVS_KEY, { "rec-arch-1": true, "rec-arch-3": true });
  var pendingPhotoTarget = null; /* "new_record" or entryId */
  var draftNewRecordPhoto = null;

  var isNativeHost = Boolean(
    (window.chrome && window.chrome.webview) ||
    (window.StarMapAndroidBridge && typeof window.StarMapAndroidBridge.postMessage === "function")
  );

  var appState = {
    theme: loadSavedTheme(),
    view: "map",
    projection: "globe3d",
    basemap: "satellite",
    showSatLabels: false, /* Pure crisp satellite by default; toggleable via label tool */
    railOpen: !isMobileViewport(),
    mobileMenuOpen: false,
    filter: "all",
    search: "",
    plazaCategory: "全部精选",
    pickLocationMode: false,
    editDrawerOpen: false,
    selectedTemplateKey: "architecture",
    nativeHydrated: false,
    runtimeLabel: "本地离线",
    runtimeTooltip: "Format v5 SQLite 离线存储引擎已就绪",
    layers: cloneDeep(STANDALONE_LAYERS),
    activeLayerId: "custom:architecture",
    recordsByLayer: cloneDeep(STANDALONE_RECORDS),
    selectedEntryId: null,
    detailOpen: false,
    mapReady: false,
    hasAutoFitted: false,
    undoStack: []
  };

  var map = null;
  var markersList = [];
  var isWebglPinMode = false;
  var toastTimer = null;
  var viewportTimer = null;
  var declutterTimer = null;
  var searchDebounceTimer = null;
  var svgUidCounter = 0;
  var tileErrorTimestamps = [];
  var hasAutoFallbackToOffline = false;

  /* ========================================================================
     Bespoke Atmospheric Editorial SVG Artworks + Real Uploaded Photo Covers
     ======================================================================== */
  function pickArtKey(record) {
    if (record.artKey) return record.artKey;
    var enriched = STORY_ENRICHMENT[record.title];
    if (enriched && enriched.artKey) return enriched.artKey;
    var text = ((record.material || "") + " " + (record.title || "") + " " + (record.layerId || "")).toLowerCase();
    if (text.indexOf("timber") >= 0 || text.indexOf("木") >= 0) return "timber";
    if (text.indexOf("brick") >= 0 || text.indexOf("砖") >= 0 || text.indexOf("仓") >= 0) return "brick";
    if (text.indexOf("bird") >= 0 || text.indexOf("wetland") >= 0 || text.indexOf("湿地") >= 0 || text.indexOf("鸟") >= 0 || text.indexOf("芦") >= 0) return "wetland";
    if (text.indexOf("cafe") >= 0 || text.indexOf("roast") >= 0 || text.indexOf("coffee") >= 0 || text.indexOf("咖啡") >= 0 || text.indexOf("烘") >= 0) return "cafe";
    if (text.indexOf("cinema") >= 0 || text.indexOf("neon") >= 0 || text.indexOf("35mm") >= 0 || text.indexOf("影") >= 0 || text.indexOf("歌剧") >= 0) return "cinema";
    if (text.indexOf("alpine") >= 0 || text.indexOf("stone") >= 0 || text.indexOf("雪") >= 0 || text.indexOf("山") >= 0) return "alpine";
    if (text.indexOf("steel") >= 0 || text.indexOf("馆") >= 0) return "gallery";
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

  function saveLocalNote(entryId, note) {
    if (!entryId) return;
    localNotes[entryId] = note;
    saveJsonStorage(STORAGE_NOTES_KEY, localNotes);
  }

  function isQuotaExceededError(err) {
    if (!err) return false;
    var name = String(err.name || "");
    var code = err.code;
    return name === "QuotaExceededError" ||
      name === "NS_ERROR_DOM_QUOTA_REACHED" ||
      code === 22 ||
      code === 1014;
  }

  function hasIndexedDb() {
    try {
      return typeof window !== "undefined" &&
        Boolean(window.indexedDB && typeof window.indexedDB.open === "function") &&
        !photoDbUnavailable;
    } catch (_) {
      return false;
    }
  }

  function savePhotosToLocalStorageFallback() {
    try {
      window.localStorage.setItem(STORAGE_PHOTOS_KEY, JSON.stringify(localPhotos));
      return true;
    } catch (err) {
      if (isQuotaExceededError(err)) {
        showToast("本地照片存储空间已满，请清理部分旧照片或使用云端备份");
      }
      return false;
    }
  }

  function flushPendingPhotoOps(db) {
    var keys = Object.keys(pendingPhotoOps);
    if (!db || keys.length === 0) return;
    var ops = pendingPhotoOps;
    pendingPhotoOps = {};
    try {
      var tx = db.transaction(PHOTO_STORE_NAME, "readwrite");
      var store = tx.objectStore(PHOTO_STORE_NAME);
      keys.forEach(function (entryId) {
        var val = ops[entryId];
        if (val) store.put({ entryId: entryId, dataUrl: val });
        else store.delete(entryId);
      });
      tx.onerror = function () {
        if (isQuotaExceededError(tx.error)) {
          showToast("本地照片存储空间已满，请清理部分旧照片或使用云端备份");
        }
      };
    } catch (err) {
      if (isQuotaExceededError(err)) {
        showToast("本地照片存储空间已满，请清理部分旧照片或使用云端备份");
      }
    }
  }

  function openPhotoDb(onReady, onError) {
    if (photoDb) {
      if (onReady) onReady(photoDb);
      return;
    }
    if (!hasIndexedDb()) {
      if (onError) onError();
      return;
    }
    if (photoDbOpening) {
      if (onReady) photoDbReadyCallbacks.push(onReady);
      if (onError) photoDbErrorCallbacks.push(onError);
      return;
    }
    photoDbOpening = true;
    if (onReady) photoDbReadyCallbacks.push(onReady);
    if (onError) photoDbErrorCallbacks.push(onError);

    try {
      var req = window.indexedDB.open(PHOTO_DB_NAME, PHOTO_DB_VERSION);
      req.onupgradeneeded = function (ev) {
        var db = ev && ev.target ? ev.target.result : req.result;
        if (db && !db.objectStoreNames.contains(PHOTO_STORE_NAME)) {
          db.createObjectStore(PHOTO_STORE_NAME, { keyPath: "entryId" });
        }
      };
      req.onsuccess = function (ev) {
        photoDbOpening = false;
        photoDb = ev && ev.target ? ev.target.result : req.result;
        flushPendingPhotoOps(photoDb);
        var cbs = photoDbReadyCallbacks.slice();
        photoDbReadyCallbacks = [];
        photoDbErrorCallbacks = [];
        cbs.forEach(function (fn) {
          try { fn(photoDb); } catch (_) {}
        });
      };
      req.onerror = function () {
        photoDbOpening = false;
        photoDbUnavailable = true;
        var errs = photoDbErrorCallbacks.slice();
        photoDbReadyCallbacks = [];
        photoDbErrorCallbacks = [];
        errs.forEach(function (fn) {
          try { fn(); } catch (_) {}
        });
      };
    } catch (_) {
      photoDbOpening = false;
      photoDbUnavailable = true;
      var errs = photoDbErrorCallbacks.slice();
      photoDbReadyCallbacks = [];
      photoDbErrorCallbacks = [];
      errs.forEach(function (fn) {
        try { fn(); } catch (_) {}
      });
    }
  }

  function persistPhotoRecord(entryId, dataUrl) {
    if (!entryId) return true;
    if (!hasIndexedDb()) {
      return savePhotosToLocalStorageFallback();
    }
    if (!photoDb) {
      pendingPhotoOps[entryId] = dataUrl || null;
      openPhotoDb(null, function () {
        savePhotosToLocalStorageFallback();
      });
      return true;
    }
    try {
      var tx = photoDb.transaction(PHOTO_STORE_NAME, "readwrite");
      var store = tx.objectStore(PHOTO_STORE_NAME);
      if (dataUrl) store.put({ entryId: entryId, dataUrl: dataUrl });
      else store.delete(entryId);
      tx.onerror = function () {
        if (isQuotaExceededError(tx.error)) {
          showToast("本地照片存储空间已满，请清理部分旧照片或使用云端备份");
        }
      };
      return true;
    } catch (err) {
      if (isQuotaExceededError(err)) {
        showToast("本地照片存储空间已满，请清理部分旧照片或使用云端备份");
      }
      return false;
    }
  }

  function hydratePhotosFromIndexedDb() {
    if (!hasIndexedDb()) {
      var fallbackMap = loadJsonStorage(STORAGE_PHOTOS_KEY, {});
      var loadedFallback = 0;
      if (fallbackMap && typeof fallbackMap === "object") {
        Object.keys(fallbackMap).forEach(function (k) {
          if (fallbackMap[k] && !Object.prototype.hasOwnProperty.call(sessionPhotoOverrides, k)) {
            localPhotos[k] = fallbackMap[k];
            loadedFallback++;
          }
        });
      }
      if (loadedFallback > 0) renderAll();
      return;
    }

    openPhotoDb(function (db) {
      var idbRecordMap = {};
      var loadedCount = 0;

      function finishHydrationAndMigration() {
        var legacyRaw = null;
        try { legacyRaw = window.localStorage.getItem(STORAGE_PHOTOS_KEY); } catch (_) {}
        if (legacyRaw) {
          var legacyObj = null;
          try { legacyObj = JSON.parse(legacyRaw); } catch (_) {}
          var toMigrate = [];
          if (legacyObj && typeof legacyObj === "object") {
            Object.keys(legacyObj).forEach(function (k) {
              var val = legacyObj[k];
              if (typeof val === "string" && val) {
                if (!Object.prototype.hasOwnProperty.call(sessionPhotoOverrides, k) && !localPhotos[k]) {
                  localPhotos[k] = val;
                  loadedCount++;
                }
                if (!idbRecordMap[k] && !Object.prototype.hasOwnProperty.call(sessionPhotoOverrides, k)) {
                  toMigrate.push({ entryId: k, dataUrl: val });
                }
              }
            });
          }
          if (toMigrate.length > 0) {
            try {
              var migTx = db.transaction(PHOTO_STORE_NAME, "readwrite");
              var migStore = migTx.objectStore(PHOTO_STORE_NAME);
              toMigrate.forEach(function (item) { migStore.put(item); });
              migTx.oncomplete = function () {
                try { window.localStorage.removeItem(STORAGE_PHOTOS_KEY); } catch (_) {}
              };
            } catch (_) {}
          } else {
            try { window.localStorage.removeItem(STORAGE_PHOTOS_KEY); } catch (_) {}
          }
        }
        if (loadedCount > 0) {
          renderAll();
        }
      }

      try {
        var tx = db.transaction(PHOTO_STORE_NAME, "readonly");
        var store = tx.objectStore(PHOTO_STORE_NAME);
        if (typeof store.getAll === "function") {
          var req = store.getAll();
          req.onsuccess = function (ev) {
            var list = (ev && ev.target ? ev.target.result : req.result) || [];
            for (var i = 0; i < list.length; i++) {
              var rec = list[i];
              if (rec && rec.entryId && rec.dataUrl) {
                idbRecordMap[rec.entryId] = true;
                if (!Object.prototype.hasOwnProperty.call(sessionPhotoOverrides, rec.entryId)) {
                  localPhotos[rec.entryId] = rec.dataUrl;
                  loadedCount++;
                }
              }
            }
            finishHydrationAndMigration();
          };
          req.onerror = finishHydrationAndMigration;
        } else if (typeof store.openCursor === "function") {
          var creq = store.openCursor();
          creq.onsuccess = function (ev) {
            var cursor = ev && ev.target ? ev.target.result : creq.result;
            if (cursor) {
              var rec = cursor.value;
              if (rec && rec.entryId && rec.dataUrl) {
                idbRecordMap[rec.entryId] = true;
                if (!Object.prototype.hasOwnProperty.call(sessionPhotoOverrides, rec.entryId)) {
                  localPhotos[rec.entryId] = rec.dataUrl;
                  loadedCount++;
                }
              }
              cursor.continue();
            } else {
              finishHydrationAndMigration();
            }
          };
          creq.onerror = finishHydrationAndMigration;
        } else {
          finishHydrationAndMigration();
        }
      } catch (_) {
        finishHydrationAndMigration();
      }
    }, function () {
      var fallbackMap = loadJsonStorage(STORAGE_PHOTOS_KEY, {});
      var loadedFallback = 0;
      if (fallbackMap && typeof fallbackMap === "object") {
        Object.keys(fallbackMap).forEach(function (k) {
          if (fallbackMap[k] && !Object.prototype.hasOwnProperty.call(sessionPhotoOverrides, k)) {
            localPhotos[k] = fallbackMap[k];
            loadedFallback++;
          }
        });
      }
      if (loadedFallback > 0) renderAll();
    });
  }

  function saveLocalPhoto(entryId, dataUrl) {
    if (!entryId) return false;
    sessionPhotoOverrides[entryId] = true;
    if (dataUrl) localPhotos[entryId] = dataUrl;
    else delete localPhotos[entryId];
    var persisted = persistPhotoRecord(entryId, dataUrl || null);
    try {
      var mimeMatch = typeof dataUrl === "string" ? dataUrl.match(/^data:([^;]+);/i) : null;
      window.dispatchEvent(new CustomEvent("starmap:photo-saved", {
        detail: {
          entryId: entryId,
          layerId: appState.activeLayerId,
          dataUrl: dataUrl || null,
          mimeType: mimeMatch ? mimeMatch[1].toLowerCase() : "image/jpeg"
        }
      }));
    } catch (_) {}
    return persisted;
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
      return { key: "unplaced", label: "待定位", cls: "status-unplaced", color: "#fb7185" };
    }
    var st = String(record.status || "").toLowerCase();
    if (st === "visited" || st === "reviewed") {
      return { key: "visited", label: "已打卡", cls: "status-visited", color: "#34d399" };
    }
    if (st === "revisit") {
      return { key: "visited", label: "值得二刷", cls: "status-visited", color: "#38bdf8" };
    }
    return { key: "wishlist", label: "想去收藏", cls: "status-wishlist", color: "#fbbf24" };
  }

  function isPlaced(record) {
    return record && typeof record.lat === "number" && typeof record.lon === "number" &&
      !isNaN(record.lat) && !isNaN(record.lon);
  }

  function isFavorite(entryId) {
    return Boolean(entryId && localFavs[entryId]);
  }

  function getActiveRecords() {
    return appState.recordsByLayer[appState.activeLayerId] || [];
  }

  function getActiveLayer() {
    for (var i = 0; i < appState.layers.length; i++) {
      if (appState.layers[i].layerId === appState.activeLayerId) return appState.layers[i];
    }
    return appState.layers[0] || { layerId: appState.activeLayerId, displayName: "我的星图", color: "#38bdf8" };
  }

  function getRecordById(entryId) {
    var list = getActiveRecords();
    for (var i = 0; i < list.length; i++) {
      if (list[i].entryId === entryId) return list[i];
    }
    return null;
  }

  function getRawRecordNote(record) {
    if (!record) return "";
    if (record.entryId && Object.prototype.hasOwnProperty.call(localNotes, record.entryId) && localNotes[record.entryId] != null) {
      return String(localNotes[record.entryId]);
    }
    if (record.note != null) return String(record.note);
    return "";
  }

  function getRecordNote(record) {
    if (!record) return "";
    var raw = getRawRecordNote(record);
    if (raw) return raw;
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
    if (STORY_ENRICHMENT[record.title] && STORY_ENRICHMENT[record.title].city) {
      return STORY_ENRICHMENT[record.title].city;
    }
    if (isPlaced(record)) {
      return record.lat.toFixed(2) + "°N, " + record.lon.toFixed(2) + "°E";
    }
    return "尚未定位";
  }

  function getFilteredRecords() {
    var list = getActiveRecords();
    var q = (appState.search || "").trim().toLowerCase();
    var filter = appState.filter;
    return list.filter(function (rec) {
      var st = statusMeta(rec);
      if (filter === "visited" && st.key !== "visited") return false;
      if (filter === "wishlist" && st.key !== "wishlist") return false;
      if (filter === "unplaced" && st.key !== "unplaced") return false;
      if (!q) return true;
      var hay = [
        rec.title,
        rec.material,
        formatTagLabel(rec.material),
        rec.status,
        getRecordCity(rec),
        getRawRecordNote(rec),
        rec.year
      ].join(" ").toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }

  function postToHost(payload) {
    try {
      if (window.chrome && window.chrome.webview) {
        window.chrome.webview.postMessage(payload);
      } else if (window.StarMapAndroidBridge && typeof window.StarMapAndroidBridge.postMessage === "function") {
        window.StarMapAndroidBridge.postMessage(JSON.stringify(payload));
      }
    } catch (_) {}
  }

  function showToast(msg) {
    var el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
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

  function buildMapStyle(basemapKey, projectionKey, isLightTheme) {
    var isOffline = basemapKey === "offline" || !BASEMAP_SOURCES[basemapKey];
    var isDarkCanvas = basemapKey === "dark" || basemapKey === "satellite" || (!isLightTheme && isOffline);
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
          "background-color": isLightTheme && basemapKey === "light"
            ? "#dbeafe"
            : isDarkCanvas ? "#030b1d" : "#dce8f5"
        }
      },
      {
        id: "starmap-countries-fill",
        type: "fill",
        source: "starmap-countries",
        paint: {
          "fill-color": isDarkCanvas ? "#10203a" : "#eef3f8",
          "fill-opacity": isOffline ? 0.96 : 0.65
        }
      },
      {
        id: "starmap-countries-line",
        type: "line",
        source: "starmap-countries",
        paint: {
          "line-color": isDarkCanvas ? "rgba(125,211,252,0.28)" : "rgba(100,116,139,0.42)",
          "line-width": isOffline ? 0.9 : 0.5
        }
      },
      {
        id: "starmap-graticule-line",
        type: "line",
        source: "starmap-graticule",
        paint: {
          "line-color": isDarkCanvas ? "rgba(148,163,184,0.16)" : "rgba(100,116,139,0.18)",
          "line-width": 0.65
        }
      }
    ];

    if (!isOffline) {
      var cfg = BASEMAP_SOURCES[basemapKey];
      sources["starmap-basemap"] = {
        type: "raster",
        tiles: cfg.tiles,
        tileSize: 256,
        attribution: cfg.attribution,
        maxzoom: 18
      };
      layers.push({
        id: "starmap-basemap-layer",
        type: "raster",
        source: "starmap-basemap",
        paint: {
          "raster-fade-duration": 220,
          "raster-saturation": basemapKey === "satellite" ? 0.10 : 0,
          "raster-contrast": basemapKey === "satellite" ? 0.06 : 0
        }
      });

      var includeOverlay = cfg.overlay && (basemapKey !== "satellite" || appState.showSatLabels);
      if (includeOverlay) {
        sources["starmap-labels"] = {
          type: "raster",
          tiles: cfg.overlay,
          tileSize: 256,
          maxzoom: 18
        };
        layers.push({
          id: "starmap-labels-layer",
          type: "raster",
          source: "starmap-labels",
          paint: { "raster-opacity": basemapKey === "satellite" ? 0.72 : 0.85 }
        });
      }
    }

    var style = {
      version: 8,
      name: "StarMap-" + basemapKey,
      projection: { type: projectionKey === "globe3d" ? "globe" : "mercator" },
      sources: sources,
      layers: layers
    };

    if (projectionKey === "globe3d") {
      style.sky = isLightTheme && basemapKey === "light"
        ? { "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 0.72, 5, 0.45, 7, 0] }
        : {
            "sky-color": "#020614",
            "sky-horizon-blend": 0.45,
            "horizon-color": "#0c2552",
            "horizon-fog-blend": 0.6,
            "fog-color": "#040d21",
            "fog-ground-blend": 0.4,
            "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 0.85, 5, 0.55, 7, 0]
          };
    }

    return style;
  }

  function initMap() {
    if (typeof maplibregl === "undefined") {
      updateReadout("MapLibre 引擎未加载");
      return;
    }

    map = new maplibregl.Map({
      container: "map",
      style: buildMapStyle(appState.basemap, appState.projection, appState.theme === "light"),
      center: [122, 31],
      zoom: isMobileViewport() ? 1.85 : 2.55,
      pitch: 14,
      attributionControl: false,
      antialias: true
    });
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");

    map.on("load", function () {
      appState.mapReady = true;
      if (!appState.hasAutoFitted) {
        appState.hasAutoFitted = true;
        fitGlobeToPlaced(false);
      }
      renderMapMarkers();
      updateReadout();
      postToHost({ type: "ready", viewport: getCurrentViewport() });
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
        selectEntry(entryId, { openDetail: true, fly: true });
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
      postToHost({
        type: "pick",
        lat: lat,
        lon: lon,
        toleranceDeg: Math.max(0.15, 3.0 / Math.pow(2, map.getZoom() - 1))
      });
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
    if (lblBtn) lblBtn.classList.toggle("pick-active", appState.showSatLabels);
    var mLblBtn = document.getElementById("btn-mobile-sat-labels");
    if (mLblBtn) mLblBtn.textContent = "卫星地名标注：" + (appState.showSatLabels ? "开" : "关");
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
    if (!BASEMAP_SOURCES[basemapKey] && basemapKey !== "offline") basemapKey = "satellite";
    tileErrorTimestamps = [];
    appState.basemap = basemapKey;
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
    postToHost({ type: "theme_changed", theme: appState.theme });

    if (syncBasemap) {
      if (appState.theme === "light" && appState.basemap !== "light" && appState.basemap !== "offline") {
        applyBasemap("light");
      } else if (appState.theme === "dark" && appState.basemap === "light") {
        applyBasemap("satellite");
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
  function renderMapMarkers() {
    if (!map || typeof maplibregl === "undefined") return;
    clearMarkers();

    var layer = getActiveLayer();
    var pinColor = layer.color || "#38bdf8";
    var records = getFilteredRecords().filter(isPlaced);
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
      '<span class="sm-cluster-count">' + items.length + ' 处打卡</span>';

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
    var host = document.createElement("div");
    host.className = "sm-marker-host" + (isSelected ? " is-selected" : "");

    var el = document.createElement("div");
    el.className = "sm-bubble" + (isSelected ? " selected" : "") + (isCompact ? " compact" : "");
    el.style.setProperty("--pin-color", st.key === "wishlist" ? "#fbbf24" : pinColor);
    el.innerHTML =
      '<span class="sm-bubble-thumb">' + renderCoverMedia(rec) + '</span>' +
      '<span class="sm-bubble-text">' +
        '<span class="sm-bubble-title">' + escapeHtml(rec.title) + '</span>' +
        '<span class="sm-bubble-sub">' + escapeHtml(st.label + (rec.year ? " · " + rec.year : "")) + '</span>' +
      '</span>';

    host.appendChild(el);
    host.addEventListener("click", function (ev) {
      ev.stopPropagation();
      selectEntry(rec.entryId, { openDetail: true, fly: true });
    });

    var marker = new maplibregl.Marker({ element: host, anchor: isCompact ? "center" : "left" })
      .setLngLat([rec.lon, rec.lat])
      .addTo(map);
    markersList.push(marker);
  }

  function getCameraPadding() {
    if (isMobileViewport()) {
      return { top: 64, left: 18, right: 18, bottom: appState.detailOpen ? 360 : 84 };
    }
    return {
      left: appState.railOpen ? 296 : 24,
      right: appState.detailOpen ? 378 : 24,
      top: 76,
      bottom: 90
    };
  }

  function fitGlobeToPlaced(animate) {
    if (!map) return;
    var placed = getActiveRecords().filter(isPlaced);
    if (placed.length === 0) {
      map.easeTo({ center: [118, 31], zoom: isMobileViewport() ? 1.8 : 2.45, duration: animate ? 800 : 0 });
      return;
    }
    if (placed.length === 1) {
      map.easeTo({ center: [placed[0].lon, placed[0].lat], zoom: 5.5, padding: getCameraPadding(), duration: animate ? 900 : 0 });
      return;
    }
    var lons = placed.map(function (r) { return r.lon; }).sort(function (a, b) { return a - b; });
    var lats = placed.map(function (r) { return r.lat; }).sort(function (a, b) { return a - b; });
    var lonSpan = lons[lons.length - 1] - lons[0];
    if (lonSpan > 90) {
      var midIdx = Math.floor(lons.length / 2);
      var focusLon = lons[midIdx] - (isMobileViewport() ? 4 : 8);
      var focusLat = Math.max(18, Math.min(44, lats[midIdx]));
      map.easeTo({
        center: [focusLon, focusLat],
        zoom: isMobileViewport() ? 1.85 : (appState.projection === "globe3d" ? 2.55 : 2.2),
        pitch: appState.projection === "globe3d" ? 14 : 0,
        padding: isMobileViewport() ? { top: 56, bottom: 72, left: 12, right: 12 } : { left: appState.railOpen ? 260 : 20, right: 20, top: 64, bottom: 72 },
        duration: animate ? 950 : 0
      });
    } else {
      map.fitBounds([[lons[0], lats[0]], [lons[lons.length - 1], lats[lats.length - 1]]], {
        padding: getCameraPadding(),
        maxZoom: 10.5,
        duration: animate ? 900 : 0
      });
    }
  }

  function flyToRecord(rec) {
    if (!map || !isPlaced(rec)) return;
    var targetZoom = Math.max(map.getZoom(), 6.8);
    if (targetZoom > 13) targetZoom = 11;
    map.flyTo({
      center: [rec.lon, rec.lat],
      zoom: targetZoom,
      pitch: appState.projection === "globe3d" ? 20 : 0,
      padding: getCameraPadding(),
      speed: 1.4,
      curve: 1.3
    });
  }

  function updateReadout(customText) {
    var el = document.getElementById("readout-text");
    if (!el) return;
    if (customText) { el.textContent = customText; return; }
    var layer = getActiveLayer();
    var placedCount = getActiveRecords().filter(isPlaced).length;
    var projLabel = appState.projection === "globe3d" ? "3D 地球" : "2D 平面";
    var baseLabel = BASEMAP_SOURCES[appState.basemap] ? BASEMAP_SOURCES[appState.basemap].label : "离线矢量";
    var zoomStr = map ? (" · Z" + map.getZoom().toFixed(1)) : "";
    el.textContent = layer.displayName + " · " + placedCount + " 处落点 · " + projLabel + " " + baseLabel + zoomStr;
  }

  /* ========================================================================
     UI Renderers (Left Rail, Detail Card, Gallery, Timeline, Plaza, Table)
     ======================================================================== */
  function syncRailVisibility() {
    var rail = document.getElementById("left-rail");
    var btn = document.getElementById("btn-toggle-rail");
    var scrim = document.getElementById("mobile-scrim");
    rail.classList.toggle("collapsed", !appState.railOpen);
    if (btn) btn.classList.toggle("active", appState.railOpen);
    if (scrim) scrim.classList.toggle("open", isMobileViewport() && appState.railOpen && appState.view === "map");
  }

  function renderAll() {
    syncRailVisibility();
    renderRailStatsAndLayers();
    renderPlaceList();
    renderMapMarkers();
    renderDetailCard();
    if (appState.view === "gallery") renderGallery();
    if (appState.view === "timeline") renderTimeline();
    if (appState.view === "plaza") renderPlaza();
    if (appState.view === "table") renderTable();
    updateReadout();
  }

  function renderRailStatsAndLayers() {
    var records = getActiveRecords();
    var visited = 0, wishlist = 0;
    records.forEach(function (r) {
      if (statusMeta(r).key === "visited") visited++;
      else wishlist++;
    });
    document.getElementById("stat-visited").textContent = String(visited);
    document.getElementById("stat-wishlist").textContent = String(wishlist);
    document.getElementById("stat-layers").textContent = String(appState.layers.length);

    var badgeText = document.getElementById("runtime-badge-text");
    var badgeEl = document.getElementById("runtime-badge");
    if (badgeText) badgeText.textContent = appState.runtimeLabel;
    if (badgeEl) badgeEl.title = appState.runtimeTooltip;

    var pillsWrap = document.getElementById("layer-pills");
    pillsWrap.innerHTML = appState.layers.map(function (layer, idx) {
      var color = layer.color || LAYER_COLORS[idx % LAYER_COLORS.length];
      var active = layer.layerId === appState.activeLayerId ? " active" : "";
      return (
        '<button type="button" class="layer-chip' + active + '" data-layer-id="' + escapeHtml(layer.layerId) + '">' +
          '<span class="layer-dot" style="background:' + color + ';"></span>' +
          '<span>' + escapeHtml(layer.displayName) + '</span>' +
        '</button>'
      );
    }).join("");

    pillsWrap.querySelectorAll(".layer-chip").forEach(function (btn) {
      btn.addEventListener("click", function () {
        selectLayer(btn.getAttribute("data-layer-id"));
      });
    });
  }

  function renderPlaceList() {
    var listEl = document.getElementById("place-list");
    var filtered = getFilteredRecords();
    if (filtered.length === 0) {
      listEl.innerHTML =
        '<div style="padding:26px 12px;text-align:center;color:var(--ink-muted);font-size:12.5px;line-height:1.6;">' +
        '暂无符合条件的打卡地点<br/>点击底部「＋ 打卡」或前往发现广场复刻主题地图' +
        '</div>';
      return;
    }

    listEl.innerHTML = filtered.map(function (rec) {
      var st = statusMeta(rec);
      var active = rec.entryId === appState.selectedEntryId ? " active" : "";
      var favMark = isFavorite(rec.entryId) ? '<span style="color:#fbbf24;font-size:11px;">★</span>' : "";
      var pinBtn = !isPlaced(rec)
        ? '<button type="button" class="pin-place-btn" data-place-id="' + escapeHtml(rec.entryId) + '">定图</button>'
        : "";
      return (
        '<div class="place-mini' + active + '" data-entry-id="' + escapeHtml(rec.entryId) + '">' +
          '<div class="place-thumb">' + renderCoverMedia(rec) + '</div>' +
          '<div class="place-mini-body">' +
            '<div class="place-mini-title">' + escapeHtml(rec.title) + ' ' + favMark + '</div>' +
            '<div class="place-mini-meta">' +
              '<span class="status-badge ' + st.cls + '">' + escapeHtml(st.label) + '</span>' +
              '<span>' + escapeHtml(getRecordCity(rec)) + '</span>' +
            '</div>' +
          '</div>' +
          pinBtn +
        '</div>'
      );
    }).join("");

    listEl.querySelectorAll(".place-mini").forEach(function (row) {
      row.addEventListener("click", function () {
        if (isMobileViewport()) {
          appState.railOpen = false;
          syncRailVisibility();
        }
        selectEntry(row.getAttribute("data-entry-id"), { openDetail: true, fly: true });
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

  function renderDetailCard() {
    var card = document.getElementById("detail-card");
    var tools = document.getElementById("map-tools");
    var rec = getRecordById(appState.selectedEntryId);
    var shouldOpen = appState.detailOpen && appState.view === "map" && Boolean(rec);

    card.classList.toggle("open", shouldOpen);
    tools.classList.toggle("shifted", shouldOpen && !isMobileViewport());
    if (!rec) return;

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
    document.getElementById("detail-toggle-label").textContent = isVisited ? "改为想去" : "标记打卡";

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
    document.getElementById("detail-coord-text").textContent = isPlaced(rec)
      ? rec.lat.toFixed(4) + ", " + rec.lon.toFixed(4)
      : "尚未定位（点击上方「点图落点」）";
    document.getElementById("btn-detail-fly").style.display = isPlaced(rec) ? "inline-flex" : "none";

    var form = document.getElementById("detail-edit-form");
    form.classList.toggle("visible", appState.editDrawerOpen);
    if (appState.editDrawerOpen) {
      document.getElementById("edit-title").value = rec.title || "";
      document.getElementById("edit-material").value = formatTagLabel(rec.material || "");
      document.getElementById("edit-year").value = rec.year != null ? String(rec.year) : "";
      document.getElementById("edit-status").value = rec.status || "visited";
      document.getElementById("edit-coord").value = isPlaced(rec)
        ? rec.lat.toFixed(5) + ", " + rec.lon.toFixed(5)
        : "";
      document.getElementById("edit-note").value = getRawRecordNote(rec);
    }
  }

  function renderGallery() {
    var layer = getActiveLayer();
    var records = getFilteredRecords();
    document.getElementById("gallery-sub").textContent =
      "当前图层「" + layer.displayName + "」共收藏 " + records.length + " 处灵感坐标，点击卡片直接飞往 3D 地球";

    var grid = document.getElementById("gallery-grid");
    grid.innerHTML = records.map(function (rec) {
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

  function renderTimeline() {
    var records = getFilteredRecords().slice().sort(function (a, b) {
      return (b.year || 0) - (a.year || 0);
    });
    var layer = getActiveLayer();
    document.getElementById("timeline-sub").textContent =
      "「" + layer.displayName + "」按年份排列的 " + records.length + " 次停留与探索记录";

    var list = document.getElementById("timeline-list");
    list.innerHTML = records.map(function (rec) {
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
      : "编辑精选 · 开源离线包";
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
          '<span class="status-badge status-visited">' + escapeHtml(heroPack.badge || "编辑精选 · 开源离线包") + '</span>' +
          '<span style="font-size:12px;color:var(--ink-muted);">' + escapeHtml(heroPack.pins.length + " 处精选坐标 · " + heroPack.saves) + '</span>' +
        '</div>' +
        '<h2 class="plaza-hero-title">' + escapeHtml(heroPack.title) + '</h2>' +
        '<p class="plaza-hero-desc">' + escapeHtml(heroPack.subtitle) + '</p>' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-top:4px;">' +
          '<div class="creator-row">' +
            '<span class="avatar-dot" style="background:' + heroPack.avatarBg + ';">' + escapeHtml(heroPack.avatar) + '</span>' +
            '<span>' + escapeHtml(heroPack.creator) + '</span>' +
          '</div>' +
          '<button type="button" class="btn-primary" data-clone-pack="' + escapeHtml(heroPack.id) + '">一键复刻到我的星图</button>' +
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

    var visiblePacks = activePlazaPacks.filter(function (p) {
      return appState.plazaCategory === "全部精选" || p.category === appState.plazaCategory;
    });

    grid.innerHTML = visiblePacks.map(function (pack) {
      return (
        '<article class="polaroid-card">' +
          '<div class="polaroid-media">' +
            renderCoverSvg(pack.artKey) +
            '<div class="polaroid-float-top">' +
              '<span class="polaroid-badge">' + escapeHtml(pack.category) + '</span>' +
              '<span class="polaroid-badge">' + escapeHtml(pack.pins.length + " 处打卡点") + '</span>' +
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
              '<button type="button" class="mini-action-btn" data-clone-pack="' + escapeHtml(pack.id) + '">复刻图层</button>' +
            '</div>' +
          '</div>' +
        '</article>'
      );
    }).join("");

    document.querySelectorAll("[data-clone-pack]").forEach(function (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        clonePlazaPack(btn.getAttribute("data-clone-pack"));
      });
    });
  }

  function renderTable() {
    var records = getFilteredRecords();
    var layer = getActiveLayer();
    document.getElementById("table-sub").textContent =
      "「" + layer.displayName + "」共 " + records.length + " 条记录 · 点击任意行可在 3D 地球查看详情";

    var tbody = document.getElementById("pro-table-body");
    tbody.innerHTML = records.map(function (rec) {
      var st = statusMeta(rec);
      var tagLabel = formatTagLabel(rec.material) || "未分类";
      var coordText = isPlaced(rec) ? (rec.lat.toFixed(4) + ", " + rec.lon.toFixed(4)) : "待定位";
      return (
        '<tr data-entry-id="' + escapeHtml(rec.entryId) + '">' +
          '<td>' +
            '<div style="display:flex;align-items:center;gap:10px;">' +
              '<div class="place-thumb" style="width:36px;height:36px;border-radius:9px;">' + renderCoverMedia(rec) + '</div>' +
              '<div><div style="font-weight:650;">' + escapeHtml(rec.title) + '</div><div style="font-size:11px;color:var(--ink-muted);">' + escapeHtml(getRecordCity(rec)) + '</div></div>' +
            '</div>' +
          '</td>' +
          '<td><span class="hobby-tag">' + escapeHtml(tagLabel) + '</span></td>' +
          '<td>' + escapeHtml(rec.year ? String(rec.year) : "—") + '</td>' +
          '<td><span class="status-badge ' + st.cls + '">' + escapeHtml(st.label) + '</span></td>' +
          '<td class="mono" style="color:var(--ink-muted);">' + escapeHtml(coordText) + '</td>' +
          '<td style="text-align:right;">' +
            '<button type="button" class="mini-action-btn" data-table-locate="' + escapeHtml(rec.entryId) + '">' +
              (isPlaced(rec) ? "飞向坐标" : "去点图") +
            '</button>' +
          '</td>' +
        '</tr>'
      );
    }).join("");

    tbody.querySelectorAll("tr").forEach(function (tr) {
      tr.addEventListener("click", function () {
        var id = tr.getAttribute("data-entry-id");
        setView("map");
        selectEntry(id, { openDetail: true, fly: true });
      });
    });

    tbody.querySelectorAll("[data-table-locate]").forEach(function (btn) {
      btn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        var id = btn.getAttribute("data-table-locate");
        var rec = getRecordById(id);
        setView("map");
        selectEntry(id, { openDetail: true, fly: isPlaced(rec) });
        if (!isPlaced(rec)) setPickLocationMode(true);
      });
    });
  }

  /* ========================================================================
     Photo Upload & Compression + 900x1200 Polaroid Share Poster Generator
     ======================================================================== */
  function triggerPhotoPicker(targetKey) {
    pendingPhotoTarget = targetKey;
    if (window.StarMapAndroidBridge && typeof window.StarMapAndroidBridge.postMessage === "function") {
      postToHost({ type: "pick_photo", targetKey: targetKey });
      return;
    }
    var input = document.getElementById("photo-file-input");
    if (input) {
      input.value = "";
      input.click();
    }
  }

  function handleSelectedPhotoFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function (ev) {
      compressDataUrl(ev.target.result, 960, 0.82, function (compressed) {
        applyPickedPhotoDataUrl(pendingPhotoTarget, compressed);
      });
    };
    reader.readAsDataURL(file);
  }

  function compressDataUrl(rawUrl, maxDim, quality, done) {
    var img = new Image();
    img.onload = function () {
      var maxSide = Math.max(img.width || 0, img.height || 0);
      var scale = maxSide > maxDim && maxDim > 0 ? (maxDim / maxSide) : 1;
      var w = Math.max(1, Math.round(img.width * scale));
      var h = Math.max(1, Math.round(img.height * scale));
      var canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      var ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, w, h);
      try {
        done(canvas.toDataURL("image/jpeg", quality));
      } catch (_) {
        done(rawUrl);
      }
    };
    img.onerror = function () { done(rawUrl); };
    img.src = rawUrl;
  }

  function applyPickedPhotoDataUrl(targetKey, dataUrl) {
    if (!dataUrl) return;
    if (targetKey === "new_record") {
      draftNewRecordPhoto = dataUrl;
      var prev = document.getElementById("new-rec-photo-preview");
      var hint = document.getElementById("new-rec-photo-hint");
      if (prev) prev.innerHTML = '<img src="' + escapeHtml(dataUrl) + '" alt="预览" />';
      if (hint) hint.textContent = "已选择实拍照片 · 将自动设为拍立得封面";
      return;
    }
    var entryId = targetKey || appState.selectedEntryId;
    if (!entryId) return;
    var persisted = saveLocalPhoto(entryId, dataUrl);
    renderAll();
    if (persisted !== false) {
      showToast("已更新实拍封面照片");
    }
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
      showToast("已导出高清拍立得打卡海报 PNG");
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
  }

  function setView(viewKey) {
    appState.view = viewKey;
    closeMobileMenu();
    var isMap = viewKey === "map";
    document.body.classList.toggle("view-overlay", !isMap);

    document.querySelectorAll(".dock-item").forEach(function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-view") === viewKey);
    });
    ["gallery", "timeline", "plaza", "table"].forEach(function (v) {
      var el = document.getElementById("page-" + v);
      if (el) el.classList.toggle("active", v === viewKey);
    });

    document.getElementById("left-rail").style.display = isMap ? "flex" : "none";
    document.getElementById("map-tools").style.display = isMap ? "flex" : "none";
    document.getElementById("map-readout").style.display = isMap ? "inline-flex" : "none";
    syncRailVisibility();
    renderDetailCard();

    if (viewKey === "gallery") renderGallery();
    if (viewKey === "timeline") renderTimeline();
    if (viewKey === "plaza") renderPlaza();
    if (viewKey === "table") renderTable();
    if (isMap && map) {
      setTimeout(function () { map.resize(); renderMapMarkers(); }, 40);
    }
  }

  function selectLayer(layerId) {
    if (!layerId || layerId === appState.activeLayerId) return;
    appState.activeLayerId = layerId;
    appState.selectedEntryId = null;
    appState.detailOpen = false;
    appState.editDrawerOpen = false;
    postToHost({ type: "select_layer", layerId: layerId });
    renderAll();
    fitGlobeToPlaced(true);
  }

  function selectEntry(entryId, opts) {
    opts = opts || {};
    appState.selectedEntryId = entryId;
    appState.editDrawerOpen = false;
    if (opts.openDetail) appState.detailOpen = true;
    renderPlaceList();
    renderDetailCard();
    renderMapMarkers();
    var rec = getRecordById(entryId);
    if (opts.fly && rec && isPlaced(rec)) {
      flyToRecord(rec);
    }
    postToHost({ type: "select_entry", entryId: entryId });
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
    pushUndoSnapshot();
    var list = getActiveRecords();
    appState.recordsByLayer[appState.activeLayerId] = list.filter(function (r) {
      return r.entryId !== rec.entryId;
    });
    appState.selectedEntryId = null;
    appState.detailOpen = false;
    appState.editDrawerOpen = false;
    postToHost({ type: "delete_record", entryId: rec.entryId });
    renderAll();
    showToast("已移除「" + rec.title + "」（按 Ctrl+Z 可撤销）");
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
        : "点击地图任意位置创建新打卡点";
    }
  }

  function handlePlaceCoordinateAt(lat, lon) {
    var rec = getRecordById(appState.selectedEntryId);
    setPickLocationMode(false);
    if (rec) {
      pushUndoSnapshot();
      rec.lat = lat;
      rec.lon = lon;
      postToHost({ type: "place_coordinate", entryId: rec.entryId, lat: lat, lon: lon });
      renderAll();
      showToast("已将「" + rec.title + "」落点至 (" + lat.toFixed(3) + ", " + lon.toFixed(3) + ")");
    } else {
      openCheckinModal(lat, lon);
    }
  }

  function toggleSelectedStatus() {
    var rec = getRecordById(appState.selectedEntryId);
    if (!rec) return;
    pushUndoSnapshot();
    var st = statusMeta(rec);
    var nextStatus = st.key === "visited" ? "queued" : "visited";
    rec.status = nextStatus;
    postToHost({
      type: "update_record",
      entryId: rec.entryId,
      title: rec.title,
      material: rec.material || "",
      year: rec.year || null,
      status: nextStatus,
      note: getRawRecordNote(rec),
      lat: rec.lat,
      lon: rec.lon
    });
    renderAll();
    showToast(nextStatus === "visited" ? ("已打卡「" + rec.title + "」") : ("已移入想去清单「" + rec.title + "」"));
  }

  function saveDetailEditForm(ev) {
    ev.preventDefault();
    var rec = getRecordById(appState.selectedEntryId);
    if (!rec) return;
    pushUndoSnapshot();

    var title = document.getElementById("edit-title").value.trim() || rec.title;
    var material = normalizeMaterialKey(document.getElementById("edit-material").value, rec.material);
    var yearRaw = document.getElementById("edit-year").value.trim();
    var year = yearRaw ? parseInt(yearRaw, 10) : null;
    if (isNaN(year)) year = null;
    var status = document.getElementById("edit-status").value || "visited";
    var coordParsed = parseCoordInput(document.getElementById("edit-coord").value);
    var note = document.getElementById("edit-note").value.trim();

    rec.title = title;
    rec.material = material;
    rec.year = year;
    rec.status = status;
    if (coordParsed) {
      rec.lat = coordParsed.lat;
      rec.lon = coordParsed.lon;
    }
    rec.note = note;
    saveLocalNote(rec.entryId, note);

    appState.editDrawerOpen = false;
    postToHost({
      type: "update_record",
      entryId: rec.entryId,
      title: rec.title,
      material: rec.material,
      year: rec.year,
      status: rec.status,
      note: note,
      lat: rec.lat,
      lon: rec.lon
    });
    renderAll();
    showToast("已保存「" + rec.title + "」的打卡手记");
  }

  function openCheckinModal(prefillLat, prefillLon) {
    draftNewRecordPhoto = null;
    var prev = document.getElementById("new-rec-photo-preview");
    var hint = document.getElementById("new-rec-photo-hint");
    if (prev) prev.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path><circle cx="12" cy="13" r="4"></circle></svg>';
    if (hint) hint.textContent = "留空将自动匹配专属艺术封面";

    document.getElementById("new-rec-title").value = "";
    document.getElementById("new-rec-material").value = "";
    document.getElementById("new-rec-year").value = String(new Date().getFullYear());
    document.getElementById("new-rec-status").value = "visited";
    document.getElementById("new-rec-note").value = "";
    var coordInput = document.getElementById("new-rec-coord");
    if (typeof prefillLat === "number" && typeof prefillLon === "number") {
      coordInput.value = prefillLat.toFixed(5) + ", " + prefillLon.toFixed(5);
    } else {
      coordInput.value = "";
    }
    document.getElementById("modal-checkin").classList.add("open");
    setTimeout(function () { document.getElementById("new-rec-title").focus(); }, 60);
  }

  function submitCheckinModal(ev) {
    ev.preventDefault();
    var title = document.getElementById("new-rec-title").value.trim();
    if (!title) return;
    var material = normalizeMaterialKey(document.getElementById("new-rec-material").value, "");
    var yearRaw = document.getElementById("new-rec-year").value.trim();
    var year = yearRaw ? parseInt(yearRaw, 10) : new Date().getFullYear();
    if (isNaN(year)) year = new Date().getFullYear();
    var status = document.getElementById("new-rec-status").value || "visited";
    var coord = parseCoordInput(document.getElementById("new-rec-coord").value);
    var note = document.getElementById("new-rec-note").value.trim();

    pushUndoSnapshot();
    var entryId = generateUuidV4();
    var newRec = {
      entryId: entryId,
      layerId: appState.activeLayerId,
      title: title,
      material: material,
      year: year,
      status: status,
      lat: coord ? coord.lat : null,
      lon: coord ? coord.lon : null,
      note: note
    };
    if (note) saveLocalNote(entryId, note);
    if (draftNewRecordPhoto) saveLocalPhoto(entryId, draftNewRecordPhoto);
    draftNewRecordPhoto = null;

    if (!appState.recordsByLayer[appState.activeLayerId]) {
      appState.recordsByLayer[appState.activeLayerId] = [];
    }
    appState.recordsByLayer[appState.activeLayerId].unshift(newRec);
    appState.selectedEntryId = entryId;
    appState.detailOpen = true;

    document.getElementById("modal-checkin").classList.remove("open");
    postToHost({
      type: "create_record",
      entryId: entryId,
      title: title,
      material: material,
      year: year,
      status: status,
      lat: coord ? coord.lat : null,
      lon: coord ? coord.lon : null,
      note: note
    });
    setView("map");
    renderAll();
    if (isPlaced(newRec)) flyToRecord(newRec);
    showToast("已记录「" + title + "」");
  }

  function openNewLayerModal() {
    document.getElementById("new-layer-name").value = "";
    renderTemplateGrid();
    document.getElementById("modal-layer").classList.add("open");
    setTimeout(function () { document.getElementById("new-layer-name").focus(); }, 60);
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
    var layerId = "custom:" + tplKey + "_" + Math.random().toString(16).slice(2, 10);
    var color = LAYER_COLORS[appState.layers.length % LAYER_COLORS.length];

    appState.layers.push({ layerId: layerId, displayName: displayName, color: color });
    appState.recordsByLayer[layerId] = [];
    appState.activeLayerId = layerId;
    appState.selectedEntryId = null;
    appState.detailOpen = false;

    document.getElementById("modal-layer").classList.remove("open");
    postToHost({
      type: "create_layer",
      layerId: layerId,
      displayName: displayName,
      templateKey: tplKey
    });
    renderAll();
    showToast("已创建爱好图层「" + displayName + "」");
  }

  function clonePlazaPack(packId) {
    var pack = null;
    for (var i = 0; i < activePlazaPacks.length; i++) {
      if (activePlazaPacks[i].id === packId) { pack = activePlazaPacks[i]; break; }
    }
    if (!pack) return;

    var templateKey = pack.templateKey || "blank";
    var layerId = "custom:" + templateKey + "_" + Math.random().toString(16).slice(2, 10);
    var color = LAYER_COLORS[appState.layers.length % LAYER_COLORS.length];
    var clonedRecords = (pack.pins || []).map(function (p) {
      var id = generateUuidV4();
      if (p.note) saveLocalNote(id, p.note);
      return {
        entryId: id,
        layerId: layerId,
        title: p.title,
        material: p.material,
        year: p.year,
        status: p.status,
        lat: p.lat,
        lon: p.lon,
        city: p.city,
        artKey: pack.artKey,
        note: p.note
      };
    });
    var hostPins = clonedRecords.map(function (rec) {
      return {
        entryId: rec.entryId,
        title: rec.title,
        material: rec.material,
        year: rec.year,
        status: rec.status,
        lat: rec.lat,
        lon: rec.lon,
        city: rec.city,
        note: rec.note
      };
    });

    appState.layers.push({ layerId: layerId, displayName: pack.title.slice(0, 14), color: color });
    appState.recordsByLayer[layerId] = clonedRecords;
    appState.activeLayerId = layerId;
    appState.selectedEntryId = clonedRecords[0] ? clonedRecords[0].entryId : null;
    appState.detailOpen = Boolean(clonedRecords[0]);

    postToHost({
      type: "clone_plaza_pack",
      layerId: layerId,
      displayName: pack.title.slice(0, 14),
      templateKey: templateKey,
      pins: hostPins
    });

    setView("map");
    renderAll();
    fitGlobeToPlaced(true);
    showToast("已将「" + pack.title + "」复刻为独立本地图层");
  }

  function batchMarkVisited() {
    var records = getActiveRecords();
    if (records.length === 0) return;
    pushUndoSnapshot();
    records.forEach(function (r) { r.status = "visited"; });
    postToHost({ type: "batch_status", status: "visited" });
    renderAll();
    showToast("已将当前图层 " + records.length + " 处地点标为已打卡");
  }

  function pushUndoSnapshot() {
    appState.undoStack.push(cloneDeep(appState.recordsByLayer[appState.activeLayerId] || []));
    if (appState.undoStack.length > 20) appState.undoStack.shift();
  }

  function triggerUndo() {
    if (isNativeHost && appState.nativeHydrated) {
      postToHost({ type: "undo" });
      showToast("已发送撤销指令");
      return;
    }
    if (appState.undoStack.length === 0) {
      showToast("暂无可撤销操作");
      return;
    }
    appState.recordsByLayer[appState.activeLayerId] = appState.undoStack.pop();
    renderAll();
    showToast("已撤销上一步操作");
  }

  function parseCoordInput(str) {
    if (!str) return null;
    var parts = str.replace(/[()]/g, "").split(/[,，\s]+/).filter(Boolean);
    if (parts.length < 2) return null;
    var lat = parseFloat(parts[0]);
    var lon = parseFloat(parts[1]);
    if (isNaN(lat) || isNaN(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
    return { lat: lat, lon: lon };
  }

  /* ========================================================================
     Native Host Hydration API (window.StarMapApp + legacy StarMapCanvas)
     ======================================================================== */
  function hydrateFromNative(payload) {
    var data = typeof payload === "string" ? JSON.parse(payload) : payload;
    if (!data) return;
    if (!appState.nativeHydrated) {
      appState.recordsByLayer = {};
      if (Array.isArray(data.layers)) {
        appState.layers = [];
      }
    }
    appState.nativeHydrated = true;

    if (data.runtimeLabel) appState.runtimeLabel = data.runtimeLabel;
    if (data.runtimeTooltip) appState.runtimeTooltip = data.runtimeTooltip;

    if (Array.isArray(data.layers) && data.layers.length > 0) {
      appState.layers = data.layers.map(function (l, idx) {
        return {
          layerId: l.layerId,
          displayName: l.displayName || l.layerId,
          color: l.color || LAYER_COLORS[idx % LAYER_COLORS.length],
          schemaVersion: l.schemaVersion || 1,
          accent: l.accent != null ? l.accent : null
        };
      });
      if (!data.activeLayerId) {
        var hasCurrentActive = appState.layers.some(function (l) {
          return l.layerId === appState.activeLayerId;
        });
        if (!hasCurrentActive) {
          appState.activeLayerId = appState.layers[0].layerId;
        }
      }
    }
    if (data.activeLayerId) {
      appState.activeLayerId = data.activeLayerId;
    }

    var notesDirty = false;

    function normalizeHydratedEntry(e, fallbackLayerId) {
      var enriched = STORY_ENRICHMENT[e.title] || {};
      var lid = e.layerId || fallbackLayerId || appState.activeLayerId;
      var hasRemoteNote = typeof e.note === "string" && e.note.length > 0;
      if (hasRemoteNote && e.entryId && localNotes[e.entryId] !== e.note) {
        localNotes[e.entryId] = e.note;
        notesDirty = true;
      }
      var rawNote = hasRemoteNote
        ? e.note
        : (e.entryId && Object.prototype.hasOwnProperty.call(localNotes, e.entryId) && localNotes[e.entryId] != null
            ? String(localNotes[e.entryId])
            : "");
      return {
        entryId: e.entryId,
        layerId: lid,
        title: e.title || "未命名地点",
        material: e.material || "",
        year: e.year != null ? e.year : null,
        status: e.status || "visited",
        lat: typeof e.lat === "number" ? e.lat : null,
        lon: typeof e.lon === "number" ? e.lon : null,
        city: e.city || enriched.city || "",
        artKey: e.artKey || enriched.artKey || null,
        note: rawNote
      };
    }

    if (data.recordsByLayer && typeof data.recordsByLayer === "object" && !Array.isArray(data.recordsByLayer)) {
      Object.keys(data.recordsByLayer).forEach(function (lid) {
        var bucket = data.recordsByLayer[lid];
        if (Array.isArray(bucket)) {
          appState.recordsByLayer[lid] = bucket.map(function (e) {
            return normalizeHydratedEntry(e, lid);
          });
        }
      });
    }

    if (Array.isArray(data.entries)) {
      var grouped = {};
      data.entries.forEach(function (e) {
        var rec = normalizeHydratedEntry(e, appState.activeLayerId);
        if (!grouped[rec.layerId]) grouped[rec.layerId] = [];
        grouped[rec.layerId].push(rec);
      });
      Object.keys(grouped).forEach(function (lid) {
        appState.recordsByLayer[lid] = grouped[lid];
      });
      if (!Object.prototype.hasOwnProperty.call(grouped, appState.activeLayerId)) {
        appState.recordsByLayer[appState.activeLayerId] = [];
      }
    }

    if (Array.isArray(data.deletedEntryIds) && data.deletedEntryIds.length > 0) {
      var deletedMap = {};
      data.deletedEntryIds.forEach(function (id) {
        if (id) deletedMap[String(id)] = true;
      });
      Object.keys(appState.recordsByLayer).forEach(function (lid) {
        var list = appState.recordsByLayer[lid];
        if (Array.isArray(list)) {
          appState.recordsByLayer[lid] = list.filter(function (rec) {
            return !(rec && rec.entryId && deletedMap[rec.entryId]);
          });
        }
      });
      Object.keys(deletedMap).forEach(function (id) {
        if (Object.prototype.hasOwnProperty.call(localNotes, id)) {
          delete localNotes[id];
          notesDirty = true;
        }
        if (Object.prototype.hasOwnProperty.call(localPhotos, id)) {
          sessionPhotoOverrides[id] = true;
          delete localPhotos[id];
          persistPhotoRecord(id, null);
        }
      });
      if (appState.selectedEntryId && deletedMap[appState.selectedEntryId]) {
        appState.selectedEntryId = null;
        appState.detailOpen = false;
        appState.editDrawerOpen = false;
      }
    }

    if (notesDirty) saveJsonStorage(STORAGE_NOTES_KEY, localNotes);

    if (data.selectedEntryId !== undefined) {
      appState.selectedEntryId = data.selectedEntryId;
    }
    if (typeof data.pickLocationMode === "boolean") {
      setPickLocationMode(data.pickLocationMode);
    }
    if (data.projection && data.projection !== appState.projection) {
      applyProjection(data.projection);
    }
    if (data.toast) {
      showToast(data.toast);
    }
    renderAll();
    if (!appState.hasAutoFitted && appState.mapReady) {
      appState.hasAutoFitted = true;
      fitGlobeToPlaced(false);
    }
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
     Event Binding & Initialization
     ======================================================================== */
  function bindEvents() {
    document.getElementById("btn-brand-home").addEventListener("click", function () {
      setView("map");
      appState.detailOpen = false;
      renderDetailCard();
      fitGlobeToPlaced(true);
    });

    document.getElementById("search-input").addEventListener("input", function (ev) {
      var nextSearch = ev.target.value || "";
      if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(function () {
        searchDebounceTimer = null;
        appState.search = nextSearch;
        renderAll();
      }, 150);
    });

    document.getElementById("btn-toggle-rail").addEventListener("click", function () {
      appState.railOpen = !appState.railOpen;
      closeMobileMenu();
      syncRailVisibility();
    });

    document.getElementById("mobile-scrim").addEventListener("click", function () {
      appState.railOpen = false;
      syncRailVisibility();
    });

    document.getElementById("btn-mobile-map-menu").addEventListener("click", function (ev) {
      ev.stopPropagation();
      appState.mobileMenuOpen = !appState.mobileMenuOpen;
      document.getElementById("mobile-map-popover").classList.toggle("open", appState.mobileMenuOpen);
    });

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

    document.getElementById("btn-proj-3d").addEventListener("click", function () { applyProjection("globe3d"); });
    document.getElementById("btn-proj-2d").addEventListener("click", function () { applyProjection("planar2d"); });

    ["satellite", "dark", "light", "offline"].forEach(function (k) {
      document.getElementById("btn-base-" + k).addEventListener("click", function () { applyBasemap(k); });
    });

    document.getElementById("btn-theme-toggle").addEventListener("click", function () {
      applyTheme(appState.theme === "dark" ? "light" : "dark", true);
      showToast(appState.theme === "light" ? "已切换至「通透白编辑指南」主题" : "已切换至「暗夜星图空间玻璃」主题");
    });

    document.querySelectorAll(".filter-pill").forEach(function (btn) {
      btn.addEventListener("click", function () {
        appState.filter = btn.getAttribute("data-filter");
        document.querySelectorAll(".filter-pill").forEach(function (b) {
          b.classList.toggle("active", b === btn);
        });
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

    document.getElementById("btn-new-rec-pick-photo").addEventListener("click", function () {
      triggerPhotoPicker("new_record");
    });

    document.getElementById("photo-file-input").addEventListener("change", function (ev) {
      var file = ev.target.files && ev.target.files[0];
      if (file) handleSelectedPhotoFile(file);
    });

    document.querySelectorAll(".dock-item").forEach(function (btn) {
      btn.addEventListener("click", function () { setView(btn.getAttribute("data-view")); });
    });
    document.getElementById("btn-dock-checkin").addEventListener("click", function () { openCheckinModal(); });
    document.getElementById("btn-gallery-new").addEventListener("click", function () { openCheckinModal(); });
    document.getElementById("btn-table-new").addEventListener("click", function () { openCheckinModal(); });
    document.getElementById("btn-table-batch").addEventListener("click", batchMarkVisited);
    document.getElementById("btn-timeline-map").addEventListener("click", function () { setView("map"); });

    document.getElementById("btn-use-map-center").addEventListener("click", function () {
      if (!map) return;
      var c = map.getCenter();
      document.getElementById("new-rec-coord").value = c.lat.toFixed(5) + ", " + c.lng.toFixed(5);
    });

    document.getElementById("form-checkin").addEventListener("submit", submitCheckinModal);
    document.getElementById("form-layer").addEventListener("submit", submitNewLayerModal);

    document.querySelectorAll("[data-close-modal]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var id = btn.getAttribute("data-close-modal");
        var modal = document.getElementById(id);
        if (modal) modal.classList.remove("open");
      });
    });

    document.querySelectorAll(".modal-backdrop").forEach(function (backdrop) {
      backdrop.addEventListener("click", function (ev) {
        if (ev.target === backdrop) backdrop.classList.remove("open");
      });
    });

    window.addEventListener("resize", function () {
      syncRailVisibility();
      if (map) {
        map.resize();
        renderMapMarkers();
      }
    });

    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape") {
        setPickLocationMode(false);
        closeMobileMenu();
        document.querySelectorAll(".modal-backdrop.open").forEach(function (m) { m.classList.remove("open"); });
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "z" && document.activeElement.tagName !== "INPUT" && document.activeElement.tagName !== "TEXTAREA") {
        ev.preventDefault();
        triggerUndo();
      }
    });
  }

  function exportLocalSyncSnapshot() {
    var layers = (appState.layers || []).map(function (l) {
      return {
        layerId: l.layerId,
        displayName: l.displayName,
        schemaVersion: l.schemaVersion || 1,
        accent: l.accent || null
      };
    });
    var entries = [];
    Object.keys(appState.recordsByLayer || {}).forEach(function (lid) {
      var list = appState.recordsByLayer[lid] || [];
      list.forEach(function (rec) {
        entries.push({
          entryId: rec.entryId,
          layerId: rec.layerId || lid,
          title: rec.title,
          material: rec.material || "",
          year: rec.year || null,
          status: rec.status || "visited",
          lat: rec.lat != null ? rec.lat : null,
          lon: rec.lon != null ? rec.lon : null,
          city: rec.city || "",
          note: getRawRecordNote(rec)
        });
      });
    });
    return {
      activeLayerId: appState.activeLayerId,
      layers: layers,
      entries: entries
    };
  }

  window.StarMapApp = {
    hydrateState: hydrateFromNative,
    exportSyncSnapshot: exportLocalSyncSnapshot,
    setPlazaPacks: setPlazaPacks,
    getPlazaPacks: getPlazaPacks,
    clonePlazaPack: clonePlazaPack,
    getLocalPhoto: function (entryId) { return entryId ? (localPhotos[entryId] || null) : null; },
    listLocalPhotos: function () { return Object.assign({}, localPhotos); },
    getSelectedEntryId: function () { return appState.selectedEntryId || null; },
    setView: setView,
    setTheme: function (t) { applyTheme(t, true); },
    setBasemap: applyBasemap,
    setProjection: applyProjection,
    setSatelliteLabels: function (enabled) { appState.showSatLabels = Boolean(enabled); syncMapControlsUi(); rebuildMapStylePreserveCamera(); },
    selectEntry: function (id, openDetail) { selectEntry(id, { openDetail: openDetail !== false, fly: true }); },
    openPoster: function (id) { openPosterModal(getRecordById(id || appState.selectedEntryId)); },
    setPhotoDataUrl: function (targetKey, dataUrl) { applyPickedPhotoDataUrl(targetKey, dataUrl); },
    openCheckinModal: openCheckinModal,
    openNewLayerModal: openNewLayerModal,
    setPickLocationMode: setPickLocationMode,
    fitAll: function () { fitGlobeToPlaced(true); },
    showToast: showToast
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
    if (appState.theme === "light") appState.basemap = "light";
    syncMapControlsUi();
    bindEvents();
    renderAll();
    initMap();
    hydratePhotosFromIndexedDb();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();

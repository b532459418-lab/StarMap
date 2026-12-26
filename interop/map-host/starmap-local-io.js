/* StarMap Local IO & EXIF Engine (MIT Core · 100% Offline · Zero External Dependencies)
 * - Pure-JS JPEG APP1 EXIF GPS & Capture Date reader (0 bytes uploaded)
 * - RFC-4180 CSV & RFC-7946 GeoJSON Importer + Exporter
 * - Portable Local Workspace Backup (.starmap.json) serializer & parser
 */
(function (root) {
  "use strict";

  function readAscii(view, offset, length) {
    var out = "";
    var max = Math.min(view.byteLength, offset + length);
    for (var i = offset; i < max; i++) {
      var code = view.getUint8(i);
      if (code === 0) break;
      out += String.fromCharCode(code);
    }
    return out.trim();
  }

  function readRational(view, offset, littleEndian) {
    if (offset < 0 || offset + 8 > view.byteLength) return NaN;
    var num = view.getUint32(offset, littleEndian);
    var den = view.getUint32(offset + 4, littleEndian);
    return den ? num / den : NaN;
  }

  function dmsToDecimal(d, m, s, ref) {
    if (!Number.isFinite(d) || !Number.isFinite(m) || !Number.isFinite(s)) return null;
    var val = Math.abs(d) + Math.abs(m) / 60 + Math.abs(s) / 3600;
    if (ref === "S" || ref === "W") val = -val;
    return Number(val.toFixed(6));
  }

  function parseIfd(view, tiffStart, ifdOffset, littleEndian) {
    var entries = Object.create(null);
    var pos = tiffStart + ifdOffset;
    if (pos < 0 || pos + 2 > view.byteLength) return entries;
    var count = view.getUint16(pos, littleEndian);
    pos += 2;
    for (var i = 0; i < count; i++) {
      var entryOffset = pos + i * 12;
      if (entryOffset + 12 > view.byteLength) break;
      var tag = view.getUint16(entryOffset, littleEndian);
      var type = view.getUint16(entryOffset + 2, littleEndian);
      var numValues = view.getUint32(entryOffset + 4, littleEndian);
      var valFieldOffset = entryOffset + 8;
      var typeSize = type === 1 || type === 2 || type === 7 ? 1
        : type === 3 ? 2
        : type === 4 || type === 9 ? 4
        : type === 5 || type === 10 ? 8
        : 0;
      var byteCount = typeSize * numValues;
      var dataOffset = byteCount <= 4
        ? valFieldOffset
        : tiffStart + view.getUint32(valFieldOffset, littleEndian);
      if (dataOffset < 0 || dataOffset + byteCount > view.byteLength) continue;

      if (type === 2) {
        entries[tag] = readAscii(view, dataOffset, numValues);
      } else if (type === 1 && numValues === 1) {
        entries[tag] = view.getUint8(dataOffset);
      } else if (type === 3 && numValues === 1) {
        entries[tag] = view.getUint16(dataOffset, littleEndian);
      } else if (type === 4 && numValues === 1) {
        entries[tag] = view.getUint32(dataOffset, littleEndian);
      } else if (type === 5) {
        if (numValues === 1) {
          entries[tag] = readRational(view, dataOffset, littleEndian);
        } else {
          var arr = [];
          for (var j = 0; j < Math.min(numValues, 6); j++) {
            arr.push(readRational(view, dataOffset + j * 8, littleEndian));
          }
          entries[tag] = arr;
        }
      }
    }
    return entries;
  }

  function parseExifDate(raw) {
    if (!raw || typeof raw !== "string") return { capturedDate: null, year: null };
    var m = raw.match(/^(\d{4})[:\-](\d{2})[:\-](\d{2})/);
    if (!m) return { capturedDate: null, year: null };
    var y = Number(m[1]);
    if (!Number.isFinite(y) || y < 1900 || y > 2100) return { capturedDate: null, year: null };
    return { capturedDate: m[1] + "-" + m[2] + "-" + m[3], year: y };
  }

  function parseExifFromJpeg(buffer) {
    var empty = {
      ok: true,
      hasExif: false,
      hasGps: false,
      lat: null,
      lon: null,
      altitude: null,
      capturedAt: null,
      capturedDate: null,
      year: null,
      camera: ""
    };
    if (!buffer || buffer.byteLength < 12) return empty;
    var view = buffer instanceof DataView ? buffer : new DataView(buffer);
    if (view.getUint16(0, false) !== 0xFFD8) return empty; // Not JPEG SOI

    var offset = 2;
    while (offset + 4 <= view.byteLength) {
      if (view.getUint8(offset) !== 0xFF) break;
      var marker = view.getUint8(offset + 1);
      offset += 2;
      if (marker === 0xDA || marker === 0xD9) break; // SOS / EOI
      if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD8)) continue;
      if (offset + 2 > view.byteLength) break;
      var segLength = view.getUint16(offset, false);
      if (segLength < 2 || offset + segLength > view.byteLength) break;

      if (marker === 0xE1 && segLength >= 16) {
        var header = readAscii(view, offset + 2, 6);
        if (header === "Exif") {
          var tiffStart = offset + 8;
          if (tiffStart + 8 > view.byteLength) break;
          var endianMark = view.getUint16(tiffStart, false);
          var littleEndian = endianMark === 0x4949;
          if (!littleEndian && endianMark !== 0x4D4D) break;
          if (view.getUint16(tiffStart + 2, littleEndian) !== 0x002A) break;
          var firstIfd = view.getUint32(tiffStart + 4, littleEndian);
          var ifd0 = parseIfd(view, tiffStart, firstIfd, littleEndian);

          var exifSub = typeof ifd0[0x8769] === "number"
            ? parseIfd(view, tiffStart, ifd0[0x8769], littleEndian)
            : Object.create(null);
          var gpsSub = typeof ifd0[0x8825] === "number"
            ? parseIfd(view, tiffStart, ifd0[0x8825], littleEndian)
            : Object.create(null);

          var lat = null;
          var lon = null;
          if (Array.isArray(gpsSub[0x0002]) && gpsSub[0x0002].length >= 3 &&
              Array.isArray(gpsSub[0x0004]) && gpsSub[0x0004].length >= 3) {
            lat = dmsToDecimal(gpsSub[0x0002][0], gpsSub[0x0002][1], gpsSub[0x0002][2], gpsSub[0x0001] || "N");
            lon = dmsToDecimal(gpsSub[0x0004][0], gpsSub[0x0004][1], gpsSub[0x0004][2], gpsSub[0x0003] || "E");
            if (lat !== null && (lat < -90 || lat > 90)) lat = null;
            if (lon !== null && (lon < -180 || lon > 180)) lon = null;
          }
          var altitude = null;
          if (typeof gpsSub[0x0006] === "number" && Number.isFinite(gpsSub[0x0006])) {
            altitude = Number((gpsSub[0x0005] === 1 ? -gpsSub[0x0006] : gpsSub[0x0006]).toFixed(1));
          }
          var capturedAt = exifSub[0x9003] || exifSub[0x9004] || ifd0[0x0132] || null;
          var parsedDate = parseExifDate(capturedAt);
          var cameraParts = [ifd0[0x010F], ifd0[0x0110]].filter(Boolean);
          var camera = cameraParts.join(" ").trim();

          return {
            ok: true,
            hasExif: true,
            hasGps: lat !== null && lon !== null,
            lat: lat,
            lon: lon,
            altitude: altitude,
            capturedAt: capturedAt,
            capturedDate: parsedDate.capturedDate,
            year: parsedDate.year,
            camera: camera
          };
        }
      }
      offset += segLength;
    }
    return empty;
  }

  /* ========================================================================
     RFC-4180 CSV & RFC-7946 GeoJSON Parsing
     ======================================================================== */
  function parseCsvRows(text) {
    var src = String(text || "").replace(/^\uFEFF/, "");
    var rows = [];
    var row = [];
    var cell = "";
    var inQuotes = false;
    for (var i = 0; i < src.length; i++) {
      var ch = src[i];
      if (inQuotes) {
        if (ch === '"') {
          if (src[i + 1] === '"') {
            cell += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          cell += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(cell);
        cell = "";
      } else if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && src[i + 1] === "\n") i++;
        row.push(cell);
        if (row.some(function (c) { return c.trim() !== ""; })) rows.push(row);
        row = [];
        cell = "";
      } else {
        cell += ch;
      }
    }
    row.push(cell);
    if (row.some(function (c) { return c.trim() !== ""; })) rows.push(row);
    return rows;
  }

  function normalizeStatus(raw) {
    var s = String(raw || "").trim().toLowerCase();
    if (!s) return "visited";
    if (s === "revisit" || s === "重点关注" || s === "priority") return "revisit";
    if (s === "queued" || s === "wishlist" || s === "待跟进" || s === "pending") return "queued";
    if (s === "draft" || s === "草稿") return "draft";
    if (s === "reviewed" || s === "已核验") return "reviewed";
    return "visited";
  }

  function parseNumberInRange(raw, min, max) {
    if (raw === null || raw === undefined || String(raw).trim() === "") return null;
    var n = Number(raw);
    if (!Number.isFinite(n) || n < min || n > max) return null;
    return n;
  }

  function geometryToPoint(geom) {
    if (!geom || typeof geom !== "object") return { lat: null, lon: null };
    if (geom.type === "Point" && Array.isArray(geom.coordinates) && geom.coordinates.length >= 2) {
      return {
        lon: parseNumberInRange(geom.coordinates[0], -180, 180),
        lat: parseNumberInRange(geom.coordinates[1], -90, 90)
      };
    }
    var pts = [];
    function walk(coords) {
      if (!Array.isArray(coords)) return;
      if (typeof coords[0] === "number" && typeof coords[1] === "number") {
        pts.push(coords);
      } else {
        for (var i = 0; i < coords.length; i++) walk(coords[i]);
      }
    }
    walk(geom.coordinates);
    if (!pts.length) return { lat: null, lon: null };
    var sumLon = 0, sumLat = 0;
    for (var j = 0; j < pts.length; j++) { sumLon += pts[j][0]; sumLat += pts[j][1]; }
    return {
      lon: parseNumberInRange(Number((sumLon / pts.length).toFixed(6)), -180, 180),
      lat: parseNumberInRange(Number((sumLat / pts.length).toFixed(6)), -90, 90)
    };
  }

  function extractRecordFromProps(props, lat, lon, fallbackTitle) {
    var p = props && typeof props === "object" ? props : {};
    var lowerMap = Object.create(null);
    Object.keys(p).forEach(function (k) { lowerMap[k.trim().toLowerCase()] = k; });
    function pick(keys) {
      for (var i = 0; i < keys.length; i++) {
        var orig = lowerMap[keys[i].toLowerCase()];
        if (orig !== undefined && p[orig] !== null && p[orig] !== undefined && String(p[orig]).trim() !== "") {
          return { key: orig, val: p[orig] };
        }
      }
      return null;
    }

    var used = Object.create(null);
    var titleHit = pick(["title", "name", "f_title", "名称", "地点名称", "标题", "place"]);
    if (titleHit) used[titleHit.key] = true;
    var matHit = pick(["material", "tag", "category", "f_material", "标签", "分类", "材质"]);
    if (matHit) used[matHit.key] = true;
    var yearHit = pick(["year", "f_year", "年份"]);
    if (yearHit) used[yearHit.key] = true;
    var statusHit = pick(["status", "f_status", "状态"]);
    if (statusHit) used[statusHit.key] = true;
    var cityHit = pick(["city", "f_city", "location", "城市", "地区"]);
    if (cityHit) used[cityHit.key] = true;
    var noteHit = pick(["note", "description", "desc", "f_note", "备注", "手记", "笔记"]);
    if (noteHit) used[noteHit.key] = true;
    var dateHit = pick(["date", "f_date", "visited_at", "visit_on", "observed_on", "日期"]);
    if (dateHit) used[dateHit.key] = true;

    if (lat === null || lon === null) {
      var latHit = pick(["lat", "latitude", "纬度"]);
      var lonHit = pick(["lon", "lng", "longitude", "经度"]);
      if (latHit && lonHit) {
        lat = parseNumberInRange(latHit.val, -90, 90);
        lon = parseNumberInRange(lonHit.val, -180, 180);
        used[latHit.key] = true;
        used[lonHit.key] = true;
      } else {
        var coordHit = pick(["coord", "coordinates", "坐标"]);
        if (coordHit) {
          used[coordHit.key] = true;
          var parts = String(coordHit.val).replace(/[()]/g, "").split(/[,，\s]+/).filter(Boolean);
          if (parts.length === 2) {
            lat = parseNumberInRange(parts[0], -90, 90);
            lon = parseNumberInRange(parts[1], -180, 180);
          }
        }
      }
    }

    var year = yearHit ? parseNumberInRange(yearHit.val, 1000, 2200) : null;
    if (year === null && dateHit) {
      var dm = String(dateHit.val).match(/^(\d{4})/);
      if (dm) year = Number(dm[1]);
    }

    var extraValues = Object.create(null);
    if (dateHit) extraValues.f_date = String(dateHit.val).trim();
    Object.keys(p).forEach(function (k) {
      if (!used[k] && p[k] !== null && p[k] !== undefined && String(p[k]).trim() !== "") {
        extraValues[k] = p[k];
      }
    });

    return {
      title: titleHit ? String(titleHit.val).trim() : (fallbackTitle || "未命名地点"),
      material: matHit ? String(matHit.val).trim() : "",
      year: year,
      status: normalizeStatus(statusHit ? statusHit.val : "visited"),
      city: cityHit ? String(cityHit.val).trim() : "",
      note: noteHit ? String(noteHit.val).trim() : "",
      lat: lat,
      lon: lon,
      date: dateHit ? String(dateHit.val).trim() : null,
      extraValues: extraValues
    };
  }

  function parseGeoJsonText(text) {
    var parsed;
    try {
      parsed = JSON.parse(String(text || ""));
    } catch (err) {
      return { ok: false, error: "JSON 格式解析失败：" + err.message, records: [] };
    }
    var features = [];
    if (parsed && parsed.type === "FeatureCollection" && Array.isArray(parsed.features)) {
      features = parsed.features;
    } else if (parsed && parsed.type === "Feature") {
      features = [parsed];
    } else if (parsed && Array.isArray(parsed.entries)) {
      // Allow importing StarMap local backup JSON directly
      var backup = parseWorkspaceBackupJson(text);
      return {
        ok: true,
        format: "starmap_backup",
        backupFormat: backup.ok ? backup.backupFormat : (parsed.format || "starmap-local-backup-v1"),
        layers: Array.isArray(parsed.layers) ? parsed.layers : [],
        entries: backup.ok ? backup.entries : parsed.entries,
        relations: backup.ok ? backup.relations : [],
        attachments: backup.ok ? backup.attachments : { photos: [], originals: [] },
        records: parsed.entries.map(function (e, idx) {
          var v = e.values || {};
          var pt = v.f_point || {};
          return {
            entryId: e.entryId || null,
            layerId: e.layerId || null,
            title: String(v.f_title || e.title || ("地点 " + (idx + 1))),
            material: String(v.f_material || e.material || ""),
            year: v.f_year ?? e.year ?? null,
            status: normalizeStatus(v.f_status || e.status),
            city: String(v.f_city || e.city || ""),
            note: String(v.f_note || e.note || ""),
            lat: parseNumberInRange(pt.lat ?? e.lat, -90, 90),
            lon: parseNumberInRange(pt.lon ?? e.lon, -180, 180),
            date: v.f_date || null,
            extraValues: Object.assign({}, v)
          };
        })
      };
    } else {
      return { ok: false, error: "未识别的 GeoJSON（需要 FeatureCollection 或 Feature）", records: [] };
    }

    var records = features.map(function (feat, idx) {
      var pt = geometryToPoint(feat && feat.geometry);
      return extractRecordFromProps(feat && feat.properties, pt.lat, pt.lon, "GeoJSON 地点 #" + (idx + 1));
    });
    return { ok: true, format: "geojson", records: records };
  }

  /* ========================================================================
     CSV Column Type Inference, Explicit Disposition Planning & Validation
     ======================================================================== */
  var RESERVED_FIELD_KEYS = new Set(
    ["prototype", "__proto__", "constructor"].concat(Object.getOwnPropertyNames(Object.prototype))
  );
  var BUILTIN_CSV_ALIASES = [
    { target: "f_title", type: "text", label: "地点名称", isBuiltin: true, aliases: ["title", "name", "f_title", "名称", "地点名称", "标题", "place"] },
    { target: "__geo_lat", type: "number", label: "空间坐标 · 纬度", isGeo: true, aliases: ["lat", "latitude", "纬度"] },
    { target: "__geo_lon", type: "number", label: "空间坐标 · 经度", isGeo: true, aliases: ["lon", "lng", "longitude", "经度"] },
    { target: "__geo_coord", type: "text", label: "空间坐标 · 经纬度", isGeo: true, aliases: ["coord", "coordinates", "坐标"] },
    { target: "f_material", type: "text", label: "分类 / 标签", isBuiltin: true, aliases: ["material", "tag", "category", "f_material", "标签", "分类", "材质"] },
    { target: "f_year", type: "number", label: "年份", isBuiltin: true, aliases: ["year", "f_year", "年份"] },
    { target: "f_status", type: "text", label: "状态", isBuiltin: true, aliases: ["status", "f_status", "状态"] },
    { target: "f_city", type: "text", label: "城市", isBuiltin: true, aliases: ["city", "f_city", "location", "城市", "地区"] },
    { target: "f_note", type: "text", label: "笔记 / 备注", isBuiltin: true, aliases: ["note", "description", "desc", "f_note", "备注", "手记", "笔记"] },
    { target: "f_date", type: "date", label: "日期", isBuiltin: true, aliases: ["date", "f_date", "visited_at", "visit_on", "observed_on", "日期"] }
  ];
  var TEXT_COMPATIBLE_TARGETS = new Set([
    "text", "rich_text", "city", "address", "country_region",
    "select", "single_select", "multi_select", "tags", "heading_viewpoint", "phone", "status_workflow"
  ]);
  var NUMBER_COMPATIBLE_TARGETS = new Set(["number", "currency", "percent", "rating", "elevation"]);
  var NON_MAPPABLE_SCALAR_TARGETS = new Set([
    "point", "polyline_track", "polygon_area", "relation", "bidirectional_relation",
    "lookup", "rollup", "formula", "attachment", "public_place_binding",
    "repeatable_record", "action_button", "created_updated_meta"
  ]);
  var CREATABLE_CSV_FIELD_TYPES = new Set(["text", "number", "integer", "date", "boolean", "url", "email"]);

  function getFieldLabelText(f) {
    if (!f) return "";
    if (typeof f.label === "string") return f.label;
    if (f.label && typeof f.label === "object") {
      return f.label["zh-Hans"] || f.label.en || Object.values(f.label)[0] || f.key || "";
    }
    return f.key || "";
  }

  function formatFieldTypeZh(type) {
    var map = {
      text: "文本", rich_text: "富文本", number: "数字", integer: "整数",
      date: "日期", boolean: "是非", url: "网址", email: "邮箱",
      select: "单选", single_select: "单选", multi_select: "多选", tags: "标签",
      city: "城市", address: "地址", country_region: "国家/地区",
      currency: "金额", percent: "百分比", rating: "评分", elevation: "海拔"
    };
    return map[type] || String(type || "text");
  }

  function parseCoordPairString(raw) {
    var parts = String(raw || "").replace(/[()]/g, "").split(/[,，\s]+/).filter(Boolean);
    if (parts.length !== 2) return null;
    var lat = parseNumberInRange(parts[0], -90, 90);
    var lon = parseNumberInRange(parts[1], -180, 180);
    if (lat === null || lon === null) return null;
    return { lat: lat, lon: lon };
  }

  function inferColumnSamplesAndType(rows, colIdx) {
    var samples = [];
    var nonEmpty = [];
    var limit = Math.min(rows.length, 501);
    for (var i = 1; i < limit; i++) {
      var val = rows[i] && rows[i][colIdx] !== undefined ? String(rows[i][colIdx]).trim() : "";
      if (!val) continue;
      nonEmpty.push(val);
      if (samples.length < 4 && samples.indexOf(val) < 0) samples.push(val);
    }
    if (!nonEmpty.length) {
      return { inferredType: "text", samples: [], nonEmptyCount: 0 };
    }
    var allBool = nonEmpty.every(function (v) { return /^(true|false|是|否)$/i.test(v); });
    if (allBool) return { inferredType: "boolean", samples: samples, nonEmptyCount: nonEmpty.length };
    var allDate = nonEmpty.every(function (v) { return /^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2})?)?$/.test(v); });
    if (allDate) return { inferredType: "date", samples: samples, nonEmptyCount: nonEmpty.length };
    var allInt = nonEmpty.every(function (v) { return /^-?\d+$/.test(v) && Number.isSafeInteger(Number(v)); });
    if (allInt) return { inferredType: "integer", samples: samples, nonEmptyCount: nonEmpty.length };
    var allNum = nonEmpty.every(function (v) { return Number.isFinite(Number(v)); });
    if (allNum) return { inferredType: "number", samples: samples, nonEmptyCount: nonEmpty.length };
    var allUrl = nonEmpty.every(function (v) { return /^https?:\/\/\S+$/i.test(v); });
    if (allUrl) return { inferredType: "url", samples: samples, nonEmptyCount: nonEmpty.length };
    var allEmail = nonEmpty.every(function (v) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v); });
    if (allEmail) return { inferredType: "email", samples: samples, nonEmptyCount: nonEmpty.length };
    return { inferredType: "text", samples: samples, nonEmptyCount: nonEmpty.length };
  }

  function checkAllValuesCompatibleWithType(nonEmptyValues, targetType, targetKey) {
    if (targetKey === "__geo_lat") {
      return nonEmptyValues.every(function (v) { return parseNumberInRange(v, -90, 90) !== null; });
    }
    if (targetKey === "__geo_lon") {
      return nonEmptyValues.every(function (v) { return parseNumberInRange(v, -180, 180) !== null; });
    }
    if (targetKey === "__geo_coord") {
      return nonEmptyValues.every(function (v) { return parseCoordPairString(v) !== null; });
    }
    if (!targetType || NON_MAPPABLE_SCALAR_TARGETS.has(targetType)) return false;
    if (TEXT_COMPATIBLE_TARGETS.has(targetType)) return true;
    if (!nonEmptyValues.length) return true;
    if (targetType === "integer") {
      return nonEmptyValues.every(function (v) { return /^-?\d+$/.test(v) && Number.isSafeInteger(Number(v)); });
    }
    if (NUMBER_COMPATIBLE_TARGETS.has(targetType)) {
      return nonEmptyValues.every(function (v) { return Number.isFinite(Number(v)); });
    }
    if (targetType === "date" || targetType === "date_range") {
      return nonEmptyValues.every(function (v) { return /^\d{4}[:\-]\d{2}[:\-]\d{2}/.test(v); });
    }
    if (targetType === "boolean") {
      return nonEmptyValues.every(function (v) { return /^(true|false|是|否|1|0)$/i.test(v); });
    }
    if (targetType === "url") {
      return nonEmptyValues.every(function (v) { return /^https?:\/\/\S+$/i.test(v); });
    }
    if (targetType === "email") {
      return nonEmptyValues.every(function (v) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v); });
    }
    return false;
  }

  function coerceCsvScalarValue(rawVal, fieldType) {
    var trimmed = String(rawVal == null ? "" : rawVal).trim();
    if (!trimmed) return null;
    if (fieldType === "integer") {
      var iv = Number(trimmed);
      return Number.isSafeInteger(iv) ? iv : null;
    }
    if (NUMBER_COMPATIBLE_TARGETS.has(fieldType)) {
      var nv = Number(trimmed);
      return Number.isFinite(nv) ? nv : null;
    }
    if (fieldType === "boolean") {
      if (/^(true|是|1)$/i.test(trimmed)) return true;
      if (/^(false|否|0)$/i.test(trimmed)) return false;
      return null;
    }
    return trimmed;
  }

  function deriveSafeFieldKey(header, usedKeys) {
    var raw = String(header || "").trim();
    var base = "";
    if (/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(raw) && !RESERVED_FIELD_KEYS.has(raw) && raw.indexOf("f_") !== 0 && raw.indexOf("__") !== 0) {
      base = raw;
    } else {
      var cleaned = raw.replace(/\s+/g, "_").replace(/[^\w\u4e00-\u9fff-]/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");
      if (!cleaned || RESERVED_FIELD_KEYS.has(cleaned) || cleaned.indexOf("f_") === 0 || cleaned.indexOf("__") === 0) {
        cleaned = "col_" + (cleaned || "field");
      }
      base = cleaned.slice(0, 64);
    }
    if (!usedKeys || !usedKeys.has(base)) return base;
    var suffix = 2;
    while (usedKeys.has(base + "_" + suffix)) suffix++;
    return base + "_" + suffix;
  }

  function listLayerMappableTargets(targetLayer) {
    var targets = [];
    var seen = new Set();
    var layerFields = targetLayer && Array.isArray(targetLayer.fields) ? targetLayer.fields : [];
    for (var i = 0; i < layerFields.length; i++) {
      var f = layerFields[i];
      if (!f || !f.key || f.hidden || f.key === "f_art_key") continue;
      if (f.key === "f_point" || NON_MAPPABLE_SCALAR_TARGETS.has(f.type)) continue;
      if (seen.has(f.key)) continue;
      seen.add(f.key);
      targets.push({
        key: f.key,
        label: getFieldLabelText(f),
        type: f.type || "text",
        isBuiltin: f.key.indexOf("f_") === 0,
        isGeo: false
      });
    }
    // Always keep standard builtin & geo slots available as mappable targets for legacy compatibility
    for (var j = 0; j < BUILTIN_CSV_ALIASES.length; j++) {
      var b = BUILTIN_CSV_ALIASES[j];
      if (seen.has(b.target)) continue;
      seen.add(b.target);
      targets.push({
        key: b.target,
        label: b.label,
        type: b.type,
        isBuiltin: Boolean(b.isBuiltin),
        isGeo: Boolean(b.isGeo)
      });
    }
    return targets;
  }

  function describeColumnDisposition(entry, targetsByKey) {
    if (!entry) return "";
    if (entry.mode === "ignore") {
      return "明确忽略（该列值将被丢弃，不会写入记录或字段结构）";
    }
    if (entry.mode === "preserve_raw") {
      return "保留原文（不新增结构字段，原始列名与文本随记录保存并可检索找回）";
    }
    if (entry.mode === "map") {
      var target = targetsByKey && targetsByKey.get(entry.targetFieldKey);
      if (!target) return "待选择同类型已有字段（未完成映射，暂不可确认）";
      return "映射至同类型已有字段「" + target.label + "」(" + target.key + " · " + formatFieldTypeZh(target.type) + ")";
    }
    if (entry.mode === "create") {
      var key = entry.newFieldKey || entry.column;
      var lbl = entry.newFieldLabel || entry.column;
      var typ = entry.newFieldType || entry.inferredType || "text";
      return "新建「" + formatFieldTypeZh(typ) + "」字段「" + lbl + "」(" + key + ")，与记录一起保存";
    }
    return "未处理列（必须选择新建字段、映射已有字段、保留原文或明确忽略，不会静默舍弃）";
  }

  function buildDefaultCsvColumnPlan(headers, rows, targetLayer) {
    var allTargets = listLayerMappableTargets(targetLayer);
    var targetsByKey = new Map();
    for (var t = 0; t < allTargets.length; t++) targetsByKey.set(allTargets[t].key, allTargets[t]);
    var layerFields = targetLayer && Array.isArray(targetLayer.fields) ? targetLayer.fields : [];
    var existingKeySet = new Set(layerFields.map(function (f) { return f.key; }));
    ["f_title", "f_material", "f_year", "f_status", "f_note", "f_city", "f_art_key", "f_point", "f_date"].forEach(function (k) {
      existingKeySet.add(k);
    });
    var claimedTargets = new Set();
    var claimedNewKeys = new Set(existingKeySet);
    var plan = [];

    for (var c = 0; c < headers.length; c++) {
      var col = String(headers[c] || "").trim();
      if (!col) continue;
      var nonEmptyValues = [];
      for (var r = 1; r < rows.length; r++) {
        var cell = rows[r] && rows[r][c] !== undefined ? String(rows[r][c]).trim() : "";
        if (cell) nonEmptyValues.push(cell);
      }
      var info = inferColumnSamplesAndType(rows, c);
      var compatibleTargets = allTargets.filter(function (tgt) {
        return checkAllValuesCompatibleWithType(nonEmptyValues, tgt.type, tgt.key);
      });
      var compatKeySet = new Set(compatibleTargets.map(function (tgt) { return tgt.key; }));
      var colLower = col.toLowerCase();

      // 1. Check exact / alias match to builtin or geo target
      var matchedTarget = null;
      for (var b = 0; b < BUILTIN_CSV_ALIASES.length; b++) {
        var aliasSpec = BUILTIN_CSV_ALIASES[b];
        var hitAlias = aliasSpec.aliases.some(function (a) { return a.toLowerCase() === colLower; });
        if (hitAlias && compatKeySet.has(aliasSpec.target) && !claimedTargets.has(aliasSpec.target)) {
          // If the layer has an explicit field matching this exact column name (e.g. observed_on), prefer that exact field
          var exactField = layerFields.find(function (f) {
            return f && !f.hidden && (f.key.toLowerCase() === colLower || getFieldLabelText(f).trim().toLowerCase() === colLower);
          });
          if (exactField && compatKeySet.has(exactField.key) && !claimedTargets.has(exactField.key)) {
            matchedTarget = targetsByKey.get(exactField.key);
          } else {
            matchedTarget = targetsByKey.get(aliasSpec.target);
          }
          break;
        }
      }

      // 2. Check existing custom field on target layer by exact key or label
      if (!matchedTarget) {
        for (var fIdx = 0; fIdx < layerFields.length; fIdx++) {
          var lf = layerFields[fIdx];
          if (!lf || lf.hidden) continue;
          var lblLower = getFieldLabelText(lf).trim().toLowerCase();
          if ((lf.key.toLowerCase() === colLower || lblLower === colLower) &&
              compatKeySet.has(lf.key) && !claimedTargets.has(lf.key)) {
            matchedTarget = targetsByKey.get(lf.key);
            break;
          }
        }
      }

      var newKey = deriveSafeFieldKey(col, claimedNewKeys);
      var item;
      if (matchedTarget) {
        claimedTargets.add(matchedTarget.key);
        item = {
          column: col,
          inferredType: info.inferredType,
          samples: info.samples,
          nonEmptyCount: info.nonEmptyCount,
          mode: "map",
          targetFieldKey: matchedTarget.key,
          newFieldKey: newKey,
          newFieldLabel: col,
          newFieldType: CREATABLE_CSV_FIELD_TYPES.has(info.inferredType) ? info.inferredType : "text",
          compatibleTargets: compatibleTargets
        };
      } else {
        claimedNewKeys.add(newKey);
        item = {
          column: col,
          inferredType: info.inferredType,
          samples: info.samples,
          nonEmptyCount: info.nonEmptyCount,
          mode: "create",
          targetFieldKey: "",
          newFieldKey: newKey,
          newFieldLabel: col,
          newFieldType: CREATABLE_CSV_FIELD_TYPES.has(info.inferredType) ? info.inferredType : "text",
          compatibleTargets: compatibleTargets
        };
      }
      item.explanation = describeColumnDisposition(item, targetsByKey);
      plan.push(item);
    }
    return plan;
  }

  function validateCsvColumnPlan(headers, rows, rawPlan, targetLayer) {
    var allTargets = listLayerMappableTargets(targetLayer);
    var targetsByKey = new Map();
    for (var t = 0; t < allTargets.length; t++) targetsByKey.set(allTargets[t].key, allTargets[t]);
    var layerFields = targetLayer && Array.isArray(targetLayer.fields) ? targetLayer.fields : [];
    var existingKeySet = new Set(layerFields.map(function (f) { return f.key; }));

    var planByCol = new Map();
    if (Array.isArray(rawPlan)) {
      for (var i = 0; i < rawPlan.length; i++) {
        if (rawPlan[i] && rawPlan[i].column) planByCol.set(String(rawPlan[i].column).trim(), rawPlan[i]);
      }
    } else if (rawPlan && typeof rawPlan === "object") {
      Object.keys(rawPlan).forEach(function (k) {
        planByCol.set(String(k).trim(), Object.assign({ column: String(k).trim() }, rawPlan[k]));
      });
    }

    var errors = [];
    var normalized = [];
    var mappedTargets = new Map();
    var createdKeys = new Map();
    var activeCount = 0;
    var unhandledColumns = [];

    for (var c = 0; c < headers.length; c++) {
      var col = String(headers[c] || "").trim();
      if (!col) continue;
      var nonEmptyValues = [];
      for (var r = 1; r < rows.length; r++) {
        var cell = rows[r] && rows[r][c] !== undefined ? String(rows[r][c]).trim() : "";
        if (cell) nonEmptyValues.push(cell);
      }
      var info = inferColumnSamplesAndType(rows, c);
      var compatibleTargets = allTargets.filter(function (tgt) {
        return checkAllValuesCompatibleWithType(nonEmptyValues, tgt.type, tgt.key);
      });
      var spec = planByCol.get(col);
      var mode = spec && typeof spec.mode === "string" ? spec.mode : "unassigned";
      var entry = {
        column: col,
        inferredType: info.inferredType,
        samples: info.samples,
        nonEmptyCount: info.nonEmptyCount,
        mode: mode,
        targetFieldKey: spec && spec.targetFieldKey ? String(spec.targetFieldKey).trim() : "",
        newFieldKey: spec && spec.newFieldKey ? String(spec.newFieldKey).trim() : "",
        newFieldLabel: spec && spec.newFieldLabel ? String(spec.newFieldLabel).trim() : col,
        newFieldType: spec && spec.newFieldType ? String(spec.newFieldType).trim() : (CREATABLE_CSV_FIELD_TYPES.has(info.inferredType) ? info.inferredType : "text"),
        compatibleTargets: compatibleTargets,
        error: ""
      };

      if (mode === "ignore") {
        // Explicit ignore is valid
      } else if (mode === "preserve_raw") {
        activeCount++;
      } else if (mode === "map") {
        activeCount++;
        var tgt = targetsByKey.get(entry.targetFieldKey);
        if (!tgt) {
          entry.error = "列「" + col + "」未选择有效的映射目标字段";
          unhandledColumns.push(col);
          errors.push(entry.error);
        } else if (!checkAllValuesCompatibleWithType(nonEmptyValues, tgt.type, tgt.key)) {
          entry.error = "列「" + col + "」(" + formatFieldTypeZh(info.inferredType) + ") 与目标字段「" + tgt.label + "」(" + formatFieldTypeZh(tgt.type) + ") 类型不兼容";
          errors.push(entry.error);
        } else if (mappedTargets.has(tgt.key)) {
          entry.error = "列「" + col + "」与列「" + mappedTargets.get(tgt.key) + "」重复映射到同一字段「" + tgt.label + "」";
          errors.push(entry.error);
        } else {
          mappedTargets.set(tgt.key, col);
        }
      } else if (mode === "create") {
        activeCount++;
        if (!entry.newFieldKey) {
          var taken = new Set(existingKeySet);
          createdKeys.forEach(function (_v, k) { taken.add(k); });
          entry.newFieldKey = deriveSafeFieldKey(col, taken);
        }
        if (!entry.newFieldLabel) entry.newFieldLabel = col;
        if (RESERVED_FIELD_KEYS.has(entry.newFieldKey) || entry.newFieldKey !== entry.newFieldKey.trim()) {
          entry.error = "列「" + col + "」的新建字段键无效";
          errors.push(entry.error);
        } else if (existingKeySet.has(entry.newFieldKey)) {
          entry.error = "列「" + col + "」的新建字段键「" + entry.newFieldKey + "」与已有字段冲突，请改用「映射已有字段」或更换键名";
          errors.push(entry.error);
        } else if (createdKeys.has(entry.newFieldKey)) {
          entry.error = "列「" + col + "」与列「" + createdKeys.get(entry.newFieldKey) + "」的新建字段键重复";
          errors.push(entry.error);
        } else if (!CREATABLE_CSV_FIELD_TYPES.has(entry.newFieldType) || !checkAllValuesCompatibleWithType(nonEmptyValues, entry.newFieldType, entry.newFieldKey)) {
          entry.error = "列「" + col + "」的值无法按「" + formatFieldTypeZh(entry.newFieldType) + "」类型新建字段";
          errors.push(entry.error);
        } else {
          createdKeys.set(entry.newFieldKey, col);
        }
      } else {
        entry.mode = "unassigned";
        entry.error = "列「" + col + "」未选择去向（未处理列不能静默舍弃）";
        unhandledColumns.push(col);
        errors.push(entry.error);
      }

      entry.explanation = describeColumnDisposition(entry, targetsByKey);
      normalized.push(entry);
    }

    if (activeCount === 0 && normalized.length > 0) {
      errors.push("请至少保留 1 个有效 CSV 列（不能将所有列都设为忽略）");
    }

    return {
      ok: errors.length === 0,
      errors: errors,
      unhandledColumns: unhandledColumns,
      columnPlan: normalized
    };
  }

  function checkCsvStructuralIntegrity(headers, rows) {
    var errors = [];
    var seenHeaders = new Set();
    for (var c = 0; c < headers.length; c++) {
      var h = headers[c];
      if (!h) {
        for (var r = 1; r < rows.length; r++) {
          var v = rows[r] && rows[r][c] !== undefined ? String(rows[r][c]).trim() : "";
          if (v) {
            errors.push("第 " + (c + 1) + " 列表头为空，但第 " + (r + 1) + " 行存在非空值「" + v.slice(0, 32) + "」，已阻止静默丢弃；请补充列名后重新解析");
            break;
          }
        }
      } else {
        if (seenHeaders.has(h)) {
          errors.push("存在重复列名「" + h + "」，请修正为唯一列名后再导入");
        } else {
          seenHeaders.add(h);
        }
      }
    }
    for (var rowIdx = 1; rowIdx < rows.length; rowIdx++) {
      var row = rows[rowIdx];
      if (!row || row.length <= headers.length) continue;
      for (var extraCol = headers.length; extraCol < row.length; extraCol++) {
        var extraVal = row[extraCol] !== undefined ? String(row[extraCol]).trim() : "";
        if (extraVal) {
          errors.push("第 " + (rowIdx + 1) + " 行第 " + (extraCol + 1) + " 列超出表头列数（" + headers.length + " 列）且存在非空值「" + extraVal.slice(0, 32) + "」，已阻止静默丢值；请补全表头或检查逗号引号");
          break;
        }
      }
      if (errors.length >= 5) break;
    }
    return errors;
  }

  function inspectCsvColumns(text, targetLayer) {
    var rows = parseCsvRows(text);
    if (rows.length < 2) {
      return { ok: false, error: "CSV 至少需要 1 行表头和 1 行数据", headers: [], columnPlan: [] };
    }
    var headers = rows[0].map(function (h) { return h.trim(); });
    var structuralErrors = checkCsvStructuralIntegrity(headers, rows);
    if (structuralErrors.length) {
      return {
        ok: false,
        error: structuralErrors[0],
        errors: structuralErrors,
        headers: headers,
        columnPlan: []
      };
    }
    var plan = buildDefaultCsvColumnPlan(headers, rows, targetLayer);
    return {
      ok: true,
      headers: headers,
      rowCount: rows.length - 1,
      columnPlan: plan
    };
  }

  function parseCsvText(text, options) {
    var rows = parseCsvRows(text);
    if (rows.length < 2) {
      return { ok: false, error: "CSV 至少需要 1 行表头和 1 行数据", records: [] };
    }
    var headers = rows[0].map(function (h) { return h.trim(); });
    var structuralErrors = checkCsvStructuralIntegrity(headers, rows);
    if (structuralErrors.length) {
      return {
        ok: false,
        error: structuralErrors[0],
        errors: structuralErrors,
        headers: headers,
        records: []
      };
    }
    var opts = options && typeof options === "object" ? options : null;

    // Explicit column-plan mode: every column has an explicit disposition; unhandled columns never silently drop
    if (opts && opts.columnPlan) {
      var targetLayer = opts.targetLayer || null;
      var validation = validateCsvColumnPlan(headers, rows, opts.columnPlan, targetLayer);
      if (!validation.ok) {
        return {
          ok: false,
          error: validation.errors[0] || "存在未处理或不兼容的导入列",
          errors: validation.errors,
          unhandledColumns: validation.unhandledColumns,
          headers: headers,
          columnPlan: validation.columnPlan,
          selectedColumns: validation.columnPlan.filter(function (p) { return p.mode !== "ignore"; }).map(function (p) { return p.column; }),
          records: []
        };
      }
      var plan = validation.columnPlan;
      var planByCol = new Map();
      var newFieldsToCreate = [];
      var targetMap = new Map();
      var mappableTargets = listLayerMappableTargets(targetLayer);
      for (var mt = 0; mt < mappableTargets.length; mt++) targetMap.set(mappableTargets[mt].key, mappableTargets[mt]);

      for (var pIdx = 0; pIdx < plan.length; pIdx++) {
        var pe = plan[pIdx];
        planByCol.set(pe.column, pe);
        if (pe.mode === "create") {
          newFieldsToCreate.push({
            key: pe.newFieldKey,
            label: { "zh-Hans": pe.newFieldLabel || pe.column },
            type: pe.newFieldType || "text",
            required: false,
            searchable: true
          });
        }
      }

      var plannedRecords = [];
      for (var rIdx = 1; rIdx < rows.length; rIdx++) {
        var dataRow = rows[rIdx];
        var title = "";
        var material = "";
        var year = null;
        var status = "visited";
        var city = "";
        var note = "";
        var lat = null;
        var lon = null;
        var date = null;
        var extraValues = Object.create(null);
        var preservedRaw = null;

        for (var cIdx = 0; cIdx < headers.length; cIdx++) {
          var colName = headers[cIdx];
          if (!colName) continue;
          var colPlan = planByCol.get(colName);
          if (!colPlan || colPlan.mode === "ignore") continue;
          var rawCell = dataRow[cIdx] !== undefined ? String(dataRow[cIdx]).trim() : "";
          if (!rawCell) continue;

          if (colPlan.mode === "preserve_raw") {
            if (!preservedRaw) preservedRaw = Object.create(null);
            preservedRaw[colName] = rawCell;
          } else if (colPlan.mode === "create") {
            var createdVal = coerceCsvScalarValue(rawCell, colPlan.newFieldType);
            if (createdVal !== null) extraValues[colPlan.newFieldKey] = createdVal;
          } else if (colPlan.mode === "map") {
            var tk = colPlan.targetFieldKey;
            if (tk === "__geo_lat") lat = parseNumberInRange(rawCell, -90, 90);
            else if (tk === "__geo_lon") lon = parseNumberInRange(rawCell, -180, 180);
            else if (tk === "__geo_coord") {
              var pair = parseCoordPairString(rawCell);
              if (pair) { lat = pair.lat; lon = pair.lon; }
            } else if (tk === "f_title") title = rawCell;
            else if (tk === "f_material") material = rawCell;
            else if (tk === "f_year") year = parseNumberInRange(rawCell, 1000, 2200);
            else if (tk === "f_status") status = normalizeStatus(rawCell);
            else if (tk === "f_city") city = rawCell;
            else if (tk === "f_note") note = rawCell;
            else if (tk === "f_date") {
              date = rawCell;
              extraValues.f_date = rawCell;
            } else {
              var tgtSpec = targetMap.get(tk);
              var mappedVal = coerceCsvScalarValue(rawCell, tgtSpec ? tgtSpec.type : "text");
              if (mappedVal !== null) extraValues[tk] = mappedVal;
            }
          }
        }

        if (year === null && date) {
          var yearMatch = String(date).match(/^(\d{4})/);
          if (yearMatch) year = Number(yearMatch[1]);
        }
        if (preservedRaw) {
          extraValues._preservedRaw = preservedRaw;
        }
        plannedRecords.push({
          title: title || ("导入地点 #" + rIdx),
          material: material,
          year: year,
          status: status,
          city: city,
          note: note,
          lat: lat,
          lon: lon,
          date: date,
          extraValues: extraValues
        });
      }

      return {
        ok: true,
        format: "csv",
        headers: headers,
        selectedColumns: plan.filter(function (p) { return p.mode !== "ignore"; }).map(function (p) { return p.column; }),
        columnPlan: plan,
        newFieldsToCreate: newFieldsToCreate,
        records: plannedRecords
      };
    }

    // Legacy / simple call path (preserving full compatibility with earlier callers)
    var selectedSet = null;
    if (opts && Array.isArray(opts.selectedColumns)) {
      selectedSet = new Set(opts.selectedColumns.map(function (c) { return String(c).trim(); }).filter(Boolean));
    } else if (opts && opts.selectedColumns instanceof Set) {
      selectedSet = new Set(Array.from(opts.selectedColumns, function (c) { return String(c).trim(); }).filter(Boolean));
    }
    var activeHeaders = headers.filter(function (h) {
      return h && (!selectedSet || selectedSet.has(h));
    });
    if (selectedSet && activeHeaders.length === 0) {
      return { ok: false, error: "请至少保留 1 个有效 CSV 列", headers: headers, selectedColumns: [], records: [] };
    }
    var records = [];
    for (var i = 1; i < rows.length; i++) {
      var row = rows[i];
      var props = Object.create(null);
      for (var c = 0; c < headers.length; c++) {
        var col = headers[c];
        if (!col) continue;
        if (selectedSet && !selectedSet.has(col)) continue;
        props[col] = row[c] !== undefined ? row[c].trim() : "";
      }
      records.push(extractRecordFromProps(props, null, null, "导入地点 #" + i));
    }
    return {
      ok: true,
      format: "csv",
      headers: headers,
      selectedColumns: activeHeaders,
      records: records
    };
  }

  /* ========================================================================
     Exporters: CSV (UTF-8 BOM) + Loss Analyzer, RFC-7946 GeoJSON,
     Lossless Portable Workspace Backup (.starmap.json v2)
     ======================================================================== */
  function csvEscape(value) {
    var str = value == null ? "" : (typeof value === "object" ? JSON.stringify(value) : String(value));
    if (/[",\r\n]/.test(str)) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  }

  function formatFieldValueForCsv(field, rawValue) {
    if (rawValue == null) return "";
    if ((field.type === "select" || field.type === "single_select") && Array.isArray(field.options)) {
      var opt = field.options.find(function (o) {
        var oid = typeof o === "object" && o ? o.id : o;
        return String(oid) === String(rawValue);
      });
      if (opt != null) {
        if (typeof opt !== "object") return String(opt);
        if (typeof opt.label === "string") return opt.label;
        if (opt.label && typeof opt.label === "object") {
          return opt.label["zh-Hans"] || opt.label.en || Object.values(opt.label)[0] || String(opt.id);
        }
        return String(opt.id);
      }
    }
    return rawValue;
  }

  function inspectCsvExportLimitations(layer, records, mediaInfo) {
    var list = Array.isArray(records) ? records : [];
    var fields = layer && Array.isArray(layer.fields) ? layer.fields : [];
    var relationFields = fields.filter(function (f) {
      return f && (f.type === "relation" || f.type === "bidirectional_relation");
    });
    var attachmentFields = fields.filter(function (f) { return f && f.type === "attachment"; });
    var relationLinkCount = 0;
    var attachmentFieldItemCount = 0;
    var blockCount = 0;
    var repeatableCount = 0;
    var preservedRawCount = 0;

    var entryIds = new Set();
    for (var i = 0; i < list.length; i++) {
      var rec = list[i];
      if (!rec) continue;
      if (rec.entryId) entryIds.add(rec.entryId);
      var vals = rec.values || {};
      for (var r = 0; r < relationFields.length; r++) {
        var rv = vals[relationFields[r].key];
        if (Array.isArray(rv)) relationLinkCount += rv.filter(Boolean).length;
        else if (rv != null && rv !== "") relationLinkCount++;
      }
      for (var a = 0; a < attachmentFields.length; a++) {
        var av = vals[attachmentFields[a].key];
        if (Array.isArray(av)) attachmentFieldItemCount += av.filter(Boolean).length;
        else if (av != null && av !== "") attachmentFieldItemCount++;
      }
      if (Array.isArray(vals._blocks)) blockCount += vals._blocks.length;
      if (Array.isArray(vals._repeatable)) repeatableCount += vals._repeatable.length;
      if (vals._preservedRaw && typeof vals._preservedRaw === "object" && Object.keys(vals._preservedRaw).length) {
        preservedRawCount++;
      }
    }

    var photoCount = 0;
    var originalCount = 0;
    if (mediaInfo && typeof mediaInfo === "object") {
      if (Array.isArray(mediaInfo.photos)) {
        photoCount = mediaInfo.photos.filter(function (p) { return p && (!entryIds.size || entryIds.has(p.entryId)); }).length;
      } else if (mediaInfo.photosByEntry && typeof mediaInfo.photosByEntry === "object") {
        entryIds.forEach(function (eid) { if (mediaInfo.photosByEntry[eid]) photoCount++; });
      } else if (typeof mediaInfo.photoCount === "number") {
        photoCount = mediaInfo.photoCount;
      }
      if (Array.isArray(mediaInfo.originals)) {
        originalCount = mediaInfo.originals.filter(function (o) { return o && (!entryIds.size || entryIds.has(o.entryId)); }).length;
      } else if (typeof mediaInfo.originalCount === "number") {
        originalCount = mediaInfo.originalCount;
      }
    }

    var totalAttachments = attachmentFieldItemCount + photoCount + originalCount;
    var hasReverseLink = Boolean(layer && layer.reverseLink);
    var limitations = [
      {
        code: "relations",
        label: "关联关系（Relation / 双向关联 / 反向链接）",
        count: relationLinkCount,
        affected: relationFields.length > 0 || relationLinkCount > 0 || hasReverseLink,
        detail: "CSV 为扁平单表格式，无法保留跨层关联引用、目标图层绑定与反向链接（当前涉及 " + relationFields.length + " 个关系字段、" + relationLinkCount + " 条关系引用" + (hasReverseLink ? "及反向链接" : "") + "）。"
      },
      {
        code: "attachments",
        label: "附件与实拍原件（封面照片 / 原始媒体 / 附件字段）",
        count: totalAttachments,
        affected: totalAttachments > 0 || attachmentFields.length > 0,
        detail: "CSV 无法内嵌二进制图片或附件原件（当前涉及封面 " + photoCount + " 张、原始附件 " + originalCount + " 个、附件字段项 " + attachmentFieldItemCount + " 条）。"
      },
      {
        code: "rich_structures",
        label: "内容块文档、独立重复记录与保留原文",
        count: blockCount + repeatableCount + preservedRawCount,
        affected: blockCount + repeatableCount + preservedRawCount > 0,
        detail: "CSV 仅导出重复记录计数（当前含内容块 " + blockCount + " 块、重复记录 " + repeatableCount + " 条、保留原文记录 " + preservedRawCount + " 条），不会完整导出块结构与明细。"
      },
      {
        code: "schema_style",
        label: "图层字段类型定义、搜索开关与地图标注样式",
        count: fields.length,
        affected: true,
        detail: "CSV 不携带字段类型、单选选项 ID、搜索资格开关及地图样式配置。"
      }
    ];

    var summaryParts = [
      "CSV 仅适合表格交换，不能完整表达关联关系（" + relationLinkCount + " 条）、附件与实拍原件（" + totalAttachments + " 项）、内容块（" + blockCount + " 块）与独立重复记录（" + repeatableCount + " 条）及图层结构。"
    ];
    var recommendation = "如需无损保存并读回关系与附件，请改用「完整备份 (.starmap.json)」。";

    return {
      format: "csv",
      lossy: true,
      canRepresentRelations: false,
      canRepresentAttachments: false,
      canRepresentBlocks: false,
      canRepresentRepeatable: false,
      relationFieldCount: relationFields.length,
      relationLinkCount: relationLinkCount,
      hasReverseLink: hasReverseLink,
      attachmentFieldCount: attachmentFields.length,
      attachmentFieldItemCount: attachmentFieldItemCount,
      photoCount: photoCount,
      originalCount: originalCount,
      attachmentTotalCount: totalAttachments,
      blockCount: blockCount,
      repeatableCount: repeatableCount,
      preservedRawCount: preservedRawCount,
      limitations: limitations,
      recommendation: recommendation,
      summary: summaryParts.join("") + recommendation
    };
  }

  function exportLayerToCsv(layer, records, formatTag, opts) {
    var builtin = { f_title: 1, f_material: 1, f_year: 1, f_status: 1, f_note: 1, f_city: 1, f_art_key: 1, f_point: 1, f_date: 1 };
    var readableSet = opts && opts.readableFields ? new Set(opts.readableFields) : null;
    // Note: searchable:false NEVER blocks export of readable fields!
    var customFields = (layer && Array.isArray(layer.fields) ? layer.fields : []).filter(function (f) {
      if (!f || !f.key || builtin[f.key] || f.hidden) return false;
      if (readableSet && !readableSet.has(f.key)) return false;
      return true;
    });
    var headers = ["title", "status", "lat", "lon", "year", "material", "city", "date", "note", "repeatable_count"].concat(
      customFields.map(function (f) { return f.key; })
    );
    var lines = [headers.map(csvEscape).join(",")];
    (records || []).forEach(function (rec) {
      var vals = rec.values || {};
      var repCount = Array.isArray(vals._repeatable) ? vals._repeatable.length : 0;
      var row = [
        rec.title || "",
        rec.status || "visited",
        typeof rec.lat === "number" ? rec.lat : "",
        typeof rec.lon === "number" ? rec.lon : "",
        rec.year != null ? rec.year : "",
        formatTag ? formatTag(rec.material) : (rec.material || ""),
        rec.city || "",
        vals.f_date || "",
        rec.note || "",
        repCount
      ];
      customFields.forEach(function (f) {
        row.push(formatFieldValueForCsv(f, vals[f.key]));
      });
      lines.push(row.map(csvEscape).join(","));
    });
    return "\uFEFF" + lines.join("\r\n");
  }

  function exportLayerToGeoJson(layer, records, opts) {
    var readableSet = opts && opts.readableFields ? new Set(opts.readableFields) : null;
    var hiddenKeys = new Set(
      (layer && Array.isArray(layer.fields) ? layer.fields : [])
        .filter(function (f) { return f && f.hidden; })
        .map(function (f) { return f.key; })
    );
    var features = (records || []).map(function (rec) {
      var hasPt = typeof rec.lat === "number" && typeof rec.lon === "number" && !isNaN(rec.lat) && !isNaN(rec.lon);
      var rawVals = rec.values || {};
      var filteredVals = {};
      Object.keys(rawVals).forEach(function (k) {
        if (hiddenKeys.has(k)) return;
        if (readableSet && !readableSet.has(k)) return;
        filteredVals[k] = rawVals[k];
      });
      var props = Object.assign({}, filteredVals, {
        entryId: rec.entryId,
        layerId: rec.layerId,
        title: rec.title || "",
        status: rec.status || "visited",
        material: rec.material || "",
        year: rec.year ?? null,
        city: rec.city || "",
        note: rec.note || ""
      });
      delete props.f_point;
      return {
        type: "Feature",
        geometry: hasPt ? { type: "Point", coordinates: [rec.lon, rec.lat] } : null,
        properties: props
      };
    });
    return JSON.stringify({
      type: "FeatureCollection",
      name: (layer && layer.displayName) || "StarMap Layer",
      exportedAt: new Date().toISOString(),
      features: features
    }, null, 2);
  }

  function extractBackupRelations(layers, allEntries) {
    var layerMap = new Map();
    (layers || []).forEach(function (l) { if (l && l.layerId) layerMap.set(l.layerId, l); });
    var relations = [];
    (allEntries || []).forEach(function (e) {
      var l = layerMap.get(e.layerId);
      if (!l || !Array.isArray(l.fields)) return;
      var vals = e.values || {};
      l.fields.forEach(function (f) {
        if (!f || (f.type !== "relation" && f.type !== "bidirectional_relation")) return;
        var raw = vals[f.key];
        var refs = Array.isArray(raw) ? raw : (raw != null && raw !== "" ? [raw] : []);
        refs.forEach(function (targetId) {
          relations.push({
            sourceLayerId: e.layerId,
            sourceEntryId: e.entryId,
            fieldKey: f.key,
            relationType: f.type,
            targetLayerId: f.targetLayerId || null,
            targetEntryId: String(targetId)
          });
        });
      });
    });
    return relations;
  }

  function exportWorkspaceBackupJson(layers, recordsByLayer, mediaBundle) {
    var cleanLayers = (layers || []).map(function (l) { return JSON.parse(JSON.stringify(l)); });
    var allEntries = [];
    var entryIdSet = new Set();
    cleanLayers.forEach(function (l) {
      var list = (recordsByLayer && recordsByLayer[l.layerId]) || [];
      list.forEach(function (rec) {
        var vals = Object.assign({}, rec.values ? JSON.parse(JSON.stringify(rec.values)) : {}, {
          f_title: rec.title || "",
          f_material: rec.material || "",
          f_year: rec.year ?? null,
          f_status: rec.status || "visited",
          f_note: rec.note || "",
          f_city: rec.city || "",
          f_point: (typeof rec.lat === "number" && typeof rec.lon === "number")
            ? { lat: rec.lat, lon: rec.lon, precision: rec.precision || "exact" }
            : null
        });
        // Never retain transient raw import source files in backups
        delete vals._sourceFile;
        delete vals._rawCsv;
        entryIdSet.add(rec.entryId);
        allEntries.push({
          entryId: rec.entryId,
          layerId: l.layerId,
          entityId: rec.entityId ?? null,
          revision: rec.revision || 1,
          values: vals
        });
      });
    });
    var relations = extractBackupRelations(cleanLayers, allEntries);
    var mb = mediaBundle && typeof mediaBundle === "object" ? mediaBundle : {};
    var photos = Array.isArray(mb.photos)
      ? mb.photos
          .filter(function (p) { return p && p.entryId && entryIdSet.has(p.entryId) && typeof p.dataUrl === "string" && p.dataUrl; })
          .map(function (p) { return JSON.parse(JSON.stringify(p)); })
      : [];
    var originals = Array.isArray(mb.originals)
      ? mb.originals
          .filter(function (o) { return o && o.mediaId && o.entryId && entryIdSet.has(o.entryId) && typeof o.dataBase64 === "string" && o.dataBase64; })
          .map(function (o) {
            return {
              mediaId: String(o.mediaId),
              entryId: String(o.entryId),
              name: String(o.name || "attachment.bin"),
              type: String(o.type || "application/octet-stream"),
              size: Number(o.size) || 0,
              sha256: o.sha256 ? String(o.sha256) : "",
              dataBase64: String(o.dataBase64)
            };
          })
      : [];

    return JSON.stringify({
      format: "starmap-local-backup-v2",
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      layers: cleanLayers,
      entries: allEntries,
      relations: relations,
      attachments: {
        photos: photos,
        originals: originals
      }
    }, null, 2);
  }

  function parseWorkspaceBackupJson(text) {
    var parsed;
    try {
      parsed = typeof text === "string" ? JSON.parse(text) : text;
    } catch (err) {
      return { ok: false, error: "备份 JSON 解析失败：" + err.message };
    }
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.layers) || !Array.isArray(parsed.entries)) {
      return { ok: false, error: "无效的 StarMap 完整备份文件（缺少 layers 或 entries）" };
    }
    var fmt = String(parsed.format || "starmap-local-backup-v1");
    if (fmt !== "starmap-local-backup-v1" && fmt !== "starmap-local-backup-v2" && !parsed.layers.length) {
      return { ok: false, error: "不支持的备份文件格式：" + fmt };
    }
    var layers = parsed.layers
      .filter(function (l) { return l && typeof l === "object" && typeof l.layerId === "string" && l.layerId.trim(); })
      .map(function (l) { return JSON.parse(JSON.stringify(l)); });
    var layerIdSet = new Set(layers.map(function (l) { return l.layerId; }));
    var entries = parsed.entries
      .filter(function (e) { return e && typeof e === "object" && typeof e.entryId === "string" && e.entryId.trim() && layerIdSet.has(e.layerId); })
      .map(function (e) {
        var vals = e.values && typeof e.values === "object" ? JSON.parse(JSON.stringify(e.values)) : {};
        return {
          entryId: e.entryId.trim(),
          layerId: e.layerId,
          entityId: e.entityId ?? null,
          revision: Number(e.revision) || 1,
          values: vals
        };
      });
    var entryIdSet = new Set(entries.map(function (e) { return e.entryId; }));
    var computedRelations = extractBackupRelations(layers, entries);
    var attRaw = parsed.attachments && typeof parsed.attachments === "object" ? parsed.attachments : {};
    var photos = Array.isArray(attRaw.photos)
      ? attRaw.photos.filter(function (p) { return p && entryIdSet.has(p.entryId) && typeof p.dataUrl === "string" && /^data:image\/(?:jpeg|png|webp|avif);base64,/i.test(p.dataUrl); })
      : [];
    var originals = Array.isArray(attRaw.originals)
      ? attRaw.originals.filter(function (o) { return o && o.mediaId && entryIdSet.has(o.entryId) && typeof o.dataBase64 === "string" && o.dataBase64.length > 0; })
      : [];

    var attachmentFieldItemCount = 0;
    layers.forEach(function (l) {
      var attFields = (l.fields || []).filter(function (f) { return f && f.type === "attachment"; });
      if (!attFields.length) return;
      entries.forEach(function (e) {
        if (e.layerId !== l.layerId) return;
        attFields.forEach(function (f) {
          var v = e.values && e.values[f.key];
          if (Array.isArray(v)) attachmentFieldItemCount += v.filter(Boolean).length;
          else if (v != null && v !== "") attachmentFieldItemCount++;
        });
      });
    });

    return {
      ok: true,
      format: "starmap_backup",
      backupFormat: fmt,
      exportedAt: parsed.exportedAt || null,
      layers: layers,
      entries: entries,
      relations: computedRelations,
      attachments: {
        photos: photos,
        originals: originals
      },
      summary: {
        layerCount: layers.length,
        entryCount: entries.length,
        relationCount: computedRelations.length,
        photoCount: photos.length,
        originalCount: originals.length,
        attachmentFieldItemCount: attachmentFieldItemCount
      }
    };
  }

  /* ========================================================================
     Phase 3: Offline Spatial Compare (Haversine + Title) & Privacy Sanitizer
     ======================================================================== */
  function haversineMeters(lat1, lon1, lat2, lon2) {
    var R = 6371000;
    var toRad = function (deg) { return (deg * Math.PI) / 180; };
    var dLat = toRad(lat2 - lat1);
    var dLon = toRad(lon2 - lon1);
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function normPlaceTitle(str) {
    return String(str || "").trim().toLowerCase().replace(/[\s·\-_,，。()（）]/g, "");
  }

  function comparePlaceCollections(listA, listB, opts) {
    var thresholdMeters = (opts && Number(opts.thresholdMeters)) || 250;
    var aArr = Array.isArray(listA) ? listA : [];
    var bArr = Array.isArray(listB) ? listB : [];
    var matchedB = new Set();
    var shared = [];
    var onlyA = [];

    for (var i = 0; i < aArr.length; i++) {
      var a = aArr[i];
      var aTitle = normPlaceTitle(a.title);
      var aHasPt = typeof a.lat === "number" && typeof a.lon === "number" && !isNaN(a.lat) && !isNaN(a.lon);
      var hitIdx = -1;
      var hitReason = "";
      var hitDist = null;

      for (var j = 0; j < bArr.length; j++) {
        if (matchedB.has(j)) continue;
        var b = bArr[j];
        var bTitle = normPlaceTitle(b.title);
        if (aTitle && bTitle && aTitle === bTitle) {
          hitIdx = j;
          hitReason = "title";
          break;
        }
        var bHasPt = typeof b.lat === "number" && typeof b.lon === "number" && !isNaN(b.lat) && !isNaN(b.lon);
        if (aHasPt && bHasPt) {
          var dist = haversineMeters(a.lat, a.lon, b.lat, b.lon);
          if (dist <= thresholdMeters) {
            hitIdx = j;
            hitReason = "proximity";
            hitDist = Math.round(dist);
            break;
          }
        }
      }

      if (hitIdx >= 0) {
        matchedB.add(hitIdx);
        shared.push({ left: a, right: bArr[hitIdx], reason: hitReason, distanceMeters: hitDist });
      } else {
        onlyA.push(a);
      }
    }

    var onlyB = [];
    for (var k = 0; k < bArr.length; k++) {
      if (!matchedB.has(k)) onlyB.push(bArr[k]);
    }
    var unionCount = shared.length + onlyA.length + onlyB.length;
    return {
      shared: shared,
      onlyA: onlyA,
      onlyB: onlyB,
      overlapRatio: unionCount ? Number((shared.length / unionCount).toFixed(3)) : 0
    };
  }

  function clampCoordinateForPrecision(lat, lon, precision) {
    if (typeof lat !== "number" || typeof lon !== "number" || isNaN(lat) || isNaN(lon)) {
      return { lat: null, lon: null, precision: "unplaced" };
    }
    if (precision === "hidden") {
      return { lat: null, lon: null, precision: "hidden" };
    }
    if (precision === "region") {
      return {
        lat: Number((Math.round(lat * 2) / 2).toFixed(1)),
        lon: Number((Math.round(lon * 2) / 2).toFixed(1)),
        precision: "region"
      };
    }
    if (precision === "city") {
      return {
        lat: Number((Math.round(lat * 20) / 20).toFixed(2)),
        lon: Number((Math.round(lon * 20) / 20).toFixed(2)),
        precision: "city"
      };
    }
    return { lat: lat, lon: lon, precision: "exact" };
  }

  function buildSanitizedSharePackage(layer, records, opts) {
    var o = opts || {};
    var precision = ["exact", "city", "region", "hidden"].includes(o.precision) ? o.precision : "city";
    var stripNotes = o.stripNotes !== false;
    var stripRepeatable = o.stripRepeatable !== false;
    var stripBlocks = o.stripBlocks !== false;
    var strippedCount = 0;

    var cleanEntries = (records || []).map(function (rec) {
      var clamped = clampCoordinateForPrecision(rec.lat, rec.lon, precision);
      var vals = Object.assign({}, rec.values || {});
      vals.f_title = rec.title || "";
      vals.f_material = rec.material || "";
      vals.f_year = rec.year ?? null;
      vals.f_status = rec.status || "visited";
      vals.f_city = rec.city || "";
      vals.f_point = clamped.lat != null && clamped.lon != null
        ? { lat: clamped.lat, lon: clamped.lon, precision: clamped.precision }
        : null;

      if (stripNotes) {
        if (vals.f_note || rec.note) strippedCount++;
        delete vals.f_note;
      } else {
        vals.f_note = rec.note || "";
      }
      if (stripRepeatable) {
        if (Array.isArray(vals._repeatable) && vals._repeatable.length) strippedCount++;
        delete vals._repeatable;
      }
      if (stripBlocks) {
        if (Array.isArray(vals._blocks) && vals._blocks.length) strippedCount++;
        delete vals._blocks;
      }
      if (precision !== "exact") {
        delete vals.publicPlaceId;
        delete vals.exif;
      }
      return {
        entryId: rec.entryId,
        layerId: layer.layerId,
        values: vals
      };
    });

    var cleanLayer = Object.assign({}, layer);
    delete cleanLayer.selfHostedMapConfig;
    return {
      format: "starmap-share-snapshot-v1",
      exportedAt: new Date().toISOString(),
      privacy: {
        precision: precision,
        stripNotes: stripNotes,
        stripRepeatable: stripRepeatable,
        stripBlocks: stripBlocks,
        strippedPrivateItems: strippedCount
      },
      layers: [cleanLayer],
      entries: cleanEntries
    };
  }

  root.StarMapLocalIO = {
    parseExifFromJpeg: parseExifFromJpeg,
    parseCsvText: parseCsvText,
    inspectCsvColumns: inspectCsvColumns,
    buildDefaultCsvColumnPlan: buildDefaultCsvColumnPlan,
    validateCsvColumnPlan: validateCsvColumnPlan,
    describeColumnDisposition: describeColumnDisposition,
    parseGeoJsonText: parseGeoJsonText,
    parseWorkspaceBackupJson: parseWorkspaceBackupJson,
    inspectCsvExportLimitations: inspectCsvExportLimitations,
    exportLayerToCsv: exportLayerToCsv,
    exportLayerToGeoJson: exportLayerToGeoJson,
    exportWorkspaceBackupJson: exportWorkspaceBackupJson,
    haversineMeters: haversineMeters,
    comparePlaceCollections: comparePlaceCollections,
    clampCoordinateForPrecision: clampCoordinateForPrecision,
    buildSanitizedSharePackage: buildSanitizedSharePackage
  };
})(typeof globalThis !== "undefined" ? globalThis : window);

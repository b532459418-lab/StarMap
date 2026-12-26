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
      return {
        ok: true,
        format: "starmap_backup",
        layers: Array.isArray(parsed.layers) ? parsed.layers : [],
        records: parsed.entries.map(function (e, idx) {
          var v = e.values || {};
          var pt = v.f_point || {};
          return {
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

  function parseCsvText(text, options) {
    var rows = parseCsvRows(text);
    if (rows.length < 2) {
      return { ok: false, error: "CSV 至少需要 1 行表头和 1 行数据", records: [] };
    }
    var headers = rows[0].map(function (h) { return h.trim(); });
    var opts = options && typeof options === "object" ? options : null;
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
     Exporters: CSV (UTF-8 BOM), RFC-7946 GeoJSON, Portable Workspace JSON
     ======================================================================== */
  function csvEscape(value) {
    var str = value == null ? "" : (typeof value === "object" ? JSON.stringify(value) : String(value));
    if (/[",\r\n]/.test(str)) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  }

  function exportLayerToCsv(layer, records, formatTag) {
    var builtin = { f_title: 1, f_material: 1, f_year: 1, f_status: 1, f_note: 1, f_city: 1, f_art_key: 1, f_point: 1 };
    var customFields = (layer && Array.isArray(layer.fields) ? layer.fields : []).filter(function (f) {
      return f && f.key && !builtin[f.key];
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
        row.push(vals[f.key] != null ? vals[f.key] : "");
      });
      lines.push(row.map(csvEscape).join(","));
    });
    return "\uFEFF" + lines.join("\r\n");
  }

  function exportLayerToGeoJson(layer, records) {
    var features = (records || []).map(function (rec) {
      var hasPt = typeof rec.lat === "number" && typeof rec.lon === "number" && !isNaN(rec.lat) && !isNaN(rec.lon);
      var props = Object.assign({}, rec.values || {}, {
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

  function exportWorkspaceBackupJson(layers, recordsByLayer) {
    var allEntries = [];
    (layers || []).forEach(function (l) {
      var list = (recordsByLayer && recordsByLayer[l.layerId]) || [];
      list.forEach(function (rec) {
        allEntries.push({
          entryId: rec.entryId,
          layerId: l.layerId,
          values: Object.assign({}, rec.values || {}, {
            f_title: rec.title || "",
            f_material: rec.material || "",
            f_year: rec.year ?? null,
            f_status: rec.status || "visited",
            f_note: rec.note || "",
            f_city: rec.city || "",
            f_point: (typeof rec.lat === "number" && typeof rec.lon === "number")
              ? { lat: rec.lat, lon: rec.lon, precision: rec.precision || "exact" }
              : null
          })
        });
      });
    });
    return JSON.stringify({
      format: "starmap-local-backup-v1",
      exportedAt: new Date().toISOString(),
      layers: layers || [],
      entries: allEntries
    }, null, 2);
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
    parseGeoJsonText: parseGeoJsonText,
    exportLayerToCsv: exportLayerToCsv,
    exportLayerToGeoJson: exportLayerToGeoJson,
    exportWorkspaceBackupJson: exportWorkspaceBackupJson,
    haversineMeters: haversineMeters,
    comparePlaceCollections: comparePlaceCollections,
    clampCoordinateForPrecision: clampCoordinateForPrecision,
    buildSanitizedSharePackage: buildSanitizedSharePackage
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
